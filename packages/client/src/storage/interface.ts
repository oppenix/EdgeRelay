import type { SerializedRatchetState } from "@edgerelay/core";

export type MessageStatus = "sending" | "stored" | "delivered" | "read";

export interface StoredMessage {
  id: string;
  conversationId: string; // Peer ID
  text: string;
  isSelf: boolean;
  timestamp: number;
  status: MessageStatus;
  metadata?: Record<string, unknown>;
}

export interface StoredConversation {
  id: string; // Peer ID
  lastMessage?: string;
  lastMessageTimestamp?: number;
  unreadCount: number;
  metadata?: Record<string, unknown>;
}

export interface StoredIdentityKey {
  userId: string;
  keyPair: CryptoKeyPair;
  publicKeyBase64: string;
  createdAt: number;
}

/**
 * StorageAdapter Contract
 * Allows EdgeRelay to persist message history, ratchet session states,
 * and long-term identity keys locally on client devices.
 */
export interface StorageAdapter {
  init(): Promise<void>;
  
  saveMessage(msg: StoredMessage): Promise<void>;
  getMessage(id: string): Promise<StoredMessage | null>;
  getMessages(conversationId: string, limit?: number, offset?: number): Promise<StoredMessage[]>;
  updateMessageStatus(id: string, status: MessageStatus): Promise<void>;
  
  saveRatchetState(peerId: string, state: SerializedRatchetState): Promise<void>;
  loadRatchetState(peerId: string): Promise<SerializedRatchetState | null>;

  saveIdentityKey?(identity: StoredIdentityKey): Promise<void>;
  loadIdentityKey?(userId: string): Promise<StoredIdentityKey | null>;

  savePeerIdentityKey?(peerId: string, publicKeyBase64: string): Promise<void>;
  loadPeerIdentityKey?(peerId: string): Promise<string | null>;

  saveConversation(conv: StoredConversation): Promise<void>;
  getConversations(): Promise<StoredConversation[]>;

  clear(): Promise<void>;
}
