# EdgeRelay Wire Protocol (`ERWP/1.0` & `ERWP-GROUP/0.1`)

Generated directly from the implemented source code in [`packages/core/src/protocol/types.ts`](../packages/core/src/protocol/types.ts), [`framing.ts`](../packages/core/src/protocol/framing.ts), [`packages/server/src/router.ts`](../packages/server/src/router.ts), [`mailbox.ts`](../packages/server/src/mailbox.ts), [`standalone.ts`](../packages/server/src/standalone.ts), and [`group-broadcast.ts`](../packages/server/src/group-broadcast.ts).

## 1. Transport & Framing

- Transport: WebSocket (`ws://` or `wss://`).
- Framing: UTF-8 JSON objects, each with a string discriminant field `t`.
- Maximum frame size: **64 KB (`65536` bytes)** on both Cloudflare Worker (`MAX_PAYLOAD_BYTES`) and standalone Node.js (`maxPayload: 64 * 1024`).
- Heartbeat interval reported in `READY`:
  - **Cloudflare Worker:** defaults to **`30` seconds** (`HEARTBEAT_INTERVAL_SEC`).
  - **Standalone Node.js relay:** sends **`25` seconds**.
- Offline mailbox TTL: **7 days (`604800000` ms)**.

## 2. Message Flow

```mermaid
sequenceDiagram
    autonumber
    actor Alice as Alice (Client A)
    participant Edge as EdgeRelay Broker
    participant Mailbox as Ephemeral Mailbox (7-day TTL)
    actor Bob as Bob (Client B)

    Alice->>Edge: HELLO { v: "1.0", client_id, device_id, session_token? }
    Edge-->>Alice: READY { heartbeat_interval: 30, server_time }

    Note over Alice, Bob: Bob is offline
    Alice->>Edge: SEND { mid: "m_101", to: "bob", payload: EncryptedEnvelope }
    Edge-->>Alice: ACK { mid: "m_101", status: "stored" }
    Edge->>Mailbox: PUT { recipient: "bob", mid: "m_101", ttl: 604800000 }

    Note over Bob: Bob connects
    Bob->>Edge: HELLO { v: "1.0", client_id: "bob", device_id }
    Edge->>Mailbox: DRAIN { recipient: "bob" }
    Mailbox-->>Edge: [ StoredEnvelope { mid: "m_101", ... } ]
    Edge->>Bob: DELIVER { mid: "m_101", from: "alice", payload: EncryptedEnvelope, timestamp }
    Bob->>Edge: ACK { mid: "m_101", to: "alice", status: "delivered" }
    Edge->>Mailbox: DELETE { mid: "m_101" }
    Edge->>Alice: ACK { mid: "m_101", from: "bob", status: "delivered" }

    Note over Bob: Bob reads the message
    Bob->>Edge: ACK { mid: "m_101", to: "alice", status: "read" }
    Edge->>Alice: ACK { mid: "m_101", from: "bob", status: "read" }
```

## 3. Authentication Fields (`HELLO`)

The canonical auth field name is **`session_token`**.

- On **receive**, both `@edgerelay/core` (`parsePacket`) and `@edgerelay/server` (`parseInboundPacket`) accept **both** `session_token` and the legacy alias `token` (normalizing either into `session_token`).
- On **send**, `ConnectionManager` currently sends `token` on the wire for compatibility with older relays.
- On **HTTP WebSocket upgrade**:
  - **Standalone server:** checks `AUTH_SECRET` strictly from `Authorization: Bearer <secret>` (rejects `?token=` query params with `401`).
  - **Cloudflare Worker:** checks `AUTH_SECRET` from either `Authorization: Bearer <secret>` or `?token=<secret>`.

## 4. `EncryptedEnvelope`

```ts
interface EncryptedEnvelope {
  dh_pub: string;     // Sender ephemeral ECDH P-256 public key (Base64 SPKI)
  n: number;          // Message sequence number in current sending chain
  pn: number;         // Previous sending chain length (for skipped keys)
  iv: string;         // 96-bit AES-256-GCM IV (Base64)
  ciphertext: string; // AES-256-GCM ciphertext + auth tag (Base64)
  id_pub?: string;    // Optional long-term identity public key (Base64 SPKI) for TOFU
}
```

## 5. `ERWP/1.0` Core Packet Types

| Type (`t`) | Direction | Required / Optional Fields |
| :--- | :--- | :--- |
| `HELLO` | C → S | `v: "1.0"`, `client_id`, `device_id`, `session_token?` (accepts legacy `token?`) |
| `READY` | S → C | `heartbeat_interval` (`30` Worker / `25` standalone), `server_time` (Worker also includes `v`, `client_id`, `device_id`) |
| `SEND` | C → S | `mid`, `to`, `payload` (object; arrays rejected), `ephemeral?` |
| `DELIVER` | S → C | `mid`, `from`, `payload`, `timestamp` (Worker also includes `to`, `created_at`, `offline_queued?`) |
| `ACK` | Bidirectional | `mid`, `status` (`"stored" \| "delivered" \| "read"`; `"queued"` normalized to `"stored"` in `parsePacket`), `to?`, `from?` |
| `TYPING` | Bidirectional | `to`, `is_typing`, `from?` (server always overwrites `from` with authenticated socket ID) |
| `PRESENCE` | Bidirectional | `user_id?`, `status?` (`"online" \| "offline"`), `last_seen?`, `action?`, `user_ids?` (capped at 100 on Worker), `online?` |
| `SIGNAL_RTC` | Bidirectional | `to`, `signal_type` (`"offer" \| "answer" \| "candidate" \| "ice-candidate" \| "hangup"`), `data`, `sid?`, `from?` |
| `PING` | C → S | none (Worker accepts optional `ts?`) |
| `PONG` | S → C | none (Worker includes `ts`) |
| `ERROR` | S → C | `code`, `message` (Worker may include `mid?`, `retry_after_ms?`) |

## 6. `ERWP-GROUP/0.1` Extension Packets

Handled by [`GroupBroadcastMixin`](../packages/server/src/group-broadcast.ts). `GROUP_SEND` pre-serializes the outbound `GROUP_DELIVER` frame once for online fan-out and queues offline envelopes with `groupId` so reconnect drains emit `GROUP_DELIVER` (with `offline_queued: true`).

| Type (`t`) | Direction | Key Fields |
| :--- | :--- | :--- |
| `GROUP_CREATE` | C → S | `group_id`, `name`, `members?`, `metadata?` |
| `GROUP_JOIN` | C → S | `group_id`, `member_ids` (non-empty array) |
| `GROUP_LEAVE` | C → S | `group_id`, `member_ids?` (omit = leave self; removing others requires `owner_id`) |
| `GROUP_SEND` | C → S | `mid`, `group_id`, `payload`, `ephemeral?`, `created_at?` (sender must be a group member) |
| `GROUP_QUERY` | C → S | `group_id` |
| `GROUP_ACK` | S → C | `mid`, `group_id`, `online_count`, `offline_count`, `skipped_self`, `timestamp` |
| `GROUP_DELIVER` | S → C | `mid`, `group_id`, `from`, `payload`, `created_at`, `offline_queued` |
| `GROUP_EVENT` | S → C | `group_id`, `event` (`"created" \| "joined" \| "left" \| "dissolved"`), `actor_id`, `affected_ids`, `timestamp`, `group_info?` |
| `GROUP_INFO` | S → C | `group_id`, `name`, `owner_id`, `members`, `member_count`, `created_at` |

## 7. Known Protocol Gaps / Divergences

- Worker `READY`, `DELIVER`, `PONG` emit extra fields (`v`, `client_id`, `device_id`, `to`, `created_at`, `offline_queued`, `ts`) that `parsePacket()` in `@edgerelay/core` accepts but strips during normalization.
- Worker `heartbeat_interval` defaults to `30`s while standalone defaults to `25`s.
- `ConnectionManager` sends legacy `token` on `HELLO` while `session_token` is the canonical field name.
- Group messages are not automatically end-to-end encrypted by `@edgerelay/client`.
