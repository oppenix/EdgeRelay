export interface RateLimitBucket {
  tokens: number;
  lastRefillMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

export class TokenBucketRateLimiter {
  private readonly buckets = new Map<string, RateLimitBucket>();
  private readonly capacity: number;
  private readonly refillRatePerSec: number;

  constructor(capacity = 60, refillRatePerSec = 10) {
    if (capacity <= 0) {
      throw new Error("Rate limiter capacity must be greater than 0");
    }
    if (refillRatePerSec <= 0) {
      throw new Error("Rate limiter refillRatePerSec must be greater than 0");
    }
    this.capacity = capacity;
    this.refillRatePerSec = refillRatePerSec;
  }

  public consume(key: string, cost = 1, now = Date.now()): RateLimitResult {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = {
        tokens: this.capacity,
        lastRefillMs: now
      };
      this.buckets.set(key, bucket);
    } else {
      const elapsedSeconds = Math.max(0, (now - bucket.lastRefillMs) / 1000);
      if (elapsedSeconds > 0) {
        const replenished = elapsedSeconds * this.refillRatePerSec;
        bucket.tokens = Math.min(this.capacity, bucket.tokens + replenished);
        bucket.lastRefillMs = now;
      }
    }

    if (bucket.tokens >= cost) {
      bucket.tokens -= cost;
      return {
        allowed: true,
        remaining: Math.floor(bucket.tokens),
        retryAfterMs: 0
      };
    }

    const deficit = cost - bucket.tokens;
    const retryAfterMs = Math.ceil((deficit / this.refillRatePerSec) * 1000);

    return {
      allowed: false,
      remaining: 0,
      retryAfterMs
    };
  }

  public reset(key: string): void {
    this.buckets.delete(key);
  }

  public cleanup(maxIdleMs = 5 * 60 * 1000, now = Date.now()): number {
    let removed = 0;
    for (const [key, bucket] of this.buckets.entries()) {
      if (now - bucket.lastRefillMs > maxIdleMs) {
        this.buckets.delete(key);
        removed++;
      }
    }
    return removed;
  }

  public get size(): number {
    return this.buckets.size;
  }
}

/**
 * Constant-time string comparison to avoid timing side-channels when validating secrets.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.byteLength !== bb.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < ab.byteLength; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}
