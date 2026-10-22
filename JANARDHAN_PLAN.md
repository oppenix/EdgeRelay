# 🛡️ EdgeRelay: Janardhan's Implementation Plan
## Track: WebCrypto Double Ratchet, Universal Client SDK, React Hooks & Chatter Integration
**Git Branch**: `jana-work`  
**Primary Directories**: `packages/core/crypto/`, `packages/client/`, `packages/react/`, and `SwiftDrop/chatter/`  
**Tech Stack**: TypeScript, WebCrypto API, IndexedDB (Dexie/IDB), React 18+  

---

## 📌 Executive Role & Mission
Janardhan owns the **End-to-End Cryptography Engine, Client SDK, Local-First Storage, React Integration, and Chatter Flagship Migration**.

Your objective is to guarantee that the server operates strictly as a **"blind postman"** with Signal-grade forward secrecy, messages persist reliably on user devices with **$0 cloud database costs**, and developers can integrate EdgeRelay with **3 lines of React code** (starting with Chatter).

---

## 🏛️ Architectural Blueprint

```mermaid
graph TD
    UI[Chatter UI / React Component] -->|useChat Hook| ReactSDK[@edgerelay/react]
    ReactSDK --> Client[@edgerelay/client Engine]
    
    subgraph Client Architecture
        Conn[Resilient WebSocket Manager]
        Queue[Outbound Offline Queue]
        Crypto[WebCrypto Double Ratchet Engine]
        Storage[Local-First IndexedDB Storage]
        WebRTC[Opportunistic P2P Escalation]
    end
    
    Client --> Conn
    Client --> Queue
    Client --> Crypto
    Client --> Storage
    Client --> WebRTC
    
    Crypto -->|AES-256-GCM Ciphertext| Conn
    Conn -->|WSS Connection| EdgeServer[EdgeRelay Cloudflare Broker]
    Storage -->|Permanent History| Disk[(User Device Disk: IndexedDB)]
```

---

## 📂 Deliverables & File Structure

```
packages/
├── core/
│   └── src/
│       └── crypto/
│           ├── keys.ts            # X25519 / ECDH key generation, export & import
│           ├── ratchet.ts         # Double Ratchet state machine & KDF chains
│           ├── cipher.ts          # AES-256-GCM envelope encrypt & decrypt
│           └── index.ts
├── client/
│   ├── src/
│   │   ├── connection.ts          # Resilient auto-reconnect socket with backoff & jitter
│   │   ├── session.ts             # Device identity, authentication & ratchet session state
│   │   ├── storage/
│   │   │   ├── interface.ts       # Storage adapter contract
│   │   │   ├── indexeddb.ts       # Browser IndexedDB driver
│   │   │   └── memory.ts          # In-memory storage for tests & Node.js
│   │   ├── webrtc/
│   │   │   ├── peer.ts            # WebRTC RTCPeerConnection & DataChannel manager
│   │   │   └── signaling.ts       # ERWP WebRTC signaling bridge (SDP / ICE)
│   │   └── client.ts              # Primary EdgeRelayClient class
│   ├── package.json
│   └── tsconfig.json
└── react/
    ├── src/
    │   ├── EdgeRelayProvider.tsx  # React Context Provider
    │   ├── useEdgeRelay.ts        # Connection & identity status hook
    │   ├── useChat.ts             # Conversational hook (messages, typing, ticks, send)
    │   ├── usePresence.ts         # Online/offline peer tracking hook
    │   └── index.ts
    ├── package.json
    └── tsconfig.json
```

---

## 🔨 Detailed Step-by-Step Implementation

### Step 1: WebCrypto Double Ratchet Cryptographic Engine (`packages/core/crypto/`)
1. **Key Generation (`keys.ts`)**:
   - Use `crypto.subtle.generateKey()` with `ECDH` (P-256 or X25519 if supported in target runtime).
   - Export public keys to raw/base64 strings for ERWP packet handshakes.
2. **KDF Chain & Ratchet (`ratchet.ts`)**:
   - Implement symmetric KDF ratchet using `HKDF-SHA256`:
     - Input: current chain key.
     - Outputs: next chain key + 256-bit message encryption key.
   - Wipe used message keys from memory immediately after encryption/decryption (guaranteeing **Forward Secrecy**).
   - Implement skipped keys table (handling out-of-order message arrivals).
3. **Authenticated Encryption (`cipher.ts`)**:
   - Encrypt payload using `AES-256-GCM` with a 96-bit random IV.
   - Package into unreadable base64 ciphertext for transit.

---

### Step 2: Resilient Client Socket Manager (`packages/client/src/connection.ts`)
1. **Exponential Backoff with Full Jitter**:
   - Minimum retry delay: 500ms; maximum retry delay: 15,000ms.
   - Formula: `sleep = min(max_delay, base * 2^attempt) + random_jitter`.
2. **Heartbeat Keepalive**:
   - Ping every 25 seconds; if no pong received within 10 seconds, drop and reconnect.
3. **Outbound Buffer**:
   - If the user types a message while in an elevator or offline, push to `outboundQueue`.
   - On reconnect, automatically drain the queue in order.

---

### Step 3: Local-First IndexedDB Driver (`packages/client/src/storage/indexeddb.ts`)
Chat history is **never stored permanently on the server**, so the client device must have robust local storage:
1. **IndexedDB Schema**:
   - Store: `conversations` (id, recipientId, lastMessageAt, unreadCount).
   - Store: `messages` (mid, conversationId, text, isSelf, timestamp, status: `sending | stored | delivered | read`).
   - Store: `ratchet_sessions` (recipientId, rootKey, chainKeys, skippedKeys).
2. Query helpers: `getMessages(conversationId, limit, offset)`, `updateMessageStatus(mid, status)`.

---

### Step 4: React SDK (`packages/react/src/`)
Create developer-friendly, declarative hooks:

```tsx
import { createContext, useContext, useEffect, useState } from 'react';
import { EdgeRelayClient } from '@edgerelay/client';

export function useChat({ withUserId }: { withUserId: string }) {
  const client = useEdgeRelayClient();
  const [messages, setMessages] = useState<Message[]>([]);
  const [isTyping, setIsTyping] = useState(false);

  useEffect(() => {
    // 1. Load initial history from IndexedDB
    client.storage.getMessages(withUserId).then(setMessages);

    // 2. Subscribe to incoming messages and delivery receipts
    const unsub = client.onMessage(withUserId, (newMsg) => {
      setMessages((prev) => [...prev, newMsg]);
      // Auto-send ACK back to server
      client.sendAck(newMsg.id, 'delivered');
    });

    const unsubAck = client.onAck((ack) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === ack.mid ? { ...m, status: ack.status } : m))
      );
    });

    return () => { unsub(); unsubAck(); };
  }, [withUserId]);

  const sendMessage = async (text: string) => {
    await client.send(withUserId, text);
  };

  return { messages, sendMessage, isTyping };
}
```

---

### Step 5: Flagship Integration with Chatter (`SwiftDrop/chatter/`)
Replace legacy `peerjs` in `c:\Users\Janardhan\Documents\SwiftDrop\chatter`:
1. In `ChatterApp.jsx`, wrap with `<EdgeRelayProvider endpoint="ws://localhost:8787">`.
2. Replace `src/webrtc/peer.js` with `useChat` from `@edgerelay/react`.
3. Add single tick (`✓`), double tick (`✓✓`), and blue tick (`✓✓ Read`) indicators to the Chatter UI.
4. Test offline delivery: close Bob's tab, send a message from Alice, reopen Bob's tab, and watch Bob receive the message automatically!

---

## ✅ Acceptance Criteria & Definition of Done

- [x] WebCrypto unit tests pass: message encrypts, decrypts, and forward secrecy wipes past keys.
- [x] Client SDK automatically reconnects when the server restarts or network toggles.
- [x] IndexedDB driver persists conversations and survives browser refresh.
- [x] React `useChat` hook correctly renders sent, delivered, and read status ticks.
- [ ] Chatter (`SwiftDrop/chatter`) compiles with `@edgerelay/react` and successfully exchanges encrypted messages.
