import { describe, it, expect } from "vitest";
import { WebSocket as NodeWebSocket } from "ws";
import { StandaloneRelayServer } from "../src/standalone.js";
import { TokenBucketRateLimiter, constantTimeEqual } from "../src/rate-limiter.js";
import worker from "../src/worker.js";
import type { Env } from "../src/types.js";

function waitForOpenOrError(ws: NodeWebSocket): Promise<"open" | { statusCode?: number }> {
  return new Promise((resolve) => {
    ws.once("open", () => resolve("open"));
    ws.once("unexpected-response", (_req, res) => {
      resolve({ statusCode: res.statusCode });
    });
    ws.once("error", () => {
      resolve({ statusCode: undefined });
    });
  });
}

function waitForMessage(ws: NodeWebSocket, timeoutMs = 1500): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for WS message")), timeoutMs);
    ws.once("message", (raw) => {
      clearTimeout(timer);
      resolve(JSON.parse(raw.toString()));
    });
  });
}

describe("Shared rate-limiter & constantTimeEqual", () => {
  it("compares strings in constant time", () => {
    expect(constantTimeEqual("secret123", "secret123")).toBe(true);
    expect(constantTimeEqual("secret123", "secret124")).toBe(false);
    expect(constantTimeEqual("short", "longer")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(true);
  });

  it("enforces rate limit and recovers after refill window", () => {
    const limiter = new TokenBucketRateLimiter(2, 10); // 2 burst, 10/sec
    const t0 = 10_000;
    expect(limiter.consume("alice", 1, t0).allowed).toBe(true);
    expect(limiter.consume("alice", 1, t0).allowed).toBe(true);
    const blocked = limiter.consume("alice", 1, t0);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);

    // After 200ms at 10/sec -> 2 tokens refilled
    expect(limiter.consume("alice", 1, t0 + 200).allowed).toBe(true);
  });
});

describe("StandaloneRelayServer AUTH_SECRET & rate limiting", () => {
  it("accepts valid Bearer token, rejects missing/wrong/query-string tokens", async () => {
    const port = 19951;
    const server = new StandaloneRelayServer(port, { authSecret: "top-secret-xyz" });
    await server.start();

    try {
      // Missing token -> 401
      const missing = new NodeWebSocket(`ws://127.0.0.1:${port}`);
      const rMissing = await waitForOpenOrError(missing);
      expect(rMissing).not.toBe("open");
      expect((rMissing as any).statusCode).toBe(401);

      // Wrong token -> 401
      const wrong = new NodeWebSocket(`ws://127.0.0.1:${port}`, {
        headers: { Authorization: "Bearer wrong-token" },
      });
      const rWrong = await waitForOpenOrError(wrong);
      expect((rWrong as any).statusCode).toBe(401);

      // Query string token MUST be rejected (never accept secret in URL) -> 401
      const qs = new NodeWebSocket(`ws://127.0.0.1:${port}?token=top-secret-xyz`);
      const rQs = await waitForOpenOrError(qs);
      expect((rQs as any).statusCode).toBe(401);

      // Valid Bearer header -> allowed!
      const valid = new NodeWebSocket(`ws://127.0.0.1:${port}`, {
        headers: { Authorization: "Bearer top-secret-xyz" },
      });
      const rValid = await waitForOpenOrError(valid);
      expect(rValid).toBe("open");
      valid.close();
    } finally {
      await server.stop();
    }
  });

  it("rate limits excessive messages and recovers after refill window", async () => {
    const port = 19952;
    const server = new StandaloneRelayServer(port, {
      rateLimitCapacity: 2,
      rateLimitRefillPerSec: 10,
    });
    await server.start();

    const ws = new NodeWebSocket(`ws://127.0.0.1:${port}`);
    const received: any[] = [];
    ws.on("message", (raw) => received.push(JSON.parse(raw.toString())));
    const waitCount = async (n: number, timeoutMs = 1500) => {
      const start = Date.now();
      while (received.length < n) {
        if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${n} messages (got ${received.length})`);
        await new Promise((r) => setTimeout(r, 10));
      }
    };

    try {
      await waitForOpenOrError(ws);
      ws.send(JSON.stringify({ t: "HELLO", v: "1.0", client_id: "rl_user", device_id: "d1" }));
      await waitCount(1);
      expect(received[0].t).toBe("READY");

      // Burst capacity is 2 -> 3rd PING must hit RATE_LIMITED
      ws.send(JSON.stringify({ t: "PING" }));
      ws.send(JSON.stringify({ t: "PING" }));
      ws.send(JSON.stringify({ t: "PING" }));
      await waitCount(4);

      const errFrame = received.find((f) => f.t === "ERROR");
      expect(errFrame).toBeDefined();
      expect(errFrame.code).toBe("RATE_LIMITED");

      // Wait 250ms for refill (10/sec -> >2 tokens) and confirm recovery
      await new Promise((r) => setTimeout(r, 250));
      const before = received.length;
      ws.send(JSON.stringify({ t: "PING" }));
      await waitCount(before + 1);
      expect(received[received.length - 1].t).toBe("PONG");
    } finally {
      ws.close();
      await server.stop();
    }
  });
});

describe("Cloudflare Worker AUTH_SECRET enforcement", () => {
  const mockEnv: Env = {
    AUTH_SECRET: "worker-secret-42",
    MAILBOX_DO: {
      idFromName: () => ({} as any),
      get: () => ({
        fetch: async () => new Response("do-ok", { status: 200 }),
      }),
    } as any,
  };

  it("rejects missing and wrong tokens with 401 and accepts valid Bearer header", async () => {
    const makeReq = (headers: Record<string, string> = {}) =>
      new Request("https://relay.example.com/?client_id=alice", {
        headers: {
          Upgrade: "websocket",
          "CF-Connecting-IP": `198.51.100.${Math.floor(Math.random() * 200)}`,
          ...headers,
        },
      });

    const resMissing = await worker.fetch(makeReq(), mockEnv);
    expect(resMissing.status).toBe(401);

    const resWrong = await worker.fetch(makeReq({ Authorization: "Bearer nope" }), mockEnv);
    expect(resWrong.status).toBe(401);

    const resValid = await worker.fetch(makeReq({ Authorization: "Bearer worker-secret-42" }), mockEnv);
    expect(resValid.status).toBe(200);
  });
});
