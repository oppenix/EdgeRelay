import {
  DoubleRatchet,
  generateSafetyFingerprint,
  type SafetyFingerprint,
  type EncryptedEnvelope,
  type ErwpPacket,
  type DeliverPacket,
  type AckPacket,
  type TypingPacket,
  type PresencePacket,
  type SignalRtcPacket,
} from "../../core/src/index.ts";
import { ConnectionManager, type ConnectionState } from "./connection.ts";
import { type StorageAdapter, type StoredMessage } from "./storage/interface.ts";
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

  private getSharedSecretFallback: (peerId: string) => Promise<Uint8Array>;

  constructor(config: ClientConfig) {
    this.clientId = config.clientId;
    this.deviceId = config.deviceId || `dev_${Math.random().toString(36).substring(2, 9)}`;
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
   * Generates a Signal-style 60-digit cryptographic safety fingerprint for a peer session.
   */
  public async getSafetyFingerprint(peerId: string): Promise<SafetyFingerprint> {
    const ratchet = await this.getOrCreateRatchet(peerId);
    const state = await ratchet.exportState();
    const remoteKey = state.dhrPublic || state.rk;
    return await generateSafetyFingerprint(
      this.clientId,
      state.dhsPublic,
      peerId,
      remoteKey
    );
  }

  /**
   * Sends an end-to-end encrypted message to a peer.
   */
  public async sendMessage(to: string, text: string): Promise<StoredMessage> {
    const mid = `msg_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const ratchet = await this.getOrCreateRatchet(to);

    // Encrypt locally on device (Double Ratchet)
    const envelope: EncryptedEnvelope = await ratchet.encrypt(text);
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
    }
  }

  private handlePresencePacket(packet: PresencePacket): void {
    if (packet.user_id && packet.status) {
      for (const listener of this.presenceListeners) {
        listener({ userId: packet.user_id, status: packet.status });
      }
    }
    if (packet.online && typeof packet.online === "object") {
      for (const [uid, isOnline] of Object.entries(packet.online)) {
        for (const listener of this.presenceListeners) {
          listener({ userId: uid, status: isOnline ? "online" : "offline" });
        }
      }
    }
  }

  private async handleDeliverPacket(packet: DeliverPacket): Promise<void> {
    try {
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
