<div align="center">

<!-- Optional: add a banner at assets/banner.png (1280x640) and uncomment
<img src="./assets/banner.png" alt="EdgeRelay" width="100%" />
-->

# ⚡ EdgeRelay

### Serverless, end-to-end encrypted messaging for the edge

*Add real-time chat to your app without running a chat server.*

<br />

[![npm core](https://img.shields.io/npm/v/@edgerelay/core?style=for-the-badge&logo=npm&label=core)](https://www.npmjs.com/package/@edgerelay/core)
[![npm react](https://img.shields.io/npm/v/@edgerelay/react?style=for-the-badge&logo=npm&label=react)](https://www.npmjs.com/package/@edgerelay/react)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=for-the-badge)](LICENSE)
[![Protocol](https://img.shields.io/badge/Protocol-ERWP%2F1.0-10b981?style=for-the-badge)](./docs/protocol.md)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

<br />

[**Features**](#-features) · [**How it works**](#-how-it-works) · [**Quickstart**](#-quickstart) · [**Self-hosting**](#-self-hosting) · [**Packages**](#-packages) · [**Security**](#-security) · [**Docs**](#-documentation)

<br />

Built by [**ShiftTools**](https://shifttools.in) & [**NexaTools**](https://nexatools.in)  ·  🟢 In production at [**Kerlis**](https://kerlis.shifttools.in)

</div>

<br />

---

## 🧭 What is EdgeRelay?

EdgeRelay is an open-source toolkit for **real-time, end-to-end encrypted messaging**. Deploy a tiny relay to Cloudflare Workers (or run a standalone Node.js relay anywhere), then use the client SDK and React hooks in your frontend.

The relay is a **blind postman**. It routes encrypted envelopes and holds undelivered ones for a short time. It never stores chat history and cannot read your messages.

<table>
<tr>
<td width="33%" valign="top">

**🔐 Private by design**

Messages are encrypted on the device with the Double Ratchet. The server only ever sees ciphertext.

</td>
<td width="33%" valign="top">

**💸 Built to be cheap**

Designed to minimize compute and storage by hibernating idle sockets on Workers, with no database write when both peers are online.

</td>
<td width="33%" valign="top">

**🏠 Yours to host**

No vendor lock-in. Run it on Cloudflare, a VPS, Render, or your own laptop.

</td>
</tr>
</table>

---

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### 🔒 Security
- **Double Ratchet E2EE** on the WebCrypto API (ECDH P-256 + HKDF-SHA256 + AES-256-GCM)
- **Forward secrecy** and **post-compromise security**
- **Safety fingerprints** from persistent non-extractable identity keys, with a `safetyNumberChanged` warning if a contact's key changes
- **Optional `AUTH_SECRET`** to lock down your relay
- **Per-client token-bucket rate limiting**

</td>
<td width="50%" valign="top">

### ⚡ Messaging
- **Instant delivery** over WebSockets (64 KB max frame size)
- **Delivery and read receipts** (✓ ✓✓ blue ✓✓)
- **Typing indicators and presence**
- **Group chat** support (`ERWP-GROUP/0.1`)
- **Offline delivery** through a 7-day ephemeral mailbox

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🧱 Architecture
- **WebSocket Hibernation**: idle sockets hibernate on Cloudflare Workers
- **Zero-knowledge store-and-forward**: purged on acknowledgment
- **Local-first history** in IndexedDB (in-memory fallback in Node.js)
- **Two hosting modes**: Cloudflare Worker or standalone Node.js

</td>
<td width="50%" valign="top">

### 🧑‍💻 Developer experience
- **React hooks**: `useChat`, `usePresence`, `useGroupChat`, `useP2PChannel`
- **TypeScript-first** with built `dist/` JS and `.d.ts` definitions
- **WebRTC P2P channels**: large files and binary data go direct over DataChannels
- **Interactive web demo** with a live protocol inspector

</td>
</tr>
</table>

---

## 🔬 How it works

```mermaid
flowchart LR
    A["👤 Alice<br/>(encrypts on device)"] -- "encrypted envelope" --> R{{"⚡ EdgeRelay<br/>blind postman"}}
    R -- "online: direct stream" --> B["👤 Bob<br/>(decrypts on device)"]
    R -. "offline: hold up to 7 days" .-> M[("📬 Ephemeral<br/>mailbox")]
    M -. "on reconnect, then delete" .-> B
    A <-. "large files / data: WebRTC P2P" .-> B
```

| Situation | What happens |
| :--- | :--- |
| 🟢 **Recipient online** | The envelope is routed straight from socket to socket. No database write. |
| 🟡 **Recipient offline** | The encrypted envelope waits in a mailbox with a **7-day TTL**. |
| ✅ **Delivered** | Once the recipient acknowledges it, the envelope is **deleted**. |
| 📁 **Large files / data** | Negotiated via `SIGNAL_RTC` through the relay, then sent **peer-to-peer** over a WebRTC DataChannel (WebSocket frames cap at 64 KB). |

<details>
<summary><b>📨 See the full message flow (sequence diagram)</b></summary>

<br />

```mermaid
sequenceDiagram
    autonumber
    actor Alice as Alice (Client A)
    participant Edge as EdgeRelay Broker
    participant Mailbox as Ephemeral Mailbox (7-day TTL)
    actor Bob as Bob (Client B)

    Alice->>Edge: HELLO { client_id, device_id }
    Edge-->>Alice: READY { heartbeat_interval: 30 }

    Note over Alice, Bob: Bob is offline
    Alice->>Edge: SEND { to: "bob", mid: "m_101", payload: E2EE_CIPHER }
    Edge-->>Alice: ACK { mid: "m_101", status: "stored" }
    Edge->>Mailbox: PUT { recipient: "bob", mid: "m_101", ttl: 604800 }

    Note over Bob: Bob connects
    Bob->>Edge: HELLO { client_id: "bob", device_id }
    Edge->>Mailbox: DRAIN { recipient: "bob" }
    Mailbox-->>Edge: [ ENVELOPE { mid: "m_101", ... } ]
    Edge->>Bob: DELIVER { mid: "m_101", payload: E2EE_CIPHER }
    Bob->>Edge: ACK { mid: "m_101", status: "delivered" }
    Edge->>Mailbox: DELETE { mid: "m_101" }
    Edge->>Alice: ACK { mid: "m_101", status: "delivered" }

    Note over Bob: Bob reads the chat
    Bob->>Edge: ACK { mid: "m_101", status: "read" }
    Edge->>Alice: ACK { mid: "m_101", status: "read" }
```

The full protocol (`ERWP/1.0` & `ERWP-GROUP/0.1`) is documented in [docs/protocol.md](./docs/protocol.md).

</details>

---

## 🚀 Quickstart

**1. Install**

```bash
npm install @edgerelay/react @edgerelay/client @edgerelay/core
```

**2. Add the provider and a chat screen**

```tsx
import { EdgeRelayProvider, useChat } from '@edgerelay/react';

export function App() {
  return (
    <EdgeRelayProvider endpoint="wss://relay.yourdomain.workers.dev">
      <ChatScreen />
    </EdgeRelayProvider>
  );
}

export function ChatScreen() {
  const { messages, sendMessage, status, isTyping } = useChat({ withUserId: 'bob' });

  return (
    <div>
      <div>Status: {status}</div>

      {messages.map((m) => (
        <div key={m.id} className={m.isSelf ? 'outgoing' : 'incoming'}>
          <p>{m.text}</p>
          <span>{m.status === 'read' ? '✓✓ (Read)' : m.status === 'delivered' ? '✓✓' : '✓'}</span>
        </div>
      ))}

      {isTyping && <div>Bob is typing...</div>}
      <button onClick={() => sendMessage({ text: 'Hey Bob!' })}>Send</button>
    </div>
  );
}
```

**3. Run a relay**: see [Self-hosting](#-self-hosting) below or [docs/getting-started.md](./docs/getting-started.md).

---

## 🏠 Self-hosting

EdgeRelay is self-hosted. There is **no shared public relay**: you run your own and you control your data.

| | ☁️ Cloudflare Worker | 🖥️ Standalone Node.js |
| :--- | :--- | :--- |
| **Best for** | Global edge, hibernating sockets | Quick start, no card needed |
| **Runs on** | Cloudflare Workers + Durable Objects | Any VPS, Render, Hugging Face Spaces, your laptop |
| **Setup** | Deploy with `wrangler` | `npm run standalone` |
| **Guide** | [docs/deploy-cloudflare.md](./docs/deploy-cloudflare.md) | [docs/deploy-standalone.md](./docs/deploy-standalone.md) |

**Standalone relay**

```bash
# From the repository root (default port 3000)
npm run standalone

# Custom port
PORT=9000 npm run standalone

# Protect the relay with a secret (Authorization: Bearer header)
AUTH_SECRET=your-long-random-secret npm run standalone
```

> [!IMPORTANT]
> **You host it, you are responsible for it.** If your relay is reachable from the public internet, set `AUTH_SECRET`.

> [!NOTE]
> The Cloudflare Worker uses Durable Objects. Check Cloudflare's current plan requirements and limits before deploying.

---

## 📦 Packages

| Package | What it does | npm |
| :--- | :--- | :--- |
| 🧩 [`@edgerelay/core`](./packages/core) | Protocol schemas (`ERWP/1.0`), Double Ratchet, framing | [![npm](https://img.shields.io/npm/v/@edgerelay/core?logo=npm)](https://www.npmjs.com/package/@edgerelay/core) |
| 🛰️ [`@edgerelay/server`](./packages/server) | Cloudflare Worker broker and standalone Node relay, with ephemeral mailbox | [![npm](https://img.shields.io/npm/v/@edgerelay/server?logo=npm)](https://www.npmjs.com/package/@edgerelay/server) |
| 📱 [`@edgerelay/client`](./packages/client) | Client SDK: IndexedDB storage, reconnects, WebRTC signaling | [![npm](https://img.shields.io/npm/v/@edgerelay/client?logo=npm)](https://www.npmjs.com/package/@edgerelay/client) |
| ⚛️ [`@edgerelay/react`](./packages/react) | React provider and hooks | [![npm](https://img.shields.io/npm/v/@edgerelay/react?logo=npm)](https://www.npmjs.com/package/@edgerelay/react) |
| 🎮 [`examples/web-demo`](./examples/web-demo) | Interactive dual-pane demo with a live protocol inspector | not published |

---

## 🛡️ Security

| | |
| :--- | :--- |
| 🔐 **End-to-end encrypted** | The relay sees only ciphertext and routing metadata (who talks to whom, and when). |
| 🔑 **`AUTH_SECRET`** | When set, only clients with a valid token can connect. When unset, the standalone relay is open and prints a startup warning (the Worker does not print a startup warning). |
| 🚦 **Rate limiting** | Per-client token-bucket limiting on both the Worker and the standalone server. |

> [!WARNING]
> **Not independently audited.** The protocol and Double Ratchet implementation have **not been reviewed by an external security auditor**. Use it at your own risk.

> [!NOTE]
> **Token in the URL (Worker).** Browsers cannot set custom headers on a WebSocket, so the Worker also accepts the token as a `?token=` query parameter (standalone rejects `?token=`). Use a long random secret, rotate it if it leaks, and avoid logging full request URLs.

Found a vulnerability? Please report it privately. See [SECURITY.md](./SECURITY.md).

---

## 🗺️ Roadmap

- [ ] Move Worker authentication into the `HELLO` frame, so no secrets travel in URLs
- [ ] Switch clients to send `session_token` (servers already accept both names)
- [ ] One-click "Deploy to Cloudflare" button
- [ ] External security review of the encryption layer

Have an idea? [Open an issue](https://github.com/preamruthish/EdgeRelay/issues).

---

## 📚 Documentation

| | |
| :--- | :--- |
| 🚀 [Getting started](./docs/getting-started.md) | Install published packages, run a relay, and send a message |
| ☁️ [Deploy: Cloudflare Worker](./docs/deploy-cloudflare.md) | `wrangler.toml`, Durable Object bindings, `AUTH_SECRET`, open mode |
| 🖥️ [Deploy: Standalone Node.js](./docs/deploy-standalone.md) | Env vars, `/health`, rate limits, mailbox, Docker, hosting notes |
| 📱 [Client SDK API](./docs/client-api.md) | Every export of `@edgerelay/client`, storage adapters, events, limits |
| ⚛️ [React hooks](./docs/react-hooks.md) | Every export of `@edgerelay/react` with type-checked examples |
| 🛡️ [Security model](./docs/security-model.md) | Primitives, threat model, TOFU, `AUTH_SECRET`, known limitations |
| 📐 [Protocol spec (`ERWP/1.0`)](./docs/protocol.md) | Implemented wire frames, `ERWP-GROUP/0.1`, field details |
| ❓ [FAQ](./docs/faq.md) | Offline delivery, multi-device, groups, file sizes, rotation, more |
| 🔒 [Security policy](./SECURITY.md) | How to report vulnerabilities |
| 🤝 [Contributing guide](./CONTRIBUTING.md) | How to set up, test and submit changes |

---

## 🤝 Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](./CONTRIBUTING.md) and the [Code of Conduct](./CODE_OF_CONDUCT.md), and open an issue before starting large changes.

```bash
git clone https://github.com/preamruthish/EdgeRelay.git
cd EdgeRelay
npm ci
npm test
```

---

## 🌐 Used in production

EdgeRelay powers [**Kerlis**](https://kerlis.shifttools.in), a messaging app by [ShiftTools](https://shifttools.in).
It is maintained by the team behind [ShiftTools](https://shifttools.in) and [NexaTools](https://nexatools.in).

---

<div align="center">

**[MIT](./LICENSE)** licensed

⚡ Made by [ShiftTools](https://shifttools.in) · [NexaTools](https://nexatools.in) · [Kerlis](https://kerlis.shifttools.in)

⭐ *If EdgeRelay helps you, give it a star. It helps others find it.*

</div>
