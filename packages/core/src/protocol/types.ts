/**
 * EdgeRelay Wire Protocol (ERWP/1.0)
 * Type Definitions & Frame Schemas
 */

export const ERWP_VERSION = "1.0";

/**
 * Standard cryptographic envelope containing Double Ratchet encrypted payload.
 * The server only sees this opaque payload and cannot read the underlying message.
 */
export interface EncryptedEnvelope {
  /** Ephemeral DH public key of sender for this ratchet step (Base64) */
  dh_pub: string;
  /** Message sequence number within current sending chain */
  n: number;
  /** Length of the previous sending chain (for skipped key derivation) */
  pn: number;
  /** 96-bit initialization vector for AES-256-GCM (Base64) */
  iv: string;
  /** Encrypted ciphertext payload (Base64) */
  ciphertext: string;
}

/**
 * HELLO: Client initiates connection and registers identity.
 */
export interface HelloPacket {
  t: "HELLO";
  v: typeof ERWP_VERSION;
  client_id: string;
  device_id: string;
  token?: string;
}

/**
 * READY: Broker accepts connection and signals heartbeat interval.
 */
export interface ReadyPacket {
  t: "READY";
  heartbeat_interval: number;
  server_time: number;
}

/**
 * SEND: Client sends an encrypted envelope to a recipient.
 */
export interface SendPacket {
  t: "SEND";
  mid: string;
  to: string;
  payload: EncryptedEnvelope;
  ephemeral?: boolean;
}

/**
 * DELIVER: Broker delivers an encrypted envelope to the recipient.
 */
export interface DeliverPacket {
  t: "DELIVER";
  mid: string;
  from: string;
  payload: EncryptedEnvelope;
  timestamp: number;
}

/**
 * ACK: Delivery receipt status.
 * - stored: Received by edge mailbox (Single Tick ✓)
 * - delivered: Received by recipient client (Double Tick ✓✓)
 * - read: Read by recipient user (Blue Tick ✓✓)
 */
export interface AckPacket {
  t: "ACK";
  mid: string;
  to?: string;
  from?: string;
  status: "stored" | "delivered" | "read";
}

/**
 * TYPING: Ephemeral typing indicator.
 */
export interface TypingPacket {
  t: "TYPING";
  to: string;
  from?: string;
  is_typing: boolean;
}

/**
 * PRESENCE: Real-time peer status update or batch presence query.
 */
export interface PresencePacket {
  t: "PRESENCE";
  user_id?: string;
  status?: "online" | "offline";
  last_seen?: number;
  action?: "subscribe" | "query" | "update";
  user_ids?: string[];
  online?: Record<string, boolean>;
}

/**
 * SIGNAL_RTC: WebRTC opportunistic signaling payload (SDP offer/answer, ICE candidate, or hangup).
 */
export interface SignalRtcPacket {
  t: "SIGNAL_RTC";
  to: string;
  from?: string;
  sid?: string;
  signal_type: "offer" | "answer" | "candidate" | "ice-candidate" | "hangup";
  data: unknown;
}

/**
 * PING: Client keepalive heartbeat.
 */
export interface PingPacket {
  t: "PING";
}

/**
 * PONG: Server keepalive response.
 */
export interface PongPacket {
  t: "PONG";
}

/**
 * ERROR: Broker error frame.
 */
export interface ErrorPacket {
  t: "ERROR";
  code: string;
  message: string;
}

/**
 * Union of all valid ERWP/1.0 packets.
 */
export type ErwpPacket =
  | HelloPacket
  | ReadyPacket
  | SendPacket
  | DeliverPacket
  | AckPacket
  | TypingPacket
  | PresencePacket
  | SignalRtcPacket
  | PingPacket
  | PongPacket
  | ErrorPacket;
