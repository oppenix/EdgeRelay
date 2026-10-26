/**
 * EdgeRelay Group Broadcast Engine — Unit Tests
 * Tests the server-side fan-out logic that enables groups of 1,000+ members
 * with a single GROUP_SEND packet from the sender.
 *
 * Run:  npx vitest run packages/server/test/group-broadcast.test.ts
 */

import { describe, it, expect, vi } from "vitest";
import {
  GroupBroadcastMixin,
  parseGroupPacket,
  GroupPacketParseError,
  type StoredGroupMeta,
  type GroupSendPacket,
  type GroupCreatePacket,
  type DOContext,
  type DOStorage,
} from "../src/group-broadcast.js";
import type { SocketAttachment } from "../src/types.js";

// ─────────────────────────────────────────────────────────────────────────────
// Test helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Lightweight fake WebSocket that captures sent frames */
function makeMockWs(): { ws: WebSocket; sent: unknown[] } {
  const sent: unknown[] = [];
  const ws = {
    send: vi.fn((frame: string) => {
      sent.push(JSON.parse(frame));
    }),
    readyState: 1 // OPEN
  } as unknown as WebSocket;
  return { ws, sent };
}

/** Build a fake SocketAttachment */
function makeAttachment(clientId: string): SocketAttachment {
  return {
    clientId,
    deviceId: "dev_test",
    connectedAt: Date.now(),
    lastSeenAt: Date.now(),
    authenticated: true
  };
}

/** In-memory DO storage */
function makeMockDOStorage() {
  const store = new Map<string, unknown>();
  const storage: DOStorage & { store: Map<string, unknown> } = {
    store,
    get: vi.fn(async (key: string) => store.get(key)) as any,
    put: vi.fn(async (key: string, value: unknown) => { store.set(key, value); }) as any
  };
  return storage;
}

/** Build GroupBroadcastMixin with an injectable presenceMap */
function makeEngine() {
  const storage = makeMockDOStorage();
  const ctx: DOContext = { storage };
  const presenceMap = new Map<string, Set<WebSocket>>();
  const engine = new GroupBroadcastMixin(ctx, () => presenceMap, 1000 /* tiny TTL for tests */);
  return { engine, storage, presenceMap };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Packet parser tests
// ─────────────────────────────────────────────────────────────────────────────

describe("parseGroupPacket()", () => {
  it("parses GROUP_CREATE correctly", () => {
    const p = parseGroupPacket({
      t: "GROUP_CREATE",
      group_id: "grp_alpha",
      name: "Alpha Squad",
      members: ["alice", "bob"]
    });
    expect(p.t).toBe("GROUP_CREATE");
    expect((p as GroupCreatePacket).group_id).toBe("grp_alpha");
    expect((p as GroupCreatePacket).members).toEqual(["alice", "bob"]);
  });

  it("throws on GROUP_CREATE without name", () => {
    expect(() =>
      parseGroupPacket({ t: "GROUP_CREATE", group_id: "grp_x" })
    ).toThrow(GroupPacketParseError);
  });

  it("parses GROUP_SEND correctly", () => {
    const p = parseGroupPacket({
      t: "GROUP_SEND",
      mid: "msg_001",
      group_id: "grp_alpha",
      payload: { iv: "abc", ciphertext: "xyz" }
    });
    expect(p.t).toBe("GROUP_SEND");
    expect((p as GroupSendPacket).mid).toBe("msg_001");
  });

  it("throws on GROUP_SEND without mid", () => {
    expect(() =>
      parseGroupPacket({ t: "GROUP_SEND", group_id: "grp_x", payload: "data" })
    ).toThrow(GroupPacketParseError);
  });

  it("throws on unknown packet type", () => {
    expect(() => parseGroupPacket({ t: "GROUP_UNKNOWN" })).toThrow(GroupPacketParseError);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. GROUP_CREATE
// ─────────────────────────────────────────────────────────────────────────────

describe("GroupBroadcastMixin.handleGroupCreate()", () => {
  it("creates a group and sends GROUP_INFO to creator", async () => {
    const { engine, storage } = makeEngine();
    const { ws, sent } = makeMockWs();
    const alice = makeAttachment("alice");

    const packet: GroupCreatePacket = {
      t: "GROUP_CREATE",
      group_id: "grp_alpha",
      name: "Alpha Squad",
      members: ["bob", "carol"]
    };

    await engine.handleGroupCreate(ws, alice, packet);

    // Storage was written
    expect(storage.put).toHaveBeenCalledOnce();
    const stored = storage.store.get("grp:grp_alpha") as StoredGroupMeta;
    expect(stored.owner_id).toBe("alice");
    expect(stored.members).toContain("alice"); // creator always included
    expect(stored.members).toContain("bob");

    // Sender received GROUP_INFO
    expect(sent).toHaveLength(1);
    expect((sent[0] as { t: string }).t).toBe("GROUP_INFO");
    expect((sent[0] as { member_count: number }).member_count).toBe(3); // alice, bob, carol
  });

  it("rejects creating a duplicate group", async () => {
    const { engine, storage } = makeEngine();
    const { ws, sent } = makeMockWs();
    const alice = makeAttachment("alice");

    // Pre-seed the storage with an existing group
    const existingGroup: StoredGroupMeta = {
      group_id: "grp_alpha",
      name: "Existing",
      owner_id: "bob",
      members: ["bob"],
      created_at: Date.now(),
      updated_at: Date.now()
    };
    storage.store.set("grp:grp_alpha", existingGroup);

    await engine.handleGroupCreate(ws, alice, {
      t: "GROUP_CREATE",
      group_id: "grp_alpha",
      name: "Alpha Squad"
    });

    // Should have sent an ERROR
    expect(sent).toHaveLength(1);
    expect((sent[0] as { t: string }).t).toBe("ERROR");
  });

  it("fans out GROUP_EVENT:created to online members", async () => {
    const { engine, presenceMap } = makeEngine();
    const { ws: aliceWs } = makeMockWs();
    const { ws: bobWs, sent: bobSent } = makeMockWs();

    // Bob is online
    presenceMap.set("bob", new Set([bobWs]));

    await engine.handleGroupCreate(aliceWs, makeAttachment("alice"), {
      t: "GROUP_CREATE",
      group_id: "grp_alpha",
      name: "Alpha Squad",
      members: ["bob"]
    });

    // Bob should have received GROUP_EVENT:created
    const groupEvent = bobSent.find((f) => (f as { t: string }).t === "GROUP_EVENT");
    expect(groupEvent).toBeDefined();
    expect((groupEvent as { event: string }).event).toBe("created");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. GROUP_JOIN
// ─────────────────────────────────────────────────────────────────────────────

describe("GroupBroadcastMixin.handleGroupJoin()", () => {
  it("adds new members and updates storage", async () => {
    const { engine, storage } = makeEngine();
    const { ws, sent } = makeMockWs();

    const existingGroup: StoredGroupMeta = {
      group_id: "grp_alpha", name: "Alpha Squad",
      owner_id: "alice", members: ["alice", "bob"],
      created_at: Date.now(), updated_at: Date.now()
    };
    storage.store.set("grp:grp_alpha", existingGroup);

    await engine.handleGroupJoin(ws, makeAttachment("alice"), {
      t: "GROUP_JOIN",
      group_id: "grp_alpha",
      member_ids: ["carol", "dave"]
    });

    const updated = storage.store.get("grp:grp_alpha") as StoredGroupMeta;
    expect(updated.members).toContain("carol");
    expect(updated.members).toContain("dave");

    const info = sent.find((f) => (f as { t: string }).t === "GROUP_INFO");
    expect((info as { member_count: number }).member_count).toBe(4);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. GROUP_SEND — The core fan-out
// ─────────────────────────────────────────────────────────────────────────────

describe("GroupBroadcastMixin.handleGroupSend() — fan-out engine", () => {
  function setupGroup(
    storage: ReturnType<typeof makeMockDOStorage>,
    presenceMap: Map<string, Set<WebSocket>>,
    members: string[],
    onlineMembers: Record<string, ReturnType<typeof makeMockWs>>
  ): void {
    const group: StoredGroupMeta = {
      group_id: "grp_big",
      name: "Big Group",
      owner_id: "alice",
      members,
      created_at: Date.now(),
      updated_at: Date.now()
    };
    storage.store.set("grp:grp_big", group);

    for (const [userId, { ws }] of Object.entries(onlineMembers)) {
      presenceMap.set(userId, new Set([ws]));
    }
  }

  it("delivers to online members via RAM, queues offline members", async () => {
    const { engine, storage, presenceMap } = makeEngine();
    const { ws: aliceWs, sent: aliceSent } = makeMockWs();
    const { ws: bobWs, sent: bobSent } = makeMockWs();
    const { ws: carolWs, sent: carolSent } = makeMockWs();

    // alice = sender, bob = online, carol = online, dave = offline
    setupGroup(storage, presenceMap, ["alice", "bob", "carol", "dave"], {
      alice: { ws: aliceWs, sent: aliceSent },
      bob: { ws: bobWs, sent: bobSent },
      carol: { ws: carolWs, sent: carolSent }
    });

    const offlineEnvelopes: Array<{ recipientId: string }> = [];
    const storeEnvelope = vi.fn(async (recipientId: string) => {
      offlineEnvelopes.push({ recipientId });
    });

    const packet: GroupSendPacket = {
      t: "GROUP_SEND",
      mid: "msg_fanout_001",
      group_id: "grp_big",
      payload: { iv: "abc", ciphertext: "cipher_xyz" }
    };

    await engine.handleGroupSend(aliceWs, makeAttachment("alice"), packet, storeEnvelope);

    // Bob and Carol should have received GROUP_DELIVER
    const bobDelivery = bobSent.find((f) => (f as { t: string }).t === "GROUP_DELIVER");
    const carolDelivery = carolSent.find((f) => (f as { t: string }).t === "GROUP_DELIVER");
    expect(bobDelivery).toBeDefined();
    expect(carolDelivery).toBeDefined();
    expect((bobDelivery as { mid: string }).mid).toBe("msg_fanout_001");

    // Dave (offline) should have gotten an envelope queued
    expect(offlineEnvelopes).toHaveLength(1);
    expect(offlineEnvelopes[0].recipientId).toBe("dave");

    // Alice (sender) should NOT have received the message herself
    const aliceDeliveries = aliceSent.filter((f) => (f as { t: string }).t === "GROUP_DELIVER");
    expect(aliceDeliveries).toHaveLength(0);

    // Alice should have received GROUP_ACK with correct counts
    const ack = aliceSent.find((f) => (f as { t: string }).t === "GROUP_ACK");
    expect(ack).toBeDefined();
    expect((ack as { online_count: number }).online_count).toBe(2);   // bob + carol
    expect((ack as { offline_count: number }).offline_count).toBe(1); // dave
    expect((ack as { skipped_self: boolean }).skipped_self).toBe(true);
  });

  it("handles 1,000 member group — smoke test for scale", async () => {
    const { engine, storage, presenceMap } = makeEngine();
    const { ws: aliceWs, sent: aliceSent } = makeMockWs();

    const MEMBER_COUNT = 1000;
    const ONLINE_COUNT = 700;

    const members = ["alice"];
    const sentCounts: Record<string, number> = {};

    for (let i = 0; i < MEMBER_COUNT; i++) {
      const userId = `user_${i}`;
      members.push(userId);
      const { ws } = makeMockWs();
      sentCounts[userId] = 0;
      if (i < ONLINE_COUNT) {
        presenceMap.set(userId, new Set([ws]));
      }
    }

    const group: StoredGroupMeta = {
      group_id: "grp_big",
      name: "Big Group",
      owner_id: "alice",
      members,
      created_at: Date.now(),
      updated_at: Date.now()
    };
    storage.store.set("grp:grp_big", group);

    let offlineQueued = 0;
    const storeEnvelope = vi.fn(async () => { offlineQueued++; });

    const packet: GroupSendPacket = {
      t: "GROUP_SEND",
      mid: "msg_scale",
      group_id: "grp_big",
      payload: "Hello 1000 people!"
    };

    await engine.handleGroupSend(aliceWs, makeAttachment("alice"), packet, storeEnvelope);

    const ack = aliceSent.find((f) => (f as { t: string }).t === "GROUP_ACK") as {
      online_count: number;
      offline_count: number;
    } | undefined;

    expect(ack).toBeDefined();
    expect(ack!.online_count).toBe(ONLINE_COUNT);            // 700 online streamed
    expect(ack!.offline_count).toBe(MEMBER_COUNT - ONLINE_COUNT); // 300 queued
    expect(offlineQueued).toBe(MEMBER_COUNT - ONLINE_COUNT);
  });

  it("skips offline mailbox when ephemeral=true (typing-indicator style)", async () => {
    const { engine, storage } = makeEngine();
    const { ws: aliceWs } = makeMockWs();

    const group: StoredGroupMeta = {
      group_id: "grp_typing",
      name: "Typing Test",
      owner_id: "alice",
      members: ["alice", "offline_bob"],
      created_at: Date.now(),
      updated_at: Date.now()
    };
    storage.store.set("grp:grp_typing", group);

    const storeEnvelope = vi.fn();

    await engine.handleGroupSend(aliceWs, makeAttachment("alice"), {
      t: "GROUP_SEND",
      mid: "typing_01",
      group_id: "grp_typing",
      payload: "🔴",
      ephemeral: true
    }, storeEnvelope);

    // offline_bob is offline but ephemeral=true → no mailbox write
    expect(storeEnvelope).not.toHaveBeenCalled();
  });

  it("returns error for non-existent group", async () => {
    const { engine } = makeEngine();
    const { ws, sent } = makeMockWs();

    await engine.handleGroupSend(ws, makeAttachment("alice"), {
      t: "GROUP_SEND",
      mid: "msg_x",
      group_id: "grp_ghost",
      payload: "hello"
    }, vi.fn());

    expect((sent[0] as { t: string }).t).toBe("ERROR");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. GROUP_LEAVE
// ─────────────────────────────────────────────────────────────────────────────

describe("GroupBroadcastMixin.handleGroupLeave()", () => {
  it("removes self from group", async () => {
    const { engine, storage, presenceMap } = makeEngine();
    const { ws: bobWs } = makeMockWs();

    const group: StoredGroupMeta = {
      group_id: "grp_alpha",
      name: "Alpha",
      owner_id: "alice",
      members: ["alice", "bob", "carol"],
      created_at: Date.now(),
      updated_at: Date.now()
    };
    storage.store.set("grp:grp_alpha", group);

    const { ws: aliceWs, sent: aliceSent } = makeMockWs();
    presenceMap.set("alice", new Set([aliceWs]));

    await engine.handleGroupLeave(bobWs, makeAttachment("bob"), {
      t: "GROUP_LEAVE",
      group_id: "grp_alpha"
    });

    const updated = storage.store.get("grp:grp_alpha") as StoredGroupMeta;
    expect(updated.members).not.toContain("bob");

    // Alice should have received GROUP_EVENT:left
    const event = aliceSent.find((f) => (f as { t: string }).t === "GROUP_EVENT");
    expect(event).toBeDefined();
    expect((event as { event: string }).event).toBe("left");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. GROUP_QUERY
// ─────────────────────────────────────────────────────────────────────────────

describe("GroupBroadcastMixin.handleGroupQuery()", () => {
  it("returns GROUP_INFO for existing group", async () => {
    const { engine, storage } = makeEngine();
    const { ws, sent } = makeMockWs();

    const group: StoredGroupMeta = {
      group_id: "grp_alpha",
      name: "Alpha",
      owner_id: "alice",
      members: ["alice", "bob"],
      created_at: 1234567890000,
      updated_at: 1234567890000
    };
    storage.store.set("grp:grp_alpha", group);

    await engine.handleGroupQuery(ws, {
      t: "GROUP_QUERY",
      group_id: "grp_alpha"
    });

    expect(sent).toHaveLength(1);
    const info = sent[0] as { t: string; name: string; member_count: number };
    expect(info.t).toBe("GROUP_INFO");
    expect(info.name).toBe("Alpha");
    expect(info.member_count).toBe(2);
  });

  it("returns error for non-existent group", async () => {
    const { engine } = makeEngine();
    const { ws, sent } = makeMockWs();

    await engine.handleGroupQuery(ws, {
      t: "GROUP_QUERY",
      group_id: "grp_ghost"
    });

    expect((sent[0] as { t: string }).t).toBe("ERROR");
  });
});
