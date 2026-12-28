// packages/core/src/crypto/keys.ts
var subtle = typeof globalThis !== "undefined" && globalThis.crypto?.subtle ? globalThis.crypto.subtle : null;
function getSubtle() {
  if (!subtle) {
    throw new Error("WebCrypto SubtleCrypto is not available in this environment.");
  }
  return subtle;
}
function bufferToBase64(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return typeof btoa !== "undefined" ? btoa(binary) : Buffer.from(bytes).toString("base64");
}
function base64ToBuffer(base64) {
  if (typeof atob !== "undefined") {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  return new Uint8Array(Buffer.from(base64, "base64"));
}
async function generateKeyPair() {
  const s = getSubtle();
  return await s.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveKey", "deriveBits"]
  );
}
async function exportPublicKey(key) {
  const s = getSubtle();
  const spki = await s.exportKey("spki", key);
  return bufferToBase64(spki);
}
async function importPublicKey(base64Spki) {
  const s = getSubtle();
  const buffer = base64ToBuffer(base64Spki);
  return await s.importKey(
    "spki",
    buffer,
    { name: "ECDH", namedCurve: "P-256" },
    true,
    []
  );
}
async function exportPrivateKey(key) {
  const s = getSubtle();
  const pkcs8 = await s.exportKey("pkcs8", key);
  return bufferToBase64(pkcs8);
}
async function importPrivateKey(base64Pkcs8) {
  const s = getSubtle();
  const buffer = base64ToBuffer(base64Pkcs8);
  return await s.importKey(
    "pkcs8",
    buffer,
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveKey", "deriveBits"]
  );
}
async function deriveSharedSecret(localPrivateKey, remotePublicKey) {
  const s = getSubtle();
  const bits = await s.deriveBits(
    { name: "ECDH", public: remotePublicKey },
    localPrivateKey,
    256
  );
  return new Uint8Array(bits);
}

// packages/core/src/crypto/kdf.ts
var subtle2 = typeof globalThis !== "undefined" && globalThis.crypto?.subtle ? globalThis.crypto.subtle : null;
function getSubtle2() {
  if (!subtle2) {
    throw new Error("WebCrypto SubtleCrypto is not available in this environment.");
  }
  return subtle2;
}
async function hkdf(salt, ikm, info, lengthBytes = 64) {
  const s = getSubtle2();
  const actualSalt = salt.length > 0 ? salt : new Uint8Array(32);
  const saltKey = await s.importKey(
    "raw",
    actualSalt,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const prk = await s.sign("HMAC", saltKey, ikm);
  const prkKey = await s.importKey(
    "raw",
    prk,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const infoBytes = typeof info === "string" ? new TextEncoder().encode(info) : info;
  const hashLen = 32;
  const n = Math.ceil(lengthBytes / hashLen);
  const okm = new Uint8Array(n * hashLen);
  let prevBlock = new Uint8Array(0);
  for (let i = 1; i <= n; i++) {
    const input = new Uint8Array(prevBlock.length + infoBytes.length + 1);
    input.set(prevBlock, 0);
    input.set(infoBytes, prevBlock.length);
    input[input.length - 1] = i;
    const block = await s.sign("HMAC", prkKey, input);
    prevBlock = new Uint8Array(block);
    okm.set(prevBlock, (i - 1) * hashLen);
  }
  return okm.slice(0, lengthBytes);
}

// packages/core/src/crypto/cipher.ts
var subtle3 = typeof globalThis !== "undefined" && globalThis.crypto?.subtle ? globalThis.crypto.subtle : null;
function getSubtle3() {
  if (!subtle3) {
    throw new Error("WebCrypto SubtleCrypto is not available in this environment.");
  }
  return subtle3;
}
async function importAesKey(rawBytes) {
  const s = getSubtle3();
  return await s.importKey(
    "raw",
    rawBytes,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"]
  );
}
async function encryptAesGcm(plaintext, keyBytes, customIv) {
  const s = getSubtle3();
  const key = await importAesKey(keyBytes);
  const iv = customIv || crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const encryptedBuffer = await s.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoded
  );
  return {
    ciphertext: bufferToBase64(encryptedBuffer),
    iv: bufferToBase64(iv)
  };
}
async function decryptAesGcm(ciphertextBase64, ivBase64, keyBytes) {
  const s = getSubtle3();
  const key = await importAesKey(keyBytes);
  const iv = base64ToBuffer(ivBase64);
  const ciphertext = base64ToBuffer(ciphertextBase64);
  const decryptedBuffer = await s.decrypt(
    { name: "AES-GCM", iv },
    key,
    ciphertext
  );
  return new TextDecoder().decode(decryptedBuffer);
}

// packages/core/src/crypto/ratchet.ts
var MAX_SKIP = 100;
var MAX_SKIPPED_KEYS = 1e3;
var DoubleRatchet = class _DoubleRatchet {
  // DH Ratchet keys
  dhs;
  dhr = null;
  // Root Key & Chain Keys
  rk;
  cks = null;
  ckr = null;
  // Message counters
  ns = 0;
  nr = 0;
  pn = 0;
  // Skipped message keys: key = `${remoteDhPub}:${n}`, value = messageKey (32 bytes)
  skippedKeys = /* @__PURE__ */ new Map();
  constructor(dhs, rk) {
    this.dhs = dhs;
    this.rk = rk;
  }
  /**
   * Initializes the ratchet session for the INITIATOR (Alice).
   * Alice has generated a shared secret and knows Bob's remote DH public key.
   */
  static async initAlice(sharedSecret, bobDhPublicKey) {
    const aliceKeyPair = await generateKeyPair();
    const alice = new _DoubleRatchet(aliceKeyPair, sharedSecret);
    alice.dhr = bobDhPublicKey;
    const dhOut = await deriveSharedSecret(alice.dhs.privateKey, bobDhPublicKey);
    const kdfOut = await hkdf(sharedSecret, dhOut, "EdgeRelay-DHRatchet", 64);
    alice.rk = kdfOut.slice(0, 32);
    alice.cks = kdfOut.slice(32, 64);
    return alice;
  }
  /**
   * Initializes the ratchet session for the RESPONDER (Bob).
   * Bob holds the shared secret and his pre-shared DH key pair.
   */
  static async initBob(sharedSecret, bobKeyPair) {
    return new _DoubleRatchet(bobKeyPair, sharedSecret);
  }
  /**
   * Initializes a deterministic pairwise Double Ratchet session between two peers
   * sharing a root secret, allowing either peer to send the first message without
   * requiring a centralized pre-key server roundtrip.
   */
  static async initPairwise(sharedSecret, localId, peerId) {
    const localKeyPair = await generateKeyPair();
    const pairLabel = [localId, peerId].sort().join(":");
    const derived = await hkdf(
      sharedSecret,
      new TextEncoder().encode(pairLabel),
      "EdgeRelay-PairwiseInit",
      96
    );
    const rootKey = derived.slice(0, 32);
    const chainFirst = derived.slice(32, 64);
    const chainSecond = derived.slice(64, 96);
    const isLocalFirst = localId <= peerId;
    const ratchet = new _DoubleRatchet(localKeyPair, rootKey);
    ratchet.cks = isLocalFirst ? chainFirst : chainSecond;
    ratchet.ckr = isLocalFirst ? chainSecond : chainFirst;
    return ratchet;
  }
  /**
   * Returns the local DH public key for this ratchet session.
   */
  getPublicKey() {
    return this.dhs.publicKey;
  }
  /**
   * Encrypts a plaintext message into an EncryptedEnvelope.
   * Advances the sending chain key and updates message numbers.
   */
  async encrypt(plaintext) {
    if (!this.cks) {
      throw new Error("Cannot encrypt: sending chain is not initialized.");
    }
    const step = await hkdf(this.cks, new Uint8Array([1]), "EdgeRelay-MsgKey", 64);
    this.cks = step.slice(0, 32);
    const messageKey = step.slice(32, 64);
    const { ciphertext, iv } = await encryptAesGcm(plaintext, messageKey);
    messageKey.fill(0);
    const pubKeyBase64 = await exportPublicKey(this.dhs.publicKey);
    const envelope = {
      dh_pub: pubKeyBase64,
      n: this.ns,
      pn: this.pn,
      iv,
      ciphertext
    };
    this.ns++;
    return envelope;
  }
  /**
   * Decrypts an incoming EncryptedEnvelope back to plaintext.
   * Performs DH ratchets and symmetric ratchets as necessary.
   */
  async decrypt(envelope) {
    const envelopeDhPub = await importPublicKey(envelope.dh_pub);
    const envelopeDhPubStr = envelope.dh_pub;
    const skipKey = `${envelopeDhPubStr}:${envelope.n}`;
    if (this.skippedKeys.has(skipKey)) {
      const messageKey2 = this.skippedKeys.get(skipKey);
      this.skippedKeys.delete(skipKey);
      const plaintext2 = await decryptAesGcm(envelope.ciphertext, envelope.iv, messageKey2);
      messageKey2.fill(0);
      return plaintext2;
    }
    if (!this.dhr && this.ckr) {
      this.dhr = envelopeDhPub;
    }
    const currentDhRemoteStr = this.dhr ? await exportPublicKey(this.dhr) : null;
    if (envelopeDhPubStr !== currentDhRemoteStr) {
      await this.skipMessageKeys(envelope.pn);
      await this.dhRatchet(envelopeDhPub);
    }
    await this.skipMessageKeys(envelope.n);
    if (!this.ckr) {
      throw new Error("Receiving chain key is not initialized");
    }
    const step = await hkdf(this.ckr, new Uint8Array([1]), "EdgeRelay-MsgKey", 64);
    this.ckr = step.slice(0, 32);
    const messageKey = step.slice(32, 64);
    this.nr++;
    const plaintext = await decryptAesGcm(envelope.ciphertext, envelope.iv, messageKey);
    messageKey.fill(0);
    return plaintext;
  }
  /**
   * Performs the DH Ratchet step when a new public key is received from the peer.
   */
  async dhRatchet(remoteDhPublicKey) {
    this.pn = this.ns;
    this.ns = 0;
    this.nr = 0;
    this.dhr = remoteDhPublicKey;
    const dhReceive = await deriveSharedSecret(this.dhs.privateKey, this.dhr);
    const kdfReceive = await hkdf(this.rk, dhReceive, "EdgeRelay-DHRatchet", 64);
    this.rk = kdfReceive.slice(0, 32);
    this.ckr = kdfReceive.slice(32, 64);
    this.dhs = await generateKeyPair();
    const dhSend = await deriveSharedSecret(this.dhs.privateKey, this.dhr);
    const kdfSend = await hkdf(this.rk, dhSend, "EdgeRelay-DHRatchet", 64);
    this.rk = kdfSend.slice(0, 32);
    this.cks = kdfSend.slice(32, 64);
  }
  /**
   * Derives and stores skipped message keys for out-of-order packets.
   */
  async skipMessageKeys(until) {
    if (this.nr + MAX_SKIP < until) {
      throw new Error("Too many skipped messages; exceeds MAX_SKIP threshold.");
    }
    if (!this.ckr) return;
    while (this.nr < until) {
      const step = await hkdf(this.ckr, new Uint8Array([1]), "EdgeRelay-MsgKey", 64);
      this.ckr = step.slice(0, 32);
      const skippedMsgKey = step.slice(32, 64);
      if (this.dhr) {
        const dhrStr = await exportPublicKey(this.dhr);
        if (this.skippedKeys.size >= MAX_SKIPPED_KEYS) {
          const oldestKey = this.skippedKeys.keys().next().value;
          if (oldestKey !== void 0) {
            this.skippedKeys.delete(oldestKey);
          }
        }
        this.skippedKeys.set(`${dhrStr}:${this.nr}`, skippedMsgKey);
      }
      this.nr++;
    }
  }
  /**
   * Serializes current ratchet state for local IndexedDB persistence.
   */
  async exportState() {
    const skippedObj = {};
    for (const [k, v] of this.skippedKeys.entries()) {
      skippedObj[k] = bufferToBase64(v);
    }
    return {
      dhsPrivate: await exportPrivateKey(this.dhs.privateKey),
      dhsPublic: await exportPublicKey(this.dhs.publicKey),
      dhrPublic: this.dhr ? await exportPublicKey(this.dhr) : null,
      rk: bufferToBase64(this.rk),
      cks: this.cks ? bufferToBase64(this.cks) : null,
      ckr: this.ckr ? bufferToBase64(this.ckr) : null,
      ns: this.ns,
      nr: this.nr,
      pn: this.pn,
      skippedMessageKeys: skippedObj
    };
  }
  /**
   * Rehydrates a DoubleRatchet instance from serialized local state.
   */
  static async importState(state) {
    const privateKey = await importPrivateKey(state.dhsPrivate);
    const publicKey = await importPublicKey(state.dhsPublic);
    const dhs = { privateKey, publicKey };
    const ratchet = new _DoubleRatchet(dhs, base64ToBuffer(state.rk));
    if (state.dhrPublic) {
      ratchet.dhr = await importPublicKey(state.dhrPublic);
    }
    ratchet.cks = state.cks ? base64ToBuffer(state.cks) : null;
    ratchet.ckr = state.ckr ? base64ToBuffer(state.ckr) : null;
    ratchet.ns = state.ns;
    ratchet.nr = state.nr;
    ratchet.pn = state.pn;
    for (const [k, v] of Object.entries(state.skippedMessageKeys)) {
      ratchet.skippedKeys.set(k, base64ToBuffer(v));
    }
    return ratchet;
  }
};

// examples/web-demo/app.ts
async function main() {
  let aliceOnline = true;
  let bobOnline = true;
  const offlineMailbox = [];
  const sharedSecret = crypto.getRandomValues(new Uint8Array(32));
  const bobInitialKeys = await generateKeyPair();
  const aliceRatchet = await DoubleRatchet.initAlice(sharedSecret, bobInitialKeys.publicKey);
  const bobRatchet = await DoubleRatchet.initBob(sharedSecret, bobInitialKeys);
  const logsContainer = document.getElementById("protocol-logs");
  const aliceMessages = document.getElementById("alice-messages");
  const bobMessages = document.getElementById("bob-messages");
  function addLog(tag, typeClass, title, detail) {
    const entry = document.createElement("div");
    entry.className = "log-entry";
    const tagEl = document.createElement("span");
    tagEl.className = `log-tag ${typeClass}`;
    tagEl.textContent = tag;
    const titleEl = document.createElement("div");
    titleEl.style.fontWeight = "500";
    titleEl.textContent = title;
    const detailEl = document.createElement("div");
    detailEl.className = "log-cipher";
    detailEl.textContent = detail;
    entry.append(tagEl, titleEl, detailEl);
    logsContainer.prepend(entry);
  }
  function renderMessage(container, text, isSelf, status = "stored", mid = "") {
    const msg = document.createElement("div");
    msg.className = `message ${isSelf ? "outgoing" : "incoming"}`;
    if (mid) msg.dataset.mid = mid;
    const textEl = document.createElement("div");
    textEl.textContent = text;
    const metaEl = document.createElement("div");
    metaEl.className = "msg-meta";
    const timeEl = document.createElement("span");
    timeEl.textContent = (/* @__PURE__ */ new Date()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    metaEl.appendChild(timeEl);
    if (isSelf) {
      const tickEl = document.createElement("span");
      const tickStr = status === "read" ? "\u2713\u2713" : status === "delivered" ? "\u2713\u2713" : "\u2713";
      const tickClass = status === "read" ? "read" : status === "delivered" ? "delivered" : "";
      tickEl.className = `tick ${tickClass}`;
      tickEl.textContent = tickStr;
      metaEl.appendChild(tickEl);
    }
    msg.append(textEl, metaEl);
    container.appendChild(msg);
    container.scrollTop = container.scrollHeight;
  }
  function updateTick(container, mid, status) {
    const msg = container.querySelector(`[data-mid="${mid}"]`);
    if (msg) {
      const tickSpan = msg.querySelector(".tick");
      if (tickSpan) {
        tickSpan.textContent = status === "read" ? "\u2713\u2713" : status === "delivered" ? "\u2713\u2713" : "\u2713";
        tickSpan.className = `tick ${status}`;
      }
    }
  }
  async function aliceSend() {
    const input = document.getElementById("alice-input");
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    const mid = "msg_" + Math.random().toString(36).substring(2, 8);
    const envelope = await aliceRatchet.encrypt(text);
    renderMessage(aliceMessages, text, true, "stored", mid);
    addLog("SEND", "send", `Alice \u2192 Bob (${mid})`, `Cipher: ${envelope.ciphertext.substring(0, 36)}... [IV: ${envelope.iv}]`);
    if (bobOnline) {
      setTimeout(async () => {
        const decrypted = await bobRatchet.decrypt(envelope);
        renderMessage(bobMessages, decrypted, false);
        addLog("DELIVER", "deliver", `Broker \u2192 Bob: Delivered in <12ms`, `Decrypted: "${decrypted}"`);
        updateTick(aliceMessages, mid, "delivered");
        addLog("ACK", "ack", `Bob \u2192 Alice: Double Tick (\u2713\u2713)`, `Mid: ${mid} [Delivered]`);
      }, 150);
    } else {
      offlineMailbox.push({ to: "bob", mid, envelope });
      addLog("MAILBOX", "ack", `Bob Offline \u2192 Ephemeral Mailbox (7-Day TTL)`, `Saved in DO ephemeral storage. 0 database reads.`);
    }
  }
  async function bobSend() {
    const input = document.getElementById("bob-input");
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    const mid = "msg_" + Math.random().toString(36).substring(2, 8);
    const envelope = await bobRatchet.encrypt(text);
    renderMessage(bobMessages, text, true, "stored", mid);
    addLog("SEND", "send", `Bob \u2192 Alice (${mid})`, `Cipher: ${envelope.ciphertext.substring(0, 36)}... [IV: ${envelope.iv}]`);
    if (aliceOnline) {
      setTimeout(async () => {
        const decrypted = await aliceRatchet.decrypt(envelope);
        renderMessage(aliceMessages, decrypted, false);
        addLog("DELIVER", "deliver", `Broker \u2192 Alice: Delivered in <10ms`, `Decrypted: "${decrypted}"`);
        updateTick(bobMessages, mid, "delivered");
        addLog("ACK", "ack", `Alice \u2192 Bob: Double Tick (\u2713\u2713)`, `Mid: ${mid} [Delivered]`);
      }, 150);
    } else {
      offlineMailbox.push({ to: "alice", mid, envelope });
    }
  }
  const bobToggleBtn = document.getElementById("bob-toggle-btn");
  bobToggleBtn.addEventListener("click", async () => {
    bobOnline = !bobOnline;
    const statusSpan = document.getElementById("bob-status");
    if (bobOnline) {
      bobToggleBtn.textContent = "Disconnect Bob";
      bobToggleBtn.classList.remove("offline");
      statusSpan.textContent = "Online (RAM Route)";
      statusSpan.style.color = "var(--accent)";
      addLog("HELLO", "ratchet", `Bob Reconnected: Draining Mailbox`, `Fetching uncollected envelopes...`);
      const remaining = [];
      while (offlineMailbox.length > 0) {
        const item = offlineMailbox.shift();
        if (item.to === "bob") {
          const decrypted = await bobRatchet.decrypt(item.envelope);
          renderMessage(bobMessages, decrypted, false);
          updateTick(aliceMessages, item.mid, "delivered");
          addLog("PURGE", "ack", `Envelope ${item.mid} Purged from Mailbox`, `Zero permanent storage footprint.`);
        } else {
          remaining.push(item);
        }
      }
      offlineMailbox.push(...remaining);
    } else {
      bobToggleBtn.textContent = "Reconnect Bob";
      bobToggleBtn.classList.add("offline");
      statusSpan.textContent = "Offline (Simulating Closed App)";
      statusSpan.style.color = "var(--danger)";
      addLog("PRESENCE", "ack", `Bob Disconnected`, `Socket entered hibernation.`);
    }
  });
  const aliceToggleBtn = document.getElementById("alice-toggle-btn");
  aliceToggleBtn.addEventListener("click", async () => {
    aliceOnline = !aliceOnline;
    const statusSpan = document.getElementById("alice-status");
    if (aliceOnline) {
      aliceToggleBtn.textContent = "Disconnect Alice";
      aliceToggleBtn.classList.remove("offline");
      statusSpan.textContent = "Online (RAM Route)";
      statusSpan.style.color = "var(--accent)";
      addLog("HELLO", "ratchet", `Alice Reconnected: Draining Mailbox`, `Fetching uncollected envelopes...`);
      const remaining = [];
      while (offlineMailbox.length > 0) {
        const item = offlineMailbox.shift();
        if (item.to === "alice") {
          const decrypted = await aliceRatchet.decrypt(item.envelope);
          renderMessage(aliceMessages, decrypted, false);
          updateTick(bobMessages, item.mid, "delivered");
          addLog("PURGE", "ack", `Envelope ${item.mid} Purged from Mailbox`, `Zero permanent storage footprint.`);
        } else {
          remaining.push(item);
        }
      }
      offlineMailbox.push(...remaining);
    } else {
      aliceToggleBtn.textContent = "Reconnect Alice";
      aliceToggleBtn.classList.add("offline");
      statusSpan.textContent = "Offline (Simulating Closed App)";
      statusSpan.style.color = "var(--danger)";
      addLog("PRESENCE", "ack", `Alice Disconnected`, `Socket entered hibernation.`);
    }
  });
  document.getElementById("alice-send-btn").addEventListener("click", aliceSend);
  document.getElementById("bob-send-btn").addEventListener("click", bobSend);
  document.getElementById("alice-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") aliceSend();
  });
  document.getElementById("bob-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") bobSend();
  });
}
main().catch(console.error);
