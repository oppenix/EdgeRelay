/**
 * Cryptographic Safety Numbers & Identity Fingerprints
 * Generates deterministic, human-verifiable safety numbers (Signal-style 60-digit blocks)
 * and hexadecimal fingerprints for verifying peer keys against MITM attacks.
 */

import { exportPublicKey, base64ToBuffer, bufferToBase64 } from "./keys.ts";

export interface SafetyFingerprint {
  /** 60-digit numeric safety number formatted as 12 groups of 5 digits */
  numeric: string;
  /** Array of 12 5-digit blocks for UI rendering */
  blocks: string[];
  /** 64-character SHA-256 hex digest */
  hex: string;
  /** Base64 digest representation */
  base64: string;
}

function getSubtle(): SubtleCrypto {
  if (typeof globalThis !== "undefined" && globalThis.crypto?.subtle) {
    return globalThis.crypto.subtle;
  }
  throw new Error("WebCrypto SubtleCrypto is not available in this environment.");
}

async function normalizePublicKeyBytes(key: CryptoKey | string | Uint8Array): Promise<Uint8Array> {
  if (key instanceof Uint8Array) {
    return key;
  }
  if (typeof key === "string") {
    return base64ToBuffer(key);
  }
  const spkiBase64 = await exportPublicKey(key);
  return base64ToBuffer(spkiBase64);
}

async function computeIdentityCommitment(
  userId: string,
  publicKey: CryptoKey | string | Uint8Array,
  iterations: number = 1024
): Promise<Uint8Array> {
  const subtle = getSubtle();
  const encoder = new TextEncoder();
  const idBytes = encoder.encode(`edgerelay:identity:v1:${userId}:`);
  const keyBytes = await normalizePublicKeyBytes(publicKey);

  // Initial buffer = versioned identity prefix || SPKI public key bytes
  const digestInput = new Uint8Array(idBytes.byteLength + keyBytes.byteLength);
  digestInput.set(idBytes, 0);
  digestInput.set(keyBytes, idBytes.byteLength);

  let current = new Uint8Array(await subtle.digest("SHA-256", digestInput));

  // Iterative SHA-256 hashing for commitment hardening
  for (let i = 1; i < iterations; i++) {
    const roundBuf = new Uint8Array(current.byteLength + keyBytes.byteLength);
    roundBuf.set(current, 0);
    roundBuf.set(keyBytes, current.byteLength);
    current = new Uint8Array(await subtle.digest("SHA-256", roundBuf));
  }

  return current;
}

function bytesToFiveDigitChunk(bytes: Uint8Array, offset: number): string {
  // Read 5 bytes (40 bits) as unsigned integer mod 100,000
  const b0 = BigInt(bytes[offset % bytes.length]);
  const b1 = BigInt(bytes[(offset + 1) % bytes.length]);
  const b2 = BigInt(bytes[(offset + 2) % bytes.length]);
  const b3 = BigInt(bytes[(offset + 3) % bytes.length]);
  const b4 = BigInt(bytes[(offset + 4) % bytes.length]);

  const val = (b0 << 32n) | (b1 << 24n) | (b2 << 16n) | (b3 << 8n) | b4;
  const mod = Number(val % 100000n);
  return String(mod).padStart(5, "0");
}

function bufferToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Generates a deterministic Signal-grade Safety Fingerprint for a pair of peers.
 * Order-independent: Alice(A, B) and Bob(B, A) produce the exact same fingerprint.
 */
export async function generateSafetyFingerprint(
  localId: string,
  localPublicKey: CryptoKey | string | Uint8Array,
  remoteId: string,
  remotePublicKey: CryptoKey | string | Uint8Array
): Promise<SafetyFingerprint> {
  const subtle = getSubtle();

  const [localDigest, remoteDigest] = await Promise.all([
    computeIdentityCommitment(localId, localPublicKey),
    computeIdentityCommitment(remoteId, remotePublicKey),
  ]);

  // Sort deterministically by user ID (or digest bytes if identical IDs)
  const isLocalFirst =
    localId < remoteId ||
    (localId === remoteId && bufferToHex(localDigest) <= bufferToHex(remoteDigest));

  const first = isLocalFirst ? localDigest : remoteDigest;
  const second = isLocalFirst ? remoteDigest : localDigest;

  // Combine both 32-byte commitments into 64 bytes
  const combined = new Uint8Array(64);
  combined.set(first, 0);
  combined.set(second, 32);

  const masterHash = new Uint8Array(await subtle.digest("SHA-256", combined));

  // Derive 6 blocks from first commitment and 6 blocks from second commitment (12 blocks = 60 digits)
  const blocks: string[] = [];
  for (let i = 0; i < 6; i++) {
    blocks.push(bytesToFiveDigitChunk(first, i * 5));
  }
  for (let i = 0; i < 6; i++) {
    blocks.push(bytesToFiveDigitChunk(second, i * 5));
  }

  return {
    numeric: blocks.join(" "),
    blocks,
    hex: bufferToHex(masterHash),
    base64: bufferToBase64(masterHash),
  };
}
