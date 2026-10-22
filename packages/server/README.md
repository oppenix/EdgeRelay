# @edgerelay/server

EdgeRelay real-time messaging broker with zero-knowledge ephemeral mailboxes and in-memory fast-path routing.

Supports two deployment modes:
1. **Zero-Card Standalone Server** (Node.js / Docker) — Runs anywhere without a credit card (Hugging Face Spaces, Render, local PC).
2. **Cloudflare Worker Broker** (Serverless) — Edge WebSocket Hibernation with Durable Object Mailboxes.

---

## 🚀 1. Zero-Card Standalone Server (Recommended for Free Hosting)

No credit or debit card required. Consumes only ~25MB of RAM.

```bash
# From workspace root:
npm run standalone

# Or inside packages/server:
npm start
```

### Health Check Endpoint
```bash
curl http://localhost:8787/health
```
Response:
```json
{
  "status": "online",
  "name": "EdgeRelay Standalone Relay",
  "version": "1.0.0",
  "protocol": "ERWP/1.0",
  "uptimeSeconds": 13,
  "onlineUsers": 0,
  "onlineDevices": 0,
  "queuedMailboxMessages": 0,
  "zeroCardHosting": true
}
```

---

## ⚡ 2. Cloudflare Worker Edge Broker (Serverless)

Uses Cloudflare Workers WebSocket Hibernation (0 CPU & 0 RAM when idle) with Durable Objects for mailbox persistence.

```bash
# Start local development with Wrangler
npm run dev

# Deploy to Cloudflare Workers
npm run deploy
```

---

## 🧪 Testing

```bash
npm test
```
Runs the Vitest suite covering edge WebSocket hibernation, in-RAM routing, and Durable Object mailbox drain/purge lifecycle.
