/**
 * WebCrypto Key Management for EdgeRelay
 * Universal implementation running in Browser, Node 18+, Cloudflare Workers, and Deno.
 */

const subtle = (typeof globalThis !== "undefined" && globalThis.crypto?.subtle) 
  ? globalThis.crypto.subtle 
  : null;

function getSubtle(): SubtleCrypto {
  if (!subtle) {
    throw new Error("WebCrypto SubtleCrypto is not available in this environment.");
  }
  return subtle;
}

/**
 * Converts ArrayBuffer or Uint8Array to a Base64 string.
 */
export function bufferToBase64(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return typeof btoa !== "undefined" 
    ? btoa(binary) 
    : Buffer.from(bytes).toString("base64");
}

/**
 * Converts a Base64 string to a Uint8Array.
 */
export function base64ToBuffer(base64: string): Uint8Array {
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

/**
 * Generates an ECDH P-256 key pair for ephemeral ratcheting.
 */
export async function generateKeyPair(): Promise<CryptoKeyPair> {
  const s = getSubtle();
  return (await s.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveKey", "deriveBits"]
  )) as CryptoKeyPair;
}

/**
 * Generates a long-term ECDH P-256 identity key pair with a non-extractable private key.
 * IndexedDB stores non-extractable CryptoKeys via structured clone; the public key remains exportable.
 */
export async function generateIdentityKeyPair(): Promise<CryptoKeyPair> {
  const s = getSubtle();
  return (await s.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveKey", "deriveBits"]
  )) as CryptoKeyPair;
}

/**
 * Exports a public key to a Base64 SPKI string.
 */
export async function exportPublicKey(key: CryptoKey): Promise<string> {
  const s = getSubtle();
  const spki = await s.exportKey("spki", key);
  return bufferToBase64(spki);
}

/**
 * Imports a public key from a Base64 SPKI string.
 */
export async function importPublicKey(base64Spki: string): Promise<CryptoKey> {
  const s = getSubtle();
  const buffer = base64ToBuffer(base64Spki);
  return await s.importKey(
    "spki",
    buffer as BufferSource,
    { name: "ECDH", namedCurve: "P-256" },
    true,
    []
  );
}

/**
 * Exports a private key to a Base64 PKCS8 string (for local secure storage).
 */
export async function exportPrivateKey(key: CryptoKey): Promise<string> {
  const s = getSubtle();
  const pkcs8 = await s.exportKey("pkcs8", key);
  return bufferToBase64(pkcs8);
}

/**
 * Imports a private key from a Base64 PKCS8 string.
 */
export async function importPrivateKey(base64Pkcs8: string): Promise<CryptoKey> {
  const s = getSubtle();
  const buffer = base64ToBuffer(base64Pkcs8);
  return await s.importKey(
    "pkcs8",
    buffer as BufferSource,
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveKey", "deriveBits"]
  );
}

/**
 * Derives a shared secret from local private key and remote public key via ECDH.
 */
export async function deriveSharedSecret(
  localPrivateKey: CryptoKey,
  remotePublicKey: CryptoKey
): Promise<Uint8Array> {
  const s = getSubtle();
  const bits = await s.deriveBits(
    { name: "ECDH", public: remotePublicKey },
    localPrivateKey,
    256
  );
  return new Uint8Array(bits);
}
