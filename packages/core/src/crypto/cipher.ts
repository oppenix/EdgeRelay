/**
 * AES-256-GCM Authenticated Encryption & Decryption
 * Built with standard WebCrypto primitives.
 */

import { bufferToBase64, base64ToBuffer } from "./keys.ts";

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
 * Imports 256-bit raw bytes as an AES-GCM CryptoKey.
 */
export async function importAesKey(rawBytes: Uint8Array): Promise<CryptoKey> {
  const s = getSubtle();
  return await s.importKey(
    "raw",
    rawBytes as BufferSource,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Encrypts a plaintext string using AES-256-GCM with a random 96-bit IV.
 */
export async function encryptAesGcm(
  plaintext: string,
  keyBytes: Uint8Array,
  customIv?: Uint8Array
): Promise<{ ciphertext: string; iv: string }> {
  const s = getSubtle();
  const key = await importAesKey(keyBytes);
  
  // 96-bit IV standard for GCM
  const iv = customIv || crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);

  const encryptedBuffer = await s.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    encoded
  );

  return {
    ciphertext: bufferToBase64(encryptedBuffer),
    iv: bufferToBase64(iv),
  };
}

/**
 * Decrypts an AES-256-GCM ciphertext string back to plaintext.
 */
export async function decryptAesGcm(
  ciphertextBase64: string,
  ivBase64: string,
  keyBytes: Uint8Array
): Promise<string> {
  const s = getSubtle();
  const key = await importAesKey(keyBytes);
  const iv = base64ToBuffer(ivBase64);
  const ciphertext = base64ToBuffer(ciphertextBase64);

  const decryptedBuffer = await s.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    ciphertext as BufferSource
  );

  return new TextDecoder().decode(decryptedBuffer);
}
