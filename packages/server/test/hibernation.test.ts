import { beforeEach, describe, expect, it, vi } from "vitest";
import { MailboxDurableObject } from "../src/mailbox.js";
import type { Env, OutboundServerPacket } from "../src/types.js";
import worker from "../src/worker.js";

class MockHibernatedWebSocket {
  public sentMessages: string[] = [];
  public closed = false;
  public closeCode?: number;
  public closeReason?: string;
  private attachment: unknown = null;

  public send(data: string | ArrayBuffer): void {
    if (this.closed) {
      throw new Error("Cannot send on closed WebSocket");
    }
    this.sentMessages.push(
      typeof data === "string" ? data : new TextDecoder().decode(data)
    );
  }

  public close(code = 1000, reason = ""): void {
    this.closed = true;
    this.closeCode = code;
    this.closeReason = reason;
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
}

function createMockDurableObjectState() {
  const store = new Map<string, unknown>();
  const sockets = new Set<MockHibernatedWebSocket>();
  let scheduledAlarm: number | null = null;

  const storage = {
    get: vi.fn(async <T>(key: string): Promise<T | undefined> => {
      const val = store.get(key);
      return val !== undefined ? structuredClone(val as T) : undefined;
    }),
    put: vi.fn(async (key: string, value: unknown): Promise<void> => {
      store.set(key, structuredClone(value));
    }),
    delete: vi.fn(async (key: string): Promise<boolean> => {
      return store.delete(key);
    }),
    list: vi.fn(
      async <T>(options?: { prefix?: string }): Promise<Map<string, T>> => {
        const result = new Map<string, T>();
        for (const [k, v] of store.entries()) {
          if (!options?.prefix || k.startsWith(options.prefix)) {
            result.set(k, structuredClone(v as T));
          }
        }
        return result;
      }
    ),
    setAlarm: vi.fn(async (scheduledTime: number | Date): Promise<void> => {
      scheduledAlarm =
        typeof scheduledTime === "number"
          ? scheduledTime
          : scheduledTime.getTime();
    }),
    getAlarm: vi.fn(async (): Promise<number | null> => scheduledAlarm)
  };

  return {
    storage,
    acceptWebSocket: vi.fn((ws: unknown) => {
      sockets.add(ws as MockHibernatedWebSocket);
    }),
    getWebSockets: vi.fn(() => {
      return Array.from(sockets).filter(
        (s) => !s.closed
      ) as unknown as WebSocket[];
    }),
    _sockets: sockets,
    _store: store
  };
}

describe("Task P2 & P3: WebSocket Hibernation Engine & Zero-Write RAM Routing", () => {
  let mockState: ReturnType<typeof createMockDurableObjectState>;
  let env: Env;
  let mailbox: MailboxDurableObject;

  beforeEach(() => {
    mockState = createMockDurableObjectState();
    env = {
      MAILBOX_DO: {} as DurableObjectNamespace,
      HEARTBEAT_INTERVAL_SEC: "30",
      MESSAGE_TTL_MS: "604800000"
    };
    mailbox = new MailboxDurableObject(
      mockState as unknown as DurableObjectState,
      env
    );
  });

  it("streams online messages directly in RAM with 0 database reads or writes", async () => {
    const aliceWs = new MockHibernatedWebSocket();
    const bobWs = new MockHibernatedWebSocket();
    mockState.acceptWebSocket(aliceWs);
    mockState.acceptWebSocket(bobWs);

    await mailbox.webSocketMessage(
      aliceWs as unknown as WebSocket,
      JSON.stringify({ t: "HELLO", client_id: "alice", device_id: "dev_a" })
    );
    await mailbox.webSocketMessage(
      bobWs as unknown as WebSocket,
      JSON.stringify({ t: "HELLO", client_id: "bob", device_id: "dev_b" })
    );

    mockState.storage.put.mockClear();
    mockState.storage.get.mockClear();

    await mailbox.webSocketMessage(
      aliceWs as unknown as WebSocket,
      JSON.stringify({
        t: "SEND",
        mid: "msg_ram_001",
        to: "bob",
        payload: { iv: "u9x1Qz7VfA==", ciphertext: "8zB2_encrypted_cipher_kQ==" }
      })
    );

    expect(mockState.storage.put).not.toHaveBeenCalled();
    expect(mockState.storage.get).not.toHaveBeenCalled();
    expect(bobWs.getLastPacket()).toMatchObject({
      t: "DELIVER",
      mid: "msg_ram_001",
      from: "alice",
      to: "bob",
      offline_queued: false
    });
  });

  it("exposes Worker /health endpoint", async () => {
    const healthReq = new Request("https://relay.example.com/health");
    const healthRes = await worker.fetch(healthReq, env);
    expect(healthRes.status).toBe(200);
  });
});
