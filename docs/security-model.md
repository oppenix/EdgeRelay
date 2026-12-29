# Security Model

This document describes what EdgeRelay's code actually implements, what the relay can and cannot see, and known limitations.

> **Important:** EdgeRelay's protocol (`ERWP/1.0`) and Double Ratchet implementation have **not been independently audited by an external security firm**. Evaluate thoroughly before using it for high-stakes or regulated workloads.

## 1. Cryptographic Primitives

All cryptography runs via the standard WebCrypto API (`globalThis.crypto.subtle`) in [`packages/core/src/crypto/`](../packages/core/src/crypto/):

| Component | Algorithm | Implementation |
| :--- | :--- | :--- |
| Key agreement (ephemeral & identity) | **ECDH P-256** (SPKI / PKCS8 serialization) | [`keys.ts`](../packages/core/src/crypto/keys.ts) |
| Key derivation | **HKDF-SHA256** | [`kdf.ts`](../packages/core/src/crypto/kdf.ts) |
| Authenticated encryption | **AES-256-GCM** with random 96-bit (12-byte) IV | [`cipher.ts`](../packages/core/src/crypto/cipher.ts) |
| Message ratcheting | **Double Ratchet** (symmetric + DH ratchet, `MAX_SKIP = 100`, `MAX_SKIPPED_KEYS = 1000` FIFO cap) | [`ratchet.ts`](../packages/core/src/crypto/ratchet.ts) |
| Safety fingerprints | Iterative SHA-256 (1,024 rounds) formatted as 12×5-digit blocks (60 digits) | [`fingerprint.ts`](../packages/core/src/crypto/fingerprint.ts) |

Note: Each message key is zeroed in memory with `messageKey.fill(0)` after encryption/decryption.

## 2. What the Relay Can and Cannot See

**Cannot see (for 1:1 `SEND`/`DELIVER` messages):**
- Plaintext message body (encrypted client-side with AES-256-GCM under the Double Ratchet).
- Device identity private key (generated with `extractable: false` and kept locally).
- Ratchet chain keys and root key.

**Can see (routing metadata):**
- Sender `client_id` and recipient `to` / `group_id`.
- `device_id`, IP address (on Worker `CF-Connecting-IP` or socket remote address on standalone).
- Message ID (`mid`), timestamps, payload size, and delivery/read `ACK` status.
- Group membership lists and group names/metadata (`GROUP_CREATE`).
- Presence queries and typing indicator events.
- **Note on group messages (`GROUP_SEND`):** Server-side fan-out forwards whatever `payload` the client sends. `@edgerelay/client` does **not** automatically apply group encryption (Sender Keys / MLS) to `sendGroupMessage()` — callers must encrypt group payloads themselves if they require E2EE for groups.

## 3. Identity Keys, TOFU, and Safety Fingerprints

- On first run, `EdgeRelayClient.getIdentityKeyPair()` generates a persistent **non-extractable** ECDH P-256 identity key pair (`generateIdentityKeyPair()`), stored in IndexedDB (`identities` store, DB schema v2).
- `getSafetyFingerprint(peerId)` derives the 60-digit number **strictly** from both peers' long-term identity public keys — never from ephemeral DH keys or `rk`.
- When a peer sends a message, the sender attaches `id_pub` on the envelope. The recipient stores it on first use (TOFU) in `peer_identities`.
- If a known peer's `id_pub` ever changes, `EdgeRelayClient` emits **`onSafetyNumberChanged`** with `{ peerId, previousPublicKey, newPublicKey, previousFingerprint, newFingerprint }`.
- Order-independent: Alice and Bob compute the exact same 60-digit number, including before the first message once both keys are known.

## 4. `AUTH_SECRET` & the `?token=` Caveat

- **Standalone relay (`standalone.ts`):** When `AUTH_SECRET` is set, WebSocket upgrade requires `Authorization: Bearer <secret>` (compared in constant time via `constantTimeEqual`). Query-string `?token=` is **rejected** with HTTP `401`. When unset, the server stays open and prints a warning on stderr.
- **Cloudflare Worker (`worker.ts`):** When `AUTH_SECRET` is set, the Worker accepts either `Authorization: Bearer <secret>` or **`?token=<secret>`** (because browser `WebSocket` APIs cannot set custom `Authorization` headers on upgrade).
  - Use a long, cryptographically random secret (`openssl rand -hex 32`).
  - Rotate `AUTH_SECRET` periodically and immediately if exposed.
  - Do **not** log full request URLs in proxies, Workers logs, analytics, or error trackers.
- When unset on the Worker, the relay is open and does **not** print a startup warning.

## 5. Rate Limiting & Authorization Protections

- Shared `TokenBucketRateLimiter` ([`packages/server/src/rate-limiter.ts`](../packages/server/src/rate-limiter.ts)) enforces per-client limits on both servers (default 60 burst, 10/sec refill).
- Both servers enforce a **64 KB (`65536` bytes)** max WebSocket frame size.
- Standalone server rejects unauthenticated `SEND`/`ACK`/`TYPING`/`SIGNAL_RTC` frames before `HELLO` and always derives `from` from the authenticated socket identity (preventing `from` spoofing).
- `GroupBroadcastMixin` rejects `GROUP_SEND` from non-members and prevents non-owners from removing other members via `GROUP_LEAVE`.
- `examples/web-demo/app.ts` uses `textContent` (not `innerHTML`) to prevent XSS.

## 6. Known Limitations (Honest List)

- **Not independently audited:** Neither the protocol nor the Double Ratchet implementation has undergone an external cryptographic audit.
- **Zero-config default shared secret (`getSharedSecret`):** If a caller does not provide `getSharedSecret`, [`client.ts`](../packages/client/src/client.ts) derives a deterministic fallback key from `SHA-256("edgerelay:shared:" + sorted([idA, idB]))`. That protects against a passive relay only if callers supply a real out-of-band / X3DH shared secret! Production apps requiring strong authentication should pass a real `getSharedSecret` callback.
- **No X3DH pre-key server:** Initial session setup uses `initPairwise` with the `getSharedSecret` callback rather than an X3DH pre-key bundle directory.
- **No automatic group E2EE (Sender Keys / MLS):** `sendGroupMessage` passes `payload` through without encrypting it.
- **No multi-device key sync or encrypted key backup:** Ratchet states and identity keys live per-browser in local IndexedDB. Clearing browser storage loses message history and generates a new identity key (which triggers `safetyNumberChanged` on peers).
- **Standalone relay state is in memory:** Restarting `StandaloneRelayServer` drops queued offline messages and group membership metadata.
- **No built-in user authentication / account system:** `HELLO { client_id }` is not bound to a cryptographic proof-of-identity; `AUTH_SECRET` is a shared relay access token, not per-user auth.
- **Query-string `?token=` on Worker:** Needed for browser `WebSocket` compatibility today; moving auth into `HELLO` is on the roadmap.
- **WebRTC IP exposure:** Direct P2P DataChannels use Google public STUN servers by default (`stun.l.google.com:19302`), which reveals peer IP addresses to each other (no TURN server configured by default).
