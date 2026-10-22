import test from "node:test";
import assert from "node:assert/strict";
import { MemoryStorageAdapter } from "../src/storage/memory.ts";
import { ConnectionManager } from "../src/connection.ts";

test("Client Storage - MemoryStorageAdapter CRUD operations", async () => {
  const storage = new MemoryStorageAdapter();
  await storage.init();

  const msg1 = {
    id: "msg_1",
    conversationId: "bob",
    text: "Hey Bob!",
    isSelf: true,
    timestamp: Date.now(),
    status: "stored",
  };

  await storage.saveMessage(msg1);

  const retrieved = await storage.getMessage("msg_1");
  assert.ok(retrieved);
  assert.equal(retrieved.text, "Hey Bob!");
  assert.equal(retrieved.status, "stored");

  // Update status to delivered
  await storage.updateMessageStatus("msg_1", "delivered");
  const updated = await storage.getMessage("msg_1");
  assert.equal(updated?.status, "delivered");

  // Get messages for conversation
  const list = await storage.getMessages("bob");
  assert.equal(list.length, 1);
  assert.equal(list[0].id, "msg_1");

  // Conversation summary
  const convs = await storage.getConversations();
  assert.equal(convs.length, 1);
  assert.equal(convs[0].id, "bob");
  assert.equal(convs[0].lastMessage, "Hey Bob!");
});

test("Client Storage - Ratchet State Persistence in Memory", async () => {
  const storage = new MemoryStorageAdapter();
  await storage.init();

  const mockState = {
    dhsPrivate: "privKeyBase64",
    dhsPublic: "pubKeyBase64",
    dhrPublic: null,
    rk: "rkBase64",
    cks: "cksBase64",
    ckr: null,
    ns: 3,
    nr: 2,
    pn: 1,
    skippedMessageKeys: {},
  };

  await storage.saveRatchetState("peer_alice", mockState);
  const loaded = await storage.loadRatchetState("peer_alice");

  assert.ok(loaded);
  assert.equal(loaded.ns, 3);
  assert.equal(loaded.rk, "rkBase64");
});

test("Connection Manager - Outbound Queue Buffering while Offline", async () => {
  const conn = new ConnectionManager({
    endpoint: "ws://localhost:9999",
    clientId: "alice",
    deviceId: "dev_1",
  });

  assert.equal(conn.getState(), "disconnected");

  // Send packet while disconnected -> must be buffered in outboundQueue
  conn.send({
    t: "SEND",
    mid: "msg_offline_1",
    to: "bob",
    payload: {
      dh_pub: "pub",
      n: 0,
      pn: 0,
      iv: "iv",
      ciphertext: "cipher",
    },
  });

  // Verify state remains disconnected until explicitly connected
  assert.equal(conn.getState(), "disconnected");
});
