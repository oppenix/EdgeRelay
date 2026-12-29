import http from "node:http";
import { describe, it, expect } from "vitest";
import { WebSocket as NodeWebSocket } from "ws";
import { StandaloneRelayServer } from "../src/standalone.js";

function createCollector(ws: NodeWebSocket) {
  const frames: any[] = [];
  ws.on("message", (raw) => frames.push(JSON.parse(raw.toString())));
  const waitFor = async (predicate: (f: any) => boolean, timeoutMs = 2000) => {
    const start = Date.now();
    while (true) {
      const hit = frames.find(predicate);
      if (hit) return hit;
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for frame. Got: ${JSON.stringify(frames)}`);
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  return { frames, waitFor };
}

function waitForClose(ws: NodeWebSocket, timeoutMs = 2000): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Timed out waiting for close")), timeoutMs);
    ws.once("close", (code, reason) => {
      clearTimeout(t);
      resolve({ code, reason: reason.toString() });
    });
  });
}

describe("v1.1.0 Kerlis production features", () => {
  it("supports remote device revocation via revokeDevice() and REVOKE_DEVICE frame plus sibling DEVICE_SESSION_UPDATE", async () => {
    const port = 19971;
    const server = new StandaloneRelayServer(port);
    await server.start();

    try {
      const dev1 = new NodeWebSocket(`ws://127.0.0.1:${port}`);
      const c1 = createCollector(dev1);
      await new Promise((r) => dev1.once("open", r));
      dev1.send(JSON.stringify({ t: "HELLO", v: "1.0", client_id: "alice", device_id: "d1" }));
      await c1.waitFor((f) => f.t === "READY");

      const dev2 = new NodeWebSocket(`ws://127.0.0.1:${port}`);
      const c2 = createCollector(dev2);
      const dev2Close = waitForClose(dev2);
      await new Promise((r) => dev2.once("open", r));
      dev2.send(JSON.stringify({ t: "HELLO", v: "1.0", client_id: "alice", device_id: "d2" }));
      await c2.waitFor((f) => f.t === "READY");

      // Sibling dev1 must receive DEVICE_SESSION_UPDATE online=true for d2
      const onlineUpdate = await c1.waitFor(
        (f) => f.t === "DEVICE_SESSION_UPDATE" && f.device_id === "d2" && f.online === true
      );
      expect(onlineUpdate.device_id).toBe("d2");

      // Revoking unknown device returns false
      expect(server.revokeDevice("alice", "nonexistent")).toBe(false);

      // Revoke d2 via REVOKE_DEVICE frame from d1
      dev1.send(JSON.stringify({ t: "REVOKE_DEVICE", target_device_id: "d2" }));
      const revokedMsg = await c2.waitFor((f) => f.t === "SESSION_REVOKED");
      expect(revokedMsg.device_id).toBe("d2");
      const closed = await dev2Close;
      expect(closed.code).toBe(4001);
      expect(closed.reason).toBe("SESSION_REVOKED");

      // Sibling d1 must receive DEVICE_REVOKED_NOTICE
      const notice = await c1.waitFor(
        (f) => f.t === "DEVICE_REVOKED_NOTICE" && f.device_id === "d2"
      );
      expect(notice.device_id).toBe("d2");

      // Programmatic revokeDevice on d1 returns true
      expect(server.revokeDevice("alice", "d1")).toBe(true);
    } finally {
      await server.stop();
    }
  });

  it("enforces verifyToken and requireAuth on HELLO", async () => {
    const port = 19972;
    const server = new StandaloneRelayServer(port, {
      requireAuth: true,
      verifyToken: async (token, clientId) => token === `valid-${clientId}`,
    });
    await server.start();

    try {
      // Missing token rejected with 4001
      const wsMissing = new NodeWebSocket(`ws://127.0.0.1:${port}`);
      const cMissing = createCollector(wsMissing);
      const closeMissing = waitForClose(wsMissing);
      await new Promise((r) => wsMissing.once("open", r));
      wsMissing.send(JSON.stringify({ t: "HELLO", v: "1.0", client_id: "alice", device_id: "d1" }));
      await cMissing.waitFor((f) => f.t === "ERROR" && f.code === "UNAUTHORIZED");
      expect((await closeMissing).code).toBe(4001);

      // Wrong token rejected with 4001
      const wsBad = new NodeWebSocket(`ws://127.0.0.1:${port}`);
      const closeBad = waitForClose(wsBad);
      await new Promise((r) => wsBad.once("open", r));
      wsBad.send(
        JSON.stringify({ t: "HELLO", v: "1.0", client_id: "alice", device_id: "d1", session_token: "wrong" })
      );
      expect((await closeBad).code).toBe(4001);

      // Valid token accepted
      const wsOk = new NodeWebSocket(`ws://127.0.0.1:${port}`);
      const cOk = createCollector(wsOk);
      await new Promise((r) => wsOk.once("open", r));
      wsOk.send(
        JSON.stringify({ t: "HELLO", v: "1.0", client_id: "alice", device_id: "d1", session_token: "valid-alice" })
      );
      await cOk.waitFor((f) => f.t === "READY");
      wsOk.close();
    } finally {
      await server.stop();
    }
  });

  it("attaches to an existing HTTP server via noServer + handleUpgrade()", async () => {
    const port = 19973;
    const relay = new StandaloneRelayServer(port, { noServer: true, path: "/relay" });
    const hostServer = http.createServer((req, res) => {
      if (req.url === "/turn-config") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ iceServers: [] }));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });

    hostServer.on("upgrade", (req, socket, head) => {
      if (req.url?.startsWith("/relay")) {
        relay.handleUpgrade(req, socket, head);
      } else {
        socket.destroy();
      }
    });

    await new Promise<void>((r) => hostServer.listen(port, "127.0.0.1", () => r()));

    try {
      // Regular HTTP route still works on the same port
      const res = await fetch(`http://127.0.0.1:${port}/turn-config`);
      expect(res.status).toBe(200);

      // WebSocket upgrade routed to StandaloneRelayServer works
      const ws = new NodeWebSocket(`ws://127.0.0.1:${port}/relay`);
      const c = createCollector(ws);
      await new Promise((r) => ws.once("open", r));
      ws.send(JSON.stringify({ t: "HELLO", v: "1.0", client_id: "kerlis_user", device_id: "d1" }));
      await c.waitFor((f) => f.t === "READY");
      ws.close();
    } finally {
      await relay.stop();
      await new Promise<void>((r) => hostServer.close(() => r()));
    }
  });
});
