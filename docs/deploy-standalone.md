# Deploying the Standalone Node.js Relay

`StandaloneRelayServer` ([`packages/server/src/standalone.ts`](../packages/server/src/standalone.ts)) is a self-hostable WebSocket relay that requires no Cloudflare account or credit card.

## 1. Run Directly

From the repository root:

```bash
# Default port 3000
npm run standalone

# Custom port and AUTH_SECRET (bash / macOS / Linux)
PORT=9000 AUTH_SECRET="$(openssl rand -hex 32)" npm run standalone
```

On Windows PowerShell:

```powershell
$env:PORT = "9000"
$env:AUTH_SECRET = "your-long-random-secret"
npm.cmd run standalone
```

Or programmatically from npm package `@edgerelay/server`:

```js
import { StandaloneRelayServer } from "@edgerelay/server/standalone";

const server = new StandaloneRelayServer(3000, {
  authSecret: process.env.AUTH_SECRET,
  rateLimitCapacity: 60,
  rateLimitRefillPerSec: 10,
});
await server.start();
```

## 2. Environment Variables

| Variable | Default | Behavior |
| :--- | :--- | :--- |
| `PORT` | `3000` | TCP port (binds `0.0.0.0`) |
| `AUTH_SECRET` | unset | When set, requires `Authorization: Bearer <secret>` header on WebSocket upgrade (constant-time compare). **Query-string `?token=` is rejected** with HTTP `401`. When unset, the relay stays open and prints a warning on stderr. |

## 3. Health Endpoint

`GET /health` returns JSON:

```json
{
  "status": "online",
  "name": "EdgeRelay Standalone Relay",
  "version": "1.0.0",
  "protocol": "ERWP/1.0",
  "uptimeSeconds": 0,
  "onlineUsers": 0,
  "onlineDevices": 0,
  "queuedMailboxMessages": 0,
  "zeroCardHosting": true
}
```

## 4. Rate Limiting & Frame Size

- Uses the shared `TokenBucketRateLimiter` ([`packages/server/src/rate-limiter.ts`](../packages/server/src/rate-limiter.ts)).
- Default capacity: `60` tokens, refill rate: `10` tokens/sec per client (`clientId`, or socket remote IP before `HELLO`).
- Exceeding the limit returns `ERROR { code: "RATE_LIMITED", message: "Rate limit exceeded. Please slow down." }`.
- Stale rate-limit buckets are pruned hourly alongside expired mailbox messages.
- WebSocket `maxPayload` is hardcoded to `64 * 1024` bytes (64 KB).

## 5. Offline Mailbox Behavior

- Stored **in memory** (`Map<string, QueuedEnvelope[]>`) with a 7-day TTL (`7 * 24 * 60 * 60 * 1000` ms).
- When a recipient connects and sends `HELLO`, queued envelopes are drained (`DELIVER` for 1:1 messages, `GROUP_DELIVER` with `offline_queued: true` for group messages).
- When the recipient returns `ACK` with `status: "delivered"` or `"read"`, the envelope is immediately deleted from memory.
- **Important:** Because the standalone mailbox is in memory, restarting the process drops any uncollected offline messages and group membership metadata.

## 6. Docker

> **Note:** `docker build` / `docker run` below is **UNVERIFIED** in this environment because Docker is not installed on the audit machine.

Example `Dockerfile`:

```dockerfile
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages ./packages
COPY examples/web-demo ./examples/web-demo
RUN npm ci
RUN npm run build
ENV PORT=3000
EXPOSE 3000
CMD ["node", "packages/server/dist/standalone.js"]
```

Build and run:

```bash
docker build -t edgerelay-relay .
docker run -d --name edgerelay -p 3000:3000 \
  -e PORT=3000 \
  -e AUTH_SECRET="$(openssl rand -hex 32)" \
  edgerelay-relay
```

## 7. Hosting Notes

- **Render / Railway / Fly.io / VPS:** Set `PORT` (platforms usually inject it automatically) and set `AUTH_SECRET` if publicly reachable. Put TLS (`wss://`) in front of the relay via your platform or a reverse proxy (Caddy/Nginx).
- **Hugging Face Spaces:** Use a Docker Space with `ENV PORT=7860` and expose `7860`.
- **Browser clients vs `AUTH_SECRET` on standalone:** Browsers cannot attach `Authorization` headers to WebSocket upgrades. If you put a standalone relay behind `AUTH_SECRET` for browser apps, terminate auth at a reverse proxy/cookie layer or use the Cloudflare Worker mode.
