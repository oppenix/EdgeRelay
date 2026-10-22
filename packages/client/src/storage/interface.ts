import type { SerializedRatchetState } from "@edgerelay/core";

export type MessageStatus = "sending" | "stored" | "delivered" | "read";

export interface StoredMessage {
  id: string;
  conversationId: string; // Peer ID
  text: string;
  isSelf: boolean;
  timestamp: number;
  status: MessageStatus;
}

export interface StoredConversation {
  id: string; // Peer ID
  lastMessage?: string;
  lastMessageTimestamp?: number;
  unreadCount: number;
}

/**
 * StorageAdapter Contract
 * Allows EdgeRelay to persist message history and ratchet session states
 * locally on client devices (IndexedDB on Web, SQLite on Mobile, Memory for tests).
 */
export interface StorageAdapter {
  init(): Promise<void>;
  
  saveMessage(msg: StoredMessage): Promise<void>;
  getMessage(id: string): Promise<StoredMessage | null>;
  getMessages(conversationId: string, limit?: number, offset?: number): Promise<StoredMessage[]>;
  updateMessageStatus(id: string, status: MessageStatus): Promise<void>;
  
  saveRatchetState(peerId: string, state: SerializedRatchetState): Promise<void>;
  loadRatchetState(peerId: string): Promise<SerializedRatchetState | null>;

  saveConversation(conv: StoredConversation): Promise<void>;
  getConversations(): Promise<StoredConversation[]>;

  clear(): Promise<void>;
}
