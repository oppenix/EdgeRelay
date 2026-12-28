import {
  serializePacket,
  parsePacket,
  type ErwpPacket,
  type HelloPacket,
} from "../../core/src/index.ts";

export type ConnectionState = "disconnected" | "connecting" | "connected" | "reconnecting";

export interface ConnectionOptions {
  endpoint: string;
  clientId: string;
  deviceId: string;
  token?: string;
  heartbeatIntervalMs?: number;
  minRetryDelayMs?: number;
  maxRetryDelayMs?: number;
}

export type PacketHandler = (packet: ErwpPacket) => void;
export type StateChangeHandler = (state: ConnectionState) => void;

/**
 * Resilient, Auto-Reconnecting WebSocket Connection Manager
 * Handles edge handshakes, network drops, and offline queueing.
 */
const MAX_OUTBOUND_QUEUE = 500;

export class ConnectionManager {
  private ws: WebSocket | null = null;
  private state: ConnectionState = "disconnected";
  private options: ConnectionOptions;

  private retryAttempt = 0;
  private retryTimer: any = null;
  private pingTimer: any = null;
  private isExplicitlyClosed = false;

  private packetHandlers: Set<PacketHandler> = new Set();
  private stateHandlers: Set<StateChangeHandler> = new Set();
  private outboundQueue: ErwpPacket[] = [];

  constructor(options: ConnectionOptions) {
    this.options = {
      heartbeatIntervalMs: 25000,
      minRetryDelayMs: 500,
      maxRetryDelayMs: 15000,
      ...options,
    };
  }

  public getState(): ConnectionState {
    return this.state;
  }

  public onPacket(handler: PacketHandler): () => void {
    this.packetHandlers.add(handler);
    return () => this.packetHandlers.delete(handler);
  }

  public onStateChange(handler: StateChangeHandler): () => void {
    this.stateHandlers.add(handler);
    handler(this.state);
    return () => this.stateHandlers.delete(handler);
  }

  private setState(newState: ConnectionState) {
    if (this.state !== newState) {
      this.state = newState;
      for (const h of this.stateHandlers) {
        h(newState);
      }
    }
  }

  /**
   * Initiates the connection to the EdgeRelay broker.
   */
  public connect() {
    this.isExplicitlyClosed = false;
    this.cleanupSocket();

    this.setState(this.retryAttempt > 0 ? "reconnecting" : "connecting");

    try {
      const url = new URL(this.options.endpoint);
      url.searchParams.set("client_id", this.options.clientId);
      url.searchParams.set("device_id", this.options.deviceId);
      if (this.options.token) {
        url.searchParams.set("token", this.options.token);
      }

      // Support universal WebSocket (browser window.WebSocket or Node WebSocket)
      const WsClass = typeof WebSocket !== "undefined" ? WebSocket : (globalThis as any).WebSocket;
      if (!WsClass) {
        throw new Error("WebSocket constructor not available in environment");
      }

      const ws = new WsClass(url.toString());
      this.ws = ws;

      ws.onopen = () => {
        this.retryAttempt = 0;
        this.sendHello();
      };

      ws.onmessage = (event: MessageEvent) => {
        this.handleRawMessage(event.data);
      };

      ws.onclose = () => {
        if (!this.isExplicitlyClosed) {
          this.scheduleReconnect();
        } else {
          this.setState("disconnected");
        }
      };

      ws.onerror = (err: any) => {
        console.warn("[EdgeRelay:Socket] WebSocket error:", err);
      };
    } catch (e) {
      console.warn("[EdgeRelay:Socket] Connection setup error:", e);
      this.scheduleReconnect();
    }
  }

  /**
   * Sends HELLO handshake frame.
   */
  private sendHello() {
    const hello: HelloPacket = {
      t: "HELLO",
      v: "1.0",
      client_id: this.options.clientId,
      device_id: this.options.deviceId,
      token: this.options.token,
    };
    this.sendRaw(hello);
  }

  /**
   * Internal parser and packet distributor.
   */
  private handleRawMessage(raw: unknown) {
    if (typeof raw !== "string") return;

    try {
      const packet = parsePacket(raw);

      if (packet.t === "READY") {
        this.setState("connected");
        this.startHeartbeat(packet.heartbeat_interval * 1000);
        this.flushOutboundQueue();
      } else if (packet.t === "PONG") {
        // Heartbeat acknowledged
      }

      for (const handler of this.packetHandlers) {
        handler(packet);
      }
    } catch (err) {
      console.error("[EdgeRelay:Socket] Failed to parse frame:", err);
    }
  }

  /**
   * Enqueues or immediately sends a packet.
   */
  public send(packet: ErwpPacket) {
    if (this.state === "connected" && this.ws?.readyState === 1) {
      this.sendRaw(packet);
    } else {
      if (this.outboundQueue.length >= MAX_OUTBOUND_QUEUE) {
        this.outboundQueue.shift();
      }
      this.outboundQueue.push(packet);
    }
  }

  private sendRaw(packet: ErwpPacket) {
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(serializePacket(packet));
    }
  }

  private flushOutboundQueue() {
    while (this.outboundQueue.length > 0 && this.state === "connected") {
      const packet = this.outboundQueue.shift();
      if (packet) this.sendRaw(packet);
    }
  }

  private startHeartbeat(intervalMs: number) {
    this.stopHeartbeat();
    this.pingTimer = setInterval(() => {
      if (this.state === "connected") {
        this.sendRaw({ t: "PING" });
      }
    }, intervalMs || this.options.heartbeatIntervalMs);
  }

  private stopHeartbeat() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private scheduleReconnect() {
    this.stopHeartbeat();
    this.setState("reconnecting");

    if (this.retryTimer) return;

    this.retryAttempt++;
    const base = this.options.minRetryDelayMs!;
    const max = this.options.maxRetryDelayMs!;
    const exponential = Math.min(max, base * Math.pow(1.5, this.retryAttempt));
    const jitter = Math.random() * 500;
    const delay = Math.round(exponential + jitter);

    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private cleanupSocket() {
    this.stopHeartbeat();
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
  }

  public disconnect() {
    this.isExplicitlyClosed = true;
    this.cleanupSocket();
    this.setState("disconnected");
  }
}
