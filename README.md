<div align="center">

# ⚡ EdgeRelay

### WhatsApp speed. Signal privacy. Pusher simplicity.
**100% Serverless Real-Time Messaging at $0/month.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Protocol: ERWP/1.0](https://img.shields.io/badge/Protocol-ERWP%2F1.0-emerald.svg)](./edgerelay_architecture_spec.md)
[![Edge: Cloudflare Workers](https://img.shields.io/badge/Edge-Cloudflare%20Workers-orange.svg)](https://workers.cloudflare.com/)
[![E2EE: Double Ratchet](https://img.shields.io/badge/E2EE-Double%20Ratchet-purple.svg)](./edgerelay_architecture_spec.md)

<p align="center">
  <a href="#-the-4-architectural-breakthroughs">Breakthroughs</a> •
  <a href="#-architecture--protocol-flow">Architecture</a> •
  <a href="#-quickstart">Quickstart</a> •
  <a href="#-monorepo-structure">Monorepo</a> •
  <a href="#-roadmap">Roadmap</a> •
  <a href="./edgerelay_architecture_spec.md">Full Architecture Spec</a> •
  <a href="./IMPLEMENTATION_PLAN.md">Master Plan</a> •
  <a href="./PREAM_PLAN.md">Pream's Plan</a> •
  <a href="./JANARDHAN_PLAN.md">Janardhan's Plan</a> •
  <a href="./COLLABORATION_TASKS.md">Team Tasks</a>
</p>

</div>

---

## 📌 Executive Summary

Any developer looking to add real-time messaging to an app faces an agonizing choice:
- **Centralized VPS (Node.js / Erlang)**: $10–$50/mo minimum hosting, idle connection RAM bloat, manual server maintenance.
- **Pure P2P (WebRTC)**: Fragile on mobile, drains battery, fails completely when a peer is offline.
- **Commercial BaaS (Pusher / Ably / PubNub)**: Extreme vendor lock-in, proprietary protocols, and bills skyrocketing into $50–$500/mo.

**EdgeRelay is the open-source, serverless antidote.**

It combines **Edge WebSocket Hibernation**, **Ephemeral Zero-Knowledge Mailboxes**, and **Local-First Client Storage** to deliver instant messaging at scale with **zero permanent database costs** and **zero server maintenance** — supporting up to **50,000 active users 100% free**.

---

## 🚀 The 4 Architectural Breakthroughs

### 1. Edge WebSocket Hibernation (Zero Idle Compute Cost)
* Built natively on the **Cloudflare Workers WebSocket Hibernation API**.
* When connections sit idle, the edge server uses **0 CPU and 0 RAM**.
* When a message packet arrives, the edge wakes up in **<3ms**, routes the packet, and immediately goes back to sleep.

### 2. Zero-Knowledge Ephemeral Store-and-Forward
* **The server never stores chat history.**
  * **Peer Online**: Directly streamed through edge RAM from socket to socket in **<30ms** (0 database reads or writes).
  * **Peer Offline**: Stored in an ephemeral queue with a strict 7-day Time-to-Live (TTL).
  * **On Reconnect**: Instant dump to recipient, and upon receiving an `ACK` receipt, the server **immediately purges the envelope**.
* All persistent history lives purely in the user's local device (**IndexedDB** on web, **SQLite** on mobile).

### 3. Signal-Grade End-to-End Encryption (E2EE)
* The edge server operates strictly as a **blind postman**.
* Every message envelope is secured using the **Double Ratchet Algorithm** (via standard WebCrypto API):
  * **Forward Secrecy**: Past messages remain encrypted even if a key is compromised.
  * **Post-Compromise Security**: Self-heals on the next message exchange.

### 4. Hybrid Auto-Upgrade (P2P Media Escalation)
* Text, audio notes, read receipts, and typing indicators stream over resilient WebSocket.
* Heavy media (>10MB) and audio/video calls automatically negotiate WebRTC ICE candidates through the WebSocket and escalate to **direct peer-to-peer data channels**, bypassing the server completely.

---

## 📐 Architecture & Protocol Flow

```mermaid
sequenceDiagram
    autonumber
    actor Alice as Alice (Client A)
    participant Edge as EdgeRelay Broker (Edge Worker)
    participant Mailbox as Ephemeral Mailbox (7-Day TTL)
    actor Bob as Bob (Client B)

    Alice->>Edge: HELLO { client_id, device_id }
    Edge-->>Alice: READY { heartbeat_interval: 30 }

    Note over Alice, Bob: Bob is Offline
    Alice->>Edge: SEND { to: "bob", mid: "m_101", payload: E2EE_CIPHER }
    Edge-->>Alice: ACK { mid: "m_101", status: "stored" } (Single Tick)
    Edge->>Mailbox: PUT { recipient: "bob", mid: "m_101", ttl: 604800 }

    Note over Bob: Bob connects
    Bob->>Edge: HELLO { client_id: "bob", device_id }
    Edge->>Mailbox: DRAIN { recipient: "bob" }
    Mailbox-->>Edge: [ ENVELOPE { mid: "m_101", ... } ]
    Edge->>Bob: DELIVER { mid: "m_101", data: E2EE_CIPHER }
    Bob->>Edge: ACK { mid: "m_101", status: "delivered" } (Double Tick)
    Edge->>Mailbox: DELETE { mid: "m_101" }
    Edge->>Alice: ACK { mid: "m_101", status: "delivered" }

    Note over Bob: Bob reads the chat
    Bob->>Edge: ACK { mid: "m_101", status: "read" } (Blue Tick)
    Edge->>Alice: ACK { mid: "m_101", status: "read" }
```

---

## ⚡ 60-Second Quickstart

```tsx
import { EdgeRelayProvider, useChat } from '@edgerelay/react';

// 1. Wrap your application with the provider
export function App() {
  return (
    <EdgeRelayProvider endpoint="wss://relay.yourdomain.workers.dev">
      <ChatScreen />
    </EdgeRelayProvider>
  );
}

// 2. Chat with 3 lines of code
export function ChatScreen() {
  const { messages, sendMessage, status, isTyping } = useChat({ withUserId: 'bob' });

  return (
    <div>
      <div className="status">Status: {status}</div>
      <div className="messages">
        {messages.map((m) => (
          <div key={m.id} className={m.isSelf ? 'outgoing' : 'incoming'}>
            <p>{m.text}</p>
            <span>{m.status === 'read' ? '✓✓ (Read)' : m.status === 'delivered' ? '✓✓' : '✓'}</span>
          </div>
        ))}
      </div>
      {isTyping && <div className="typing">Bob is typing...</div>}
      <button onClick={() => sendMessage({ text: 'Hey Bob!' })}>Send</button>
    </div>
  );
}
```

### 🖥️ Zero-Card Standalone Relay (Node.js)

If you don't want to use Cloudflare or don't have a credit card for Durable Objects, run our ultra-lightweight standalone relay (runs 24/7 free on Hugging Face Spaces, Render, or any VPS/local machine):

```bash
# Run from repository root (starts on port 3000 by default)
npm run standalone

# Recommended for public deployments: set AUTH_SECRET and PORT
PORT=9000 AUTH_SECRET=your-strong-random-secret npm run standalone
```
* **Memory footprint**: ~25MB RAM
* **Card requirement**: **$0 / No card needed**
* **Features**: Full ERWP/1.0 + ERWP-GROUP/0.1 protocol, fast-path RAM routing, 7-day ephemeral mailbox store-and-forward, shared token-bucket rate limiting, and `AUTH_SECRET` enforcement via `Authorization: Bearer <secret>`.

---

## 🛠️ Self-Hosting & Security

> **You host it, you are responsible for it. Set `AUTH_SECRET` if your relay is public.**

EdgeRelay is 100% open-source and self-hosted; there is no centralized EdgeRelay cloud.

### Option A: Cloudflare Worker + Durable Objects
```bash
cd packages/server
npx wrangler secret put AUTH_SECRET
npm run deploy
```
Set `ALLOWED_ORIGINS` in `wrangler.toml` to restrict browser origins in production.

### Option B: Standalone Node.js Relay
```bash
PORT=8787 AUTH_SECRET="$(openssl rand -hex 32)" npm run standalone
```
- **`AUTH_SECRET` behavior**:
  - When **set**, `StandaloneRelayServer` requires `Authorization: Bearer <secret>` on the WebSocket upgrade request and compares it in constant time. Query-string tokens (`?token=...`) are **rejected** on the standalone server to prevent leaking secrets in proxy/access logs.
  - On the **Cloudflare Worker**, `?token=` is currently still accepted alongside `Authorization: Bearer <secret>` for browser WebSocket compatibility (browsers cannot set custom `Authorization` headers during WebSocket upgrade). If you use `?token=` on a Worker:
    - Use a **long, cryptographically random secret** (e.g., `openssl rand -hex 32` — at least 256 bits).
    - **Rotate** `AUTH_SECRET` periodically and immediately if you suspect exposure.
    - **Do not log full request URLs** in proxies, Workers logs, analytics, or error trackers.
  - When **unset**, the relay stays open for local development and prints a startup warning.
- **Cryptography audit disclaimer**: EdgeRelay's protocol (`ERWP/1.0`) and Double Ratchet implementation have **not been independently audited by a third-party security firm**. Use at your own risk and evaluate thoroughly before deploying for high-stakes or regulated workloads.
- **Rate limiting**: Both the Cloudflare Worker and standalone server share `TokenBucketRateLimiter` (`packages/server/src/rate-limiter.ts`). Excess frames receive `ERROR { code: "RATE_LIMITED" }` and recover automatically after the refill window.
- **Protocol auth field names**: The canonical `HELLO` authentication field is `session_token`. For backward compatibility, both `parsePacket` (`@edgerelay/core`) and `parseInboundPacket` (`@edgerelay/server`) accept both `session_token` and the legacy `token` field on receive. (Existing clients currently transmit `token` on the wire so older relays keep working.)
- **Identity keys & Safety Fingerprints**: On first run, each client generates a persistent **non-extractable** ECDH P-256 identity key pair stored in IndexedDB (`identities` store, DB schema v2). `getSafetyFingerprint(peerId)` derives the 60-digit safety number **strictly** from both peers' long-term identity public keys (never from ephemeral ratchet keys or `rk`). Subscribe to `client.onSafetyNumberChanged(event)` to alert users on TOFU key changes.

See [SECURITY.md](./SECURITY.md) for private vulnerability reporting.

---

## 📦 Monorepo Packages

| Package | Description | Status |
| :--- | :--- | :--- |
| [`@edgerelay/core`](./packages/core) | Protocol schemas (`ERWP/1.0` + `ERWP-GROUP/0.1`), WebCrypto Double Ratchet, 60-digit safety fingerprints, framing | Complete |
| [`@edgerelay/server`](./packages/server) | Cloudflare Worker edge broker with WebSocket Hibernation, Ephemeral Mailbox, Group Fan-Out & Standalone Node.js Relay | Complete |
| [`@edgerelay/client`](./packages/client) | Resilient universal client SDK (IndexedDB/Memory local-first storage, WebRTC P2P signaling & chunked file transfer) | Complete |
| [`@edgerelay/react`](./packages/react) | React hooks & context providers (`useChat`, `useGroupChat`, `usePresence`, `useP2PChannel`, `useEdgeRelay`) | Complete |
| [`examples/web-demo`](./examples/web-demo) | Interactive dual-pane web demo with live Double Ratchet encryption & protocol inspector | Complete |

---

## 📊 Economics: Free-Tier Quota Comparison

| Metric | Traditional Server (Node/Go) | EdgeRelay Architecture | Cloudflare Free Allowance |
| :--- | :--- | :--- | :--- |
| **Idle Sockets** | 10k connections = ~2GB RAM ($20/mo) | **$0.00** (Hibernation) | Unlimited hibernated connections |
| **Daily DB Writes** | 100k messages = 100k DB writes | **0 DB writes** (RAM stream) | 100k writes / day (only for offline queues) |
| **Media Egress** | Heavy egress bills ($0.09/GB) | **$0.00** (WebRTC P2P direct) | Unlimited edge network egress |
| **Cold Starts** | 30s-60s on free tiers | **<5ms globally** | 10ms CPU time / request |

---

## 🗺️ Roadmap & Implementation

See our complete [Architecture Specification](./edgerelay_architecture_spec.md) and detailed [Implementation Plan](./IMPLEMENTATION_PLAN.md).

- [x] **Phase 1**: Monorepo setup, `@edgerelay/core` protocol framing (`ERWP/1.0` + `ERWP-GROUP/0.1`), WebCrypto Double Ratchet & safety fingerprints.
- [x] **Phase 2**: `@edgerelay/server` Cloudflare Worker broker with WebSocket Hibernation, Durable Object Mailbox, Group Broadcast Engine & zero-card standalone Node.js relay.
- [x] **Phase 3**: `@edgerelay/client` universal SDK with IndexedDB/Memory storage and WebRTC P2P auto-escalation.
- [x] **Phase 4**: `@edgerelay/react` context provider and hooks (`useChat`, `useGroupChat`, `usePresence`, `useP2PChannel`).
- [x] **Phase 5**: Interactive web demo (`examples/web-demo`) with live protocol inspector.
- [ ] **Phase 6**: Open-source launch, npm publish, and 1-Click Cloudflare deploy.

---

## 📄 License

EdgeRelay is licensed under the [MIT License](./LICENSE).
