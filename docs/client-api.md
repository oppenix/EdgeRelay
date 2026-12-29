# `@edgerelay/client` API Reference

Generated from [`packages/client/src/`](../packages/client/src/). All exports are available from `@edgerelay/client` (compiled to `dist/index.js` + `dist/index.d.ts`). Storage types and adapters are also exported from `@edgerelay/client/storage`.

## `EdgeRelayClient`

### Constructor

```ts
new EdgeRelayClient(config: ClientConfig)
```

```ts
interface ClientConfig {
  endpoint: string;
  clientId: string;
  deviceId?: string;          // defaults to "dev_<uuid>"
  token?: string;             // appended as ?token= on WS upgrade & HELLO
  storage?: StorageAdapter;   // defaults to IndexedDbStorageAdapter
  getSharedSecret?: (peerId: string) => Promise<Uint8Array>;
}
```

### Properties

- `readonly clientId: string`
- `readonly deviceId: string`
- `readonly storage: StorageAdapter`

### Connection Methods

- `connect(): Promise<void>` — calls `storage.init()`, then opens the WebSocket connection.
- `disconnect(): void` — destroys all active P2P channels and closes the WebSocket.
- `getConnectionState(): ConnectionState` — `"disconnected" | "connecting" | "connected" | "reconnecting"`.
- `onConnectionStateChange(handler: (state: ConnectionState) => void): () => void`

### Messaging Methods

- `sendMessage(to: string, text: string): Promise<StoredMessage>` — encrypts with the peer's Double Ratchet, attaches local long-term identity public key as `envelope.id_pub`, saves to local storage, sends `SEND`, and emits `onMessage`.
- `sendTyping(to: string, isTyping: boolean): void`
- `markAsRead(mid: string, from: string): Promise<void>` — updates local message status to `"read"` and sends `ACK { status: "read" }`.
- `queryPresence(userIds: string[]): void`

### Identity & Safety Fingerprint Methods

- `getIdentityKeyPair(): Promise<StoredIdentityKey>` — returns or generates the persistent **non-extractable** ECDH P-256 identity key pair (saved via `storage.saveIdentityKey`).
- `getIdentityPublicKey(): Promise<string>` — returns Base64 SPKI long-term identity public key.
- `setPeerIdentityKey(peerId: string, publicKeyBase64: string): Promise<void>` — stores the peer's key (Trust On First Use). Emits `onSafetyNumberChanged` if a different key was previously trusted.
- `getSafetyFingerprint(peerId: string): Promise<SafetyFingerprint>` — computes the 60-digit safety fingerprint **strictly** from both peers' long-term identity public keys. Throws if the peer's identity key is not yet known.

### Group Methods (`ERWP-GROUP/0.1`)

- `createGroup(groupId: string, name: string, members?: string[], metadata?: Record<string, unknown>): void`
- `joinGroup(groupId: string, memberIds: string[]): void`
- `leaveGroup(groupId: string, memberIds?: string[]): void`
- `queryGroup(groupId: string): void`
- `sendGroupMessage(groupId: string, payload: any, options?: { ephemeral?: boolean; mid?: string }): Promise<string>`

### WebRTC P2P Methods

- `sendSignalRtc(to: string, signalType: RtcSignalType, data: unknown, sid?: string): void`
- `getOrCreateP2PChannel(peerId: string): P2PChannelManager`

### Event Subscriptions (all return an unsubscribe `() => void`)

- `onMessage(listener: (msg: StoredMessage) => void): () => void`
- `onAck(listener: (ack: { mid: string; status: StoredMessage["status"] }) => void): () => void`
- `onTyping(listener: (typing: { from: string; isTyping: boolean }) => void): () => void`
- `onPresence(listener: (presence: { userId: string; status: "online" | "offline" }) => void): () => void`
- `onSignalRtc(listener: (event: RtcSignalEvent) => void): () => void`
- `onGroupMessage(listener: (msg: { mid: string; groupId: string; from: string; payload: any; timestamp: number; offlineQueued: boolean }) => void): () => void`
- `onGroupAck(listener: (ack: { mid: string; groupId: string; onlineCount: number; offlineCount: number; timestamp: number }) => void): () => void`
- `onGroupEvent(listener: (event: { groupId: string; event: "created" | "joined" | "left" | "dissolved"; actorId: string; affectedIds: string[]; timestamp: number; groupInfo?: any }) => void): () => void`
- `onSafetyNumberChanged(listener: (event: SafetyNumberChangedEvent) => void): () => void`

```ts
interface SafetyNumberChangedEvent {
  peerId: string;
  previousPublicKey: string;
  newPublicKey: string;
  previousFingerprint: SafetyFingerprint;
  newFingerprint: SafetyFingerprint;
}
```

## `ConnectionManager`

Handles WebSocket lifecycle, `HELLO` handshake, heartbeat `PING`/`PONG` (default `25000` ms, overridden by `READY.heartbeat_interval * 1000`), exponential backoff reconnect (`minRetryDelayMs: 500`, `maxRetryDelayMs: 15000`, factor `1.5`, jitter `0..500ms`), and offline outbound queueing.

- `outboundQueue` is capped at **500 packets** with FIFO eviction.
- If `options.token` is set, it is appended to the WS upgrade URL as `?token=` and included in `HELLO`.

## Storage Adapters

### `StorageAdapter` Interface

Methods: `init`, `saveMessage`, `getMessage`, `getMessages(conversationId, limit = 100, offset = 0)`, `updateMessageStatus`, `saveRatchetState`, `loadRatchetState`, `saveConversation`, `getConversations`, `clear`, plus optional `saveIdentityKey`, `loadIdentityKey`, `savePeerIdentityKey`, `loadPeerIdentityKey`.

### `IndexedDbStorageAdapter`

- Database name: `"edgerelay_local_store"`, schema version: **`2`**.
- Object stores: `messages`, `conversations`, `ratchets`, `identities` (keyPath `userId`), `peer_identities` (keyPath `peerId`).
- Automatically falls back to `MemoryStorageAdapter` when `globalThis.indexedDB` is unavailable (e.g. Node.js).

### `MemoryStorageAdapter`

In-memory `Map`-backed adapter for tests and Node.js. Data is lost when the process exits.

## WebRTC Classes

- **`RtcSignalingBridge`**: `sendOffer`, `sendAnswer`, `sendIceCandidate`, `sendHangup`, `onPeerSignal`, `onAnySignal`, `destroy`.
- **`P2PChannelManager`**: `getState`, `onStateChange`, `onData`, `onProgress`, `onFileReceived`, `connect`, `sendData`, `sendFile` (default chunk size `16384` bytes), `close`, `destroy`.
  - Falls back to framed `SIGNAL_RTC` relay when `globalThis.RTCPeerConnection` is unavailable.
  - Default ICE servers: Google public STUN (`stun.l.google.com:19302`, `stun1.l.google.com:19302`).

## Frame Size Limit

Both servers enforce a **64 KB (`65536` bytes)** maximum WebSocket frame size. Use `P2PChannelManager.sendFile` (or `useP2PChannel`) for larger files and binary streams.
