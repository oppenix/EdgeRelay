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
      if (typeof packet.client_id !== "string" || !packet.client_id.trim()) {
        throw new ProtocolError("INVALID_HELLO", "Missing or invalid 'client_id'");
      }
      if (typeof packet.device_id !== "string" || !packet.device_id.trim()) {
        throw new ProtocolError("INVALID_HELLO", "Missing or invalid 'device_id'");
      }
      const sessionToken =
        typeof packet.session_token === "string"
          ? packet.session_token
          : typeof packet.token === "string"
            ? packet.token
            : undefined;
      return {
        t: "HELLO",
        v: (packet.v as typeof ERWP_VERSION) || ERWP_VERSION,
        client_id: packet.client_id.trim(),
        device_id: packet.device_id.trim(),
        ...(sessionToken !== undefined ? { session_token: sessionToken } : {}),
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
      if (typeof packet.mid !== "string" || !packet.mid.trim()) {
        throw new ProtocolError("INVALID_SEND", "Missing or invalid message id 'mid'");
      }
      if (typeof packet.to !== "string" || !packet.to.trim()) {
        throw new ProtocolError("INVALID_SEND", "Missing or invalid recipient 'to'");
      }
      if (!packet.payload || typeof packet.payload !== "object" || Array.isArray(packet.payload)) {
        throw new ProtocolError("INVALID_SEND", "Missing or invalid envelope payload");
      }
      return {
        t: "SEND",
        mid: packet.mid.trim(),
        to: packet.to.trim(),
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
      if (typeof packet.to !== "string" || !packet.to.trim()) {
        throw new ProtocolError("INVALID_SIGNAL_RTC", "Missing 'to' in SIGNAL_RTC frame");
      }
      const validSignals = ["offer", "answer", "candidate", "ice-candidate", "hangup"];
      const signalType = packet.signal_type === undefined ? "offer" : packet.signal_type;
      if (typeof signalType !== "string" || !validSignals.includes(signalType)) {
        throw new ProtocolError("INVALID_SIGNAL_RTC", `Invalid 'signal_type': ${String(signalType)}`);
      }
      return {
        t: "SIGNAL_RTC",
        to: packet.to.trim(),
        from: typeof packet.from === "string" ? packet.from : undefined,
        sid: typeof packet.sid === "string" ? packet.sid : "default",
        signal_type: signalType as "offer" | "answer" | "candidate" | "ice-candidate" | "hangup",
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

    case "GROUP_CREATE": {
      if (typeof packet.group_id !== "string" || !packet.group_id.trim()) {
        throw new ProtocolError("INVALID_GROUP_CREATE", "Missing 'group_id' in GROUP_CREATE");
      }
      if (typeof packet.name !== "string" || !packet.name.trim()) {
        throw new ProtocolError("INVALID_GROUP_CREATE", "Missing 'name' in GROUP_CREATE");
      }
      return {
        t: "GROUP_CREATE",
        group_id: packet.group_id.trim(),
        name: packet.name.trim(),
        members: Array.isArray(packet.members) ? (packet.members as string[]) : [],
        ...(typeof packet.metadata === "object" && packet.metadata !== null && !Array.isArray(packet.metadata)
          ? { metadata: packet.metadata as Record<string, unknown> }
          : {}),
      };
    }

    case "GROUP_JOIN": {
      if (typeof packet.group_id !== "string" || !packet.group_id.trim()) {
        throw new ProtocolError("INVALID_GROUP_JOIN", "Missing 'group_id' in GROUP_JOIN");
      }
      if (!Array.isArray(packet.member_ids) || packet.member_ids.length === 0) {
        throw new ProtocolError("INVALID_GROUP_JOIN", "Missing or empty 'member_ids' in GROUP_JOIN");
      }
      return {
        t: "GROUP_JOIN",
        group_id: packet.group_id.trim(),
        member_ids: packet.member_ids as string[],
      };
    }

    case "GROUP_LEAVE": {
      if (typeof packet.group_id !== "string" || !packet.group_id.trim()) {
        throw new ProtocolError("INVALID_GROUP_LEAVE", "Missing 'group_id' in GROUP_LEAVE");
      }
      return {
        t: "GROUP_LEAVE",
        group_id: packet.group_id.trim(),
        member_ids: Array.isArray(packet.member_ids) ? (packet.member_ids as string[]) : undefined,
      };
    }

    case "GROUP_SEND": {
      if (typeof packet.mid !== "string" || !packet.mid.trim()) {
        throw new ProtocolError("INVALID_GROUP_SEND", "Missing 'mid' in GROUP_SEND");
      }
      if (typeof packet.group_id !== "string" || !packet.group_id.trim()) {
        throw new ProtocolError("INVALID_GROUP_SEND", "Missing 'group_id' in GROUP_SEND");
      }
      if (packet.payload === undefined || packet.payload === null) {
        throw new ProtocolError("INVALID_GROUP_SEND", "Missing 'payload' in GROUP_SEND");
      }
      return {
        t: "GROUP_SEND",
        mid: packet.mid.trim(),
        group_id: packet.group_id.trim(),
        payload: packet.payload,
        ephemeral: Boolean(packet.ephemeral),
        created_at: typeof packet.created_at === "number" ? packet.created_at : Date.now(),
      };
    }

    case "GROUP_QUERY": {
      if (typeof packet.group_id !== "string" || !packet.group_id.trim()) {
        throw new ProtocolError("INVALID_GROUP_QUERY", "Missing 'group_id' in GROUP_QUERY");
      }
      return {
        t: "GROUP_QUERY",
        group_id: packet.group_id.trim(),
      };
    }

    case "GROUP_ACK": {
      if (typeof packet.mid !== "string" || typeof packet.group_id !== "string") {
        throw new ProtocolError("INVALID_GROUP_ACK", "Missing 'mid' or 'group_id' in GROUP_ACK");
      }
      return {
        t: "GROUP_ACK",
        mid: packet.mid,
        group_id: packet.group_id,
        online_count: typeof packet.online_count === "number" ? packet.online_count : 0,
        offline_count: typeof packet.offline_count === "number" ? packet.offline_count : 0,
        skipped_self: Boolean(packet.skipped_self),
        timestamp: typeof packet.timestamp === "number" ? packet.timestamp : Date.now(),
      };
    }

    case "GROUP_DELIVER": {
      if (typeof packet.mid !== "string" || typeof packet.group_id !== "string" || typeof packet.from !== "string") {
        throw new ProtocolError("INVALID_GROUP_DELIVER", "Invalid fields in GROUP_DELIVER");
      }
      return {
        t: "GROUP_DELIVER",
        mid: packet.mid,
        group_id: packet.group_id,
        from: packet.from,
        payload: packet.payload,
        created_at: typeof packet.created_at === "number" ? packet.created_at : Date.now(),
        offline_queued: Boolean(packet.offline_queued),
      };
    }

    case "GROUP_EVENT": {
      if (typeof packet.group_id !== "string" || !packet.group_id.trim() || typeof packet.event !== "string" || typeof packet.actor_id !== "string") {
        throw new ProtocolError("INVALID_GROUP_EVENT", "Invalid fields in GROUP_EVENT");
      }
      return {
        t: "GROUP_EVENT",
        group_id: packet.group_id.trim(),
        event: packet.event as any,
        actor_id: packet.actor_id,
        affected_ids: Array.isArray(packet.affected_ids) ? (packet.affected_ids as string[]) : [],
        timestamp: typeof packet.timestamp === "number" ? packet.timestamp : Date.now(),
        ...(packet.group_info !== undefined ? { group_info: packet.group_info } : {}),
      };
    }

    case "GROUP_INFO": {
      if (typeof packet.group_id !== "string" || typeof packet.name !== "string" || typeof packet.owner_id !== "string") {
        throw new ProtocolError("INVALID_GROUP_INFO", "Invalid fields in GROUP_INFO");
      }
      const members = Array.isArray(packet.members) ? (packet.members as string[]) : [];
      return {
        t: "GROUP_INFO",
        group_id: packet.group_id,
        name: packet.name,
        owner_id: packet.owner_id,
        members,
        member_count: typeof packet.member_count === "number" ? packet.member_count : members.length,
        created_at: typeof packet.created_at === "number" ? packet.created_at : Date.now(),
      };
    }

    case "REVOKE_DEVICE": {
      if (typeof packet.target_device_id !== "string" || !packet.target_device_id.trim()) {
        throw new ProtocolError("INVALID_REVOKE_DEVICE", "Missing 'target_device_id' in REVOKE_DEVICE");
      }
      return {
        t: "REVOKE_DEVICE",
        target_device_id: packet.target_device_id.trim(),
      };
    }

    case "SESSION_REVOKED": {
      return {
        t: "SESSION_REVOKED",
        ...(typeof packet.device_id === "string" ? { device_id: packet.device_id } : {}),
        ...(typeof packet.reason === "string" ? { reason: packet.reason } : {}),
        timestamp: typeof packet.timestamp === "number" ? packet.timestamp : Date.now(),
      };
    }

    case "DEVICE_REVOKED_NOTICE": {
      if (typeof packet.device_id !== "string" || !packet.device_id.trim()) {
        throw new ProtocolError(
          "INVALID_DEVICE_REVOKED_NOTICE",
          "Missing 'device_id' in DEVICE_REVOKED_NOTICE"
        );
      }
      return {
        t: "DEVICE_REVOKED_NOTICE",
        device_id: packet.device_id.trim(),
        timestamp: typeof packet.timestamp === "number" ? packet.timestamp : Date.now(),
      };
    }

    case "DEVICE_SESSION_UPDATE": {
      if (typeof packet.device_id !== "string" || !packet.device_id.trim()) {
        throw new ProtocolError(
          "INVALID_DEVICE_SESSION_UPDATE",
          "Missing 'device_id' in DEVICE_SESSION_UPDATE"
        );
      }
      return {
        t: "DEVICE_SESSION_UPDATE",
        device_id: packet.device_id.trim(),
        online: Boolean(packet.online),
        timestamp: typeof packet.timestamp === "number" ? packet.timestamp : Date.now(),
      };
    }

    default:
      throw new ProtocolError("UNKNOWN_TYPE", `Unrecognized ERWP frame type: ${type}`);
  }
}
