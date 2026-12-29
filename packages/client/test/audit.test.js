import test from "node:test";
import assert from "node:assert/strict";
import { ConnectionManager } from "../dist/connection.js";
import { MemoryStorageAdapter } from "../dist/storage/memory.js";
import { EdgeRelayClient } from "../dist/client.js";

test("CLI-01: ConnectionManager appends token query param on connect", () => {
  const originalWs = globalThis.WebSocket;
  let capturedUrl = "";

  globalThis.WebSocket = class FakeWs {
    constructor(url) {
      capturedUrl = url;
      this.readyState = 0;
    }
    close() {}
  };

  try {
    const cm = new ConnectionManager({
      endpoint: "wss://relay.example.com",
      clientId: "alice",
      deviceId: "dev1",
      token: "secret-tok-123",
    });
    cm.connect();
    const parsed = new URL(capturedUrl);
    assert.equal(parsed.searchParams.get("client_id"), "alice");
    assert.equal(parsed.searchParams.get("device_id"), "dev1");
    assert.equal(parsed.searchParams.get("token"), "secret-tok-123");
    cm.disconnect();
  } finally {
    globalThis.WebSocket = originalWs;
  }
});

test("CLI-02: ConnectionManager bounds outboundQueue to prevent memory leak offline", () => {
  const cm = new ConnectionManager({
    endpoint: "ws://localhost:9999",
    clientId: "alice",
    deviceId: "dev1",
  });

  for (let i = 0; i < 650; i++) {
    cm.send({ t: "PING" });
  }

  assert.ok(cm["outboundQueue"].length <= 500, `Expected <= 500 queued packets, got ${cm["outboundQueue"].length}`);
});

test("CLI-03: EdgeRelayClient generates unique non-colliding message IDs under burst sends", async () => {
  const storage = new MemoryStorageAdapter();
  const client = new EdgeRelayClient({
    endpoint: "ws://localhost:9999",
    clientId: "alice",
    storage,
  });

  const ids = new Set();
  for (let i = 0; i < 20; i++) {
    const msg = await client.sendMessage("bob", `burst-${i}`);
    ids.add(msg.id);
  }
  assert.equal(ids.size, 20);
});

test("CLI-04: MemoryStorageAdapter pagination & clear work cleanly", async () => {
  const storage = new MemoryStorageAdapter();
  await storage.init();

  for (let i = 0; i < 5; i++) {
    await storage.saveMessage({
      id: `m${i}`,
      conversationId: "bob",
      text: `msg ${i}`,
      isSelf: i % 2 === 0,
      timestamp: 1000 + i,
      status: "stored",
    });
  }

  const page1 = await storage.getMessages("bob", 2, 0);
  const page2 = await storage.getMessages("bob", 2, 2);
  assert.equal(page1.length, 2);
  assert.equal(page2.length, 2);
  assert.equal(page1[0].id, "m0");
  assert.equal(page2[0].id, "m2");

  await storage.clear();
  const afterClear = await storage.getMessages("bob");
  assert.equal(afterClear.length, 0);
});
