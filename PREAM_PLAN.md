# ⚡ EdgeRelay: Pream's Implementation Plan
## Track: Edge Broker, WebSocket Hibernation & Cloudflare Infrastructure
**Git Branch**: `pream-work`  
**Primary Directory**: `packages/server/`  
**Deploy Target**: Cloudflare Workers + Durable Objects  

---

## 📌 Executive Role & Mission
Pream owns the **Edge Infrastructure and Broker Engine** for EdgeRelay. 

Your objective is to build a serverless real-time relay that achieves **$0/month hosting for up to 50,000 active users** by leveraging **Cloudflare WebSocket Hibernation**, in-memory presence routing, and an ephemeral 7-day store-and-forward mailbox that automatically purges messages upon client acknowledgment.

---

## 🏛️ Architectural Blueprint

```mermaid
graph TD
    Client[Client WebSocket] -->|WSS Handshake| Worker[Cloudflare Worker Entrypoint]
    Worker -->|ctx.acceptWebSocket| Hiber[WebSocket Hibernation Router]
    Hiber -->|Forward Frame| DO[Durable Object: Mailbox]
    
    subgraph Durable Object Instance
        Pres[In-Memory Sockets Map]
        RAM[RAM Stream: Bob Online]
        Queue[(Ephemeral Storage: Bob Offline)]
        Alarm[DO Alarm: 7-Day TTL Pruning]
    end
    
    DO --> Pres
    Pres -->|Bob Online| RAM -->|Instant Deliver| Recipient[Recipient WebSocket]
    Pres -->|Bob Offline| Queue -->|Wait for Connect| Queue
    Queue -->|Drain on Connect| Recipient
    Recipient -->|ACK status: delivered| Queue -->|Purge & Delete| Queue
```

---

## 📂 Deliverables & File Structure

```
packages/server/
├── src/
│   ├── worker.ts              # Entry Worker: WebSocket upgrade & Hibernation router
│   ├── mailbox.ts             # Durable Object: In-Memory Presence & Ephemeral Mailbox
│   ├── router.ts              # Wire packet routing logic (ERWP/1.0 dispatcher)
│   ├── rate-limiter.ts        # Edge token bucket rate limiter & anti-abuse
│   └── types.ts               # Server-specific types & Durable Object state schemas
├── test/
│   ├── hibernation.test.ts    # Miniflare simulation tests for WebSocket Hibernation
│   └── mailbox.test.ts        # Ephemeral queue TTL & purge tests
├── wrangler.toml              # Cloudflare Workers & Durable Objects configuration
├── package.json
└── tsconfig.json
```

---

## 🔨 Detailed Step-by-Step Implementation

### Step 1: `wrangler.toml` & Infrastructure Configuration
Configure the Worker and bind the Durable Object class:

```toml
name = "edgerelay-broker"
main = "src/worker.ts"
compatibility_date = "2024-09-23"
compatibility_flags = ["nodejs_compat"]

[durable_objects]
bindings = [
  { name = "MAILBOX_DO", class_name = "MailboxDurableObject" }
]

[[migrations]]
tag = "v1"
new_classes = ["MailboxDurableObject"]
```

---

### Step 2: Cloudflare Worker Entrypoint (`src/worker.ts`)
1. **HTTP Upgrade**:
   - Intercept requests with `Upgrade: websocket`.
   - Validate handshake token or public session signature.
   - Extract `client_id` and `device_id` from query parameters or headers.
2. **WebSocketPair Initialization**:
   - Create `new WebSocketPair()`.
   - Forward the server socket to the target Durable Object instance corresponding to the user or partition.
   - Return HTTP `101 Switching Protocols` with the client socket.

---

### Step 3: WebSocket Hibernation & Metadata Attachment
Inside the Durable Object (`src/mailbox.ts`), use the **Hibernation API**:

```typescript
export class MailboxDurableObject implements DurableObject {
  private ctx: DurableObjectState;
  private env: Env;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const webSocketPair = new WebSocketPair();
    const [client, server] = Object.values(webSocketPair);

    // 1. Accept WebSocket into Cloudflare Edge Hibernation
    this.ctx.acceptWebSocket(server);

    // 2. Attach metadata so it survives hibernation without RAM consumption
    const url = new URL(request.url);
    const clientId = url.searchParams.get("client_id")!;
    const deviceId = url.searchParams.get("device_id")!;
    server.serializeAttachment({ clientId, deviceId, connectedAt: Date.now() });

    // 3. Immediately drain any pending offline messages for this user
    await this.drainOfflineMailbox(clientId, server);

    return new Response(null, { status: 101, webSocket: client });
  }

  // Wakes up in <3ms when a message arrives, routes it, and immediately hibernates
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    await this.handleIncomingPacket(ws, message);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string, wasClean: boolean) {
    ws.close(code, reason);
  }
}
```

---

### Step 4: Ephemeral Store-and-Forward & Instant ACK Purging
1. **Bob Online (Fast-path)**:
   - Inspect active hibernated sockets using `this.ctx.getWebSockets()`.
   - Match `recipientId` via `socket.deserializeAttachment()`.
   - Stream the encrypted envelope directly to Bob’s socket via in-memory RAM.
   - **Cost: 0 DB reads, 0 DB writes.**
2. **Bob Offline (Ephemeral Mailbox)**:
   - If Bob has no active socket, store the envelope in `this.ctx.storage.put(`msg:${recipientId}:${mid}`, envelope)`.
   - Set an alarm for 7-day cleanup:
     ```typescript
     const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
     await this.ctx.storage.setAlarm(Date.now() + sevenDaysMs);
     ```
   - Return a `SERVER_ACK` to Alice (`status: "stored"` / single tick).
3. **Bob Reconnects**:
   - Bob connects and sends `HELLO`.
   - Worker queries `this.ctx.storage.list({ prefix: `msg:${bobId}:` })`.
   - Worker flushes all envelopes down Bob’s socket.
4. **Bob Sends `ACK`**:
   - Bob’s client acknowledges receipt: `{ t: "ACK", mid: "msg_101", status: "delivered" }`.
   - Worker immediately executes:
     ```typescript
     await this.ctx.storage.delete(`msg:${bobId}:${mid}`);
     ```
   - Worker forwards `ACK` to Alice (double tick `✓✓`).
   - **Result**: Server storage returns to zero immediately!

---

### Step 5: Alarm Pruner (`alarm()`)
Ensure messages uncollected after 7 days are automatically purged so the mailbox never leaks storage:

```typescript
async alarm() {
  const now = Date.now();
  const messages = await this.ctx.storage.list<Envelope>({ prefix: "msg:" });
  for (const [key, msg] of messages) {
    if (now - msg.createdAt > 7 * 24 * 60 * 60 * 1000) {
      await this.ctx.storage.delete(key);
    }
  }
}
```

---

## ✅ Acceptance Criteria & Definition of Done

- [x] `packages/server` compiles with zero TypeScript errors.
- [x] `npx wrangler dev` starts cleanly on `localhost:8787`.
- [x] WebSocket connections successfully hibernate (verified via Cloudflare Hibernation logs).
- [x] Online message routing works in RAM with 0 database storage calls.
- [x] Offline messages persist in DO storage and flush immediately when the recipient connects.
- [x] Envelope is deleted from DO storage within 100ms of receiving client `ACK`.
- [x] Miniflare automated unit tests pass in `packages/server/test/`.
