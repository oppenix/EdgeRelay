import {
  type BrokerConfig,
  loadBrokerConfig,
  SEVEN_DAYS_MS
} from "./config.js";
import { TokenBucketRateLimiter } from "./rate-limiter.js";
import {
  dispatchPacket,
  PacketParseError,
  sendPacket
} from "./router.js";
import type {
  AckPacket,
  DeliverPacket,
  Env,
  HelloPacket,
  MessageRouteRecord,
  PingPacket,
  PresencePacket,
  SendPacket,
  SignalRtcPacket,
  SocketAttachment,
  StoredEnvelope,
  TypingPacket
} from "./types.js";
import {
  GroupBroadcastMixin,
  parseGroupPacket,
  GroupPacketParseError
} from "./group-broadcast.js";

export class MailboxDurableObject implements DurableObject {
  private readonly ctx: DurableObjectState;
  private readonly config: BrokerConfig;
  private readonly rateLimiter: TokenBucketRateLimiter;
  private readonly presenceMap = new Map<string, Set<WebSocket>>();
  private readonly routeCache = new Map<string, MessageRouteRecord>();

  /** R&D: Group broadcast fan-out engine (ERWP-GROUP/0.1) */
  private readonly groupBroadcast: GroupBroadcastMixin;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.config = loadBrokerConfig(env);
    this.rateLimiter = new TokenBucketRateLimiter(
      this.config.rateLimitCapacity,
      this.config.rateLimitRefillPerSec
    );
    // Wire the group broadcast mixin — it shares the same presenceMap and DO storage
    this.groupBroadcast = new GroupBroadcastMixin(
      this.ctx as unknown as import("./group-broadcast.js").DOContext,
      () => this.presenceMap,
      this.config.messageTtlMs || SEVEN_DAYS_MS
    );
  }

  public async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/__status") {
      this.syncPresenceFromHibernation();
      return Response.json({
        status: "ok",
        protocol: "ERWP/1.0",
        onlineUsers: Array.from(this.presenceMap.keys()),
        activeSockets: this.ctx.getWebSockets().length
      });
    }

    const upgradeHeader = request.headers.get("Upgrade");
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== "websocket") {
      return new Response("Expected Upgrade: websocket", { status: 426 });
    }

    const clientId = (url.searchParams.get("client_id") ?? "").trim();
    const deviceId = (url.searchParams.get("device_id") ?? "default").trim();
    const sessionToken = url.searchParams.get("token") ?? undefined;

    const webSocketPair = new WebSocketPair();
    const [client, server] = Object.values(webSocketPair);

    const tags: string[] = [];
    if (clientId) tags.push("client:" + clientId);
    if (deviceId) tags.push("device:" + deviceId);
    this.ctx.acceptWebSocket(server, tags);

    const now = Date.now();
    const attachment: SocketAttachment = {
      clientId,
      deviceId,
      connectedAt: now,
      lastSeenAt: now,
      authenticated: Boolean(clientId),
      sessionToken
    };
    server.serializeAttachment(attachment);

    if (clientId) {
      this.registerSocketInMemory(clientId, server);
      await this.drainOfflineMailbox(clientId, server);
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  public async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer
  ): Promise<void> {
    await this.handleIncomingPacket(ws, message);
  }

  public async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    _wasClean: boolean
  ): Promise<void> {
    const attachment = this.getAttachment(ws);
    if (attachment?.clientId) {
      this.unregisterSocketInMemory(attachment.clientId, ws);
    }
    try {
      ws.close(code || 1000, reason || "Client closed connection");
    } catch {
      // Ignore close errors
    }
  }

  public async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    const attachment = this.getAttachment(ws);
    if (attachment?.clientId) {
      this.unregisterSocketInMemory(attachment.clientId, ws);
    }
    try {
      ws.close(1011, "WebSocket transport error");
    } catch {
      // Ignore close errors
    }
  }

  public async alarm(): Promise<void> {
    const now = Date.now();
    const ttlMs = this.config.messageTtlMs || SEVEN_DAYS_MS;
    const messages = await this.ctx.storage.list<StoredEnvelope>({
      prefix: "msg:"
    });

    let earliestNextExpiry: number | null = null;
    const keysToDelete: string[] = [];

    for (const [key, msg] of messages) {
      const age = now - msg.createdAt;
      const isExpired =
        age > ttlMs || (typeof msg.expiresAt === "number" && now >= msg.expiresAt);

      if (isExpired) {
        keysToDelete.push(key);
        this.routeCache.delete(msg.mid);
      } else {
        const expiresAt = msg.expiresAt ?? msg.createdAt + ttlMs;
        if (earliestNextExpiry === null || expiresAt < earliestNextExpiry) {
          earliestNextExpiry = expiresAt;
        }
      }
    }

    for (const key of keysToDelete) {
      await this.ctx.storage.delete(key);
    }

    this.rateLimiter.cleanup(5 * 60 * 1000, now);

    if (earliestNextExpiry !== null) {
      await this.ctx.storage.setAlarm(Math.max(now + 1000, earliestNextExpiry));
    }
  }

  public async handleIncomingPacket(
    ws: WebSocket,
    rawMessage: string | ArrayBuffer
  ): Promise<void> {
    const attachment = this.getAttachment(ws);
    const rateKey = attachment?.clientId || "anonymous";
    const rateResult = this.rateLimiter.consume(rateKey);

    if (!rateResult.allowed) {
      sendPacket(ws, {
        t: "ERROR",
        code: "RATE_LIMITED",
        message: "Rate limit exceeded. Please slow down.",
        retry_after_ms: rateResult.retryAfterMs
      });
      return;
    }

    // ── ERWP-GROUP/0.1: Try to route group packets first ──────────────────
    const textDecoder = new TextDecoder();
    const rawText = typeof rawMessage === "string" ? rawMessage : textDecoder.decode(rawMessage);
    let parsedFrame: Record<string, unknown> | null = null;
    try {
      const f = JSON.parse(rawText);
      if (f && typeof f === "object" && typeof f.t === "string" && (f.t as string).startsWith("GROUP_")) {
        parsedFrame = f as Record<string, unknown>;
      }
    } catch {
      // Not valid JSON — will fail below in dispatchPacket too
    }

    if (parsedFrame !== null) {
      // Route to group broadcast engine
      try {
        const groupPacket = parseGroupPacket(parsedFrame);
        const sender = this.requireAuthenticatedSender(ws);
        if (!sender) return;

        switch (groupPacket.t) {
          case "GROUP_CREATE":
            await this.groupBroadcast.handleGroupCreate(ws, sender, groupPacket);
            break;
          case "GROUP_JOIN":
            await this.groupBroadcast.handleGroupJoin(ws, sender, groupPacket);
            break;
          case "GROUP_LEAVE":
            await this.groupBroadcast.handleGroupLeave(ws, sender, groupPacket);
            break;
          case "GROUP_SEND":
            await this.groupBroadcast.handleGroupSend(
              ws,
              sender,
              groupPacket,
              async (recipientId, envelope) => {
                const storageKey = this.getEnvelopeStorageKey(recipientId, envelope.mid);
                await this.ctx.storage.put(storageKey, envelope);
                await this.scheduleExpiryAlarm(Date.now() + (this.config.messageTtlMs || SEVEN_DAYS_MS));
              }
            );
            break;
          case "GROUP_QUERY":
            await this.groupBroadcast.handleGroupQuery(ws, groupPacket);
            break;
        }
      } catch (err) {
        if (err instanceof GroupPacketParseError) {
          sendPacket(ws, {
            t: "ERROR",
            code: "INVALID_PACKET",
            message: err.message
          });
        } else {
          sendPacket(ws, {
            t: "ERROR",
            code: "INTERNAL_ERROR",
            message: "Internal broker error processing group packet"
          });
        }
      }
      return;
    }

    // ── Standard ERWP/1.0 packet dispatch ────────────────────────────────
    try {
      await dispatchPacket(
        ws,
        rawMessage,
        {
          onHello: (socket, packet) => this.handleHello(socket, packet),
          onSend: (socket, packet) => this.handleSend(socket, packet),
          onAck: (socket, packet) => this.handleAck(socket, packet),
          onTyping: (socket, packet) => this.handleTyping(socket, packet),
          onSignalRtc: (socket, packet) => this.handleSignalRtc(socket, packet),
          onPresence: (socket, packet) => this.handlePresence(socket, packet),
          onPing: (socket, packet) => this.handlePing(socket, packet)
        },
        this.config.maxPayloadBytes
      );
    } catch (err) {
      if (err instanceof PacketParseError) {
        sendPacket(ws, {
          t: "ERROR",
          code: err.code,
          message: err.message,
          mid: err.mid
        });
      } else {
        sendPacket(ws, {
          t: "ERROR",
          code: "INTERNAL_ERROR",
          message: "Internal broker error while processing frame"
        });
      }
    }
  }

  private async handleHello(ws: WebSocket, packet: HelloPacket): Promise<void> {
    const now = Date.now();
    const existing = this.getAttachment(ws);

    if (existing?.clientId && existing.clientId !== packet.client_id) {
      this.unregisterSocketInMemory(existing.clientId, ws);
    }

    const updatedAttachment: SocketAttachment = {
      clientId: packet.client_id,
      deviceId: packet.device_id || existing?.deviceId || "default",
      connectedAt: existing?.connectedAt ?? now,
      lastSeenAt: now,
      authenticated: true,
      sessionToken: packet.session_token ?? existing?.sessionToken
    };

    ws.serializeAttachment(updatedAttachment);
    this.registerSocketInMemory(packet.client_id, ws);

    sendPacket(ws, {
      t: "READY",
      v: "1.0",
      client_id: updatedAttachment.clientId,
      device_id: updatedAttachment.deviceId,
      heartbeat_interval: this.config.heartbeatIntervalSec,
      server_time: now
    });

    await this.drainOfflineMailbox(updatedAttachment.clientId, ws);
  }

  private async handleSend(ws: WebSocket, packet: SendPacket): Promise<void> {
    const sender = this.requireAuthenticatedSender(ws, packet.mid);
    if (!sender) return;

    const now = Date.now();
    const createdAt = packet.created_at ?? now;
    const recipientId = packet.to;

    if (this.routeCache.size >= 10_000) {
      const oldestKey = this.routeCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.routeCache.delete(oldestKey);
      }
    }
    this.routeCache.set(packet.mid, {
      mid: packet.mid,
      from: sender.clientId,
      to: recipientId,
      createdAt: now
    });

    const recipientSockets = this.getRecipientSockets(recipientId);

    if (recipientSockets.length > 0) {
      const deliverFrame: DeliverPacket = {
        t: "DELIVER",
        mid: packet.mid,
        from: sender.clientId,
        to: recipientId,
        ephemeral: packet.ephemeral,
        payload: packet.payload,
        created_at: createdAt,
        timestamp: createdAt,
        offline_queued: false
      };

      let deliveredToAnySocket = false;
      for (const recipientSocket of recipientSockets) {
        if (sendPacket(recipientSocket, deliverFrame)) {
          deliveredToAnySocket = true;
        }
      }

      if (deliveredToAnySocket) {
        return;
      }
    }

    if (packet.ephemeral) {
      return;
    }

    const ttlMs = this.config.messageTtlMs || SEVEN_DAYS_MS;
    const envelope: StoredEnvelope = {
      mid: packet.mid,
      from: sender.clientId,
      to: recipientId,
      ephemeral: false,
      payload: packet.payload,
      createdAt,
      expiresAt: now + ttlMs
    };

    const storageKey = this.getEnvelopeStorageKey(recipientId, packet.mid);
    await this.ctx.storage.put(storageKey, envelope);
    await this.scheduleExpiryAlarm(now + ttlMs);

    sendPacket(ws, {
      t: "ACK",
      mid: packet.mid,
      status: "stored",
      to: recipientId,
      timestamp: now
    });
  }

  private async handleAck(ws: WebSocket, packet: AckPacket): Promise<void> {
    const ackSender = this.requireAuthenticatedSender(ws, packet.mid);
    if (!ackSender) return;

    const bobId = ackSender.clientId;
    const mid = packet.mid;
    const storageKey = this.getEnvelopeStorageKey(bobId, mid);

    const route = this.routeCache.get(mid);
    let originalSenderId = packet.to ?? route?.from;

    if (!originalSenderId) {
      const stored = await this.ctx.storage.get<StoredEnvelope>(storageKey);
      if (stored) {
        originalSenderId = stored.from;
      }
    }

    await this.ctx.storage.delete(storageKey);

    if (packet.status === "read") {
      this.routeCache.delete(mid);
    }

    if (originalSenderId) {
      const aliceSockets = this.getRecipientSockets(originalSenderId);
      const outboundAck: AckPacket = {
        t: "ACK",
        mid,
        status: packet.status,
        from: bobId,
        to: originalSenderId,
        timestamp: packet.timestamp ?? Date.now()
      };

      for (const aliceWs of aliceSockets) {
        sendPacket(aliceWs, outboundAck);
      }
    }
  }

  private async handleTyping(ws: WebSocket, packet: TypingPacket): Promise<void> {
    const sender = this.requireAuthenticatedSender(ws);
    if (!sender) return;

    const recipientSockets = this.getRecipientSockets(packet.to);
    if (recipientSockets.length === 0) return;

    const outbound: TypingPacket = {
      t: "TYPING",
      to: packet.to,
      from: sender.clientId,
      is_typing: packet.is_typing
    };

    for (const targetWs of recipientSockets) {
      sendPacket(targetWs, outbound);
    }
  }

  private async handleSignalRtc(
    ws: WebSocket,
    packet: SignalRtcPacket
  ): Promise<void> {
    const sender = this.requireAuthenticatedSender(ws);
    if (!sender) return;

    const recipientSockets = this.getRecipientSockets(packet.to);
    if (recipientSockets.length === 0) return;

    const outbound: SignalRtcPacket = {
      t: "SIGNAL_RTC",
      to: packet.to,
      from: sender.clientId,
      sid: packet.sid,
      signal_type: packet.signal_type,
      data: packet.data
    };

    for (const targetWs of recipientSockets) {
      sendPacket(targetWs, outbound);
    }
  }

  private async handlePresence(
    ws: WebSocket,
    packet: PresencePacket
  ): Promise<void> {
    this.syncPresenceFromHibernation();
    const requestedIds = (packet.user_ids ?? []).slice(0, 100);
    const onlineStatus: Record<string, boolean> = {};

    for (const uid of requestedIds) {
      const sockets = this.presenceMap.get(uid);
      onlineStatus[uid] = Boolean(sockets && sockets.size > 0);
    }

    sendPacket(ws, {
      t: "PRESENCE",
      action: packet.action ?? "query",
      online: onlineStatus,
      timestamp: Date.now()
    });
  }

  private async handlePing(ws: WebSocket, packet: PingPacket): Promise<void> {
    const attachment = this.getAttachment(ws);
    if (attachment) {
      attachment.lastSeenAt = Date.now();
      ws.serializeAttachment(attachment);
    }
    sendPacket(ws, {
      t: "PONG",
      ts: packet.ts ?? Date.now()
    });
  }

  public async drainOfflineMailbox(
    clientId: string,
    ws: WebSocket
  ): Promise<number> {
    if (!clientId) return 0;

    const prefix = "msg:" + clientId + ":";
    const storedEnvelopes = await this.ctx.storage.list<StoredEnvelope>({
      prefix
    });

    if (storedEnvelopes.size === 0) {
      return 0;
    }

    const now = Date.now();
    const ttlMs = this.config.messageTtlMs || SEVEN_DAYS_MS;
    let deliveredCount = 0;

    for (const [key, envelope] of storedEnvelopes) {
      if (now - envelope.createdAt > ttlMs) {
        await this.ctx.storage.delete(key);
        continue;
      }

      this.routeCache.set(envelope.mid, {
        mid: envelope.mid,
        from: envelope.from,
        to: envelope.to,
        createdAt: envelope.createdAt
      });

      if (envelope.groupId) {
        try {
          ws.send(
            JSON.stringify({
              t: "GROUP_DELIVER",
              mid: envelope.mid,
              group_id: envelope.groupId,
              from: envelope.from,
              payload: envelope.payload,
              created_at: envelope.createdAt,
              offline_queued: true
            })
          );
          deliveredCount++;
        } catch {
          // Socket closed during drain
        }
        continue;
      }

      const deliverPacket: DeliverPacket = {
        t: "DELIVER",
        mid: envelope.mid,
        from: envelope.from,
        to: envelope.to,
        ephemeral: envelope.ephemeral,
        payload: envelope.payload,
        created_at: envelope.createdAt,
        timestamp: envelope.createdAt,
        offline_queued: true
      };

      if (sendPacket(ws, deliverPacket)) {
        deliveredCount++;
      }
    }

    return deliveredCount;
  }

  private getRecipientSockets(recipientId: string): WebSocket[] {
    this.syncPresenceFromHibernation();
    const set = this.presenceMap.get(recipientId);
    if (!set || set.size === 0) return [];
    return Array.from(set);
  }

  private syncPresenceFromHibernation(): void {
    this.presenceMap.clear();
    const allSockets = this.ctx.getWebSockets();
    for (const socket of allSockets) {
      const attachment = this.getAttachment(socket);
      if (attachment?.clientId) {
        let userSet = this.presenceMap.get(attachment.clientId);
        if (!userSet) {
          userSet = new Set<WebSocket>();
          this.presenceMap.set(attachment.clientId, userSet);
        }
        userSet.add(socket);
      }
    }
  }

  private registerSocketInMemory(clientId: string, ws: WebSocket): void {
    if (!clientId) return;
    let set = this.presenceMap.get(clientId);
    if (!set) {
      set = new Set<WebSocket>();
      this.presenceMap.set(clientId, set);
    }
    set.add(ws);
  }

  private unregisterSocketInMemory(clientId: string, ws: WebSocket): void {
    const set = this.presenceMap.get(clientId);
    if (!set) return;
    set.delete(ws);
    if (set.size === 0) {
      this.presenceMap.delete(clientId);
    }
  }

  private getAttachment(ws: WebSocket): SocketAttachment | null {
    try {
      const raw = ws.deserializeAttachment();
      if (raw && typeof raw === "object") {
        return raw as SocketAttachment;
      }
      return null;
    } catch {
      return null;
    }
  }

  private requireAuthenticatedSender(
    ws: WebSocket,
    mid?: string
  ): SocketAttachment | null {
    const attachment = this.getAttachment(ws);
    if (!attachment || !attachment.clientId) {
      sendPacket(ws, {
        t: "ERROR",
        code: "UNAUTHENTICATED",
        message:
          "Socket is not identified. Send a HELLO packet or provide ?client_id= in handshake URL.",
        mid
      });
      return null;
    }
    return attachment;
  }

  private async scheduleExpiryAlarm(targetMs: number): Promise<void> {
    const existing = await this.ctx.storage.getAlarm();
    if (existing === null || targetMs < existing) {
      await this.ctx.storage.setAlarm(targetMs);
    }
  }

  private getEnvelopeStorageKey(recipientId: string, mid: string): string {
    return "msg:" + recipientId + ":" + mid;
  }
}
