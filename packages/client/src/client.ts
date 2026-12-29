import {
  DoubleRatchet,
  generateIdentityKeyPair,
  exportPublicKey,
  generateSafetyFingerprint,
  type SafetyFingerprint,
  type EncryptedEnvelope,
  type ErwpPacket,
  type DeliverPacket,
  type AckPacket,
  type TypingPacket,
  type PresencePacket,
  type SignalRtcPacket,
} from "@edgerelay/core";
import { ConnectionManager, type ConnectionState } from "./connection.ts";
import { type StorageAdapter, type StoredIdentityKey, type StoredMessage } from "./storage/interface.ts";
import { IndexedDbStorageAdapter } from "./storage/indexeddb.ts";
import { P2PChannelManager, type RtcSignalEvent, type RtcSignalType } from "./webrtc/index.ts";

export interface ClientConfig {
  endpoint: string;
  clientId: string;
  deviceId?: string;
  token?: string;
  storage?: StorageAdapter;
  // Fallback initial shared secret generator (or pre-shared key generator)
  getSharedSecret?: (peerId: string) => Promise<Uint8Array>;
}

export type MessageListener = (msg: StoredMessage) => void;
export type AckListener = (ack: { mid: string; status: StoredMessage["status"] }) => void;
export type TypingListener = (typing: { from: string; isTyping: boolean }) => void;
export type PresenceListener = (presence: { userId: string; status: "online" | "offline" }) => void;
export type SignalRtcListener = (event: RtcSignalEvent) => void;
export type GroupMessageListener = (msg: {
  mid: string;
  groupId: string;
  from: string;
  payload: any;
  timestamp: number;
  offlineQueued: boolean;
}) => void;
export type GroupAckListener = (ack: {
  mid: string;
  groupId: string;
  onlineCount: number;
  offlineCount: number;
  timestamp: number;
}) => void;
export type SafetyNumberChangedEvent = {
  peerId: string;
  previousPublicKey: string;
  newPublicKey: string;
  previousFingerprint: SafetyFingerprint;
  newFingerprint: SafetyFingerprint;
};
export type SafetyNumberChangedListener = (event: SafetyNumberChangedEvent) => void;
export type SessionRevokedListener = (event: {
  deviceId?: string;
  reason?: string;
  timestamp: number;
}) => void;
export type DeviceRevokedNoticeListener = (event: {
  deviceId: string;
  timestamp: number;
}) => void;
export type DeviceSessionUpdateListener = (event: {
  deviceId: string;
  online: boolean;
  timestamp: number;
}) => void;
export type GroupEventListener = (event: {
  groupId: string;
  event: "created" | "joined" | "left" | "dissolved";
  actorId: string;
  affectedIds: string[];
  timestamp: number;
  groupInfo?: any;
}) => void;

/**
 * Primary EdgeRelay Client
 * Combines Resilient WebSockets, Signal Double Ratchet, Local-First Storage,
 * and Opportunistic WebRTC P2P Escalation.
 */
export class EdgeRelayClient {
  public readonly clientId: string;
  public readonly deviceId: string;
  public readonly storage: StorageAdapter;
  private connection: ConnectionManager;

  private ratchets: Map<string, DoubleRatchet> = new Map();
  private p2pChannels: Map<string, P2PChannelManager> = new Map();

  private messageListeners: Set<MessageListener> = new Set();
  private ackListeners: Set<AckListener> = new Set();
  private typingListeners: Set<TypingListener> = new Set();
  private presenceListeners: Set<PresenceListener> = new Set();
  private signalRtcListeners: Set<SignalRtcListener> = new Set();
  private groupMessageListeners: Set<GroupMessageListener> = new Set();
  private groupAckListeners: Set<GroupAckListener> = new Set();
  private groupEventListeners: Set<GroupEventListener> = new Set();
  private safetyNumberChangedListeners: Set<SafetyNumberChangedListener> = new Set();
  private sessionRevokedListeners: Set<SessionRevokedListener> = new Set();
  private deviceRevokedNoticeListeners: Set<DeviceRevokedNoticeListener> = new Set();
  private deviceSessionUpdateListeners: Set<DeviceSessionUpdateListener> = new Set();
  private peerOnlineMap: Map<string, boolean> = new Map();
  private identityKey: StoredIdentityKey | null = null;
  private peerIdentityKeys: Map<string, string> = new Map();

  private getSharedSecretFallback: (peerId: string) => Promise<Uint8Array>;

  constructor(config: ClientConfig) {
    this.clientId = config.clientId;
    this.deviceId =
      config.deviceId ||
      `dev_${typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : Math.random().toString(36).substring(2, 11)}`;
    this.storage = config.storage || new IndexedDbStorageAdapter();

    this.getSharedSecretFallback =
      config.getSharedSecret ||
      (async (peerId: string) => {
        // Deterministic pairwise key derivation fallback for instant zero-config pairing
        const ids = [this.clientId, peerId].sort().join(":");
        const encoder = new TextEncoder();
        const hash = await crypto.subtle.digest("SHA-256", encoder.encode(`edgerelay:shared:${ids}`));
        return new Uint8Array(hash);
      });

    this.connection = new ConnectionManager({
      endpoint: config.endpoint,
      clientId: this.clientId,
      deviceId: this.deviceId,
      token: config.token,
    });

    this.connection.onPacket((packet) => this.handleIncomingPacket(packet));
  }

  /**
   * Initializes local storage and connects to the EdgeRelay network.
   */
  public async connect(): Promise<void> {
    await this.storage.init();
    this.connection.connect();
  }

  public disconnect(): void {
    for (const channel of this.p2pChannels.values()) {
      channel.destroy();
    }
    this.p2pChannels.clear();
    this.connection.disconnect();
  }

  public getConnectionState(): ConnectionState {
    return this.connection.getState();
  }

  public onConnectionStateChange(handler: (state: ConnectionState) => void): () => void {
    return this.connection.onStateChange(handler);
  }

  public onMessage(listener: MessageListener): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  public onAck(listener: AckListener): () => void {
    this.ackListeners.add(listener);
    return () => this.ackListeners.delete(listener);
  }

  public onTyping(listener: TypingListener): () => void {
    this.typingListeners.add(listener);
    return () => this.typingListeners.delete(listener);
  }

  public onPresence(listener: PresenceListener): () => void {
    this.presenceListeners.add(listener);
    return () => this.presenceListeners.delete(listener);
  }

  public onSignalRtc(listener: SignalRtcListener): () => void {
    this.signalRtcListeners.add(listener);
    return () => this.signalRtcListeners.delete(listener);
  }

  public onGroupMessage(listener: GroupMessageListener): () => void {
    this.groupMessageListeners.add(listener);
    return () => this.groupMessageListeners.delete(listener);
  }

  public onGroupAck(listener: GroupAckListener): () => void {
    this.groupAckListeners.add(listener);
    return () => this.groupAckListeners.delete(listener);
  }

  public onGroupEvent(listener: GroupEventListener): () => void {
    this.groupEventListeners.add(listener);
    return () => this.groupEventListeners.delete(listener);
  }

  public onSafetyNumberChanged(listener: SafetyNumberChangedListener): () => void {
    this.safetyNumberChangedListeners.add(listener);
    return () => this.safetyNumberChangedListeners.delete(listener);
  }

  public onSessionRevoked(listener: SessionRevokedListener): () => void {
    this.sessionRevokedListeners.add(listener);
    return () => this.sessionRevokedListeners.delete(listener);
  }

  public onDeviceRevokedNotice(listener: DeviceRevokedNoticeListener): () => void {
    this.deviceRevokedNoticeListeners.add(listener);
    return () => this.deviceRevokedNoticeListeners.delete(listener);
  }

  public onDeviceSessionUpdate(listener: DeviceSessionUpdateListener): () => void {
    this.deviceSessionUpdateListeners.add(listener);
    return () => this.deviceSessionUpdateListeners.delete(listener);
  }

  /**
   * Sends a remote device revocation request for another device belonging to this user.
   */
  public revokeDevice(targetDeviceId: string): void {
    this.connection.send({
      t: "REVOKE_DEVICE",
      target_device_id: targetDeviceId,
    });
  }

  /**
   * Returns the latest known online presence status for a peer (from PRESENCE events).
   */
  public isPeerOnline(peerId: string): boolean {
    return this.peerOnlineMap.get(peerId) === true;
  }

  /**
   * Returns this user's persistent long-term identity key pair (non-extractable private key).
   * Safely generates one on first run for new or migrated legacy sessions.
   */
  public async getIdentityKeyPair(): Promise<StoredIdentityKey> {
    if (this.identityKey) return this.identityKey;
    if (this.storage.loadIdentityKey) {
      const stored = await this.storage.loadIdentityKey(this.clientId);
      if (stored) {
        this.identityKey = stored;
        return stored;
      }
    }
    const keyPair = await generateIdentityKeyPair();
    const publicKeyBase64 = await exportPublicKey(keyPair.publicKey);
    const created: StoredIdentityKey = {
      userId: this.clientId,
      keyPair,
      publicKeyBase64,
      createdAt: Date.now(),
    };
    this.identityKey = created;
    if (this.storage.saveIdentityKey) {
      await this.storage.saveIdentityKey(created);
    }
    return created;
  }

  /**
   * Returns this user's Base64 SPKI long-term identity public key.
   */
  public async getIdentityPublicKey(): Promise<string> {
    const id = await this.getIdentityKeyPair();
    return id.publicKeyBase64;
  }

  /**
   * Records a peer's long-term identity public key (Trust On First Use).
   * If a different key was previously trusted for this peer, emits `safetyNumberChanged`.
   */
  public async setPeerIdentityKey(peerId: string, publicKeyBase64: string): Promise<void> {
    let previous = this.peerIdentityKeys.get(peerId) || null;
    if (!previous && this.storage.loadPeerIdentityKey) {
      previous = await this.storage.loadPeerIdentityKey(peerId);
    }

    if (previous === publicKeyBase64) {
      this.peerIdentityKeys.set(peerId, publicKeyBase64);
      return;
    }

    if (previous && previous !== publicKeyBase64) {
      const localPub = await this.getIdentityPublicKey();
      const [previousFingerprint, newFingerprint] = await Promise.all([
        generateSafetyFingerprint(this.clientId, localPub, peerId, previous),
        generateSafetyFingerprint(this.clientId, localPub, peerId, publicKeyBase64),
      ]);
      for (const listener of this.safetyNumberChangedListeners) {
        listener({
          peerId,
          previousPublicKey: previous,
          newPublicKey: publicKeyBase64,
          previousFingerprint,
          newFingerprint,
        });
      }
    }

    this.peerIdentityKeys.set(peerId, publicKeyBase64);
    if (this.storage.savePeerIdentityKey) {
      await this.storage.savePeerIdentityKey(peerId, publicKeyBase64);
    }
  }

  /**
   * Broadcasts a message to an entire group (1,000+ members) in a single packet.
   * Server duplicates the message in edge RAM and delivers to all online members (<2ms)
   * while queuing in ephemeral mailboxes for offline members.
   */
  public async sendGroupMessage(
    groupId: string,
    payload: any,
    options?: { ephemeral?: boolean; mid?: string }
  ): Promise<string> {
    const mid =
      options?.mid ||
      `grp_${typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).substring(2, 11)}`}`;
    this.connection.send({
      t: "GROUP_SEND",
      mid,
      group_id: groupId,
      payload,
      ephemeral: options?.ephemeral,
      created_at: Date.now(),
    });
    return mid;
  }

  /**
   * Creates a new group on the EdgeRelay network.
   */
  public createGroup(groupId: string, name: string, members: string[] = [], metadata?: Record<string, unknown>): void {
    this.connection.send({
      t: "GROUP_CREATE",
      group_id: groupId,
      name,
      members,
      metadata,
    });
  }

  /**
   * Joins members into an existing group.
   */
  public joinGroup(groupId: string, memberIds: string[]): void {
    this.connection.send({
      t: "GROUP_JOIN",
      group_id: groupId,
      member_ids: memberIds,
    });
  }

  /**
   * Leaves a group or removes members.
   */
  public leaveGroup(groupId: string, memberIds?: string[]): void {
    this.connection.send({
      t: "GROUP_LEAVE",
      group_id: groupId,
      member_ids: memberIds,
    });
  }

  /**
   * Queries group information.
   */
  public queryGroup(groupId: string): void {
    this.connection.send({
      t: "GROUP_QUERY",
      group_id: groupId,
    });
  }

  /**
   * Sends a WebRTC signaling frame (`SIGNAL_RTC`) to a peer.
   */
  public sendSignalRtc(
    to: string,
    signalType: RtcSignalType,
    data: unknown,
    sid: string = "default"
  ): void {
    const packet: SignalRtcPacket = {
      t: "SIGNAL_RTC",
      to,
      from: this.clientId,
      sid,
      signal_type: signalType,
      data,
    };
    this.connection.send(packet);
  }

  /**
   * Gets or creates an opportunistic WebRTC P2P DataChannel manager for a peer.
   */
  public getOrCreateP2PChannel(peerId: string): P2PChannelManager {
    if (!this.p2pChannels.has(peerId)) {
      const channel = new P2PChannelManager({
        peerId,
        transport: this,
      });
      this.p2pChannels.set(peerId, channel);
    }
    return this.p2pChannels.get(peerId)!;
  }

  /**
   * Queries real-time presence for one or more user IDs.
   */
  public queryPresence(userIds: string[]): void {
    this.connection.send({
      t: "PRESENCE",
      action: "query",
      user_ids: userIds,
    });
  }

  /**
   * Generates a Signal-style 60-digit cryptographic safety fingerprint for a peer
   * derived strictly from both peers' long-term identity public keys (never ephemeral keys or rk).
   */
  public async getSafetyFingerprint(peerId: string): Promise<SafetyFingerprint> {
    const localPub = await this.getIdentityPublicKey();
    let remotePub = this.peerIdentityKeys.get(peerId) || null;
    if (!remotePub && this.storage.loadPeerIdentityKey) {
      remotePub = await this.storage.loadPeerIdentityKey(peerId);
      if (remotePub) this.peerIdentityKeys.set(peerId, remotePub);
    }
    if (!remotePub) {
      throw new Error(`Peer identity key not yet known for '${peerId}'`);
    }
    return await generateSafetyFingerprint(this.clientId, localPub, peerId, remotePub);
  }

  /**
   * Sends an end-to-end encrypted message to a peer.
   */
  public async sendMessage(to: string, text: string): Promise<StoredMessage> {
    const mid = `msg_${typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).substring(2, 11)}`}`;
    const ratchet = await this.getOrCreateRatchet(to);
    const localIdentityPub = await this.getIdentityPublicKey();

    // Encrypt locally on device (Double Ratchet) and attach long-term identity public key for TOFU
    const envelope: EncryptedEnvelope = await ratchet.encrypt(text);
    envelope.id_pub = localIdentityPub;
    await this.saveRatchet(to, ratchet);

    const storedMsg: StoredMessage = {
      id: mid,
      conversationId: to,
      text,
      isSelf: true,
      timestamp: Date.now(),
      status: "stored", // Single tick (sent from device)
    };

    // Save to local device database
    await this.storage.saveMessage(storedMsg);

    // Send encrypted frame over WebSocket
    this.connection.send({
      t: "SEND",
      mid,
      to,
      payload: envelope,
    });

    for (const listener of this.messageListeners) {
      listener(storedMsg);
    }

    return storedMsg;
  }

  /**
   * Sends an ephemeral typing indicator.
   */
  public sendTyping(to: string, isTyping: boolean): void {
    this.connection.send({
      t: "TYPING",
      to,
      from: this.clientId,
      is_typing: isTyping,
    });
  }

  /**
   * Sends a read receipt for a message.
   */
  public async markAsRead(mid: string, from: string): Promise<void> {
    await this.storage.updateMessageStatus(mid, "read");
    this.connection.send({
      t: "ACK",
      mid,
      to: from,
      from: this.clientId,
      status: "read",
    });
  }

  /**
   * Handles incoming ERWP frames.
   */
  private async handleIncomingPacket(packet: ErwpPacket): Promise<void> {
    switch (packet.t) {
      case "DELIVER":
        await this.handleDeliverPacket(packet);
        break;

      case "ACK":
        await this.handleAckPacket(packet);
        break;

      case "TYPING":
        for (const listener of this.typingListeners) {
          listener({ from: packet.from || "", isTyping: packet.is_typing });
        }
        break;

      case "PRESENCE":
        this.handlePresencePacket(packet);
        break;

      case "SIGNAL_RTC":
        for (const listener of this.signalRtcListeners) {
          listener({
            from: packet.from || "",
            to: packet.to,
            sid: packet.sid || "default",
            signalType: packet.signal_type,
            data: packet.data,
          });
        }
        break;

      case "GROUP_DELIVER":
        for (const listener of this.groupMessageListeners) {
          listener({
            mid: packet.mid,
            groupId: packet.group_id,
            from: packet.from,
            payload: packet.payload,
            timestamp: packet.created_at,
            offlineQueued: packet.offline_queued,
          });
        }
        break;

      case "GROUP_ACK":
        for (const listener of this.groupAckListeners) {
          listener({
            mid: packet.mid,
            groupId: packet.group_id,
            onlineCount: packet.online_count,
            offlineCount: packet.offline_count,
            timestamp: packet.timestamp,
          });
        }
        break;

      case "GROUP_EVENT":
        for (const listener of this.groupEventListeners) {
          listener({
            groupId: packet.group_id,
            event: packet.event,
            actorId: packet.actor_id,
            affectedIds: packet.affected_ids,
            timestamp: packet.timestamp,
            groupInfo: packet.group_info,
          });
        }
        break;

      case "SESSION_REVOKED":
        for (const listener of this.sessionRevokedListeners) {
          listener({
            deviceId: packet.device_id,
            reason: packet.reason,
            timestamp: packet.timestamp,
          });
        }
        break;

      case "DEVICE_REVOKED_NOTICE":
        for (const listener of this.deviceRevokedNoticeListeners) {
          listener({
            deviceId: packet.device_id,
            timestamp: packet.timestamp,
          });
        }
        break;

      case "DEVICE_SESSION_UPDATE":
        for (const listener of this.deviceSessionUpdateListeners) {
          listener({
            deviceId: packet.device_id,
            online: packet.online,
            timestamp: packet.timestamp,
          });
        }
        break;
    }
  }

  private handlePresencePacket(packet: PresencePacket): void {
    if (packet.user_id && packet.status) {
      this.peerOnlineMap.set(packet.user_id, packet.status === "online");
      for (const listener of this.presenceListeners) {
        listener({ userId: packet.user_id, status: packet.status });
      }
    }
    if (packet.online && typeof packet.online === "object") {
      for (const [uid, isOnline] of Object.entries(packet.online)) {
        this.peerOnlineMap.set(uid, Boolean(isOnline));
        for (const listener of this.presenceListeners) {
          listener({ userId: uid, status: isOnline ? "online" : "offline" });
        }
      }
    }
  }

  private async handleDeliverPacket(packet: DeliverPacket): Promise<void> {
    try {
      if (packet.payload?.id_pub && typeof packet.payload.id_pub === "string") {
        await this.setPeerIdentityKey(packet.from, packet.payload.id_pub);
      }
      const ratchet = await this.getOrCreateRatchet(packet.from);
      const decryptedText = await ratchet.decrypt(packet.payload);
      await this.saveRatchet(packet.from, ratchet);

      const storedMsg: StoredMessage = {
        id: packet.mid,
        conversationId: packet.from,
        text: decryptedText,
        isSelf: false,
        timestamp: packet.timestamp,
        status: "delivered", // Double tick
      };

      await this.storage.saveMessage(storedMsg);

      // Automatically send ACK back to edge and sender (Double Tick!)
      this.connection.send({
        t: "ACK",
        mid: packet.mid,
        to: packet.from,
        from: this.clientId,
        status: "delivered",
      });

      for (const listener of this.messageListeners) {
        listener(storedMsg);
      }
    } catch (err) {
      console.error("[EdgeRelay:Client] Decryption failed for incoming envelope:", err);
    }
  }

  private async handleAckPacket(packet: AckPacket): Promise<void> {
    await this.storage.updateMessageStatus(packet.mid, packet.status);

    for (const listener of this.ackListeners) {
      listener({ mid: packet.mid, status: packet.status });
    }
  }

  private async getOrCreateRatchet(peerId: string): Promise<DoubleRatchet> {
    if (this.ratchets.has(peerId)) {
      return this.ratchets.get(peerId)!;
    }

    // Try loading persisted ratchet state from local device storage
    const persisted = await this.storage.loadRatchetState(peerId);
    if (persisted) {
      const rehydrated = await DoubleRatchet.importState(persisted);
      this.ratchets.set(peerId, rehydrated);
      return rehydrated;
    }

    // Initialize deterministic pairwise Double Ratchet session
    const sharedSecret = await this.getSharedSecretFallback(peerId);
    const ratchet = await DoubleRatchet.initPairwise(sharedSecret, this.clientId, peerId);

    this.ratchets.set(peerId, ratchet);
    await this.saveRatchet(peerId, ratchet);
    return ratchet;
  }

  private async saveRatchet(peerId: string, ratchet: DoubleRatchet): Promise<void> {
    const state = await ratchet.exportState();
    await this.storage.saveRatchetState(peerId, state);
  }
}
