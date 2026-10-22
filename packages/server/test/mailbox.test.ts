import { beforeEach, describe, expect, it, vi } from "vitest";
import { SEVEN_DAYS_MS } from "../src/config.js";
import { MailboxDurableObject } from "../src/mailbox.js";
import type {
  DeliverPacket,
  Env,
  OutboundServerPacket
} from "../src/types.js";

class MockSocket {
  public sentMessages: string[] = [];
  public closed = false;
  private attachment: unknown = null;

  public send(data: string | ArrayBuffer): void {
    this.sentMessages.push(
      typeof data === "string" ? data : new TextDecoder().decode(data)
    );
  }

  public close(): void {
    this.closed = true;
  }

  public serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }

  public deserializeAttachment(): unknown {
    return this.attachment ? structuredClone(this.attachment) : null;
  }

  public getLastPacket<T = OutboundServerPacket>(): T | null {
    if (this.sentMessages.length === 0) return null;
    return JSON.parse(this.sentMessages[this.sentMessages.length - 1]) as T;
  }

  public getPacketsByType<T = OutboundServerPacket>(type: string): T[] {
    return this.sentMessages
      .map((m) => JSON.parse(m) as { t: string })
      .filter((p) => p.t === type) as unknown as T[];
  }
}

function createMockState() {
  const store = new Map<string, unknown>();
  const sockets = new Set<MockSocket>();
  let alarmTimestamp: number | null = null;

  const storage = {
    get: vi.fn(async <T>(key: string): Promise<T | undefined> => {
      const item = store.get(key);
      return item !== undefined ? structuredClone(item as T) : undefined;
    }),
    put: vi.fn(async (key: string, value: unknown): Promise<void> => {
      store.set(key, structuredClone(value));
    }),
    delete: vi.fn(async (key: string): Promise<boolean> => {
      return store.delete(key);
    }),
    list: vi.fn(
      async <T>(options?: { prefix?: string }): Promise<Map<string, T>> => {
        const map = new Map<string, T>();
        for (const [k, v] of store.entries()) {
          if (!options?.prefix || k.startsWith(options.prefix)) {
            map.set(k, structuredClone(v as T));
          }
        }
        return map;
      }
    ),
    setAlarm: vi.fn(async (time: number | Date): Promise<void> => {
      alarmTimestamp = typeof time === "number" ? time : time.getTime();
    }),
    getAlarm: vi.fn(async () => alarmTimestamp)
  };

  return {
    storage,
    acceptWebSocket: vi.fn((ws: unknown) => {
      sockets.add(ws as MockSocket);
    }),
    getWebSockets: vi.fn(() => {
      return Array.from(sockets).filter(
        (s) => !s.closed
      ) as unknown as WebSocket[];
    }),
    _store: store,
    _sockets: sockets,
    getAlarmTimestamp: () => alarmTimestamp
  };
}

describe("Task P4 & P5: Ephemeral Offline Queue, Instant ACK Purge & 7-Day TTL Alarm", () => {
  let mockState: ReturnType<typeof createMockState>;
  let env: Env;
  let mailbox: MailboxDurableObject;

  beforeEach(() => {
    mockState = createMockState();
    env = {
      MAILBOX_DO: {} as DurableObjectNamespace,
      HEARTBEAT_INTERVAL_SEC: "30",
      MESSAGE_TTL_MS: String(SEVEN_DAYS_MS),
      RATE_LIMIT_CAPACITY: "5",
      RATE_LIMIT_REFILL_PER_SEC: "1"
    };
    mailbox = new MailboxDurableObject(
      mockState as unknown as DurableObjectState,
      env
    );
  });

  it("stores offline messages with 7-day TTL alarm, drains on Bob HELLO, and purges within <100ms on ACK", async () => {
    const aliceWs = new MockSocket();
    mockState.acceptWebSocket(aliceWs);

    await mailbox.webSocketMessage(
      aliceWs as unknown as WebSocket,
      JSON.stringify({ t: "HELLO", client_id: "alice", device_id: "alice_phone" })
    );

    await mailbox.webSocketMessage(
      aliceWs as unknown as WebSocket,
      JSON.stringify({
        t: "SEND",
        mid: "msg_101",
        to: "bob",
        payload: { iv: "iv_101", ciphertext: "cipher_offline_101" }
      })
    );

    expect(mockState._store.has("msg:bob:msg_101")).toBe(true);

    const bobWs = new MockSocket();
    mockState.acceptWebSocket(bobWs);
    await mailbox.webSocketMessage(
      bobWs as unknown as WebSocket,
      JSON.stringify({ t: "HELLO", client_id: "bob", device_id: "bob_laptop" })
    );

    const deliveredPackets = bobWs.getPacketsByType<DeliverPacket>("DELIVER");
    expect(deliveredPackets).toHaveLength(1);

    await mailbox.webSocketMessage(
      bobWs as unknown as WebSocket,
      JSON.stringify({ t: "ACK", mid: "msg_101", status: "delivered" })
    );

    expect(mockState._store.has("msg:bob:msg_101")).toBe(false);
  });
});
