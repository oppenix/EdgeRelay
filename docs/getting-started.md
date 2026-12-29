# Getting Started

This guide installs the published EdgeRelay packages (`1.0.0`), starts a standalone relay server locally, connects two clients, and exchanges an end-to-end encrypted message.

## Prerequisites

- **Node.js** 18+ (tested on Node `v26.12.1`)
- No Cloudflare account or credit card required for the standalone relay.

## 1. Install the Published Packages

In a new ESM project:

```bash
mkdir edgerelay-quickstart && cd edgerelay-quickstart
npm init -y
npm pkg set type=module
npm install @edgerelay/core @edgerelay/client @edgerelay/server @edgerelay/react react react-dom
```

All four packages are published to npm at version `1.0.0` with compiled `dist/*.js` and `dist/*.d.ts` files (no bundler or `--experimental-strip-types` required in Node.js).

## 2. Run a Standalone Relay

From the **EdgeRelay repository root**:

```bash
# Default port 3000
npm run standalone
```

Or import `StandaloneRelayServer` directly from `@edgerelay/server/standalone`:

```js
import { StandaloneRelayServer } from "@edgerelay/server/standalone";

const server = new StandaloneRelayServer(3000);
await server.start();
```

When started without `AUTH_SECRET`, the relay prints a warning on stderr:

```text
[WARNING] AUTH_SECRET is not set. This relay is OPEN to anyone. Set AUTH_SECRET if your relay is public.
```

Check health:

```bash
curl http://localhost:3000/health
```

## 3. Connect Two Clients and Exchange a Message

Save as `demo.mjs` and run `node demo.mjs`:

```js
import { StandaloneRelayServer } from "@edgerelay/server/standalone";
import { EdgeRelayClient, MemoryStorageAdapter } from "@edgerelay/client";

const port = 3456;
const relay = new StandaloneRelayServer(port);
await relay.start();

const alice = new EdgeRelayClient({
  endpoint: `ws://127.0.0.1:${port}`,
  clientId: "alice",
  storage: new MemoryStorageAdapter(),
});
const bob = new EdgeRelayClient({
  endpoint: `ws://127.0.0.1:${port}`,
  clientId: "bob",
  storage: new MemoryStorageAdapter(),
});

const received = new Promise((resolve) => {
  bob.onMessage((msg) => {
    if (!msg.isSelf) resolve(msg);
  });
});

await Promise.all([alice.connect(), bob.connect()]);

// Wait briefly for HELLO -> READY handshake
await new Promise((r) => setTimeout(r, 150));

await alice.sendMessage("bob", "Hello Bob!");
const msg = await received;
console.log("Bob decrypted:", msg.text, "| status:", msg.status);

alice.disconnect();
bob.disconnect();
await relay.stop();
```

## Next Steps

- Deploy to Cloudflare Workers: [deploy-cloudflare.md](./deploy-cloudflare.md)
- Deploy standalone with Docker / Render / VPS: [deploy-standalone.md](./deploy-standalone.md)
- React hooks: [react-hooks.md](./react-hooks.md)
- Client SDK reference: [client-api.md](./client-api.md)
- Security model & limitations: [security-model.md](./security-model.md)
