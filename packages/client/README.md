# @edgerelay/client

Universal resilient client SDK for [EdgeRelay](https://github.com/preamruthish/EdgeRelay) with auto-reconnecting WebSockets, local-first IndexedDB storage, persistent non-extractable identity keys, TOFU safety fingerprints, group messaging, and opportunistic WebRTC P2P DataChannels.

## Install

```bash
npm install @edgerelay/client
```

## Usage

```js
import { EdgeRelayClient, MemoryStorageAdapter } from "@edgerelay/client";

const client = new EdgeRelayClient({
  endpoint: "ws://localhost:3000",
  clientId: "alice",
  storage: new MemoryStorageAdapter(), // omit in browsers to use IndexedDB
});

await client.connect();
client.onMessage((msg) => console.log("Received:", msg.text));
await client.sendMessage("bob", "Hello Bob!");
```

## Documentation

See the main repository: https://github.com/preamruthish/EdgeRelay

## License

MIT
