/**
 * EdgeRelay Group Broadcast Engine  (R&D / ERWP-GROUP/0.1)
 * =========================================================
 * Problem
 * -------
 * The existing 1-to-1 SEND/DELIVER flow requires the *sender client* to
 * iterate over every group member and fire an individual SEND packet for each
 * one.  At 1,000+ members this becomes:
 *   • Massive upload bandwidth on the sender device
 *   • 1,000 separate ERWP SEND frames on the wire
 *   • Rate-limit violations for large groups
 *   • The sender must know every member ID
 *
 * Solution: Server-Side Fan-out
 * -----------------------------
 * The sender fires **one** `GROUP_SEND` packet addressed to a *group ID*
 * (e.g.  "grp_team_alpha").  The server broker:
 *   1. Looks up the group member list in Durable Object storage.
 *   2. For every member who is **online**  → streams the DELIVER packet
 *      directly through edge RAM (<2 ms, zero DB writes).
 *   3. For every member who is **offline** → drops an individual
 *      StoredEnvelope into the ephemeral mailbox so they get it on reconnect.
 *   4. Sends a single `GROUP_ACK` back to the sender with delivery stats.
 *
 * This reduces sender-side work from O(N) network calls to O(1).
 *
 * New Packet Types (ERWP-GROUP/0.1 extension)
 * -------------------------------------------
 *   CLIENT → SERVER
 *     GROUP_CREATE  – create / update a group
 *     GROUP_JOIN    – add members (or self) to a group
 *     GROUP_LEAVE   – remove self from a group
 *     GROUP_SEND    – broadcast a message to all group members
 *     GROUP_QUERY   – fetch group metadata & member list
 *
 *   SERVER → CLIENT
 *     GROUP_ACK     – delivery stats after a GROUP_SEND fan-out
 *     GROUP_DELIVER – like DELIVER but carries group_id context
 *     GROUP_EVENT   – membership changes (join/leave/create)
 *     GROUP_INFO    – group metadata response
 */

import type { EncryptedPayload, SocketAttachment, StoredEnvelope } from "./types.js";

// ─────────────────────────────────────────────────────────────────────────────
// Group-specific packet types
// ─────────────────────────────────────────────────────────────────────────────

export interface GroupCreatePacket {
  t: "GROUP_CREATE";
  group_id: string;
  name: string;
  members?: string[];        // Initial member list (client_ids)
  metadata?: Record<string, unknown>;
}

export interface GroupJoinPacket {
  t: "GROUP_JOIN";
  group_id: string;
  member_ids: string[];      // Can be just [self] or batch of new members if admin
}

export interface GroupLeavePacket {
  t: "GROUP_LEAVE";
  group_id: string;
  member_ids?: string[];     // Omit = self leave
}

export interface GroupSendPacket {
  t: "GROUP_SEND";
  mid: string;               // Unique message ID (nanoid / ulid recommended)
  group_id: string;
  payload: EncryptedPayload | string;
  ephemeral?: boolean;       // If true, skip offline mailbox (typing-indicator-style)
  created_at?: number;
}

export interface GroupQueryPacket {
  t: "GROUP_QUERY";
  group_id: string;
}

// ── Outbound ─────────────────────────────────────────────────────────────────

export interface GroupAckPacket {
  t: "GROUP_ACK";
  mid: string;
  group_id: string;
  online_count: number;       // Members reached in real-time RAM delivery
  offline_count: number;      // Members queued in ephemeral mailbox
  skipped_self: boolean;      // Whether the sender themselves was excluded
  timestamp: number;
}

export interface GroupDeliverPacket {
  t: "GROUP_DELIVER";
  mid: string;
  group_id: string;
  from: string;               // Original sender's client_id
  payload: EncryptedPayload | string;
  created_at: number;
  offline_queued: boolean;
}

export interface GroupEventPacket {
  t: "GROUP_EVENT";
  group_id: string;
  event: "created" | "joined" | "left" | "dissolved";
  actor_id: string;           // Who triggered the event
  affected_ids: string[];     // Who was added/removed
  timestamp: number;
  group_info?: StoredGroupMeta;
}

export interface GroupInfoPacket {
  t: "GROUP_INFO";
  group_id: string;
  name: string;
  owner_id: string;
  members: string[];
  member_count: number;
  created_at: number;
}

export type InboundGroupPacket =
  | GroupCreatePacket
  | GroupJoinPacket
  | GroupLeavePacket
  | GroupSendPacket
  | GroupQueryPacket;

export type OutboundGroupPacket =
  | GroupAckPacket
  | GroupDeliverPacket
  | GroupEventPacket
  | GroupInfoPacket;

// ─────────────────────────────────────────────────────────────────────────────
// Internal storage models
// ─────────────────────────────────────────────────────────────────────────────

export interface StoredGroupMeta {
  group_id: string;
  name: string;
  owner_id: string;
  members: string[];          // Ordered list of member client_ids (no duplicates)
  created_at: number;
  updated_at: number;
  metadata?: Record<string, unknown>;
}

// Minimal DurableObjectState interface for portability
export interface DOStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

export interface DOContext {
  storage: DOStorage;
}

// ─────────────────────────────────────────────────────────────────────────────
// Packet parser extension
// ─────────────────────────────────────────────────────────────────────────────

export class GroupPacketParseError extends Error {
  public readonly group_id?: string;
  constructor(message: string, group_id?: string) {
    super(message);
    this.name = "GroupPacketParseError";
    this.group_id = group_id;
  }
}

export function parseGroupPacket(frame: Record<string, unknown>): InboundGroupPacket {
  const type = frame.t as string;

  switch (type) {
    case "GROUP_CREATE": {
      const group_id = (frame.group_id as string | undefined)?.trim();
      const name = (frame.name as string | undefined)?.trim();
      if (!group_id) throw new GroupPacketParseError("GROUP_CREATE requires 'group_id'");
      if (!name) throw new GroupPacketParseError("GROUP_CREATE requires 'name'", group_id);
      const members = Array.isArray(frame.members)
        ? (frame.members as unknown[]).filter((x): x is string => typeof x === "string")
        : [];
      return {
        t: "GROUP_CREATE",
        group_id,
        name,
        members,
        metadata: typeof frame.metadata === "object" && frame.metadata !== null
          ? frame.metadata as Record<string, unknown>
          : undefined
      };
    }

    case "GROUP_JOIN": {
      const group_id = (frame.group_id as string | undefined)?.trim();
      if (!group_id) throw new GroupPacketParseError("GROUP_JOIN requires 'group_id'");
      const member_ids = Array.isArray(frame.member_ids)
        ? (frame.member_ids as unknown[]).filter((x): x is string => typeof x === "string")
        : [];
      if (member_ids.length === 0)
        throw new GroupPacketParseError("GROUP_JOIN requires at least one member_id", group_id);
      return { t: "GROUP_JOIN", group_id, member_ids };
    }

    case "GROUP_LEAVE": {
      const group_id = (frame.group_id as string | undefined)?.trim();
      if (!group_id) throw new GroupPacketParseError("GROUP_LEAVE requires 'group_id'");
      const member_ids = Array.isArray(frame.member_ids)
        ? (frame.member_ids as unknown[]).filter((x): x is string => typeof x === "string")
        : undefined;
      return { t: "GROUP_LEAVE", group_id, member_ids };
    }

    case "GROUP_SEND": {
      const group_id = (frame.group_id as string | undefined)?.trim();
      const mid = (frame.mid as string | undefined)?.trim();
      if (!group_id) throw new GroupPacketParseError("GROUP_SEND requires 'group_id'");
      if (!mid) throw new GroupPacketParseError("GROUP_SEND requires 'mid'", group_id);
      if (frame.payload === undefined || frame.payload === null)
        throw new GroupPacketParseError("GROUP_SEND requires 'payload'", group_id);
      return {
        t: "GROUP_SEND",
        mid,
        group_id,
        payload: frame.payload as EncryptedPayload | string,
        ephemeral: Boolean(frame.ephemeral),
        created_at: typeof frame.created_at === "number" ? frame.created_at : undefined
      };
    }

    case "GROUP_QUERY": {
      const group_id = (frame.group_id as string | undefined)?.trim();
      if (!group_id) throw new GroupPacketParseError("GROUP_QUERY requires 'group_id'");
      return { t: "GROUP_QUERY", group_id };
    }

    default:
      throw new GroupPacketParseError(`Unknown group packet type '${type}'`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// GroupBroadcastMixin
// ─────────────────────────────────────────────────────────────────────────────
// This is NOT a standalone Durable Object — it is a behaviour mixin designed
// to be composed into the existing MailboxDurableObject.  It receives the
// same presenceMap and ctx references so it can:
//   a) look up online sockets directly from in-memory presence
//   b) persist groups and offline envelopes in the same DO storage
//
// Usage inside MailboxDurableObject:
//   private readonly groupBroadcast = new GroupBroadcastMixin(
//     this.ctx,
//     () => this.presenceMap,
//     this.config.messageTtlMs
//   );

export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export class GroupBroadcastMixin {
  private readonly ctx: DOContext;
  private readonly getPresenceMap: () => Map<string, Set<WebSocket>>;
  private readonly messageTtlMs: number;

  // In-memory group registry cache (rehydrated from storage on demand)
  private groupCache = new Map<string, StoredGroupMeta>();

  constructor(
    ctx: DOContext,
    getPresenceMap: () => Map<string, Set<WebSocket>>,
    messageTtlMs: number = SEVEN_DAYS_MS
  ) {
    this.ctx = ctx;
    this.getPresenceMap = getPresenceMap;
    this.messageTtlMs = messageTtlMs;
  }

  // ── Public handlers (called from MailboxDurableObject) ──────────────────

  public async handleGroupCreate(
    ws: WebSocket,
    senderAttachment: SocketAttachment,
    packet: GroupCreatePacket
  ): Promise<void> {
    const senderId = senderAttachment.clientId;
    const now = Date.now();

    const existing = await this.loadGroup(packet.group_id);
    if (existing) {
      this.sendGroupError(ws, `Group '${packet.group_id}' already exists`, packet.group_id);
      return;
    }

    // Creator is always a member
    const memberSet = new Set<string>([senderId, ...(packet.members ?? [])]);

    const group: StoredGroupMeta = {
      group_id: packet.group_id,
      name: packet.name,
      owner_id: senderId,
      members: Array.from(memberSet),
      created_at: now,
      updated_at: now,
      metadata: packet.metadata
    };

    await this.saveGroup(group);

    // Confirm to creator
    this.sendGroupPacket(ws, {
      t: "GROUP_INFO",
      group_id: group.group_id,
      name: group.name,
      owner_id: group.owner_id,
      members: group.members,
      member_count: group.members.length,
      created_at: group.created_at
    } satisfies GroupInfoPacket);

    // Fan-out GROUP_EVENT:created to all online members (except creator)
    await this.fanOutGroupEvent(group, {
      event: "created",
      actor_id: senderId,
      affected_ids: group.members,
      group_info: group
    }, senderId);
  }

  public async handleGroupJoin(
    ws: WebSocket,
    senderAttachment: SocketAttachment,
    packet: GroupJoinPacket
  ): Promise<void> {
    const group = await this.loadGroup(packet.group_id);
    if (!group) {
      this.sendGroupError(ws, `Group '${packet.group_id}' not found`, packet.group_id);
      return;
    }

    const existingSet = new Set(group.members);
    const newMembers = packet.member_ids.filter(id => !existingSet.has(id));
    if (newMembers.length === 0) {
      this.sendGroupError(ws, "All provided member_ids are already in the group", packet.group_id);
      return;
    }

    group.members = [...group.members, ...newMembers];
    group.updated_at = Date.now();
    await this.saveGroup(group);

    this.sendGroupPacket(ws, {
      t: "GROUP_INFO",
      group_id: group.group_id,
      name: group.name,
      owner_id: group.owner_id,
      members: group.members,
      member_count: group.members.length,
      created_at: group.created_at
    } satisfies GroupInfoPacket);

    await this.fanOutGroupEvent(group, {
      event: "joined",
      actor_id: senderAttachment.clientId,
      affected_ids: newMembers,
      group_info: group
    });
  }

  public async handleGroupLeave(
    ws: WebSocket,
    senderAttachment: SocketAttachment,
    packet: GroupLeavePacket
  ): Promise<void> {
    const group = await this.loadGroup(packet.group_id);
    if (!group) {
      this.sendGroupError(ws, `Group '${packet.group_id}' not found`, packet.group_id);
      return;
    }

    const senderId = senderAttachment.clientId;
    const leavingIds = packet.member_ids ?? [senderId];
    const removingOthers = leavingIds.some((id) => id !== senderId);
    if (removingOthers && senderId !== group.owner_id) {
      this.sendGroupError(ws, "Only the group owner can remove other members", packet.group_id);
      return;
    }

    const leavingSet = new Set(leavingIds);
    group.members = group.members.filter(id => !leavingSet.has(id));
    group.updated_at = Date.now();
    await this.saveGroup(group);

    await this.fanOutGroupEvent(group, {
      event: "left",
      actor_id: senderId,
      affected_ids: leavingIds
    });
  }

  /**
   * ────────────────────────────────────────────────────────────────────────
   * handleGroupSend — The core fan-out engine
   * ────────────────────────────────────────────────────────────────────────
   * Sender fires ONE GROUP_SEND packet.
   * Server fans it out to every group member:
   *   • Online  → RAM-streamed GROUP_DELIVER (<2 ms, 0 DB ops)
   *   • Offline → individual StoredEnvelope in ephemeral mailbox (7-day TTL)
   * Sender receives ONE GROUP_ACK with online/offline delivery stats.
   *
   * Scalability:
   *   • 10,000 member group: ~10,000 ws.send() calls in a single JS event
   *     loop turn.  Cloudflare Workers can handle this; it's pure in-memory.
   *   • For groups > 100,000, a sharding strategy via multiple DOs can be
   *     layered on top (each DO responsible for a shard of members).
   */
  public async handleGroupSend(
    ws: WebSocket,
    senderAttachment: SocketAttachment,
    packet: GroupSendPacket,
    storeEnvelopeOffline: (recipientId: string, envelope: StoredEnvelope) => Promise<void>
  ): Promise<void> {
    const group = await this.loadGroup(packet.group_id);
    if (!group) {
      this.sendGroupError(ws, `Group '${packet.group_id}' not found`, packet.group_id);
      return;
    }

    const senderId = senderAttachment.clientId;
    if (!group.members.includes(senderId)) {
      this.sendGroupError(ws, `Sender '${senderId}' is not a member of group '${packet.group_id}'`, packet.group_id);
      return;
    }

    const now = Date.now();
    const createdAt = packet.created_at ?? now;
    const presenceMap = this.getPresenceMap();

    const deliverFrame: GroupDeliverPacket = {
      t: "GROUP_DELIVER",
      mid: packet.mid,
      group_id: packet.group_id,
      from: senderId,
      payload: packet.payload,
      created_at: createdAt,
      offline_queued: false
    };

    // Pre-serialize once to eliminate 10,000+ redundant JSON stringifications during fan-out
    const serializedDeliverFrame = JSON.stringify(deliverFrame);

    let onlineCount = 0;
    let offlineCount = 0;
    let skippedSelf = false;

    for (const memberId of group.members) {
      // Sender excluded — they already see their own message locally
      if (memberId === senderId) {
        skippedSelf = true;
        continue;
      }

      const memberSockets = presenceMap.get(memberId);

      if (memberSockets && memberSockets.size > 0) {
        // ── FAST PATH: Online → direct zero-copy RAM stream (<2ms) ──────
        let deliveredToMember = false;
        for (const memberWs of memberSockets) {
          try {
            memberWs.send(serializedDeliverFrame);
            deliveredToMember = true;
          } catch {
            // Socket died mid-delivery; continue to next device socket
          }
        }
        if (deliveredToMember) onlineCount++;
      } else if (!packet.ephemeral) {
        // ── SLOW PATH: Offline → ephemeral mailbox ────────────────────────
        // Use mid:memberId composite key so each recipient has a unique envelope.
        const envelope: StoredEnvelope = {
          mid: `${packet.mid}:${memberId}`,
          from: senderId,
          to: memberId,
          ephemeral: false,
          payload: packet.payload,
          createdAt: createdAt,
          expiresAt: now + this.messageTtlMs,
          groupId: packet.group_id
        };
        await storeEnvelopeOffline(memberId, envelope);
        offlineCount++;
      }
    }

    // Single ACK back to sender
    this.sendGroupPacket(ws, {
      t: "GROUP_ACK",
      mid: packet.mid,
      group_id: packet.group_id,
      online_count: onlineCount,
      offline_count: offlineCount,
      skipped_self: skippedSelf,
      timestamp: now
    } satisfies GroupAckPacket);
  }

  public async handleGroupQuery(
    ws: WebSocket,
    packet: GroupQueryPacket
  ): Promise<void> {
    const group = await this.loadGroup(packet.group_id);
    if (!group) {
      this.sendGroupError(ws, `Group '${packet.group_id}' not found`, packet.group_id);
      return;
    }
    this.sendGroupPacket(ws, {
      t: "GROUP_INFO",
      group_id: group.group_id,
      name: group.name,
      owner_id: group.owner_id,
      members: group.members,
      member_count: group.members.length,
      created_at: group.created_at
    } satisfies GroupInfoPacket);
  }

  // ── Private helpers ──────────────────────────────────────────────────────

  private async fanOutGroupEvent(
    group: StoredGroupMeta,
    eventFields: {
      event: GroupEventPacket["event"];
      actor_id: string;
      affected_ids: string[];
      group_info?: StoredGroupMeta;
    },
    excludeSenderId?: string
  ): Promise<void> {
    const presenceMap = this.getPresenceMap();
    const eventPacket: GroupEventPacket = {
      t: "GROUP_EVENT",
      group_id: group.group_id,
      event: eventFields.event,
      actor_id: eventFields.actor_id,
      affected_ids: eventFields.affected_ids,
      timestamp: Date.now(),
      group_info: eventFields.group_info
    };

    for (const memberId of group.members) {
      if (excludeSenderId && memberId === excludeSenderId) continue;
      const memberSockets = presenceMap.get(memberId);
      if (memberSockets) {
        for (const memberWs of memberSockets) {
          this.sendGroupPacket(memberWs, eventPacket);
        }
      }
    }
  }

  private sendGroupPacket(ws: WebSocket, packet: OutboundGroupPacket): void {
    try {
      ws.send(JSON.stringify(packet));
    } catch {
      // Socket may have gone away between presence check and send
    }
  }

  private sendGroupError(ws: WebSocket, message: string, group_id?: string): void {
    try {
      ws.send(JSON.stringify({ t: "ERROR", code: "GROUP_ERROR", message, group_id }));
    } catch {
      // Ignore
    }
  }

  private getGroupStorageKey(groupId: string): string {
    return `grp:${groupId}`;
  }

  private async loadGroup(groupId: string): Promise<StoredGroupMeta | null> {
    if (this.groupCache.has(groupId)) return this.groupCache.get(groupId)!;
    const stored = await this.ctx.storage.get<StoredGroupMeta>(this.getGroupStorageKey(groupId));
    if (stored) this.groupCache.set(groupId, stored);
    return stored ?? null;
  }

  private async saveGroup(group: StoredGroupMeta): Promise<void> {
    this.groupCache.set(group.group_id, group);
    await this.ctx.storage.put(this.getGroupStorageKey(group.group_id), group);
  }
}
