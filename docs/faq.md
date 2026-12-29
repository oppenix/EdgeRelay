# Frequently Asked Questions (FAQ)

All answers below are grounded in the actual EdgeRelay codebase (`1.0.0`).

### 1. What happens when a recipient is offline?
- On the **Cloudflare Worker**, the encrypted envelope is saved in Durable Object storage (`msg:<recipient>:<mid>`) with a **7-day TTL** (`MESSAGE_TTL_MS = 604800000`), and the server schedules an expiry alarm. When the recipient reconnects and sends `HELLO`, the server drains all queued envelopes and deletes each one as soon as it receives `ACK`.
- On the **standalone Node.js relay**, offline envelopes are held in an in-memory `Map` with the same 7-day TTL and drained on `HELLO`. **Restarting the standalone server drops queued offline messages.**

### 2. Does EdgeRelay support multi-device sync?
**Partially for live delivery, no for history/key sync.** Both servers store a `Set`/`Map` of multiple sockets per `client_id` so live messages fan out to all connected devices. However, there is **no** message history sync or Double Ratchet/identity key sync across devices — each device maintains its own local IndexedDB and independent ratchet state.

### 3. What are the group chat limits?
`GroupBroadcastMixin` pre-serializes each `GROUP_DELIVER` frame once and loops over all group members in edge RAM. There is no hardcoded member count cap in code, though very large groups on a single Durable Object are bounded by Cloudflare Worker CPU/memory limits (the code comment notes sharding across multiple DOs for >100,000 members). Only group members can `GROUP_SEND`, and only `owner_id` can remove other members.

### 4. Is group chat automatically end-to-end encrypted?
**No.** `EdgeRelayClient.sendGroupMessage()` forwards whatever `payload` you pass. If you need E2EE for groups, encrypt the `payload` yourself before calling `sendGroupMessage()`.

### 5. What is the maximum message / file size?
WebSocket frames are capped at **64 KB (`65536` bytes)** on both the Worker (`MAX_PAYLOAD_BYTES` in `config.ts`) and standalone server (`maxPayload: 64 * 1024` in `standalone.ts`). For larger files or binary streams, use `useP2PChannel` / `P2PChannelManager.sendFile()`, which streams over a direct WebRTC DataChannel in 16 KB chunks.

### 6. Is WebRTC P2P upgrade automatic for large files?
**No.** Calling `sendMessage()` always sends over WebSocket. To transfer large files over P2P, explicitly open a channel with `useP2PChannel({ peerId })` or `client.getOrCreateP2PChannel(peerId)`.

### 7. How do I rotate `AUTH_SECRET`?
- **Cloudflare Worker:** Generate a new secret (`openssl rand -hex 32`), run `npx wrangler secret put AUTH_SECRET` in `packages/server`, and update your clients with the new token.
- **Standalone Node.js:** Update `AUTH_SECRET` in your environment/host settings and restart the process.
- *(Note: currently only a single `AUTH_SECRET` is supported at a time — there is no dual-secret grace window.)*

### 8. Why can the relay still see metadata?
To route messages, the relay must read `to` (or `group_id`), `mid`, timestamps, and socket identity. It cannot read the plaintext inside `SEND.payload` for 1:1 Double Ratchet messages, but it does see who is communicating with whom and when.

### 9. Why does the standalone relay print a warning when `AUTH_SECRET` is unset?
Because without `AUTH_SECRET`, anyone who can reach the WebSocket URL can connect and route messages. The warning reminds self-hosters to set `AUTH_SECRET` on any public relay.

### 10. Can I self-host EdgeRelay completely free with no credit card?
Yes, using the **standalone Node.js relay** (`npm run standalone`), which runs on any free Node.js or Docker host (or your own machine). For Cloudflare Workers + Durable Objects, check Cloudflare's current free-tier eligibility and billing requirements.

### 11. What happens if a user clears their browser storage?
Message history, ratchet sessions, and the non-extractable identity key pair are stored locally in IndexedDB (`edgerelay_local_store`, v2). Clearing browser storage deletes them permanently (there is no cloud backup). When the user reconnects, a new identity key pair is generated, and peers will receive an `onSafetyNumberChanged` event.

### 12. What is the difference between `session_token` and `token` in `HELLO`?
`session_token` is the canonical field name in `ERWP/1.0`. Both `@edgerelay/core` (`parsePacket`) and `@edgerelay/server` (`parseInboundPacket`) accept **both** `session_token` and the legacy `token` field on receive. The client (`ConnectionManager`) currently sends `token` on the wire so older relays stay compatible.
