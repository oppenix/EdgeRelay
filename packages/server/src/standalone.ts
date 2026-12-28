/**
 * EdgeRelay Standalone Relay Server
 * Zero-Card, Zero-Cloudflare, 100% Free Self-Hostable WebSocket Relay Server.
 * Runs on Hugging Face Spaces (24/7 free, 16GB RAM, no card), Render, Railway, or local PC.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import {
  parsePacket,
  serializePacket,
  type ErwpPacket,
  type HelloPacket,
  type ReadyPacket,
  type SendPacket,
  type DeliverPacket,
  type AckPacket,
  type TypingPacket,
  type PresencePacket,
  type SignalRtcPacket,
} from "../../core/src/index.ts";
import {
  GroupBroadcastMixin,
  parseGroupPacket,
  GroupPacketParseError,
  type DOStorage,
} from "./group-broadcast.ts";
import { TokenBucketRateLimiter, constantTimeEqual } from "./rate-limiter.ts";

export interface StandaloneServerOptions {
  authSecret?: string;
  rateLimitCapacity?: number;
  rateLimitRefillPerSec?: number;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DEMO_DIR = path.resolve(__dirname, "../../../examples/web-demo");

export interface QueuedEnvelope {
  mid: string;
  from: string;
  to: string;
  payload: any;
  timestamp: number;
  expiresAt: number;
  groupId?: string;
}

export class StandaloneRelayServer {
  private server: http.Server;
  private wss: WebSocketServer;
  private port: number;

  // Active in-memory socket registry: clientId -> Map<deviceId, WebSocket>
  private connections: Map<string, Map<string, WebSocket>> = new Map();

  // Ephemeral 7-day Store-and-Forward Mailbox: recipientId -> QueuedEnvelope[]
  private mailbox: Map<string, QueuedEnvelope[]> = new Map();

  // In-memory group metadata storage and broadcast engine
  private groupStore: Map<string, any> = new Map();
  private groupBroadcast: GroupBroadcastMixin;

  private pruneInterval: NodeJS.Timeout | null = null;
  private startTime: number = Date.now();
  private readonly authSecret?: string;
  private readonly rateLimiter: TokenBucketRateLimiter;

  constructor(port: number = 3000, options: StandaloneServerOptions = {}) {
    this.port = port;
    this.authSecret = options.authSecret ?? (process.env.AUTH_SECRET?.trim() || undefined);
    this.rateLimiter = new TokenBucketRateLimiter(
      options.rateLimitCapacity ?? 60,
      options.rateLimitRefillPerSec ?? 10
    );

    const groupStorage: DOStorage = {
      get: async <T>(key: string): Promise<T | undefined> => this.groupStore.get(key) as T | undefined,
      put: async <T>(key: string, value: T): Promise<void> => {
        this.groupStore.set(key, value);
      },
    };

    this.groupBroadcast = new GroupBroadcastMixin(
      { storage: groupStorage },
      () => {
        const presence = new Map<string, Set<any>>();
        for (const [cId, devices] of this.connections.entries()) {
          presence.set(cId, new Set(devices.values()));
        }
        return presence as unknown as Map<string, Set<globalThis.WebSocket>>;
      },
      7 * 24 * 60 * 60 * 1000
    );

    // 1. Create HTTP server for web demo & health checks
    this.server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

      if (url.pathname === "/health") {
        const stats = this.getStats();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(stats, null, 2));
        return;
      }

      if (url.pathname === "/" || url.pathname === "/index.html") {
        const htmlPath = path.join(WEB_DEMO_DIR, "index.html");
        if (fs.existsSync(htmlPath)) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(fs.readFileSync(htmlPath));
          return;
        }
      }

      if (url.pathname === "/bundle.js") {
        const jsPath = path.join(WEB_DEMO_DIR, "bundle.js");
        if (fs.existsSync(jsPath)) {
          res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
          res.end(fs.readFileSync(jsPath));
          return;
        }
      }

      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
    });

    // 2. Attach WebSocket server with max payload protection (64 KB) and optional AUTH_SECRET check
    // Note: AUTH_SECRET is checked strictly via Authorization: Bearer header (never URL query params).
    this.wss = new WebSocketServer({
      server: this.server,
      maxPayload: 64 * 1024,
      verifyClient: (info, callback) => {
        if (!this.authSecret) {
          callback(true);
          return;
        }
        const authHeader = info.req.headers.authorization || "";
        const match = authHeader.match(/^Bearer\s+(.+)$/i);
        const token = match ? match[1].trim() : "";
        if (!token || !constantTimeEqual(token, this.authSecret)) {
          callback(false, 401, "Unauthorized");
          return;
        }
        callback(true);
      },
    });

    this.wss.on("connection", (ws: WebSocket, req: http.IncomingMessage) => {
      this.handleConnection(ws, req);
    });

    // 3. Setup periodic 7-day TTL pruner (runs every hour)
    this.pruneInterval = setInterval(() => {
      this.pruneExpiredMessages();
    }, 60 * 60 * 1000);
  }

  public getStats() {
    let totalDevices = 0;
    for (const devices of this.connections.values()) {
      totalDevices += devices.size;
    }

    let totalQueuedMessages = 0;
    for (const queue of this.mailbox.values()) {
      totalQueuedMessages += queue.length;
    }

    return {
      status: "online",
      name: "EdgeRelay Standalone Relay",
      version: "1.0.0",
      protocol: "ERWP/1.0",
      uptimeSeconds: Math.floor((Date.now() - this.startTime) / 1000),
      onlineUsers: this.connections.size,
      onlineDevices: totalDevices,
      queuedMailboxMessages: totalQueuedMessages,
      zeroCardHosting: true,
    };
  }

  private handleConnection(ws: WebSocket, req: http.IncomingMessage) {
    let clientId = "";
    let deviceId = "";

    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      clientId = url.searchParams.get("client_id") || "";
      deviceId = url.searchParams.get("device_id") || `dev_${Math.random().toString(36).substring(2, 7)}`;
    } catch {}

    ws.on("message", async (raw: unknown) => {
      const rateKey = clientId || req.socket.remoteAddress || "anonymous";
      const rateCheck = this.rateLimiter.consume(rateKey);
      if (!rateCheck.allowed) {
        this.sendFrame(ws, {
          t: "ERROR",
          code: "RATE_LIMITED",
          message: "Rate limit exceeded. Please slow down.",
        });
        return;
      }

      try {
        const str = typeof raw === "string" ? raw : raw?.toString() || "";
        let json: any = null;
        try {
          json = JSON.parse(str);
        } catch {}

        if (json && typeof json.t === "string" && json.t.startsWith("GROUP_")) {
          await this.handleGroupPacket(ws, json, clientId);
          return;
        }

        const packet = parsePacket(str);
        this.handlePacket(ws, packet, (cId, dId) => {
          clientId = cId;
          deviceId = dId;
        });
      } catch (err: any) {
        this.sendFrame(ws, {
          t: "ERROR",
          code: "INVALID_FRAME",
          message: err?.message || "Malformed ERWP frame",
        });
      }
    });

    ws.on("close", () => {
      if (clientId && deviceId) {
        const userDevices = this.connections.get(clientId);
        if (userDevices) {
          userDevices.delete(deviceId);
          if (userDevices.size === 0) {
            this.connections.delete(clientId);
            this.broadcastPresence(clientId, "offline");
          }
        }
      }
    });
  }

  private handlePacket(
    ws: WebSocket,
    packet: ErwpPacket,
    setIdentity: (clientId: string, deviceId: string) => void
  ) {
    switch (packet.t) {
      case "HELLO": {
        const hello = packet as HelloPacket;
        const clientId = hello.client_id;
        const deviceId = hello.device_id;
        setIdentity(clientId, deviceId);

        // Register in connection map
        if (!this.connections.has(clientId)) {
          this.connections.set(clientId, new Map());
        }
        this.connections.get(clientId)!.set(deviceId, ws);

        // Send READY frame
        const ready: ReadyPacket = {
          t: "READY",
          heartbeat_interval: 25,
          server_time: Date.now(),
        };
        this.sendFrame(ws, ready);

        // Instant drain of any uncollected offline messages
        this.drainMailbox(clientId, ws);

        // Broadcast presence
        this.broadcastPresence(clientId, "online");
        break;
      }

      case "SEND": {
        const senderId = this.getClientIdBySocket(ws);
        if (!senderId) {
          this.sendFrame(ws, {
            t: "ERROR",
            code: "UNAUTHENTICATED",
            message: "Must send HELLO before sending messages",
          });
          return;
        }
        const send = packet as SendPacket;
        const recipientDevices = this.connections.get(send.to);

        if (recipientDevices && recipientDevices.size > 0) {
          // FAST-PATH: Recipient is online -> Stream directly through RAM (<2ms)
          const deliver: DeliverPacket = {
            t: "DELIVER",
            mid: send.mid,
            from: senderId,
            payload: send.payload,
            timestamp: Date.now(),
          };

          for (const recipientWs of recipientDevices.values()) {
            if (recipientWs.readyState === WebSocket.OPEN) {
              this.sendFrame(recipientWs, deliver);
            }
          }

          // Acknowledge to sender that message is routed
          const ack: AckPacket = {
            t: "ACK",
            mid: send.mid,
            to: send.to,
            status: "stored", // Single tick
          };
          this.sendFrame(ws, ack);
        } else {
          // OFFLINE EPHEMERAL MAILBOX (7-Day TTL)
          const envelope: QueuedEnvelope = {
            mid: send.mid,
            from: senderId,
            to: send.to,
            payload: send.payload,
            timestamp: Date.now(),
            expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
          };

          if (!this.mailbox.has(send.to)) {
            this.mailbox.set(send.to, []);
          }
          this.mailbox.get(send.to)!.push(envelope);

          // Return single tick to sender
          const ack: AckPacket = {
            t: "ACK",
            mid: send.mid,
            to: send.to,
            status: "stored",
          };
          this.sendFrame(ws, ack);
        }
        break;
      }

      case "ACK": {
        const ackSenderId = this.getClientIdBySocket(ws);
        if (!ackSenderId) {
          this.sendFrame(ws, {
            t: "ERROR",
            code: "UNAUTHENTICATED",
            message: "Must send HELLO before sending ACK",
          });
          return;
        }
        const ack = packet as AckPacket;

        // If message was delivered or read, purge immediately from ephemeral mailbox!
        if (ack.status === "delivered" || ack.status === "read") {
          const userQueue = this.mailbox.get(ackSenderId);
          if (userQueue) {
            const filtered = userQueue.filter((m) => m.mid !== ack.mid);
            if (filtered.length === 0) {
              this.mailbox.delete(ackSenderId);
            } else {
              this.mailbox.set(ackSenderId, filtered);
            }
          }
        }

        // Forward ACK to sender so sender UI gets double/blue tick (✓✓)
        if (ack.to) {
          const senderDevices = this.connections.get(ack.to);
          if (senderDevices) {
            const outboundAck: AckPacket = {
              ...ack,
              from: ackSenderId,
            };
            for (const senderWs of senderDevices.values()) {
              if (senderWs.readyState === WebSocket.OPEN) {
                this.sendFrame(senderWs, outboundAck);
              }
            }
          }
        }
        break;
      }

      case "TYPING": {
        const senderId = this.getClientIdBySocket(ws);
        if (!senderId) {
          this.sendFrame(ws, {
            t: "ERROR",
            code: "UNAUTHENTICATED",
            message: "Must send HELLO before sending TYPING",
          });
          return;
        }
        const typing = packet as TypingPacket;
        const recipientDevices = this.connections.get(typing.to);
        if (recipientDevices) {
          const outboundTyping: TypingPacket = {
            ...typing,
            from: senderId,
          };
          for (const recipientWs of recipientDevices.values()) {
            if (recipientWs.readyState === WebSocket.OPEN) {
              this.sendFrame(recipientWs, outboundTyping);
            }
          }
        }
        break;
      }

      case "SIGNAL_RTC": {
        const senderId = this.getClientIdBySocket(ws);
        if (!senderId) {
          this.sendFrame(ws, {
            t: "ERROR",
            code: "UNAUTHENTICATED",
            message: "Must send HELLO before sending SIGNAL_RTC",
          });
          return;
        }
        const rtc = packet as SignalRtcPacket;
        const recipientDevices = this.connections.get(rtc.to);
        if (recipientDevices) {
          const outboundRtc: SignalRtcPacket = {
            ...rtc,
            from: senderId,
          };
          for (const recipientWs of recipientDevices.values()) {
            if (recipientWs.readyState === WebSocket.OPEN) {
              this.sendFrame(recipientWs, outboundRtc);
            }
          }
        }
        break;
      }

      case "PRESENCE": {
        const pres = packet as PresencePacket;
        if (Array.isArray(pres.user_ids)) {
          const onlineMap: Record<string, boolean> = {};
          for (const uid of pres.user_ids) {
            const devMap = this.connections.get(uid);
            const isOnline = Boolean(devMap && devMap.size > 0);
            onlineMap[uid] = isOnline;
            this.sendFrame(ws, {
              t: "PRESENCE",
              user_id: uid,
              status: isOnline ? "online" : "offline",
              last_seen: Date.now(),
            });
          }
          this.sendFrame(ws, {
            t: "PRESENCE",
            action: pres.action || "query",
            online: onlineMap,
            last_seen: Date.now(),
          });
        }
        break;
      }

      case "PING": {
        this.sendFrame(ws, { t: "PONG" });
        break;
      }
    }
  }

  private drainMailbox(userId: string, ws: WebSocket) {
    const queue = this.mailbox.get(userId);
    if (!queue || queue.length === 0) return;

    for (const envelope of queue) {
      if (envelope.groupId) {
        this.sendFrame(ws, {
          t: "GROUP_DELIVER",
          mid: envelope.mid,
          group_id: envelope.groupId,
          from: envelope.from,
          payload: envelope.payload,
          created_at: envelope.timestamp,
          offline_queued: true,
        });
        continue;
      }

      const deliver: DeliverPacket = {
        t: "DELIVER",
        mid: envelope.mid,
        from: envelope.from,
        payload: envelope.payload,
        timestamp: envelope.timestamp,
      };
      this.sendFrame(ws, deliver);
    }
  }

  private pruneExpiredMessages() {
    const now = Date.now();
    this.rateLimiter.cleanup(5 * 60 * 1000, now);
    for (const [userId, queue] of this.mailbox.entries()) {
      const active = queue.filter((m) => m.expiresAt > now);
      if (active.length === 0) {
        this.mailbox.delete(userId);
      } else {
        this.mailbox.set(userId, active);
      }
    }
  }

  private broadcastPresence(userId: string, status: "online" | "offline") {
    const presence: PresencePacket = {
      t: "PRESENCE",
      user_id: userId,
      status,
      last_seen: Date.now(),
    };

    // Broadcast to all connected sockets
    for (const userDevices of this.connections.values()) {
      for (const socket of userDevices.values()) {
        if (socket.readyState === WebSocket.OPEN) {
          this.sendFrame(socket, presence);
        }
      }
    }
  }

  private async handleGroupPacket(ws: WebSocket, raw: Record<string, unknown>, currentClientId?: string) {
    const senderId = currentClientId || this.getClientIdBySocket(ws);
    if (!senderId) {
      this.sendFrame(ws, {
        t: "ERROR",
        code: "UNAUTHORIZED",
        message: "Must send HELLO before group operations",
      });
      return;
    }

    const senderAttachment = {
      clientId: senderId,
      deviceId: "dev_standalone",
      connectedAt: Date.now(),
      lastSeenAt: Date.now(),
      authenticated: true,
    };

    const castWs = ws as unknown as globalThis.WebSocket;

    try {
      const packet = parseGroupPacket(raw);
      switch (packet.t) {
        case "GROUP_CREATE":
          await this.groupBroadcast.handleGroupCreate(castWs, senderAttachment, packet);
          break;
        case "GROUP_JOIN":
          await this.groupBroadcast.handleGroupJoin(castWs, senderAttachment, packet);
          break;
        case "GROUP_LEAVE":
          await this.groupBroadcast.handleGroupLeave(castWs, senderAttachment, packet);
          break;
        case "GROUP_SEND":
          await this.groupBroadcast.handleGroupSend(
            castWs,
            senderAttachment,
            packet,
            async (recipientId, envelope) => {
              const qEnvelope: QueuedEnvelope = {
                mid: envelope.mid,
                from: envelope.from,
                to: recipientId,
                payload: envelope.payload,
                timestamp: envelope.createdAt,
                expiresAt: envelope.expiresAt,
                groupId: envelope.groupId,
              };
              if (!this.mailbox.has(recipientId)) {
                this.mailbox.set(recipientId, []);
              }
              this.mailbox.get(recipientId)!.push(qEnvelope);
            }
          );
          break;
        case "GROUP_QUERY":
          await this.groupBroadcast.handleGroupQuery(castWs, packet);
          break;
      }
    } catch (err: any) {
      if (err instanceof GroupPacketParseError) {
        this.sendFrame(ws, {
          t: "ERROR",
          code: "INVALID_GROUP_PACKET",
          message: err.message,
        });
      } else {
        this.sendFrame(ws, {
          t: "ERROR",
          code: "INTERNAL_ERROR",
          message: "Internal broker error processing group packet",
        });
      }
    }
  }

  private getClientIdBySocket(ws: WebSocket): string | null {
    for (const [clientId, devices] of this.connections.entries()) {
      for (const socket of devices.values()) {
        if (socket === ws) return clientId;
      }
    }
    return null;
  }

  private sendFrame(ws: WebSocket, packet: ErwpPacket) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(serializePacket(packet));
    }
  }

  public start(): Promise<void> {
    return new Promise((resolve) => {
      this.server.listen(this.port, "0.0.0.0", () => {
        console.log(`⚡ EdgeRelay Standalone Server running on http://0.0.0.0:${this.port}`);
        console.log(`🔌 WebSocket Endpoint: ws://localhost:${this.port}`);
        console.log(`🩺 Health check: http://localhost:${this.port}/health`);
        if (!this.authSecret) {
          console.warn(
            `⚠️  [WARNING] AUTH_SECRET is not set. This relay is OPEN to anyone. Set AUTH_SECRET if your relay is public.`
          );
        } else {
          console.log(`🔒 Auth: AUTH_SECRET enabled (Authorization: Bearer header required on WS upgrade)`);
        }
        resolve();
      });
    });
  }

  public stop(): Promise<void> {
    if (this.pruneInterval) clearInterval(this.pruneInterval);
    return new Promise((resolve) => {
      this.wss.close(() => {
        this.server.close(() => resolve());
      });
    });
  }
}

// Auto-run if executed directly
const isDirectRun = process.argv[1]?.endsWith("standalone.ts") || process.argv[1]?.endsWith("standalone.js");
if (isDirectRun || process.env.RUN_STANDALONE === "true") {
  const port = parseInt(process.env.PORT || "3000", 10);
  const server = new StandaloneRelayServer(port);
  server.start().catch(console.error);
}
