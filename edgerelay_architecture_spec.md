# EdgeRelay Protocol: Complete Architecture & Open-Source Specification

> **"WhatsApp speed, Signal privacy, and Pusher simplicity — running 100% serverless at $0/month."**

---

## 1. Executive Summary & Problem Statement

### The Trilemma of Modern Chat Architecture
Today, any developer wanting to add real-time messaging to an application is forced into an unacceptable compromise:

```
                  CENTRALIZED VPS
             (Erlang / ejabberd / Node)
                   /          \
      High Hosting Costs       Heavy DevOps Maintenance
      ($10-$50/mo minimum)     Server scaling & monitoring
                 /              \
                /                \
PURE P2P (WebRTC) ─────────────── COMMERCIAL BAAS (Pusher / Ably)
Fragile on mobile networks        Steep vendor lock-in
Fails when peer is offline        $50-$500/mo once you grow
High battery drain                Proprietary protocol
```

### The Solution: EdgeRelay
**EdgeRelay** is a decentralized, serverless-native real-time messaging architecture. It combines **Edge WebSocket Hibernation**, **Ephemeral Zero-Knowledge Mailboxes**, and **Local-First Client Storage** to deliver instant messaging at scale with **zero permanent database costs** and **zero server maintenance**.

---

## 2. High-Level System Architecture

```mermaid
graph TD
    subgraph Client A ["Device A (Alice)"]
        IDA[IndexedDB / SQLite]
        WCA[WebCrypto E2EE Engine]
        TRXA[EdgeRelay Client SDK]
    end

    subgraph Edge ["Global Edge Mesh (Cloudflare / Deno)"]
        WSH[WebSocket Hibernation Router]
        DO[Durable Object / Ephemeral Memory]
        MBX[(Ephemeral Mailbox - 7 Day TTL)]
    end

    subgraph Client B ["Device B (Bob)"]
        IDB[IndexedDB / SQLite]
        WCB[WebCrypto E2EE Engine]
        TRXB[EdgeRelay Client SDK]
    end

    %% Message Flow
    TRXA -- "1. WSS (E2EE Encrypted Envelope)" --> WSH
    WSH -- "2. Check In-Memory Presence" --> DO
    DO -- "3a. Bob Online: Direct Stream (RAM)" --> TRXB
    DO -- "3b. Bob Offline: Push to Mailbox" --> MBX
    MBX -- "4. Bob Connects: Instant Dump & Delete" --> TRXB
    TRXB -- "5. ACK (Receipt: Double Tick)" --> WSH
    WSH -- "6. Forward ACK" --> TRXA

    %% Upgrade Flow
    TRXA -. "7. Opportunistic Upgrade: Heavy Media / Calls (WebRTC P2P)" .- TRXB
```

---

## 3. The 4 Architectural Breakthroughs

### Breakthrough 1: Edge WebSocket Hibernation (Zero Idle Compute)
* **The Problem**: Traditional WebSocket servers (Node.js/Go) keep a Linux thread or event loop running for every open socket. 10,000 idle users = 10,000 active memory allocations.
* **EdgeRelay Solution**: Built on the **Edge WebSocket Hibernation API** (Cloudflare Workers / Deno):
  * When a client connects, the edge assigns a socket handle and immediately puts the Worker into a dormant state (**hibernation**).
  * **Zero CPU time and zero memory charges** while connections sit idle.
  * When a packet arrives, the Edge platform wakes the Worker in **<3 milliseconds**, routes the payload, and puts it right back to sleep.
  * **Economics**: You can maintain 50,000 concurrent connected users completely within free tier limits.

### Breakthrough 2: Zero-Knowledge Ephemeral Store-and-Forward
* **The Problem**: Saving all chat messages to cloud SQL databases (like Cloudflare D1, PostgreSQL, or DynamoDB) runs into strict rate limits (e.g., 100,000 writes/day) and storage bloat.
* **EdgeRelay Solution**: **The server never stores history.**
  1. If recipient is **online**: The message flows directly through edge memory (RAM) from Socket A to Socket B in under 30ms. **0 database reads or writes.**
  2. If recipient is **offline**: The encrypted envelope is dropped into an ephemeral memory queue (KV or transactional cache) with a strict Time-to-Live (TTL = 7 days).
  3. Once the recipient connects and responds with an `ACK` packet, the edge server **immediately purges the envelope**.
  4. All long-term history is preserved purely on the user's local device (IndexedDB on web, SQLite on mobile).

### Breakthrough 3: Signal-Grade End-to-End Cryptography (E2EE)
* The server acts strictly as a **"blind postman"**.
* Every message is wrapped in a cryptographic envelope using the **Double Ratchet Algorithm** (via standard WebCrypto API):
  * **Forward Secrecy**: Even if a session key is compromised today, past messages cannot be decrypted.
  * **Break-in Recovery**: A compromised key self-heals on the next message exchange.
* The edge server only inspects metadata necessary for routing:
  ```json
  {
    "to": "usr_bob_77",
    "envelope_id": "env_991823",
    "created_at": 1729528000,
    "payload": "base64_encrypted_ciphertext_unreadable_by_server"
  }
  ```

### Breakthrough 4: Hybrid Auto-Upgrade (P2P Media Escalation)
* **Text, Voice Notes, Read Receipts, & Typing Indicators**: Routed 100% over the Edge WebSocket. It is ultra-reliable, avoids NAT traversal failures, and works when switching Wi-Fi/4G.
* **Large Files (>10MB) & Live Audio/Video Calls**: The WebSocket acts as the instant signaling plane to negotiate WebRTC ICE candidates, automatically upgrading the session to a direct P2P data channel so heavy bandwidth bypasses the server entirely.

---

## 4. Formal Wire Protocol Specification (`ERWP/1.0`)

All communication between EdgeRelay clients and edge brokers uses lightweight JSON or MessagePack framing over WebSocket.

### Message Flow Diagram

```mermaid
sequenceDiagram
    autonumber
    actor Alice
    participant Edge as EdgeRelay Broker (Worker)
    participant Mailbox as Ephemeral Mailbox
    actor Bob

    Alice->>Edge: HELLO { token, device_id }
    Edge-->>Alice: READY { heartbeat_interval: 30 }

    Note over Alice, Bob: Bob is Offline
    Alice->>Edge: ENVELOPE_SEND { to: "bob", id: "msg_101", data: "cipher_abc" }
    Edge-->>Alice: SERVER_ACK { id: "msg_101", status: "stored" } (Single Tick)
    Edge->>Mailbox: PUT { recipient: "bob", id: "msg_101", ttl: 604800 }

    Note over Bob: Bob opens browser / app
    Bob->>Edge: HELLO { token, device_id }
    Edge->>Mailbox: DRAIN { recipient: "bob" }
    Mailbox-->>Edge: [ ENVELOPE { id: "msg_101", ... } ]
    Edge->>Bob: ENVELOPE_DELIVER { id: "msg_101", data: "cipher_abc" }
    Bob->>Edge: CLIENT_ACK { id: "msg_101" } (Double Tick)
    Edge->>Mailbox: DELETE { id: "msg_101" }
    Edge->>Alice: RECEIPT_DELIVERED { id: "msg_101" }
    
    Note over Bob: Bob reads the chat
    Bob->>Edge: RECEIPT_READ { id: "msg_101" }
    Edge->>Alice: RECEIPT_READ { id: "msg_101" } (Blue Tick)
```

### Packet Definitions

#### 1. `HELLO` (Client Handshake)
```json
{
  "t": "HELLO",
  "v": "1.0",
  "client_id": "usr_alice",
  "session_token": "jwt_or_sig",
  "device_id": "dev_macbook_01"
}
```

#### 2. `ENVELOPE_SEND` (Outbound Encrypted Payload)
```json
{
  "t": "SEND",
  "mid": "msg_01JB6W8N3V7...",
  "to": "usr_bob",
  "ephemeral": false,
  "payload": {
    "dh_key": "MCowBQYDK2Vu...",
    "iv": "u9x1Qz7VfA...",
    "ciphertext": "8zB2...kQ=="
  }
}
```

#### 3. `ACK` (Receipt Updates)
```json
{
  "t": "ACK",
  "mid": "msg_01JB6W8N3V7...",
  "status": "delivered" // "delivered" = Double Tick | "read" = Blue Tick
}
```

---

## 5. Free-Tier Quota & Unit Economics Analysis

How EdgeRelay guarantees 100% free hosting for up to 50,000 monthly active users:

| Resource Metric | Standard Server / DB Approach | EdgeRelay Architecture | Free Tier Allowance (Cloudflare) |
| :--- | :--- | :--- | :--- |
| **Idle Connection Cost** | $10-$20/month per VPS | **$0.00** (WebSocket Hibernation) | Unlimited concurrent hibernated sockets |
| **Daily Database Writes** | 100k messages = 100k writes (Hits D1 limit) | **0 DB writes** when online; Ephemeral KV on offline | 100,000 write operations / day |
| **Bandwidth (Payloads)** | Server pays for all media egress | Only tiny metadata passes through Edge; media is P2P | Unlimited edge network egress |
| **Cold Start Latency** | 30–60s on Render/Fly free tiers | **<5ms edge execution** globally | 10ms CPU time per request |

---

## 6. Monorepo Structure & Developer Experience (DX)

```
edgerelay/
├── packages/
│   ├── core/                  # Cryptography, Ratchet, Frame Encoders
│   │   ├── src/crypto.ts
│   │   ├── src/framing.ts
│   │   └── src/types.ts
│   │
│   ├── server/                # Edge Broker Template (Cloudflare / Deno)
│   │   ├── src/worker.ts      # Hibernation WebSocket Handler
│   │   ├── src/durable.ts     # Ephemeral Presence & Mailbox Actor
│   │   └── wrangler.toml      # 1-Click deploy config
│   │
│   ├── client/                # Platform-Agnostic Engine (Browser, Node, React Native)
│   │   ├── src/connection.ts  # Auto-reconnecting resilient socket
│   │   ├── src/storage.ts     # Local-first IndexedDB / SQLite abstraction
│   │   └── src/webrtc.ts      # Automatic P2P escalation
│   │
│   └── react/                 # React Hooks & Context Providers
│       ├── src/useEdgeRelay.ts
│       └── src/EdgeRelayProvider.tsx
```

### 60-Second Developer Quickstart

How any developer integrates EdgeRelay into an app:

```tsx
import { EdgeRelayProvider, useChat } from '@edgerelay/react';

// 1. Wrap your root component
function App() {
  return (
    <EdgeRelayProvider endpoint="wss://relay.yourdomain.com">
      <ChatScreen />
    </EdgeRelayProvider>
  );
}

// 2. Use real-time chat with 3 lines of code
function ChatScreen() {
  const { messages, sendMessage, status } = useChat({ withUserId: 'bob' });

  return (
    <div>
      <StatusBadge status={status} /> {/* 'connected' | 'reconnecting' */}
      <MessageList items={messages} />
      <MessageInput onSend={(text) => sendMessage({ text })} />
    </div>
  );
}
```

---

## 7. Open-Source Release Strategy

### 1. Positioning & Taglines
* *"The Open-Source, Serverless WhatsApp Engine"*
* *"Build real-time apps that cost $0 to run until you hit 50,000 users"*
* *"Pusher simplicity with Signal-grade privacy"*

### 2. Target Communities
* **Hacker News (Show HN)**: Focus on the technical achievement of WebSocket Hibernation + Zero-Knowledge store-and-forward.
* **r/selfhosted & r/webdev**: Position as the antidote to expensive SaaS lock-in (Firebase/Pusher).
* **Local-First Community**: Complement tools like ElectricSQL, RxDB, and Automerge.

### 3. Implementation Roadmap
1. **Milestone 1**: Implement EdgeRelay core broker in `Shifttools-signal` with WebSocket Hibernation.
2. **Milestone 2**: Connect `SwiftDrop / Chatter` as the flagship reference client.
3. **Milestone 3**: Extract core logic into `@edgerelay/core` and `@edgerelay/react`.
4. **Milestone 4**: Publish GitHub repository, landing page, and 1-Click Cloudflare Deploy button.
