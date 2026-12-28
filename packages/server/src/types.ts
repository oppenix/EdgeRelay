/**
 * EdgeRelay Wire Protocol (ERWP/1.0) & Durable Object State Types
 */

export interface Env {
  MAILBOX_DO: DurableObjectNamespace;
  PROTOCOL_VERSION?: string;
  HEARTBEAT_INTERVAL_SEC?: string;
  MESSAGE_TTL_MS?: string;
  RATE_LIMIT_CAPACITY?: string;
  RATE_LIMIT_REFILL_PER_SEC?: string;
  MAX_PAYLOAD_BYTES?: string;
  ALLOWED_ORIGINS?: string;
  AUTH_SECRET?: string;
}

export interface SocketAttachment {
  clientId: string;
  deviceId: string;
  connectedAt: number;
  lastSeenAt: number;
  authenticated: boolean;
  sessionToken?: string;
}

export interface EncryptedPayload {
  dh_key?: string;
  iv: string;
  ciphertext: string;
  ratchet_step?: number;
  [key: string]: unknown;
}

export type AckStatus = "stored" | "queued" | "delivered" | "read";

export interface HelloPacket {
  t: "HELLO";
  v?: "1.0";
  client_id: string;
  device_id: string;
  session_token?: string;
}

export interface ReadyPacket {
  t: "READY";
  v: "1.0";
  client_id: string;
  device_id: string;
  heartbeat_interval: number;
  server_time: number;
}

export interface SendPacket {
  t: "SEND";
  mid: string;
  to: string;
  ephemeral?: boolean;
  payload: EncryptedPayload | string;
  created_at?: number;
}

export interface DeliverPacket {
  t: "DELIVER";
  mid: string;
  from: string;
  to: string;
  ephemeral?: boolean;
  payload: EncryptedPayload | string;
  created_at: number;
  timestamp?: number;
  offline_queued?: boolean;
}

export interface AckPacket {
  t: "ACK";
  mid: string;
  status: AckStatus;
  to?: string;
  from?: string;
  timestamp?: number;
}

export interface TypingPacket {
  t: "TYPING";
  to: string;
  from?: string;
  is_typing: boolean;
}

export interface SignalRtcPacket {
  t: "SIGNAL_RTC";
  to: string;
  from?: string;
  sid: string;
  signal_type: "offer" | "answer" | "candidate" | "ice-candidate" | "hangup";
  data: unknown;
}

export interface PresencePacket {
  t: "PRESENCE";
  action?: "subscribe" | "query" | "update";
  user_ids?: string[];
  user_id?: string;
  status?: "online" | "offline";
  online?: Record<string, boolean>;
  timestamp?: number;
}

export interface PingPacket {
  t: "PING";
  ts?: number;
}

export interface PongPacket {
  t: "PONG";
  ts: number;
}

export interface ErrorPacket {
  t: "ERROR";
  code:
    | "INVALID_FRAME"
    | "PAYLOAD_TOO_LARGE"
    | "UNAUTHENTICATED"
    | "RATE_LIMITED"
    | "INVALID_PACKET"
    | "INTERNAL_ERROR";
  message: string;
  mid?: string;
  retry_after_ms?: number;
}

export type InboundClientPacket =
  | HelloPacket
  | SendPacket
  | AckPacket
  | TypingPacket
  | SignalRtcPacket
  | PresencePacket
  | PingPacket;

export type OutboundServerPacket =
  | ReadyPacket
  | DeliverPacket
  | AckPacket
  | TypingPacket
  | SignalRtcPacket
  | PresencePacket
  | PongPacket
  | ErrorPacket;

export type ErwpPacket = InboundClientPacket | OutboundServerPacket;

export interface StoredEnvelope {
  mid: string;
  from: string;
  to: string;
  ephemeral: boolean;
  payload: EncryptedPayload | string;
  createdAt: number;
  expiresAt: number;
  /** Present when queued from a GROUP_SEND broadcast so drain emits GROUP_DELIVER */
  groupId?: string;
}

export interface MessageRouteRecord {
  mid: string;
  from: string;
  to: string;
  createdAt: number;
}
