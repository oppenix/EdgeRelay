# Deploying to Cloudflare Workers

`@edgerelay/server` ships a Cloudflare Worker entrypoint ([`packages/server/src/worker.ts`](../packages/server/src/worker.ts)) backed by a Durable Object ([`packages/server/src/mailbox.ts`](../packages/server/src/mailbox.ts)) using the **WebSocket Hibernation API**.

## 1. Prerequisites

- A Cloudflare account (note: Durable Objects plan limits and allowances are controlled by Cloudflare; check Cloudflare's current pricing before deploying).
- Wrangler CLI (`npx wrangler`).

## 2. `wrangler.toml` Configuration

From [`packages/server/wrangler.toml`](../packages/server/wrangler.toml):

```toml
name = "edgerelay-broker"
main = "src/worker.ts"
compatibility_date = "2024-09-23"
compatibility_flags = ["nodejs_compat"]

[vars]
PROTOCOL_VERSION = "1.0"
HEARTBEAT_INTERVAL_SEC = "30"
MESSAGE_TTL_MS = "604800000"
RATE_LIMIT_CAPACITY = "60"
RATE_LIMIT_REFILL_PER_SEC = "10"
MAX_PAYLOAD_BYTES = "65536"
ALLOWED_ORIGINS = "*"

[durable_objects]
bindings = [
  { name = "MAILBOX_DO", class_name = "MailboxDurableObject" }
]

[[migrations]]
tag = "v1"
new_classes = ["MailboxDurableObject"]
```

### Environment Variables

| Variable | Default (`config.ts`) | Purpose |
| :--- | :--- | :--- |
| `PROTOCOL_VERSION` | `"1.0"` | Reported in `/health` and `/status` |
| `HEARTBEAT_INTERVAL_SEC` | `30` | Sent in `READY.heartbeat_interval` |
| `MESSAGE_TTL_MS` | `604800000` (7 days) | Offline mailbox expiration TTL |
| `RATE_LIMIT_CAPACITY` | `60` | Per-client token bucket burst size |
| `RATE_LIMIT_REFILL_PER_SEC` | `10` | Per-client token refill rate per second |
| `MAX_PAYLOAD_BYTES` | `65536` (64 KB) | Maximum WebSocket frame size |
| `ALLOWED_ORIGINS` | `"*"` | Comma-separated allowed `Origin` values (exact match) |
| `AUTH_SECRET` | unset | Optional shared secret for WebSocket upgrade auth |

## 3. Setting `AUTH_SECRET`

Never commit `AUTH_SECRET` into `wrangler.toml`. Store it as an encrypted Cloudflare Worker secret:

```bash
cd packages/server
npx wrangler secret put AUTH_SECRET
```

Generate a strong secret first:

```bash
openssl rand -hex 32
```

> **Open-mode behavior:** If `AUTH_SECRET` is unset, `worker.ts` accepts WebSocket upgrades from any client (subject to `ALLOWED_ORIGINS` and handshake rate limiting). Unlike `StandaloneRelayServer`, the Worker is stateless per request and **does not print a startup warning** when `AUTH_SECRET` is unset.

## 4. How Clients Pass the Token

In [`packages/server/src/worker.ts`](../packages/server/src/worker.ts), the Worker reads the token from either:
1. Query parameter: `?token=<secret>`
2. Header: `Authorization: Bearer <secret>`

Comparison uses `constantTimeEqual` from [`packages/server/src/rate-limiter.ts`](../packages/server/src/rate-limiter.ts). Because browser `WebSocket` APIs cannot set custom `Authorization` headers on upgrade, `ConnectionManager` appends `?token=` when `token` is configured.

> **Security caveat:** Avoid logging full request URLs in proxies, Workers logs, or analytics when using `?token=`. Rotate `AUTH_SECRET` periodically and immediately if leaked.

## 5. Deploy

```bash
cd packages/server
npx wrangler deploy
```

> **Status:** `wrangler deploy` was **UNVERIFIED** in this local audit environment (no Cloudflare credentials/account used).

## 6. Endpoints & Sharding

- `GET /health` or `GET /status` → JSON status with `service`, `protocol`, `status`, `hibernation: true`, `timestamp`.
- WebSocket upgrade (`Upgrade: websocket`) → routed to Durable Object `MAILBOX_DO` keyed by `?namespace=<name>` (defaults to `"global"`).
- Edge handshake rate limiter: `new TokenBucketRateLimiter(30, 5)` keyed by `CF-Connecting-IP` (or `client_id` / `"anonymous-ip"`), cleaned up every 60 seconds.
- CORS: exact match against `ALLOWED_ORIGINS` (`"*"` allows all).
