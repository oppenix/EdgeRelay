import test from "node:test";
import assert from "node:assert/strict";
import {
  bufferToBase64,
  base64ToBuffer,
  generateKeyPair,
  exportPublicKey,
  importPublicKey,
  exportPrivateKey,
  importPrivateKey,
  deriveSharedSecret,
  hkdf,
  encryptAesGcm,
  decryptAesGcm,
  DoubleRatchet,
  generateSafetyFingerprint,
  parsePacket,
  serializePacket,
  ProtocolError,
} from "../src/index.ts";

// ── Keys & Base64 ──────────────────────────────────────────────────────────

test("CORE-01: bufferToBase64 / base64ToBuffer handles empty, binary, and large buffers", () => {
  const empty = new Uint8Array(0);
  assert.equal(bufferToBase64(empty), "");
  assert.deepEqual(base64ToBuffer(""), empty);

  const allBytes = new Uint8Array(256);
  for (let i = 0; i < 256; i++) allBytes[i] = i;
  const b64 = bufferToBase64(allBytes);
  assert.deepEqual(base64ToBuffer(b64), allBytes);
});

test("CORE-02: importPublicKey/importPrivateKey reject invalid inputs", async () => {
  await assert.rejects(() => importPublicKey("not-valid-base64!!!"));
  await assert.rejects(() => importPrivateKey("AAAA"));
});

test("CORE-03: deriveSharedSecret is symmetric across ECDH P-256 peers", async () => {
  const a = await generateKeyPair();
  const b = await generateKeyPair();
  const s1 = await deriveSharedSecret(a.privateKey, b.publicKey);
  const s2 = await deriveSharedSecret(b.privateKey, a.publicKey);
  assert.deepEqual(s1, s2);
  assert.equal(s1.byteLength, 32);
});

// ── HKDF ───────────────────────────────────────────────────────────────────

test("CORE-04: hkdf handles empty salt and variable output lengths", async () => {
  const ikm = new TextEncoder().encode("test-ikm");
  const out16 = await hkdf(new Uint8Array(0), ikm, "info", 16);
  const out64 = await hkdf(new Uint8Array(0), ikm, "info", 64);
  const out96 = await hkdf(new Uint8Array(0), ikm, "info", 96);
  assert.equal(out16.byteLength, 16);
  assert.equal(out64.byteLength, 64);
  assert.equal(out96.byteLength, 96);
  assert.deepEqual(out16, out64.slice(0, 16));
  assert.deepEqual(out64, out96.slice(0, 64));
});

// ── AES-256-GCM ────────────────────────────────────────────────────────────

test("CORE-05: AES-256-GCM handles empty string, unicode/emoji, and rejects tampering", async () => {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const wrongKey = crypto.getRandomValues(new Uint8Array(32));

  for (const text of ["", "Hello 🌍🔐", "日本語テスト\n\t\"quotes\" <script>alert(1)</script>"]) {
    const { ciphertext, iv } = await encryptAesGcm(text, key);
    const decrypted = await decryptAesGcm(ciphertext, iv, key);
    assert.equal(decrypted, text);
    await assert.rejects(() => decryptAesGcm(ciphertext, iv, wrongKey));
  }

  const { ciphertext, iv } = await encryptAesGcm("secret", key);
  const raw = base64ToBuffer(ciphertext);
  raw[0] ^= 0xff;
  await assert.rejects(() => decryptAesGcm(bufferToBase64(raw), iv, key));
});

// ── Double Ratchet ─────────────────────────────────────────────────────────

test("CORE-06: DoubleRatchet handles out-of-order delivery and rejects replay", async () => {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const bobKp = await generateKeyPair();
  const alice = await DoubleRatchet.initAlice(secret, bobKp.publicKey);
  const bob = await DoubleRatchet.initBob(secret, bobKp);

  const m0 = await alice.encrypt("first");
  const m1 = await alice.encrypt("second");
  const m2 = await alice.encrypt("third");

  // Out of order: m2, then m0, then m1
  assert.equal(await bob.decrypt(m2), "third");
  assert.equal(await bob.decrypt(m0), "first");
  assert.equal(await bob.decrypt(m1), "second");

  // Replay of m0 must fail
  await assert.rejects(() => bob.decrypt(m0));
});

test("CORE-07: DoubleRatchet exportState/importState preserves session mid-conversation", async () => {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const alice = await DoubleRatchet.initPairwise(secret, "alice", "bob");
  const bob = await DoubleRatchet.initPairwise(secret, "bob", "alice");

  const m1 = await alice.encrypt("before save");
  assert.equal(await bob.decrypt(m1), "before save");

  const aliceState = await alice.exportState();
  const bobState = await bob.exportState();

  const alice2 = await DoubleRatchet.importState(aliceState);
  const bob2 = await DoubleRatchet.importState(bobState);

  const m2 = await bob2.encrypt("after restore");
  assert.equal(await alice2.decrypt(m2), "after restore");
});

test("CORE-08: DoubleRatchet enforces MAX_SKIP threshold", async () => {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const bobKp = await generateKeyPair();
  const alice = await DoubleRatchet.initAlice(secret, bobKp.publicKey);
  const bob = await DoubleRatchet.initBob(secret, bobKp);

  const forged = await alice.encrypt("jump");
  forged.n = 500;
  await assert.rejects(() => bob.decrypt(forged), /MAX_SKIP/);
});

test("CORE-09: DoubleRatchet rejects duplicate/old message number cleanly", async () => {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const bobKp = await generateKeyPair();
  const alice = await DoubleRatchet.initAlice(secret, bobKp.publicKey);
  const bob = await DoubleRatchet.initBob(secret, bobKp);

  const m0 = await alice.encrypt("msg0");
  const m1 = await alice.encrypt("msg1");
  assert.equal(await bob.decrypt(m0), "msg0");
  assert.equal(await bob.decrypt(m1), "msg1");

  // Replaying m0 when nr=2 and skippedKeys does not contain m0
  await assert.rejects(() => bob.decrypt(m0));
});

// ── Safety Fingerprint ─────────────────────────────────────────────────────

test("CORE-10: generateSafetyFingerprint is order-independent and key-sensitive", async () => {
  const kpA = await generateKeyPair();
  const kpB = await generateKeyPair();
  const kpC = await generateKeyPair();

  const fp1 = await generateSafetyFingerprint("alice", kpA.publicKey, "bob", kpB.publicKey);
  const fp2 = await generateSafetyFingerprint("bob", kpB.publicKey, "alice", kpA.publicKey);
  const fp3 = await generateSafetyFingerprint("alice", kpA.publicKey, "bob", kpC.publicKey);

  assert.equal(fp1.numeric, fp2.numeric);
  assert.equal(fp1.hex, fp2.hex);
  assert.equal(fp1.blocks.length, 12);
  assert.notEqual(fp1.hex, fp3.hex);
});

// ── ERWP Framing Validation ────────────────────────────────────────────────

test("CORE-11: parsePacket rejects malformed JSON, primitives, arrays, and missing type", () => {
  for (const bad of ["", "{bad", "null", "[]", "\"str\"", "123", "{}"]) {
    assert.throws(() => parsePacket(bad), ProtocolError);
  }
});

test("CORE-12: parsePacket rejects whitespace-only required identifiers", () => {
  assert.throws(
    () => parsePacket(JSON.stringify({ t: "HELLO", client_id: "   ", device_id: "d1" })),
    ProtocolError
  );
  assert.throws(
    () => parsePacket(JSON.stringify({ t: "SEND", mid: "   ", to: "bob", payload: { iv: "a", ciphertext: "b" } })),
    ProtocolError
  );
  assert.throws(
    () => parsePacket(JSON.stringify({ t: "GROUP_CREATE", group_id: "   ", name: "Team" })),
    ProtocolError
  );
  assert.throws(
    () => parsePacket(JSON.stringify({ t: "GROUP_SEND", mid: "m1", group_id: "   ", payload: "hi" })),
    ProtocolError
  );
});

test("CORE-13: parsePacket rejects array payload in SEND", () => {
  assert.throws(
    () => parsePacket(JSON.stringify({ t: "SEND", mid: "m1", to: "bob", payload: [1, 2, 3] })),
    ProtocolError
  );
});

test("CORE-14: parsePacket rejects invalid signal_type in SIGNAL_RTC", () => {
  assert.throws(
    () => parsePacket(JSON.stringify({ t: "SIGNAL_RTC", to: "bob", signal_type: "evil_type", data: {} })),
    ProtocolError
  );
});

test("CORE-16: parsePacket accepts both canonical session_token and legacy token on HELLO", () => {
  const canonical = parsePacket(
    JSON.stringify({ t: "HELLO", v: "1.0", client_id: "alice", device_id: "d1", session_token: "tok-new" })
  );
  assert.equal(canonical.session_token, "tok-new");

  const legacy = parsePacket(
    JSON.stringify({ t: "HELLO", v: "1.0", client_id: "alice", device_id: "d1", token: "tok-old" })
  );
  assert.equal(legacy.session_token, "tok-old");
});

test("CORE-17: parsePacket roundtrips all ERWP/1.0 core packet types", () => {
  const corePackets = [
    { t: "HELLO", v: "1.0", client_id: "alice", device_id: "d1", session_token: "s1" },
    { t: "READY", heartbeat_interval: 30, server_time: 1000 },
    { t: "SEND", mid: "m1", to: "bob", payload: { dh_pub: "a", n: 0, pn: 0, iv: "b", ciphertext: "c" }, ephemeral: false },
    { t: "DELIVER", mid: "m1", from: "alice", payload: { dh_pub: "a", n: 0, pn: 0, iv: "b", ciphertext: "c" }, timestamp: 1001 },
    { t: "ACK", mid: "m1", to: "alice", from: "bob", status: "delivered" },
    { t: "TYPING", to: "bob", from: "alice", is_typing: true },
    { t: "PRESENCE", user_id: "bob", status: "online", last_seen: 1002, action: undefined, user_ids: undefined, online: undefined },
    { t: "SIGNAL_RTC", to: "bob", from: "alice", sid: "s1", signal_type: "offer", data: { sdp: "v=0" } },
    { t: "PING" },
    { t: "PONG" },
    { t: "ERROR", code: "RATE_LIMITED", message: "slow down" },
  ];

  for (const p of corePackets) {
    const parsed = parsePacket(serializePacket(p));
    assert.equal(parsed.t, p.t);
    assert.deepEqual(JSON.parse(JSON.stringify(parsed)), JSON.parse(JSON.stringify(p)));
  }
});

test("CORE-15: parsePacket roundtrips all ERWP-GROUP/0.1 packet types", () => {
  const packets = [
    { t: "GROUP_CREATE", group_id: "g1", name: "Alpha", members: ["alice", "bob"] },
    { t: "GROUP_JOIN", group_id: "g1", member_ids: ["carol"] },
    { t: "GROUP_LEAVE", group_id: "g1", member_ids: ["carol"] },
    { t: "GROUP_SEND", mid: "m1", group_id: "g1", payload: { text: "hello 🌍" }, ephemeral: false, created_at: 1000 },
    { t: "GROUP_QUERY", group_id: "g1" },
    { t: "GROUP_ACK", mid: "m1", group_id: "g1", online_count: 2, offline_count: 1, skipped_self: true, timestamp: 1001 },
    { t: "GROUP_DELIVER", mid: "m1", group_id: "g1", from: "alice", payload: { text: "hi" }, created_at: 1000, offline_queued: true },
    { t: "GROUP_EVENT", group_id: "g1", event: "joined", actor_id: "alice", affected_ids: ["carol"], timestamp: 1002 },
    { t: "GROUP_INFO", group_id: "g1", name: "Alpha", owner_id: "alice", members: ["alice", "bob"], member_count: 2, created_at: 999 },
  ];

  for (const p of packets) {
    const parsed = parsePacket(serializePacket(p));
    assert.deepEqual(parsed, p);
  }
});
