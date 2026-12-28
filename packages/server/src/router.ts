import type {
  AckPacket,
  ErrorPacket,
  HelloPacket,
  InboundClientPacket,
  OutboundServerPacket,
  PingPacket,
  PresencePacket,
  SendPacket,
  SignalRtcPacket,
  TypingPacket
} from "./types.js";

export interface PacketHandlers {
  onHello: (ws: WebSocket, packet: HelloPacket) => Promise<void> | void;
  onSend: (ws: WebSocket, packet: SendPacket) => Promise<void> | void;
  onAck: (ws: WebSocket, packet: AckPacket) => Promise<void> | void;
  onTyping: (ws: WebSocket, packet: TypingPacket) => Promise<void> | void;
  onSignalRtc: (ws: WebSocket, packet: SignalRtcPacket) => Promise<void> | void;
  onPresence: (ws: WebSocket, packet: PresencePacket) => Promise<void> | void;
  onPing: (ws: WebSocket, packet: PingPacket) => Promise<void> | void;
}

export class PacketParseError extends Error {
  public readonly code: ErrorPacket["code"];
  public readonly mid?: string;

  constructor(code: ErrorPacket["code"], message: string, mid?: string) {
    super(message);
    this.name = "PacketParseError";
    this.code = code;
    this.mid = mid;
  }
}

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

export function getFrameByteLength(raw: string | ArrayBuffer): number {
  if (typeof raw === "string") {
    return textEncoder.encode(raw).byteLength;
  }
  return raw.byteLength;
}

export function parseInboundPacket(
  raw: string | ArrayBuffer,
  maxBytes = 65536
): InboundClientPacket {
  const byteLength = getFrameByteLength(raw);
  if (byteLength > maxBytes) {
    throw new PacketParseError(
      "PAYLOAD_TOO_LARGE",
      "Frame size " + byteLength + " bytes exceeds maximum allowed " + maxBytes + " bytes. Use WebRTC P2P upgrade for large payloads."
    );
  }

  const text = typeof raw === "string" ? raw : textDecoder.decode(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new PacketParseError("INVALID_FRAME", "Malformed JSON wire frame");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new PacketParseError("INVALID_FRAME", "Packet must be a JSON object");
  }

  const frame = parsed as Record<string, unknown>;
  const type = frame.t;

  if (typeof type !== "string") {
    throw new PacketParseError("INVALID_PACKET", "Missing packet type field 't'");
  }

  switch (type) {
    case "HELLO": {
      if (typeof frame.client_id !== "string" || !frame.client_id.trim()) {
        throw new PacketParseError(
          "INVALID_PACKET",
          "HELLO packet requires a non-empty 'client_id'"
        );
      }
      const deviceId =
        typeof frame.device_id === "string" && frame.device_id.trim()
          ? frame.device_id.trim()
          : "default";

      const sessionToken =
        typeof frame.session_token === "string"
          ? frame.session_token
          : typeof frame.token === "string"
            ? frame.token
            : undefined;
      return {
        t: "HELLO",
        v: "1.0",
        client_id: frame.client_id.trim(),
        device_id: deviceId,
        session_token: sessionToken
      };
    }

    case "SEND": {
      const mid = typeof frame.mid === "string" ? frame.mid.trim() : "";
      const to = typeof frame.to === "string" ? frame.to.trim() : "";
      if (!mid) {
        throw new PacketParseError("INVALID_PACKET", "SEND packet requires 'mid'");
      }
      if (!to) {
        throw new PacketParseError("INVALID_PACKET", "SEND packet requires 'to'", mid);
      }
      if (frame.payload === undefined || frame.payload === null) {
        throw new PacketParseError(
          "INVALID_PACKET",
          "SEND packet requires 'payload'",
          mid
        );
      }
      return {
        t: "SEND",
        mid,
        to,
        ephemeral: Boolean(frame.ephemeral),
        payload: frame.payload as SendPacket["payload"],
        created_at:
          typeof frame.created_at === "number" ? frame.created_at : undefined
      };
    }

    case "ACK": {
      const mid = typeof frame.mid === "string" ? frame.mid.trim() : "";
      const status = frame.status;
      if (!mid) {
        throw new PacketParseError("INVALID_PACKET", "ACK packet requires 'mid'");
      }
      if (
        status !== "delivered" &&
        status !== "read" &&
        status !== "stored" &&
        status !== "queued"
      ) {
        throw new PacketParseError(
          "INVALID_PACKET",
          "ACK packet requires valid 'status' (delivered | read | stored | queued)",
          mid
        );
      }
      return {
        t: "ACK",
        mid,
        status,
        to: typeof frame.to === "string" ? frame.to.trim() : undefined,
        from: typeof frame.from === "string" ? frame.from.trim() : undefined,
        timestamp: typeof frame.timestamp === "number" ? frame.timestamp : undefined
      };
    }

    case "TYPING": {
      const to = typeof frame.to === "string" ? frame.to.trim() : "";
      if (!to) {
        throw new PacketParseError("INVALID_PACKET", "TYPING packet requires 'to'");
      }
      return {
        t: "TYPING",
        to,
        is_typing: Boolean(frame.is_typing)
      };
    }

    case "SIGNAL_RTC": {
      const to = typeof frame.to === "string" ? frame.to.trim() : "";
      const sid = typeof frame.sid === "string" ? frame.sid.trim() : "default";
      const signalType = frame.signal_type;
      if (!to) {
        throw new PacketParseError("INVALID_PACKET", "SIGNAL_RTC packet requires 'to'");
      }
      if (
        signalType !== "offer" &&
        signalType !== "answer" &&
        signalType !== "candidate" &&
        signalType !== "ice-candidate" &&
        signalType !== "hangup"
      ) {
        throw new PacketParseError(
          "INVALID_PACKET",
          "SIGNAL_RTC requires valid 'signal_type' (offer | answer | candidate | ice-candidate | hangup)"
        );
      }
      return {
        t: "SIGNAL_RTC",
        to,
        sid,
        signal_type: signalType,
        data: frame.data
      };
    }

    case "PRESENCE": {
      const action =
        frame.action === "subscribe" ||
        frame.action === "query" ||
        frame.action === "update"
          ? frame.action
          : "query";
      const userIds = Array.isArray(frame.user_ids)
        ? frame.user_ids.filter((id): id is string => typeof id === "string")
        : undefined;
      return {
        t: "PRESENCE",
        action,
        user_ids: userIds
      };
    }

    case "PING": {
      return {
        t: "PING",
        ts: typeof frame.ts === "number" ? frame.ts : Date.now()
      };
    }

    default:
      throw new PacketParseError(
        "INVALID_PACKET",
        "Unsupported ERWP/1.0 packet type '" + String(type) + "'"
      );
  }
}

export function serializePacket(packet: OutboundServerPacket): string {
  return JSON.stringify(packet);
}

export function sendPacket(ws: WebSocket, packet: OutboundServerPacket): boolean {
  try {
    ws.send(serializePacket(packet));
    return true;
  } catch {
    return false;
  }
}

export async function dispatchPacket(
  ws: WebSocket,
  raw: string | ArrayBuffer,
  handlers: PacketHandlers,
  maxBytes = 65536
): Promise<void> {
  const packet = parseInboundPacket(raw, maxBytes);

  switch (packet.t) {
    case "HELLO":
      await handlers.onHello(ws, packet);
      break;
    case "SEND":
      await handlers.onSend(ws, packet);
      break;
    case "ACK":
      await handlers.onAck(ws, packet);
      break;
    case "TYPING":
      await handlers.onTyping(ws, packet);
      break;
    case "SIGNAL_RTC":
      await handlers.onSignalRtc(ws, packet);
      break;
    case "PRESENCE":
      await handlers.onPresence(ws, packet);
      break;
    case "PING":
      await handlers.onPing(ws, packet);
      break;
  }
}
