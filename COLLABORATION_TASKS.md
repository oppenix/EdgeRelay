# 👥 EdgeRelay Team Task Split & Collaboration Guide

> **Core Philosophy**: Clean separation of concerns.  
> **Pream** owns the **Edge Infrastructure & Server Broker** (`pream-work`).  
> **Janardhan** owns the **Client SDK, WebCrypto E2EE Engine & App Integration** (`jana-work`).  
> Both align on the shared protocol contract in `@edgerelay/core`.

---

## 🔀 Active Git Branches

| Developer | Branch Name | Primary Domain | Focus Directory | Dedicated Plan |
| :--- | :--- | :--- | :--- | :--- |
| **Pream** | `pream-work` | Edge Server Broker & Cloudflare Infrastructure | `packages/server/`, `wrangler.toml` | [PREAM_PLAN.md](./PREAM_PLAN.md) |
| **Janardhan** | `jana-work` | Client SDK, Cryptography Engine & React/Chatter | `packages/client/`, `packages/react/` | [JANARDHAN_PLAN.md](./JANARDHAN_PLAN.md) |
| **Shared** | `main` | Production-ready stable codebase | Root & Monorepo coordination | [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md) |

---

## 🚀 Pream's Tasks (`pream-work`)
**Domain**: Cloudflare Workers, Durable Objects, WebSocket Hibernation, and Infrastructure.

- [x] **Task P1: Server Package Scaffold & Configuration**
  - Initialize `packages/server/package.json` and `tsconfig.json`.
  - Configure `wrangler.toml` with Cloudflare Workers + Durable Object bindings (`MAILBOX_DO`).
  - Set up Miniflare / Vitest for local edge testing.

- [x] **Task P2: WebSocket Hibernation Engine**
  - Implement the Worker entrypoint (`src/worker.ts`) handling HTTP upgrade to WebSocket.
  - Implement `ctx.acceptWebSocket(serverSocket)` using the Cloudflare WebSocket Hibernation API.
  - Attach client metadata to sockets via `ws.serializeAttachment()` (survives hibernation with zero RAM).
  - Handle `webSocketMessage` and `webSocketClose` hibernation lifecycle methods.

- [x] **Task P3: Durable Object Mailbox & Presence**
  - Build `src/mailbox.ts` as a stateful Durable Object.
  - Maintain in-memory map of active hibernated WebSockets (Presence system).
  - Fast-path: When recipient is online, stream the encrypted envelope directly in-memory (RAM) with **0 database writes**.

- [x] **Task P4: Ephemeral Store-and-Forward (Offline Queue)**
  - Implement temporary queue in Durable Object storage when recipient is offline.
  - Configure automatic **7-day Time-To-Live (TTL)** alarms for uncollected messages.
  - When recipient connects and sends `HELLO`, batch-drain the pending envelopes.
  - When recipient returns `ACK` (`status: "delivered"`), **immediately delete and purge** the envelope from storage.

- [x] **Task P5: Anti-Abuse, Rate Limiting & 1-Click Deploy**
  - Implement token-bucket rate limiter to prevent denial-of-service on the edge.
  - Add "Deploy to Cloudflare Workers" 1-click button configuration.

---

## 🛡️ Janardhan's Tasks (`jana-work`)
**Domain**: Cryptography, Client SDK, Local-First Storage, React Hooks & Chatter Integration.

- [ ] **Task J1: WebCrypto End-to-End Cryptography Engine**
  - Build `@edgerelay/core/crypto`:
    - X25519 (ECDH) key pair generation and public key serialization.
    - HKDF key derivation functions.
    - AES-256-GCM authenticated encryption & decryption.
    - Double Ratchet state machine (Forward Secrecy + Post-Compromise Security).
  - Unit tests verifying ratchet vectors, skipped message keys, and key healing.

- [ ] **Task J2: Universal Client SDK (`@edgerelay/client`)**
  - Build resilient WebSocket connection manager:
    - Auto-reconnect with exponential backoff and jitter.
    - Heartbeat keepalive (`ping/pong`).
    - Offline outbound queue (buffers outgoing messages if disconnected).
  - Session manager: device fingerprinting, key storage, and ratchet session state.

- [ ] **Task J3: Local-First Storage Driver**
  - Build storage adapter contract (`saveMessage`, `getMessages`, `saveRatchetState`, `loadRatchetState`).
  - Implement browser **IndexedDB** driver (saving complete chat history locally on device so server stores $0).
  - Implement in-memory fallback driver for tests and Node.js.

- [ ] **Task J4: React SDK (`@edgerelay/react`)**
  - Build `EdgeRelayProvider` (singleton client lifecycle context).
  - Create developer-friendly hooks:
    - `useEdgeRelay()`: connection status, latency, reconnect triggers.
    - `useChat(recipientId)`: message stream, send helper, typing indicator, tick states (`✓`, `✓✓`, `✓✓ read`).
    - `usePresence(userIds)`: live online/offline presence updates.

- [ ] **Task J5: Flagship Integration with Chatter**
  - Integrate `@edgerelay/react` into `c:\Users\Janardhan\Documents\SwiftDrop\chatter`.
  - Replace legacy PeerJS / `signal.shifttools.in` dependency with EdgeRelay.
  - Validate real-world performance: instant RAM routing, offline delivery when tab is reopened, and double-tick delivery receipts.

---

## 🤝 Joint Tasks (Pream + Janardhan)

1. **Step 0: Protocol Frame Agreement (`ERWP/1.0`)**
   - Finalize `packages/core/src/protocol/packets.ts` (`HELLO`, `READY`, `SEND`, `DELIVER`, `ACK`, `TYPING`, `SIGNAL_RTC`).
2. **Step 1: First Local Handshake**
   - Pream runs `npx wrangler dev` on port 8787.
   - Janardhan connects `@edgerelay/client` test script to `ws://localhost:8787`.
   - Verify `HELLO` -> `READY` exchange succeeds.
3. **Step 2: Dual-Tab Encrypted Message Test**
   - Open Tab A (Alice) and Tab B (Bob).
   - Exchange encrypted text -> verify zero-knowledge relay -> verify ACK double tick.
4. **Step 3: Open-Source Launch**
   - Code review each other's branches.
   - Merge `pream-work` and `jana-work` into `main`.
   - Release on GitHub & submit "Show HN" to Hacker News!

---

## 🛠️ Git Daily Workflow

### Working on your branch:
```bash
# Pream:
git checkout pream-work
git pull origin pream-work
# ... make commits ...
git push origin pream-work

# Janardhan:
git checkout jana-work
git pull origin jana-work
# ... make commits ...
git push origin jana-work
```

### Syncing with latest `main`:
Whenever `main` gets updated with shared code:
```bash
git checkout <your-branch>
git fetch origin
git merge origin/main
```

### Merging to `main`:
1. Push your branch to GitHub.
2. Open a **Pull Request (PR)** on GitHub targeting `main`.
3. Have your teammate review and approve the PR before merging.
