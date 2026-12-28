import { loadBrokerConfig } from "./config.js";
import { MailboxDurableObject } from "./mailbox.js";
import { TokenBucketRateLimiter } from "./rate-limiter.js";
import type { Env } from "./types.js";

export { MailboxDurableObject };

const edgeHandshakeLimiter = new TokenBucketRateLimiter(30, 5);
let lastLimiterCleanup = 0;

function constantTimeEqual(a: string, b: string): boolean {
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

export default {
  async fetch(
    request: Request,
    env: Env,
    _ctx?: ExecutionContext
  ): Promise<Response> {
    const config = loadBrokerConfig(env);
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");

    if (!isOriginAllowed(origin, config.allowedOrigins)) {
      return new Response("Forbidden Origin", { status: 403 });
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: buildCorsHeaders(origin)
      });
    }

    if (url.pathname === "/health" || url.pathname === "/status") {
      return Response.json(
        {
          service: "edgerelay-broker",
          protocol: "ERWP/" + config.protocolVersion,
          status: "ok",
          hibernation: true,
          timestamp: Date.now()
        },
        {
          status: 200,
          headers: buildCorsHeaders(origin)
        }
      );
    }

    const upgradeHeader = request.headers.get("Upgrade");
    if (upgradeHeader && upgradeHeader.toLowerCase() === "websocket") {
      const clientIp =
        request.headers.get("CF-Connecting-IP") ||
        url.searchParams.get("client_id") ||
        "anonymous-ip";

      const now = Date.now();
      if (now - lastLimiterCleanup > 60_000) {
        edgeHandshakeLimiter.cleanup(5 * 60 * 1000, now);
        lastLimiterCleanup = now;
      }

      const rateCheck = edgeHandshakeLimiter.consume("handshake:" + clientIp, 1, now);
      if (!rateCheck.allowed) {
        return new Response("Too Many Handshake Requests", {
          status: 429,
          headers: {
            "Retry-After": String(Math.ceil(rateCheck.retryAfterMs / 1000))
          }
        });
      }

      if (config.authSecret) {
        const token =
          url.searchParams.get("token") ||
          request.headers
            .get("Authorization")
            ?.replace(/^Bearer\s+/i, "")
            .trim();
        if (!token || !constantTimeEqual(token, config.authSecret)) {
          return new Response("Unauthorized Handshake Token", { status: 401 });
        }
      }

      const namespaceShard =
        url.searchParams.get("namespace")?.trim() || "global";
      const doId = env.MAILBOX_DO.idFromName(namespaceShard);
      const stub = env.MAILBOX_DO.get(doId);

      return stub.fetch(request);
    }

    return Response.json(
      {
        name: "EdgeRelay Serverless Broker",
        protocol: "ERWP/1.0",
        upgrade: "Connect via WebSocket (wss://) with ?client_id=<id>&device_id=<dev>"
      },
      {
        status: 200,
        headers: buildCorsHeaders(origin)
      }
    );
  }
};

function isOriginAllowed(
  origin: null | string,
  allowedOrigins: string[]
): boolean {
  if (!origin || allowedOrigins.includes("*")) {
    return true;
  }
  return allowedOrigins.includes(origin);
}

function buildCorsHeaders(origin: string | null): HeadersInit {
  return {
    "Access-Control-Allow-Origin": origin ?? "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, Upgrade, Connection",
    "Access-Control-Max-Age": "86400"
  };
}
