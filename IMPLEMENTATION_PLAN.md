# Implementation & Open-Source Plan: EdgeRelay

## Executive Overview
**EdgeRelay** is an open-source, serverless-native real-time messaging protocol and framework (`ERWP/1.0`). It delivers **WhatsApp-speed, Signal-grade E2EE privacy, and Pusher-simplicity** on edge infrastructure (Cloudflare Workers / Durable Objects) with **$0/month hosting for up to 50,000 active users**.

This document outlines the end-to-end architecture, monorepo structure, phased implementation steps, and open-source release roadmap.

---

## 1. Monorepo Architecture & Package Layout

We will build EdgeRelay as a TypeScript monorepo using standard workspaces (`pnpm` or `npm`):

```
EdgeRelay/
├── packages/
│   ├── core/                          # @edgerelay/core
│   │   ├── src/
│   │   │   ├── protocol/              # ERWP/1.0 wire frame schemas, packet validation, types
│   │   │   │   ├── packets.ts         # HELLO, READY, SEND, DELIVER, ACK, RTC_SIGNAL, PRESENCE
│   │   │   │   ├── framing.ts         # JSON / binary serializers & parsers
│   │   │   │   └── errors.ts          # Protocol error codes & error frames
│   │   │   ├── crypto/                # WebCrypto Signal-grade cryptography engine
│   │   │   │   ├── keys.ts            # X25519 / ECDH key pair generation, serialization
│   │   │   │   ├── ratchet.ts         # Double Ratchet state machine & forward secrecy
│   │   │   │   ├── cipher.ts          # AES-256-GCM authenticated encryption/decryption
│   │   │   │   └── fingerprint.ts     # Safety numbers / identity fingerprints
│   │   │   └── index.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   │
│   ├── server/                        # @edgerelay/server
│   │   ├── src/
│   │   │   ├── worker.ts              # Entry Worker with WebSocket Hibernation routing
│   │   │   ├── mailbox.ts             # Durable Object: In-Memory Presence & Ephemeral 7-Day TTL Queue
│   │   │   ├── router.ts              # Fast in-RAM packet dispatcher (blind postman)
│   │   │   ├── rate-limiter.ts        # Edge anti-abuse & token bucket rate limiter
│   │   │   └── config.ts              # Environment & quota configuration
│   │   ├── wrangler.toml              # Cloudflare Workers + Durable Objects deploy config
│   │   ├── package.json
│   │   └── tsconfig.json
│   │
│   ├── client/                        # @edgerelay/client
│   │   ├── src/
│   │   │   ├── connection.ts          # Auto-reconnecting WebSocket engine with heartbeat & backoff
│   │   │   ├── session.ts             # Device identity, authentication & ratchet session state
│   │   │   ├── storage/               # Local-first storage abstraction
│   │   │   │   ├── interface.ts       # Storage adapter contract (save, load, prune)
│   │   │   │   ├── indexeddb.ts       # Browser IndexedDB driver (Dexie/IDB)
│   │   │   │   └── memory.ts          # Memory adapter for tests & Node.js
│   │   │   ├── webrtc/                # Opportunistic P2P Escalation
│   │   │   │   ├── peer.ts            # WebRTC RTCPeerConnection & DataChannel manager
│   │   │   │   └── signaling.ts       # ERWP WebRTC signaling bridge (SDP / ICE)
│   │   │   └── client.ts              # Primary EdgeRelayClient class (send, receive, subscribe)
│   │   ├── package.json
│   │   └── tsconfig.json
│   │
│   └── react/                         # @edgerelay/react
│       ├── src/
│       │   ├── EdgeRelayProvider.tsx  # React context provider for client connection
│       │   ├── useEdgeRelay.ts        # Root connection state hook (connected, latency, user)
│       │   ├── useChat.ts             # Conversational hook (messages, typing, read receipts, send)
│       │   ├── usePresence.ts         # Real-time peer online/offline & status hook
│       │   └── useP2PChannel.ts       # Hook for direct P2P data channels (large files, audio/video)
│       ├── package.json
│       └── tsconfig.json
│
├── examples/
│   └── showcase-app/                  # Interactive Next.js/Vite showcase demo
│       ├── src/
│       │   ├── components/            # Dual-pane simulated multi-client chat or live link
│       │   │   ├── ChatWindow.tsx     # Message thread with single/double/blue ticks
│       │   │   ├── P2PTransfer.tsx    # Drag-and-drop zero-server P2P file sender
│       │   │   └── ProtocolVisualizer.tsx # Real-time inspect pane showing encrypted frames & RAM routing
│       │   └── App.tsx
│       └── package.json
│
├── docs/                              # Documentation & Guides
│   ├── protocol-spec.md               # Complete ERWP/1.0 specification
│   ├── deployment.md                  # 1-Click Cloudflare deploy guide
│   └── security.md                    # Cryptographic threat model & zero-knowledge proofs
│
├── .github/
│   └── workflows/
│       ├── ci.yml                     # Lint, typecheck, unit tests
│       └── release.yml                # Automated npm publish & GitHub release
├── README.md                          # World-class open-source README
├── LICENSE                            # MIT or Apache 2.0
└── package.json                       # Monorepo root scripts
```

---

## 2. Core Technical Specifications

### A. Protocol Engine (`ERWP/1.0`)
All frames are typed JSON with low byte overhead.
```mermaid
sequenceDiagram
    autonumber
    actor Alice as Alice (Client A)
    participant Edge as EdgeRelay Broker (CF Worker)
    participant DO as Durable Object (Mailbox / Presence)
    actor Bob as Bob (Client B)

    Alice->>Edge: HELLO { client_id, device_id, session_sig }
    Edge->>DO: Register socket hibernation handle
    DO-->>Edge: Online
    Edge-->>Alice: READY { heartbeat_interval: 30 }

    alt Bob is Online (Fast RAM Path - 0 DB writes)
        Alice->>Edge: SEND { to: "bob", mid: "m_1", payload: E2EE_CIPHER }
        Edge->>DO: Query Bob presence
        DO-->>Bob: Direct RAM Delivery (DELIVER { mid: "m_1", ... })
        Bob->>Edge: ACK { mid: "m_1", status: "delivered" } (Double Tick)
        Edge->>Alice: ACK { mid: "m_1", status: "delivered" }
    else Bob is Offline (Zero-Knowledge Ephemeral Mailbox)
        Alice->>Edge: SEND { to: "bob", mid: "m_2", payload: E2EE_CIPHER }
        Edge->>DO: Store in ephemeral queue (TTL = 7 days)
        Edge-->>Alice: ACK { mid: "m_2", status: "queued" } (Single Tick)
        Note over Bob: Bob connects hours later
        Bob->>Edge: HELLO { client_id: "bob", ... }
        DO->>Bob: Drain Mailbox (DELIVER [ m_2 ])
        Bob->>Edge: ACK { mid: "m_2", status: "delivered" }
        DO->>DO: DELETE m_2 immediately (Purged)
        Edge->>Alice: ACK { mid: "m_2", status: "delivered" }
    end
```

### B. Cryptographic Subsystem (`@edgerelay/core/crypto`)
1. **X25519 (ECDH)**: Ephemeral key negotiation per conversation session.
2. **Double Ratchet**: Every single message derives a new ephemeral symmetric key using HKDF-SHA256 (KDF chain). Once used, the key is wiped from memory (Forward Secrecy + Post-Compromise Security).
3. **AES-256-GCM**: Authenticated encryption of the message payload and attachments. The server only sees base64 ciphertext and delivery metadata (`to`, `mid`, `timestamp`).

### C. Server Broker (`@edgerelay/server`)
- Utilizes **Cloudflare Workers WebSocket Hibernation API**:
  - `server.acceptWebSocket()` assigns the socket.
  - Sockets hibernate in the Cloudflare edge mesh; zero CPU / RAM cost when idle.
  - Wakes on incoming message in `<3ms`, routes packet, and resumes hibernation.
- **Durable Object Mailbox**:
  - Acts as the localized edge coordinator for users.
  - Keeps in-memory maps of active hibernated WebSockets.
  - Manages ephemeral queues using DO storage with alarms for automatic 7-day TTL cleanup.

### D. Client SDK & React (`@edgerelay/client` & `@edgerelay/react`)
- **Resilient Connection**: Handles edge migration, Wi-Fi to cellular switches, exponential backoff, and queued offline outbound messages.
- **Local-First Storage**: Messages are committed directly to IndexedDB on the device. History is never lost even though the server stores nothing long-term.
- **WebRTC Escalation**: Small messages, voice notes, and read receipts flow through the WebSocket. When files exceed 10MB or a live call starts, ERWP automatically passes SDP/ICE candidates to open an encrypted WebRTC DataChannel / MediaStream directly between peers.

---

## 3. Phased Implementation Roadmap

### Phase 1: Monorepo Foundation & Core Protocol (`@edgerelay/core`)
- Set up root repository workspace with TypeScript, ESLint, and Vitest.
- Define ERWP/1.0 packet schemas, type definitions, and serialization (`src/protocol/`).
- Build WebCrypto cryptographic library:
  - X25519 key generation & serialization
  - HKDF derivation
  - AES-256-GCM encryption/decryption
  - Symmetric key ratchet state machine
- Comprehensive unit test suite for cryptographic vectors and packet framing.

### Phase 2: Edge Broker with WebSocket Hibernation (`@edgerelay/server`)
- Scaffold Cloudflare Worker with `wrangler.toml` and TypeScript support.
- Implement WebSocket Hibernation handlers (`fetch`, `webSocketMessage`, `webSocketClose`).
- Implement Durable Object `Mailbox`:
  - Active connection registry (client ID + device ID -> hibernated WebSocket)
  - Ephemeral message queue with automatic 7-day TTL cleanup
  - Instant dispatch & drain on connection
  - ACK processing and immediate queue purging
- Rate limiter & origin verification for public deployments.

### Phase 3: Universal Client SDK (`@edgerelay/client`)
- Resilient WebSocket connection manager with auto-reconnect, exponential backoff, and ping/pong keepalives.
- Local-first IndexedDB storage driver (storing conversations, messages, ratchet sessions, delivery states).
- E2EE envelope wrapper and ratchet coordinator.
- WebRTC signaling adapter for peer-to-peer data channel upgrades.
- End-to-end integration tests (simulating two clients exchanging E2EE messages through the broker).

### Phase 4: React Library & Developer Experience (`@edgerelay/react`)
- `EdgeRelayProvider`: Context wrapper managing singleton client lifecycle.
- Hooks:
  - `useEdgeRelay()`: Connection status, network latency, device management.
  - `useChat(recipientId)`: Sent/received messages, typing state, read receipt toggles, send helpers.
  - `usePresence(userIds)`: Real-time online/offline presence updates.
  - `useP2PChannel(peerId)`: WebRTC data channel hook for high-bandwidth direct transfers.

### Phase 5: Interactive Showcase Web App (`examples/showcase-app`)
- A premier, glassmorphic demo application:
  - Split-screen view allowing users to chat between two local virtual personas ("Alice" and "Bob") or generate a shareable room link for cross-device testing.
  - Live **Protocol Inspector drawer**: shows the exact raw ERWP packets, encrypted ciphertexts, and edge routing metrics (RAM vs Ephemeral Mailbox).
  - P2P direct file drop demonstration (transferring files without touching the server).

### Phase 6: Open-Source Launch & Community Assets
- **README.md Overhaul**:
  - Hero banner, interactive badges, feature summary.
  - Interactive architecture sequence diagrams.
  - Feature matrix comparing EdgeRelay vs Pusher, Firebase, Matrix, and LiveKit.
  - "Deploy to Cloudflare Workers" 1-click button.
  - 60-second quickstart code snippets.
- **Documentation**:
  - `docs/protocol-spec.md` for standard compliance.
  - `docs/deployment.md` with step-by-step free-tier setup.
- **Open-Source Governance**:
  - MIT License.
  - `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and GitHub Issue templates.
  - GitHub Actions CI for multi-platform tests and automated releases.

---

## 4. Verification & Testing Strategy

| Level | Component | Test Target |
| :--- | :--- | :--- |
| **Unit Tests** | `@edgerelay/core` | Cryptographic ratchet vector compliance, forward secrecy test, packet frame validation |
| **Broker Tests** | `@edgerelay/server` | Miniflare/Vitest Cloudflare Worker test: hibernation lifecycle, presence, ephemeral TTL purge |
| **Integration** | `@edgerelay/client` | Dual-client communication test: Online RAM transfer, Offline Mailbox drain, Double/Blue ticks |
| **Browser E2E** | `showcase-app` | Cross-tab IndexedDB persistence, live message exchange, WebRTC P2P escalation |
