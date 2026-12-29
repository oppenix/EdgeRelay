import test from "node:test";
import assert from "node:assert/strict";
import {
  generateKeyPair,
  exportPublicKey,
  importPublicKey,
  encryptAesGcm,
  decryptAesGcm,
  DoubleRatchet,
  generateSafetyFingerprint,
} from "../dist/crypto/index.js";

test("Crypto Keys - Key generation and export/import roundtrip", async () => {
  const keyPair = await generateKeyPair();
  const exportedPub = await exportPublicKey(keyPair.publicKey);

  assert.ok(typeof exportedPub === "string");
  assert.ok(exportedPub.length > 50);

  const importedPub = await importPublicKey(exportedPub);
  assert.equal(importedPub.type, "public");
  assert.equal(importedPub.algorithm.name, "ECDH");
});

test("AES-256-GCM - Authenticated Encrypt and Decrypt", async () => {
  const keyBytes = crypto.getRandomValues(new Uint8Array(32));
  const secretMessage = "Hello from EdgeRelay! 🚀 Zero Serverless Costs!";

  const { ciphertext, iv } = await encryptAesGcm(secretMessage, keyBytes);
  assert.ok(typeof ciphertext === "string");
  assert.ok(typeof iv === "string");

  const decrypted = await decryptAesGcm(ciphertext, iv, keyBytes);
  assert.equal(decrypted, secretMessage);
});

test("Double Ratchet - Full Conversation Exchange between Alice and Bob", async () => {
  const sharedSecret = crypto.getRandomValues(new Uint8Array(32));
  const bobInitialKeys = await generateKeyPair();

  const alice = await DoubleRatchet.initAlice(sharedSecret, bobInitialKeys.publicKey);
  const bob = await DoubleRatchet.initBob(sharedSecret, bobInitialKeys);

  // 1. Alice sends message 1 to Bob
  const env1 = await alice.encrypt("Message 1: Hi Bob, can you hear me?");
  const msg1Bob = await bob.decrypt(env1);
  assert.equal(msg1Bob, "Message 1: Hi Bob, can you hear me?");

  // 2. Bob replies to Alice (triggers DH ratchet step!)
  const env2 = await bob.encrypt("Message 2: Hey Alice! Loud and clear via EdgeRelay.");
  const msg2Alice = await alice.decrypt(env2);
  assert.equal(msg2Alice, "Message 2: Hey Alice! Loud and clear via EdgeRelay.");

  // 3. Alice sends multiple messages in sequence
  const env3 = await alice.encrypt("Message 3: Check out this zero-cost serverless edge!");
  const env4 = await alice.encrypt("Message 4: And look at this instant Double Ratchet delivery!");

  // 4. Bob receives out of order: receives msg 4 BEFORE msg 3!
  const msg4Bob = await bob.decrypt(env4);
  assert.equal(msg4Bob, "Message 4: And look at this instant Double Ratchet delivery!");

  // 5. Bob now receives the delayed msg 3 (decrypts from skipped message keys)
  const msg3Bob = await bob.decrypt(env3);
  assert.equal(msg3Bob, "Message 3: Check out this zero-cost serverless edge!");

  // 6. Test state export and rehydration
  const aliceState = await alice.exportState();
  assert.ok(aliceState.rk);
  assert.ok(aliceState.dhsPrivate);

  const aliceRehydrated = await DoubleRatchet.importState(aliceState);
  const env5 = await aliceRehydrated.encrypt("Message 5: Persistent state survives reloads!");
  const msg5Bob = await bob.decrypt(env5);
  assert.equal(msg5Bob, "Message 5: Persistent state survives reloads!");
});

test("Double Ratchet - Pairwise Zero-Roundtrip Initialization (initPairwise)", async () => {
  const sharedSecret = crypto.getRandomValues(new Uint8Array(32));
  const alice = await DoubleRatchet.initPairwise(sharedSecret, "alice", "bob");
  const bob = await DoubleRatchet.initPairwise(sharedSecret, "bob", "alice");

  const envA = await alice.encrypt("Hello from Alice via initPairwise");
  const decB = await bob.decrypt(envA);
  assert.equal(decB, "Hello from Alice via initPairwise");

  const envB = await bob.encrypt("Reply from Bob via initPairwise");
  const decA = await alice.decrypt(envB);
  assert.equal(decA, "Reply from Bob via initPairwise");
});

test("Safety Fingerprints - Deterministic 60-digit Safety Numbers", async () => {
  const aliceKeys = await generateKeyPair();
  const bobKeys = await generateKeyPair();

  const fpAlice = await generateSafetyFingerprint("alice", aliceKeys.publicKey, "bob", bobKeys.publicKey);
  const fpBob = await generateSafetyFingerprint("bob", bobKeys.publicKey, "alice", aliceKeys.publicKey);

  assert.equal(fpAlice.numeric, fpBob.numeric);
  assert.equal(fpAlice.hex, fpBob.hex);
  assert.equal(fpAlice.blocks.length, 12);
  assert.equal(fpAlice.numeric.replace(/\s+/g, "").length, 60);
});
