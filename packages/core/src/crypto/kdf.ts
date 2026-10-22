/**
 * HKDF (HMAC-based Extract-and-Expand Key Derivation Function)
 * Built with standard WebCrypto HMAC-SHA-256 primitives.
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
 * Standard HKDF-SHA256 implementation using WebCrypto HMAC.
 */
export async function hkdf(
  salt: Uint8Array,
  ikm: Uint8Array,
  info: string | Uint8Array,
  lengthBytes: number = 64
): Promise<Uint8Array> {
  const s = getSubtle();
  
  // 1. If salt is empty, create a 32-byte zero buffer
  const actualSalt = salt.length > 0 ? salt : new Uint8Array(32);

  // 2. Import salt as HMAC key
  const saltKey = await s.importKey(
    "raw",
    actualSalt as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  // 3. Extract: PRK = HMAC-Hash(salt, IKM)
  const prk = await s.sign("HMAC", saltKey, ikm as BufferSource);

  // 4. Import PRK as HMAC key for expansion
  const prkKey = await s.importKey(
    "raw",
    prk,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  // 5. Expand: Output blocks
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

    const block = await s.sign("HMAC", prkKey, input as BufferSource);
    prevBlock = new Uint8Array(block);
    okm.set(prevBlock, (i - 1) * hashLen);
  }

  return okm.slice(0, lengthBytes);
}
