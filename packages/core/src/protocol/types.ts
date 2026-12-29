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
  /** Optional long-term identity public key of sender (Base64 SPKI) for TOFU verification */
  id_pub?: string;
}

/**
 * HELLO: Client initiates connection and registers identity.
 * Canonical auth field is `session_token`; legacy `token` is accepted on receive.
 */
export interface HelloPacket {
  t: "HELLO";
  v: typeof ERWP_VERSION;
  client_id: string;
  device_id: string;
  session_token?: string;
  /** @deprecated Legacy alias for `session_token`; accepted on receive for backward compatibility. */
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

// ─────────────────────────────────────────────────────────────────────────────
// ERWP-GROUP/0.1 Extension Packets (Server-Side Fan-out & Broadcast)
// ─────────────────────────────────────────────────────────────────────────────

export interface GroupCreatePacket {
  t: "GROUP_CREATE";
  group_id: string;
  name: string;
  members?: string[];
  metadata?: Record<string, unknown>;
}

export interface GroupJoinPacket {
  t: "GROUP_JOIN";
  group_id: string;
  member_ids: string[];
}

export interface GroupLeavePacket {
  t: "GROUP_LEAVE";
  group_id: string;
  member_ids?: string[];
}

export interface GroupSendPacket {
  t: "GROUP_SEND";
  mid: string;
  group_id: string;
  payload: any;
  ephemeral?: boolean;
  created_at?: number;
}

export interface GroupQueryPacket {
  t: "GROUP_QUERY";
  group_id: string;
}

export interface GroupAckPacket {
  t: "GROUP_ACK";
  mid: string;
  group_id: string;
  online_count: number;
  offline_count: number;
  skipped_self: boolean;
  timestamp: number;
}

export interface GroupDeliverPacket {
  t: "GROUP_DELIVER";
  mid: string;
  group_id: string;
  from: string;
  payload: any;
  created_at: number;
  offline_queued: boolean;
}

export interface GroupEventPacket {
  t: "GROUP_EVENT";
  group_id: string;
  event: "created" | "joined" | "left" | "dissolved";
  actor_id: string;
  affected_ids: string[];
  timestamp: number;
  group_info?: any;
}

export interface GroupInfoPacket {
  t: "GROUP_INFO";
  group_id: string;
  name: string;
  owner_id: string;
  members: string[];
  member_count: number;
  created_at: number;
}

export interface RevokeDevicePacket {
  t: "REVOKE_DEVICE";
  target_device_id: string;
}

export interface SessionRevokedPacket {
  t: "SESSION_REVOKED";
  device_id?: string;
  reason?: string;
  timestamp: number;
}

export interface DeviceRevokedNoticePacket {
  t: "DEVICE_REVOKED_NOTICE";
  device_id: string;
  timestamp: number;
}

export interface DeviceSessionUpdatePacket {
  t: "DEVICE_SESSION_UPDATE";
  device_id: string;
  online: boolean;
  timestamp: number;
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
  | ErrorPacket
  | RevokeDevicePacket
  | SessionRevokedPacket
  | DeviceRevokedNoticePacket
  | DeviceSessionUpdatePacket
  | GroupCreatePacket
  | GroupJoinPacket
  | GroupLeavePacket
  | GroupSendPacket
  | GroupQueryPacket
  | GroupAckPacket
  | GroupDeliverPacket
  | GroupEventPacket
  | GroupInfoPacket;

// ─────────────────────────────────────────────────────────────────────────────
// Canonical aliases (merged from deprecated packets.ts)
// ─────────────────────────────────────────────────────────────────────────────
export type PacketType = ErwpPacket["t"];
export type DeliveryStatus = "stored" | "queued" | "delivered" | "read";
export type EncryptedEnvelopePayload = Partial<EncryptedEnvelope> & {
  dh_key?: string;
  iv: string;
  ciphertext: string;
  ratchet_step?: number;
  [key: string]: unknown;
};
export type HelloFrame = HelloPacket;
export type ReadyFrame = ReadyPacket;
export type SendFrame = SendPacket;
export type DeliverFrame = DeliverPacket;
export type AckFrame = AckPacket;
export type TypingFrame = TypingPacket;
export type SignalRtcFrame = SignalRtcPacket;
export type PresenceFrame = PresencePacket;
export type PingFrame = PingPacket;
export type PongFrame = PongPacket;
export type ErrorFrame = ErrorPacket;
export type ErwpFrame = ErwpPacket;

