/**
 * @edgerelay/core - ERWP/1.0 Shared Wire Protocol Frame Definitions
 * Joint Contract between Pream (packages/server) and Janardhan (packages/client)
 */

export const ERWP_VERSION = "1.0" as const;

export type PacketType =
  | "HELLO"
  | "READY"
  | "SEND"
  | "DELIVER"
  | "ACK"
  | "TYPING"
  | "SIGNAL_RTC"
  | "PRESENCE"
  | "PING"
  | "PONG"
  | "ERROR";

export type DeliveryStatus = "stored" | "queued" | "delivered" | "read";

export interface EncryptedEnvelopePayload {
  dh_key?: string;
  iv: string;
  ciphertext: string;
  ratchet_step?: number;
  [key: string]: unknown;
}

export interface HelloFrame {
  t: "HELLO";
  v: "1.0";
  client_id: string;
  device_id: string;
  session_token?: string;
}

export interface ReadyFrame {
  t: "READY";
  v: "1.0";
  client_id: string;
  device_id: string;
  heartbeat_interval: number;
  server_time: number;
}

export interface SendFrame {
  t: "SEND";
  mid: string;
  to: string;
  ephemeral?: boolean;
  payload: EncryptedEnvelopePayload | string;
  created_at?: number;
}

export interface DeliverFrame {
  t: "DELIVER";
  mid: string;
  from: string;
  to: string;
  ephemeral?: boolean;
  payload: EncryptedEnvelopePayload | string;
  created_at: number;
  offline_queued?: boolean;
}

export interface AckFrame {
  t: "ACK";
  mid: string;
  status: DeliveryStatus;
  to?: string;
  from?: string;
  timestamp?: number;
}

export interface TypingFrame {
  t: "TYPING";
  to: string;
  from?: string;
  is_typing: boolean;
}

export interface SignalRtcFrame {
  t: "SIGNAL_RTC";
  to: string;
  from?: string;
  sid: string;
  signal_type: "offer" | "answer" | "ice-candidate" | "hangup";
  data: unknown;
}

export interface PresenceFrame {
  t: "PRESENCE";
  action?: "subscribe" | "query" | "update";
  user_ids?: string[];
  online?: Record<string, boolean>;
  timestamp?: number;
}

export interface PingFrame {
  t: "PING";
  ts?: number;
}

export interface PongFrame {
  t: "PONG";
  ts: number;
}

export interface ErrorFrame {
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

export type ErwpFrame =
  | HelloFrame
  | ReadyFrame
  | SendFrame
  | DeliverFrame
  | AckFrame
  | TypingFrame
  | SignalRtcFrame
  | PresenceFrame
  | PingFrame
  | PongFrame
  | ErrorFrame;
