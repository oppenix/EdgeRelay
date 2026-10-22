import {
  DoubleRatchet,
  generateKeyPair,
  exportPublicKey,
  importPublicKey,
  type EncryptedEnvelope,
  type ErwpPacket,
  type DeliverPacket,
  type AckPacket,
  type TypingPacket,
  type PresencePacket,
} from "@edgerelay/core";
import { ConnectionManager, type ConnectionState, type ConnectionOptions } from "./connection.ts";
import { type StorageAdapter, type StoredMessage } from "./storage/interface.ts";
import { IndexedDbStorageAdapter } from "./storage/indexeddb.ts";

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

/**
 * Primary EdgeRelay Client
 * Combines Resilient WebSockets, Signal Double Ratchet, and Local-First Storage.
 */
export class EdgeRelayClient {
  public readonly clientId: string;
  public readonly deviceId: string;
  public readonly storage: StorageAdapter;
  private connection: ConnectionManager;

  private ratchets: Map<string, DoubleRatchet> = new Map();
  private messageListeners: Set<MessageListener> = new Set();
  private ackListeners: Set<AckListener> = new Set();
  private typingListeners: Set<TypingListener> = new Set();
  private presenceListeners: Set<PresenceListener> = new Set();

  private getSharedSecretFallback: (peerId: string) => Promise<Uint8Array>;

  constructor(config: ClientConfig) {
    this.clientId = config.clientId;
    this.deviceId = config.deviceId || `dev_${Math.random().toString(36).substring(2, 9)}`;
    this.storage = config.storage || new IndexedDbStorageAdapter();

    this.getSharedSecretFallback = config.getSharedSecret || (async (peerId: string) => {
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

  /**
   * Sends an end-to-end encrypted message to a peer.
   */
  public async sendMessage(to: string, text: string): Promise<StoredMessage> {
    const mid = `msg_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const ratchet = await this.getOrCreateRatchet(to, true);

    // Encrypt locally on device (Double Ratchet)
    const envelope = await ratchet.encrypt(text);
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
        for (const listener of this.presenceListeners) {
          listener({ userId: packet.user_id, status: packet.status });
        }
        break;
    }
  }

  private async handleDeliverPacket(packet: DeliverPacket): Promise<void> {
    try {
      const ratchet = await this.getOrCreateRatchet(packet.from, false);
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

  private async getOrCreateRatchet(peerId: string, isSender: boolean): Promise<DoubleRatchet> {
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

    // Initialize fresh session with pre-shared key
    const sharedSecret = await this.getSharedSecretFallback(peerId);
    const peerKeyPair = await generateKeyPair();

    let ratchet: DoubleRatchet;
    if (isSender) {
      ratchet = await DoubleRatchet.initAlice(sharedSecret, peerKeyPair.publicKey);
    } else {
      ratchet = await DoubleRatchet.initBob(sharedSecret, peerKeyPair);
    }

    this.ratchets.set(peerId, ratchet);
    await this.saveRatchet(peerId, ratchet);
    return ratchet;
  }

  private async saveRatchet(peerId: string, ratchet: DoubleRatchet): Promise<void> {
    const state = await ratchet.exportState();
    await this.storage.saveRatchetState(peerId, state);
  }
}
