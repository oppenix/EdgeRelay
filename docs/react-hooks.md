# `@edgerelay/react` Hooks & Provider Reference

Generated from [`packages/react/src/`](../packages/react/src/). Every code example below is strictly type-checked against the published `@edgerelay/react` package.

## Exports

- `EdgeRelayContext`
- `EdgeRelayProvider`
- `useEdgeRelay`
- `useChat`
- `useGroupChat`
- `usePresence`
- `useP2PChannel`

---

## `EdgeRelayProvider` & `useEdgeRelay`

### Props (`EdgeRelayProviderProps`)

| Prop | Type | Required | Description |
| :--- | :--- | :--- | :--- |
| `endpoint` | `string` | Yes | WebSocket relay URL (`ws://` or `wss://`) |
| `clientId` | `string` | No | Stabilized random `"user_..."` generated via `useRef` if omitted |
| `deviceId` | `string` | No | Optional device identifier |
| `token` | `string` | No | Optional auth token passed to `EdgeRelayClient` |
| `storage` | `StorageAdapter` | No | Defaults to `IndexedDbStorageAdapter` |
| `children` | `React.ReactNode` | Yes | App subtree |

### Return value of `useEdgeRelay()`

```ts
interface EdgeRelayContextValue {
  client: EdgeRelayClient;
  connectionState: ConnectionState;
  clientId: string;
}
```

### Example

```tsx
import { EdgeRelayProvider, useEdgeRelay } from "@edgerelay/react";

export function App() {
  return (
    <EdgeRelayProvider endpoint="ws://localhost:3000" clientId="alice">
      <StatusBadge />
    </EdgeRelayProvider>
  );
}

function StatusBadge() {
  const { connectionState, clientId } = useEdgeRelay();
  return <span>{clientId}: {connectionState}</span>;
}
```

---

## `useChat({ withUserId })`

1:1 end-to-end encrypted chat hook with local-first history loading, live message stream, typing indicators, read receipts, and safety fingerprint.

### Options

```ts
interface UseChatOptions {
  withUserId: string;
}
```

### Return Value (`UseChatReturn`)

| Field | Type | Description |
| :--- | :--- | :--- |
| `messages` | `StoredMessage[]` | Messages for this conversation |
| `sendMessage` | `(input: string \| { text: string }) => Promise<StoredMessage>` | Encrypts & sends a message |
| `status` | `ConnectionState` | Current WebSocket connection state |
| `isTyping` | `boolean` | Auto-clears after 3 seconds of inactivity |
| `sendTyping` | `(isTyping: boolean) => void` | Emits typing indicator |
| `markAsRead` | `(messageId: string) => Promise<void>` | Marks local message read & sends `ACK { status: "read" }` |
| `safetyFingerprint` | `SafetyFingerprint \| null` | `null` until peer's identity key is known |
| `loading` | `boolean` | `true` while loading local storage history |

### Example

```tsx
import { useChat } from "@edgerelay/react";

export function ChatBox() {
  const { messages, sendMessage, status, isTyping, markAsRead, safetyFingerprint, loading } =
    useChat({ withUserId: "bob" });

  if (loading) return <p>Loading history...</p>;

  return (
    <div>
      <p>Status: {status}</p>
      {safetyFingerprint && <small>Safety #: {safetyFingerprint.numeric}</small>}
      {messages.map((m) => (
        <div key={m.id} onClick={() => !m.isSelf && markAsRead(m.id)}>
          <strong>{m.isSelf ? "Me" : "Bob"}:</strong> {m.text} ({m.status})
        </div>
      ))}
      {isTyping && <p>Bob is typing...</p>}
      <button onClick={() => sendMessage({ text: "Hello Bob!" })}>Send</button>
    </div>
  );
}
```

---

## `useGroupChat({ groupId })`

Server-side group fan-out hook (`ERWP-GROUP/0.1`).

### Options

```ts
interface UseGroupChatOptions {
  groupId: string;
}
```

### Return Value (`UseGroupChatReturn`)

| Field | Type | Description |
| :--- | :--- | :--- |
| `messages` | `GroupMessage[]` | Group messages received and sent |
| `events` | `GroupMembershipEvent[]` | `created`, `joined`, `left`, `dissolved` events |
| `lastAck` | `GroupAckStats \| null` | Last `GROUP_ACK` online/offline fan-out counts |
| `status` | `ConnectionState` | Current WebSocket connection state |
| `sendGroupMessage` | `(payload: any, options?: { ephemeral?: boolean; mid?: string }) => Promise<string>` | Sends one `GROUP_SEND` packet |
| `createGroup` | `(name: string, members?: string[], metadata?: Record<string, unknown>) => void` | Creates group |
| `joinGroup` | `(memberIds: string[]) => void` | Adds members |
| `leaveGroup` | `(memberIds?: string[]) => void` | Leaves or removes members (owner only for others) |
| `queryGroup` | `() => void` | Requests `GROUP_INFO` |

### Example

```tsx
import { useGroupChat } from "@edgerelay/react";

export function TeamRoom() {
  const { messages, lastAck, sendGroupMessage, createGroup } = useGroupChat({
    groupId: "grp_team",
  });

  return (
    <div>
      <button onClick={() => createGroup("Team", ["bob", "carol"])}>Create Group</button>
      <button onClick={() => sendGroupMessage({ text: "Hi team!" })}>Broadcast</button>
      {lastAck && <p>Reached {lastAck.onlineCount} online, {lastAck.offlineCount} queued</p>}
      {messages.map((m) => (
        <div key={m.mid}>{m.from}: {JSON.stringify(m.payload)}</div>
      ))}
    </div>
  );
}
```

---

## `usePresence(userId)`

Returns `"online" | "offline" | "unknown"` and queries the relay when connected.

### Example

```tsx
import { usePresence } from "@edgerelay/react";

export function PeerDot({ userId }: { userId: string }) {
  const state = usePresence(userId);
  return <span>{userId}: {state}</span>;
}
```

---

## `useP2PChannel({ peerId, autoConnect })`

Negotiates a direct WebRTC DataChannel with a peer over `SIGNAL_RTC` for binary data and chunked file transfer (16 KB chunks).

### Options

```ts
interface UseP2PChannelOptions {
  peerId: string;
  autoConnect?: boolean; // default false
}
```

### Return Value (`UseP2PChannelReturn`)

| Field | Type | Description |
| :--- | :--- | :--- |
| `p2pState` | `P2PConnectionState` | `"idle" \| "connecting" \| "connected" \| "closed" \| "error"` |
| `connectP2P` | `() => Promise<void>` | Starts SDP offer/answer negotiation |
| `closeP2P` | `() => void` | Sends `hangup` and closes channel |
| `sendData` | `(payload: string \| Uint8Array \| ArrayBuffer) => void` | Sends raw data |
| `sendFile` | `(file: { name: string; mimeType?: string; data: Uint8Array \| ArrayBuffer }) => Promise<string>` | Streams file in 16 KB chunks |
| `transferProgress` | `P2PTransferProgress \| null` | Latest upload/download progress |
| `receivedFiles` | `P2PCompletedFile[]` | Completed incoming files |
| `receivedData` | `Array<string \| Uint8Array>` | Raw incoming messages |

### Example

```tsx
import { useP2PChannel } from "@edgerelay/react";

export function FileDrop() {
  const { p2pState, connectP2P, sendFile, receivedFiles } = useP2PChannel({ peerId: "bob" });

  return (
    <div>
      <p>P2P: {p2pState}</p>
      <button onClick={() => connectP2P()}>Connect Direct</button>
      <button
        onClick={() =>
          sendFile({ name: "hello.txt", mimeType: "text/plain", data: new TextEncoder().encode("hi") })
        }
      >
        Send File
      </button>
      <p>Received files: {receivedFiles.length}</p>
    </div>
  );
}
```
