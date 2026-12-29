import test from "node:test";
import assert from "node:assert/strict";
import { WebSocket as WsNode } from "ws";
import { MemoryStorageAdapter } from "../dist/storage/memory.js";
import { ConnectionManager } from "../dist/connection.js";
import { EdgeRelayClient } from "../dist/client.js";
import { StandaloneRelayServer } from "../../server/dist/standalone.js";

// Ensure globalThis.WebSocket is available for Node.js tests
if (typeof globalThis.WebSocket === "undefined") {
  globalThis.WebSocket = WsNode;
}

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

  assert.equal(conn.getState(), "disconnected");
});

test("End-to-End Broker & Client SDK - Live RAM Routing, Offline Mailbox Purge & WebRTC P2P Escalation", async () => {
  const port = 18940 + Math.floor(Math.random() * 500);
  const relay = new StandaloneRelayServer(port);
  await relay.start();

  const endpoint = `ws://127.0.0.1:${port}`;
  const alice = new EdgeRelayClient({
    endpoint,
    clientId: "alice",
    storage: new MemoryStorageAdapter(),
  });
  const bob = new EdgeRelayClient({
    endpoint,
    clientId: "bob",
    storage: new MemoryStorageAdapter(),
  });

  try {
    // 1. Connect both Alice and Bob
    await Promise.all([alice.connect(), bob.connect()]);

    // Wait for both to reach connected state
    await new Promise((resolve) => {
      const check = () => {
        if (alice.getConnectionState() === "connected" && bob.getConnectionState() === "connected") {
          resolve(null);
        } else {
          setTimeout(check, 20);
        }
      };
      check();
    });

    // 2. Test Fast-Path RAM E2EE Delivery (Alice -> Bob) + Double Tick ACK
    const bobReceivedPromise = new Promise((resolve) => {
      const unsub = bob.onMessage((msg) => {
        if (!msg.isSelf) {
          unsub();
          resolve(msg);
        }
      });
    });

    const aliceDeliveredAckPromise = new Promise((resolve) => {
      const unsub = alice.onAck((ack) => {
        if (ack.status === "delivered") {
          unsub();
          resolve(ack);
        }
      });
    });

    const sentMsg = await alice.sendMessage("bob", "Hello Bob over real ERWP/1.0 WebSocket!");
    const bobMsg = await bobReceivedPromise;
    assert.equal(bobMsg.text, "Hello Bob over real ERWP/1.0 WebSocket!");

    const ackEvent = await aliceDeliveredAckPromise;
    assert.equal(ackEvent.mid, sentMsg.id);
    assert.equal(ackEvent.status, "delivered");

    // 3. Test Offline Ephemeral Mailbox Queueing & Instant Purge on Reconnect
    bob.disconnect();
    await new Promise((r) => setTimeout(r, 40));

    const offlineSent = await alice.sendMessage("bob", "Message sent while Bob is offline");
    await new Promise((r) => setTimeout(r, 50));

    // Verify broker queued the envelope in ephemeral mailbox
    assert.equal(relay.getStats().queuedMailboxMessages, 1);

    const bobOfflineDrainPromise = new Promise((resolve) => {
      const unsub = bob.onMessage((msg) => {
        if (!msg.isSelf && msg.id === offlineSent.id) {
          unsub();
          resolve(msg);
        }
      });
    });

    // Reconnect Bob -> mailbox drains -> Bob sends ACK -> server immediately purges
    await bob.connect();
    const drainedMsg = await bobOfflineDrainPromise;
    assert.equal(drainedMsg.text, "Message sent while Bob is offline");

    await new Promise((r) => setTimeout(r, 50));
    assert.equal(relay.getStats().queuedMailboxMessages, 0);

    // 4. Test Opportunistic WebRTC P2P Escalation & File Transfer
    const aliceP2P = alice.getOrCreateP2PChannel("bob");
    const bobP2P = bob.getOrCreateP2PChannel("alice");

    const fileReceivedPromise = new Promise((resolve) => {
      bobP2P.onFileReceived((file) => resolve(file));
    });

    const samplePayload = new TextEncoder().encode("Direct P2P zero-server-egress binary payload!");
    await aliceP2P.sendFile({
      name: "architecture.txt",
      mimeType: "text/plain",
      data: samplePayload,
    });

    const receivedFile = await fileReceivedPromise;
    assert.equal(receivedFile.name, "architecture.txt");
    assert.equal(new TextDecoder().decode(receivedFile.data), "Direct P2P zero-server-egress binary payload!");
  } finally {
    alice.disconnect();
    bob.disconnect();
    await relay.stop();
  }
});

test("End-to-End Group Broadcast - Single GROUP_SEND fans out to multiple online recipients", async () => {
  const port = 19600 + Math.floor(Math.random() * 300);
  const relay = new StandaloneRelayServer(port);
  await relay.start();

  const endpoint = `ws://127.0.0.1:${port}`;
  const alice = new EdgeRelayClient({
    endpoint,
    clientId: "alice_grp",
    storage: new MemoryStorageAdapter(),
  });
  const bob = new EdgeRelayClient({
    endpoint,
    clientId: "bob_grp",
    storage: new MemoryStorageAdapter(),
  });
  const carol = new EdgeRelayClient({
    endpoint,
    clientId: "carol_grp",
    storage: new MemoryStorageAdapter(),
  });

  try {
    await Promise.all([alice.connect(), bob.connect(), carol.connect()]);

    // Wait until all 3 are connected
    await new Promise((resolve) => {
      const check = () => {
        if (
          alice.getConnectionState() === "connected" &&
          bob.getConnectionState() === "connected" &&
          carol.getConnectionState() === "connected"
        ) {
          resolve(null);
        } else {
          setTimeout(check, 20);
        }
      };
      check();
    });

    // Alice creates group "grp_alpha" with Bob and Carol
    alice.createGroup("grp_alpha", "Alpha Squad", ["bob_grp", "carol_grp"]);

    // Bob and Carol wait for group message
    const bobMsgPromise = new Promise((resolve) => {
      bob.onGroupMessage((msg) => resolve(msg));
    });
    const carolMsgPromise = new Promise((resolve) => {
      carol.onGroupMessage((msg) => resolve(msg));
    });
    const aliceAckPromise = new Promise((resolve) => {
      alice.onGroupAck((ack) => resolve(ack));
    });

    // Give broker 50ms to register group
    await new Promise((r) => setTimeout(r, 50));

    // Alice sends ONE single GROUP_SEND packet
    const mid = await alice.sendGroupMessage("grp_alpha", { text: "Welcome everyone!" });

    const [bobMsg, carolMsg, aliceAck] = await Promise.all([
      bobMsgPromise,
      carolMsgPromise,
      aliceAckPromise,
    ]);

    // Both Bob and Carol received the exact broadcast
    assert.equal(bobMsg.mid, mid);
    assert.equal(bobMsg.groupId, "grp_alpha");
    assert.equal(bobMsg.from, "alice_grp");
    assert.equal(bobMsg.payload.text, "Welcome everyone!");

    assert.equal(carolMsg.mid, mid);
    assert.equal(carolMsg.groupId, "grp_alpha");
    assert.equal(carolMsg.from, "alice_grp");
    assert.equal(carolMsg.payload.text, "Welcome everyone!");

    // Alice received GROUP_ACK showing both members were reached in real-time RAM
    assert.equal(aliceAck.mid, mid);
    assert.equal(aliceAck.groupId, "grp_alpha");
    assert.equal(aliceAck.onlineCount, 2);
    assert.equal(aliceAck.offlineCount, 0);
  } finally {
    alice.disconnect();
    bob.disconnect();
    carol.disconnect();
    await relay.stop();
  }
});

