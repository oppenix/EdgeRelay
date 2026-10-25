import { ERWP_VERSION, type ErwpPacket } from "./types.ts";

export class ProtocolError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(`[ERWP Error: ${code}] ${message}`);
    this.name = "ProtocolError";
    this.code = code;
  }
}

/**
 * Serializes an ERWP packet to JSON string.
 */
export function serializePacket(packet: ErwpPacket): string {
  return JSON.stringify(packet);
}

/**
 * Parses and validates an incoming raw WebSocket string into an ErwpPacket.
 */
export function parsePacket(raw: string): ErwpPacket {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ProtocolError("INVALID_JSON", "Payload is not valid JSON");
  }

  if (!data || typeof data !== "object") {
    throw new ProtocolError("INVALID_FRAME", "Packet must be a JSON object");
  }

  const packet = data as Record<string, unknown>;
  const type = packet.t;

  if (typeof type !== "string") {
    throw new ProtocolError("MISSING_TYPE", "Packet missing frame type 't'");
  }

  switch (type) {
    case "HELLO": {
      if (typeof packet.client_id !== "string" || !packet.client_id) {
        throw new ProtocolError("INVALID_HELLO", "Missing or invalid 'client_id'");
      }
      if (typeof packet.device_id !== "string" || !packet.device_id) {
        throw new ProtocolError("INVALID_HELLO", "Missing or invalid 'device_id'");
      }
      return {
        t: "HELLO",
        v: (packet.v as typeof ERWP_VERSION) || ERWP_VERSION,
        client_id: packet.client_id,
        device_id: packet.device_id,
        token: typeof packet.token === "string" ? packet.token : undefined,
      };
    }

    case "READY": {
      return {
        t: "READY",
        heartbeat_interval: typeof packet.heartbeat_interval === "number" ? packet.heartbeat_interval : 30,
        server_time: typeof packet.server_time === "number" ? packet.server_time : Date.now(),
      };
    }

    case "SEND": {
      if (typeof packet.mid !== "string" || !packet.mid) {
        throw new ProtocolError("INVALID_SEND", "Missing or invalid message id 'mid'");
      }
      if (typeof packet.to !== "string" || !packet.to) {
        throw new ProtocolError("INVALID_SEND", "Missing or invalid recipient 'to'");
      }
      if (!packet.payload || typeof packet.payload !== "object") {
        throw new ProtocolError("INVALID_SEND", "Missing envelope payload");
      }
      return {
        t: "SEND",
        mid: packet.mid,
        to: packet.to,
        payload: packet.payload as any,
        ephemeral: Boolean(packet.ephemeral),
      };
    }

    case "DELIVER": {
      if (typeof packet.mid !== "string" || typeof packet.from !== "string") {
        throw new ProtocolError("INVALID_DELIVER", "Invalid DELIVER frame fields");
      }
      const ts =
        typeof packet.timestamp === "number"
          ? packet.timestamp
          : typeof packet.created_at === "number"
            ? packet.created_at
            : Date.now();
      return {
        t: "DELIVER",
        mid: packet.mid,
        from: packet.from,
        payload: packet.payload as any,
        timestamp: ts,
      };
    }

    case "ACK": {
      if (typeof packet.mid !== "string") {
        throw new ProtocolError("INVALID_ACK", "Missing 'mid' in ACK frame");
      }
      const validStatuses = ["stored", "queued", "delivered", "read"];
      const status = packet.status as string;
      if (!validStatuses.includes(status)) {
        throw new ProtocolError("INVALID_ACK", `Unknown ACK status: ${status}`);
      }
      return {
        t: "ACK",
        mid: packet.mid,
        to: typeof packet.to === "string" ? packet.to : undefined,
        from: typeof packet.from === "string" ? packet.from : undefined,
        status: (status === "queued" ? "stored" : status) as "stored" | "delivered" | "read",
      };
    }

    case "TYPING": {
      if (typeof packet.to !== "string") {
        throw new ProtocolError("INVALID_TYPING", "Missing 'to' in TYPING frame");
      }
      return {
        t: "TYPING",
        to: packet.to,
        from: typeof packet.from === "string" ? packet.from : undefined,
        is_typing: Boolean(packet.is_typing),
      };
    }

    case "PRESENCE": {
      if (typeof packet.user_id !== "string" && !packet.online && !Array.isArray(packet.user_ids)) {
        throw new ProtocolError("INVALID_PRESENCE", "Missing 'user_id' or 'online' in PRESENCE frame");
      }
      return {
        t: "PRESENCE",
        user_id: typeof packet.user_id === "string" ? packet.user_id : undefined,
        status: packet.status === "online" ? "online" : packet.status === "offline" ? "offline" : undefined,
        last_seen: typeof packet.last_seen === "number" ? packet.last_seen : Date.now(),
        action: packet.action as any,
        user_ids: Array.isArray(packet.user_ids) ? (packet.user_ids as string[]) : undefined,
        online: packet.online && typeof packet.online === "object" ? (packet.online as Record<string, boolean>) : undefined,
      };
    }

    case "SIGNAL_RTC": {
      if (typeof packet.to !== "string") {
        throw new ProtocolError("INVALID_SIGNAL_RTC", "Missing 'to' in SIGNAL_RTC frame");
      }
      return {
        t: "SIGNAL_RTC",
        to: packet.to,
        from: typeof packet.from === "string" ? packet.from : undefined,
        sid: typeof packet.sid === "string" ? packet.sid : "default",
        signal_type: (packet.signal_type as "offer" | "answer" | "candidate" | "ice-candidate" | "hangup") || "offer",
        data: packet.data,
      };
    }

    case "PING":
      return { t: "PING" };

    case "PONG":
      return { t: "PONG" };

    case "ERROR": {
      return {
        t: "ERROR",
        code: typeof packet.code === "string" ? packet.code : "UNKNOWN_ERROR",
        message: typeof packet.message === "string" ? packet.message : "An error occurred",
      };
    }

    default:
      throw new ProtocolError("UNKNOWN_TYPE", `Unrecognized ERWP frame type: ${type}`);
  }
}
