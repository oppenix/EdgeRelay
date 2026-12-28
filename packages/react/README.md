# @edgerelay/react

Declarative React hooks and context provider (`EdgeRelayProvider`, `useEdgeRelay`, `useChat`, `useGroupChat`, `usePresence`, `useP2PChannel`) for [EdgeRelay](https://github.com/preamruthish/EdgeRelay).

## Install

```bash
npm install @edgerelay/react react react-dom
```

## Usage

```tsx
import { EdgeRelayProvider, useChat } from "@edgerelay/react";

export function App() {
  return (
    <EdgeRelayProvider endpoint="wss://your-relay.example.com" clientId="alice">
      <Chat />
    </EdgeRelayProvider>
  );
}

function Chat() {
  const { messages, sendMessage } = useChat({ withUserId: "bob" });
  return (
    <div>
      {messages.map((m) => <p key={m.id}>{m.text}</p>)}
      <button onClick={() => sendMessage("Hey Bob!")}>Send</button>
    </div>
  );
}
```

## Documentation

See the main repository: https://github.com/preamruthish/EdgeRelay

## License

MIT
