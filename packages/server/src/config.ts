import type { Env } from "./types.js";

export interface BrokerConfig {
  protocolVersion: "1.0";
  heartbeatIntervalSec: number;
  messageTtlMs: number;
  rateLimitCapacity: number;
  rateLimitRefillPerSec: number;
  maxPayloadBytes: number;
  allowedOrigins: string[];
  authSecret?: string;
}

export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000; // 604,800,000 ms
export const DEFAULT_HEARTBEAT_INTERVAL_SEC = 30;
export const DEFAULT_RATE_LIMIT_CAPACITY = 60;
export const DEFAULT_RATE_LIMIT_REFILL_PER_SEC = 10;
export const DEFAULT_MAX_PAYLOAD_BYTES = 64 * 1024; // 64 KB max WebSocket frame

export function loadBrokerConfig(env?: Partial<Env>): BrokerConfig {
  const heartbeatIntervalSec = parsePositiveInt(
    env?.HEARTBEAT_INTERVAL_SEC,
    DEFAULT_HEARTBEAT_INTERVAL_SEC
  );
  const messageTtlMs = parsePositiveInt(env?.MESSAGE_TTL_MS, SEVEN_DAYS_MS);
  const rateLimitCapacity = parsePositiveInt(
    env?.RATE_LIMIT_CAPACITY,
    DEFAULT_RATE_LIMIT_CAPACITY
  );
  const rateLimitRefillPerSec = parsePositiveInt(
    env?.RATE_LIMIT_REFILL_PER_SEC,
    DEFAULT_RATE_LIMIT_REFILL_PER_SEC
  );
  const maxPayloadBytes = parsePositiveInt(
    env?.MAX_PAYLOAD_BYTES,
    DEFAULT_MAX_PAYLOAD_BYTES
  );

  const rawOrigins = env?.ALLOWED_ORIGINS?.trim() || "*";
  const allowedOrigins =
    rawOrigins === "*"
      ? ["*"]
      : rawOrigins
          .split(",")
          .map((o) => o.trim())
          .filter(Boolean);

  return {
    protocolVersion: "1.0",
    heartbeatIntervalSec,
    messageTtlMs,
    rateLimitCapacity,
    rateLimitRefillPerSec,
    maxPayloadBytes,
    allowedOrigins,
    authSecret: env?.AUTH_SECRET
  };
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
