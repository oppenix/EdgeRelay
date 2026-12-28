import { describe, it, expect, vi } from "vitest";
import { WebSocket as NodeWebSocket } from "ws";
import {
  GroupBroadcastMixin,
  type DOContext,
  type DOStorage,
} from "../src/group-broadcast.js";
import { StandaloneRelayServer } from "../src/standalone.js";
import type { SocketAttachment, StoredEnvelope } from "../src/types.js";

function makeMockWs(): { ws: WebSocket; sent: any[] } {
  const sent: any[] = [];
  const ws = {
    send: vi.fn((frame: string) => {
      sent.push(JSON.parse(frame));
    }),
    readyState: 1,
  } as unknown as WebSocket;
  return { ws, sent };
}

function makeAttachment(clientId: string): SocketAttachment {
  return {
    clientId,
    deviceId: "dev_test",
    connectedAt: Date.now(),
    lastSeenAt: Date.now(),
    authenticated: true,
  };
}

function makeEngine() {
  const store = new Map<string, unknown>();
  const storage: DOStorage = {
    get: vi.fn(async (key: string) => store.get(key)) as any,
    put: vi.fn(async (key: string, value: unknown) => {
      store.set(key, value);
    }) as any,
  };
  const ctx: DOContext = { storage };
  const presenceMap = new Map<string, Set<WebSocket>>();
  const engine = new GroupBroadcastMixin(ctx, () => presenceMap, 60_000);
  return { engine, store, presenceMap };
}

describe("Server Audit — Group Authorization & Offline Delivery", () => {
  it("SRV-01: rejects GROUP_SEND from a non-member", async () => {
    const { engine } = makeEngine();
    const alice = makeMockWs();
    const eve = makeMockWs();

    await engine.handleGroupCreate(alice.ws, makeAttachment("alice"), {
      t: "GROUP_CREATE",
      group_id: "grp_secret",
      name: "Secret",
      members: ["alice", "bob"],
    });

    const storeOffline = vi.fn(async () => {});
    await engine.handleGroupSend(
      eve.ws,
      makeAttachment("eve"),
      { t: "GROUP_SEND", mid: "m1", group_id: "grp_secret", payload: "intrusion" },
      storeOffline
    );

    expect(storeOffline).not.toHaveBeenCalled();
    expect(eve.sent.some((f) => f.t === "ERROR")).toBe(true);
  });

  it("SRV-02: prevents non-owner from kicking another member via GROUP_LEAVE", async () => {
    const { engine } = makeEngine();
    const alice = makeMockWs();
    const bob = makeMockWs();

    await engine.handleGroupCreate(alice.ws, makeAttachment("alice"), {
      t: "GROUP_CREATE",
      group_id: "grp_auth",
      name: "Auth Group",
      members: ["alice", "bob"],
    });

    // Bob tries to kick Alice (the owner)
    await engine.handleGroupLeave(bob.ws, makeAttachment("bob"), {
      t: "GROUP_LEAVE",
      group_id: "grp_auth",
      member_ids: ["alice"],
    });

    expect(bob.sent.some((f) => f.t === "ERROR")).toBe(true);

    // Verify Alice is still in the group
    await engine.handleGroupQuery(alice.ws, { t: "GROUP_QUERY", group_id: "grp_auth" });
    const info = [...alice.sent].reverse().find((f) => f.t === "GROUP_INFO");
    expect(info.members).toContain("alice");
  });

  it("SRV-03: queued offline group envelope includes groupId", async () => {
    const { engine } = makeEngine();
    const alice = makeMockWs();

    await engine.handleGroupCreate(alice.ws, makeAttachment("alice"), {
      t: "GROUP_CREATE",
      group_id: "grp_offline",
      name: "Offline Group",
      members: ["alice", "bob"],
    });

    const queued: StoredEnvelope[] = [];
    await engine.handleGroupSend(
      alice.ws,
      makeAttachment("alice"),
      { t: "GROUP_SEND", mid: "gm1", group_id: "grp_offline", payload: { iv: "iv1", ciphertext: "ct1" } },
      async (_recipientId, env) => {
        queued.push(env);
      }
    );

    expect(queued.length).toBe(1);
    expect(queued[0].groupId).toBe("grp_offline");
  });
});

describe("Server Audit — Standalone Security & Auth", () => {
  function waitForMessage(ws: NodeWebSocket, predicate: (msg: any) => boolean, timeoutMs = 1500): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for WS message")), timeoutMs);
      const handler = (raw: any) => {
        const parsed = JSON.parse(raw.toString());
        if (predicate(parsed)) {
          clearTimeout(timer);
          ws.off("message", handler);
          resolve(parsed);
        }
      };
      ws.on("message", handler);
    });
  }

  it("SRV-04: standalone ignores spoofed `from` field in TYPING", async () => {
    const port = 19941;
    const server = new StandaloneRelayServer(port);
    await server.start();

    const alice = new NodeWebSocket(`ws://127.0.0.1:${port}`);
    const bob = new NodeWebSocket(`ws://127.0.0.1:${port}`);

    try {
      await Promise.all([
        new Promise((r) => alice.once("open", r)),
        new Promise((r) => bob.once("open", r)),
      ]);

      alice.send(JSON.stringify({ t: "HELLO", v: "1.0", client_id: "alice", device_id: "d1" }));
      bob.send(JSON.stringify({ t: "HELLO", v: "1.0", client_id: "bob", device_id: "d2" }));
      await waitForMessage(alice, (m) => m.t === "READY");
      await waitForMessage(bob, (m) => m.t === "READY");

      const typingPromise = waitForMessage(bob, (m) => m.t === "TYPING");
      // Alice tries to spoof `from: "charlie"`
      alice.send(JSON.stringify({ t: "TYPING", to: "bob", from: "charlie", is_typing: true }));
      const typingFrame = await typingPromise;

      expect(typingFrame.from).toBe("alice");
    } finally {
      alice.close();
      bob.close();
      await server.stop();
    }
  });

  it("SRV-05: standalone rejects SEND before HELLO handshake", async () => {
    const port = 19942;
    const server = new StandaloneRelayServer(port);
    await server.start();

    const anon = new NodeWebSocket(`ws://127.0.0.1:${port}`);
    try {
      await new Promise((r) => anon.once("open", r));
      const errPromise = waitForMessage(anon, (m) => m.t === "ERROR");
      anon.send(
        JSON.stringify({
          t: "SEND",
          mid: "m_unauth",
          to: "bob",
          payload: { dh_pub: "a", n: 0, pn: 0, iv: "b", ciphertext: "c" },
        })
      );
      const errFrame = await errPromise;
      expect(errFrame.t).toBe("ERROR");
      expect(errFrame.code).toBe("UNAUTHENTICATED");
    } finally {
      anon.close();
      await server.stop();
    }
  });
});
