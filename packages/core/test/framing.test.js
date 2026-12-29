import test from "node:test";
import assert from "node:assert/strict";
import { parsePacket, serializePacket, ProtocolError } from "../dist/protocol/index.js";

test("ERWP Framing - HELLO Packet serialize and parse", () => {
  const hello = {
    t: "HELLO",
    v: "1.0",
    client_id: "usr_alice_1",
    device_id: "dev_mac_01",
  };
  const raw = serializePacket(hello);
  const parsed = parsePacket(raw);

  assert.equal(parsed.t, "HELLO");
  if (parsed.t === "HELLO") {
    assert.equal(parsed.client_id, "usr_alice_1");
    assert.equal(parsed.device_id, "dev_mac_01");
  }
});

test("ERWP Framing - SEND and DELIVER Packets", () => {
  const send = {
    t: "SEND",
    mid: "msg_12345",
    to: "usr_bob_2",
    payload: {
      dh_pub: "base64pubkey",
      n: 0,
      pn: 0,
      iv: "base64iv",
      ciphertext: "base64cipher",
    },
    ephemeral: false,
  };

  const raw = serializePacket(send);
  const parsed = parsePacket(raw);

  assert.equal(parsed.t, "SEND");
  if (parsed.t === "SEND") {
    assert.equal(parsed.mid, "msg_12345");
    assert.equal(parsed.to, "usr_bob_2");
    assert.equal(parsed.payload.n, 0);
  }
});

test("ERWP Framing - ACK Packets (stored, delivered, read)", () => {
  const ack = {
    t: "ACK",
    mid: "msg_999",
    status: "delivered",
  };

  const raw = serializePacket(ack);
  const parsed = parsePacket(raw);

  assert.equal(parsed.t, "ACK");
  if (parsed.t === "ACK") {
    assert.equal(parsed.status, "delivered");
  }
});

test("ERWP Framing - Error handling for malformed frames", () => {
  assert.throws(() => parsePacket("not a json"), (err) => err instanceof ProtocolError && err.code === "INVALID_JSON");
  assert.throws(() => parsePacket("{}"), (err) => err instanceof ProtocolError && err.code === "MISSING_TYPE");
  assert.throws(() => parsePacket('{"t":"UNKNOWN_TYPE"}'), (err) => err instanceof ProtocolError && err.code === "UNKNOWN_TYPE");
});
