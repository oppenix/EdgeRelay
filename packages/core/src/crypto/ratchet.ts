/**
 * Double Ratchet Algorithm (Signal Protocol Specification)
 * Implemented using WebCrypto & HKDF primitives.
 * Provides Forward Secrecy & Break-in / Post-Compromise Recovery.
 */

import type { EncryptedEnvelope } from "../protocol/types.ts";
import {
  generateKeyPair,
  exportPublicKey,
  importPublicKey,
  exportPrivateKey,
  importPrivateKey,
  deriveSharedSecret,
  bufferToBase64,
  base64ToBuffer,
} from "./keys.ts";
import { hkdf } from "./kdf.ts";
import { encryptAesGcm, decryptAesGcm } from "./cipher.ts";

const MAX_SKIP = 100;
const MAX_SKIPPED_KEYS = 1000;

export interface SerializedRatchetState {
  dhsPrivate: string;
  dhsPublic: string;
  dhrPublic: string | null;
  rk: string;
  cks: string | null;
  ckr: string | null;
  ns: number;
  nr: number;
  pn: number;
  skippedMessageKeys: Record<string, string>;
}

export class DoubleRatchet {
  // DH Ratchet keys
  private dhs: CryptoKeyPair;
  private dhr: CryptoKey | null = null;

  // Root Key & Chain Keys
  private rk: Uint8Array;
  private cks: Uint8Array | null = null;
  private ckr: Uint8Array | null = null;

  // Message counters
  private ns: number = 0;
  private nr: number = 0;
  private pn: number = 0;

  // Skipped message keys: key = `${remoteDhPub}:${n}`, value = messageKey (32 bytes)
  private skippedKeys: Map<string, Uint8Array> = new Map();

  private constructor(dhs: CryptoKeyPair, rk: Uint8Array) {
    this.dhs = dhs;
    this.rk = rk;
  }

  /**
   * Initializes the ratchet session for the INITIATOR (Alice).
   * Alice has generated a shared secret and knows Bob's remote DH public key.
   */
  public static async initAlice(
    sharedSecret: Uint8Array,
    bobDhPublicKey: CryptoKey
  ): Promise<DoubleRatchet> {
    const aliceKeyPair = await generateKeyPair();
    const alice = new DoubleRatchet(aliceKeyPair, sharedSecret);
    alice.dhr = bobDhPublicKey;

    // Initial DH ratchet step to derive sending chain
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
  public static async initBob(
    sharedSecret: Uint8Array,
    bobKeyPair: CryptoKeyPair
  ): Promise<DoubleRatchet> {
    return new DoubleRatchet(bobKeyPair, sharedSecret);
  }

  /**
   * Initializes a deterministic pairwise Double Ratchet session between two peers
   * sharing a root secret, allowing either peer to send the first message without
   * requiring a centralized pre-key server roundtrip.
   */
  public static async initPairwise(
    sharedSecret: Uint8Array,
    localId: string,
    peerId: string
  ): Promise<DoubleRatchet> {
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
    const ratchet = new DoubleRatchet(localKeyPair, rootKey);
    ratchet.cks = isLocalFirst ? chainFirst : chainSecond;
    ratchet.ckr = isLocalFirst ? chainSecond : chainFirst;

    return ratchet;
  }

  /**
   * Returns the local DH public key for this ratchet session.
   */
  public getPublicKey(): CryptoKey {
    return this.dhs.publicKey;
  }

  /**
   * Encrypts a plaintext message into an EncryptedEnvelope.
   * Advances the sending chain key and updates message numbers.
   */
  public async encrypt(plaintext: string): Promise<EncryptedEnvelope> {
    if (!this.cks) {
      throw new Error("Cannot encrypt: sending chain is not initialized.");
    }

    // Advance sending symmetric ratchet
    const step = await hkdf(this.cks, new Uint8Array([0x01]), "EdgeRelay-MsgKey", 64);
    this.cks = step.slice(0, 32);
    const messageKey = step.slice(32, 64);

    // Encrypt payload with derived message key
    const { ciphertext, iv } = await encryptAesGcm(plaintext, messageKey);

    // Explicitly zero out messageKey from memory (Forward Secrecy)
    messageKey.fill(0);

    const pubKeyBase64 = await exportPublicKey(this.dhs.publicKey);
    const envelope: EncryptedEnvelope = {
      dh_pub: pubKeyBase64,
      n: this.ns,
      pn: this.pn,
      iv,
      ciphertext,
    };

    this.ns++;
    return envelope;
  }

  /**
   * Decrypts an incoming EncryptedEnvelope back to plaintext.
   * Performs DH ratchets and symmetric ratchets as necessary.
   */
  public async decrypt(envelope: EncryptedEnvelope): Promise<string> {
    const envelopeDhPub = await importPublicKey(envelope.dh_pub);
    const envelopeDhPubStr = envelope.dh_pub;

    // Check if key was skipped in previous exchange
    const skipKey = `${envelopeDhPubStr}:${envelope.n}`;
    if (this.skippedKeys.has(skipKey)) {
      const messageKey = this.skippedKeys.get(skipKey)!;
      this.skippedKeys.delete(skipKey);
      const plaintext = await decryptAesGcm(envelope.ciphertext, envelope.iv, messageKey);
      messageKey.fill(0);
      return plaintext;
    }

    // If session was initialized via initPairwise (ckr already present, dhr is null),
    // bind the peer's initial DH public key to the pre-established receiving chain.
    if (!this.dhr && this.ckr) {
      this.dhr = envelopeDhPub;
    }

    // If new remote public key received, perform DH Ratchet step
    const currentDhRemoteStr = this.dhr ? await exportPublicKey(this.dhr) : null;
    if (envelopeDhPubStr !== currentDhRemoteStr) {
      await this.skipMessageKeys(envelope.pn);
      await this.dhRatchet(envelopeDhPub);
    }

    await this.skipMessageKeys(envelope.n);

    // Advance receiving symmetric ratchet
    if (!this.ckr) {
      throw new Error("Receiving chain key is not initialized");
    }
    const step = await hkdf(this.ckr, new Uint8Array([0x01]), "EdgeRelay-MsgKey", 64);
    this.ckr = step.slice(0, 32);
    const messageKey = step.slice(32, 64);

    this.nr++;

    const plaintext = await decryptAesGcm(envelope.ciphertext, envelope.iv, messageKey);
    messageKey.fill(0); // Zero out key
    return plaintext;
  }

  /**
   * Performs the DH Ratchet step when a new public key is received from the peer.
   */
  private async dhRatchet(remoteDhPublicKey: CryptoKey) {
    this.pn = this.ns;
    this.ns = 0;
    this.nr = 0;
    this.dhr = remoteDhPublicKey;

    // Derive receiving chain
    const dhReceive = await deriveSharedSecret(this.dhs.privateKey, this.dhr);
    const kdfReceive = await hkdf(this.rk, dhReceive, "EdgeRelay-DHRatchet", 64);
    this.rk = kdfReceive.slice(0, 32);
    this.ckr = kdfReceive.slice(32, 64);

    // Generate new local key pair & derive sending chain
    this.dhs = await generateKeyPair();
    const dhSend = await deriveSharedSecret(this.dhs.privateKey, this.dhr);
    const kdfSend = await hkdf(this.rk, dhSend, "EdgeRelay-DHRatchet", 64);
    this.rk = kdfSend.slice(0, 32);
    this.cks = kdfSend.slice(32, 64);
  }

  /**
   * Derives and stores skipped message keys for out-of-order packets.
   */
  private async skipMessageKeys(until: number) {
    if (this.nr + MAX_SKIP < until) {
      throw new Error("Too many skipped messages; exceeds MAX_SKIP threshold.");
    }
    if (!this.ckr) return;

    while (this.nr < until) {
      const step = await hkdf(this.ckr, new Uint8Array([0x01]), "EdgeRelay-MsgKey", 64);
      this.ckr = step.slice(0, 32);
      const skippedMsgKey = step.slice(32, 64);

      if (this.dhr) {
        const dhrStr = await exportPublicKey(this.dhr);
        if (this.skippedKeys.size >= MAX_SKIPPED_KEYS) {
          const oldestKey = this.skippedKeys.keys().next().value;
          if (oldestKey !== undefined) {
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
  public async exportState(): Promise<SerializedRatchetState> {
    const skippedObj: Record<string, string> = {};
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
      skippedMessageKeys: skippedObj,
    };
  }

  /**
   * Rehydrates a DoubleRatchet instance from serialized local state.
   */
  public static async importState(state: SerializedRatchetState): Promise<DoubleRatchet> {
    const privateKey = await importPrivateKey(state.dhsPrivate);
    const publicKey = await importPublicKey(state.dhsPublic);
    const dhs: CryptoKeyPair = { privateKey, publicKey };

    const ratchet = new DoubleRatchet(dhs, base64ToBuffer(state.rk));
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
}
