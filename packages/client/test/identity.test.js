import test from "node:test";
import assert from "node:assert/strict";
import { EdgeRelayClient } from "../dist/client.js";
import { MemoryStorageAdapter } from "../dist/storage/memory.js";
import { generateKeyPair, exportPublicKey } from "../../core/dist/index.js";

test("ID-01: generates persistent identity key pair once and reuses across reconnects", async () => {
  const storage = new MemoryStorageAdapter();
  const c1 = new EdgeRelayClient({ endpoint: "ws://localhost:9999", clientId: "alice", storage });
  let pk1;
  try {
    await c1.connect();
    pk1 = await c1.getIdentityPublicKey();
  } finally {
    c1.disconnect();
  }

  const c2 = new EdgeRelayClient({ endpoint: "ws://localhost:9999", clientId: "alice", storage });
  let pk2;
  try {
    await c2.connect();
    pk2 = await c2.getIdentityPublicKey();
  } finally {
    c2.disconnect();
  }

  assert.ok(pk1 && typeof pk1 === "string");
  assert.equal(pk1, pk2);
});

test("ID-02: Alice and Bob see identical safety fingerprint BEFORE the first message", async () => {
  const aliceStorage = new MemoryStorageAdapter();
  const bobStorage = new MemoryStorageAdapter();

  const alice = new EdgeRelayClient({ endpoint: "ws://localhost:9999", clientId: "alice", storage: aliceStorage });
  const bob = new EdgeRelayClient({ endpoint: "ws://localhost:9999", clientId: "bob", storage: bobStorage });

  const alicePub = await alice.getIdentityPublicKey();
  const bobPub = await bob.getIdentityPublicKey();

  await alice.setPeerIdentityKey("bob", bobPub);
  await bob.setPeerIdentityKey("alice", alicePub);

  const fpAlice = await alice.getSafetyFingerprint("bob");
  const fpBob = await bob.getSafetyFingerprint("alice");

  assert.equal(fpAlice.numeric, fpBob.numeric);
  assert.equal(fpAlice.hex, fpBob.hex);
  assert.equal(fpAlice.blocks.length, 12);

  // Sending messages (rotating ephemeral ratchet keys) must NOT change the safety fingerprint
  await alice.sendMessage("bob", "hello");
  const fpAliceAfter = await alice.getSafetyFingerprint("bob");
  assert.equal(fpAliceAfter.hex, fpAlice.hex);
});

test("ID-03: emits safetyNumberChanged event when known peer identity key changes (TOFU)", async () => {
  const storage = new MemoryStorageAdapter();
  const alice = new EdgeRelayClient({ endpoint: "ws://localhost:9999", clientId: "alice", storage });
  await alice.getIdentityPublicKey();

  const bobOld = await generateKeyPair();
  const bobOldPub = await exportPublicKey(bobOld.publicKey);
  const bobNew = await generateKeyPair();
  const bobNewPub = await exportPublicKey(bobNew.publicKey);

  const events = [];
  alice.onSafetyNumberChanged((ev) => events.push(ev));

  // First time (TOFU): no warning
  await alice.setPeerIdentityKey("bob", bobOldPub);
  assert.equal(events.length, 0);

  // Same key again: no warning
  await alice.setPeerIdentityKey("bob", bobOldPub);
  assert.equal(events.length, 0);

  // Changed key: warning MUST fire!
  await alice.setPeerIdentityKey("bob", bobNewPub);
  assert.equal(events.length, 1);
  assert.equal(events[0].peerId, "bob");
  assert.equal(events[0].previousPublicKey, bobOldPub);
  assert.equal(events[0].newPublicKey, bobNewPub);
  assert.notEqual(events[0].previousFingerprint.hex, events[0].newFingerprint.hex);
});

test("ID-04: safely migrates existing session with saved ratchet state but no identity key", async () => {
  const storage = new MemoryStorageAdapter();
  await storage.init();

  // Simulate legacy session: message + ratchet state saved, NO identity key
  await storage.saveMessage({
    id: "legacy_m1",
    conversationId: "bob",
    text: "old message",
    isSelf: true,
    timestamp: 1000,
    status: "delivered",
  });

  const alice = new EdgeRelayClient({ endpoint: "ws://localhost:9999", clientId: "alice", storage });
  try {
    await alice.connect();

    // Identity key is automatically generated on demand without losing old messages
    const pk = await alice.getIdentityPublicKey();
    assert.ok(pk && pk.length > 0);
    const msgs = await storage.getMessages("bob");
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].text, "old message");

    // getSafetyFingerprint throws clearly when peer's identity key is unknown (does NOT fall back to rk/ephemeral)
    await assert.rejects(() => alice.getSafetyFingerprint("bob"), /identity key/i);
  } finally {
    alice.disconnect();
  }
});
