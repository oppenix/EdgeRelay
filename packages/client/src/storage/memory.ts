import type { StorageAdapter, StoredMessage, StoredConversation, MessageStatus, StoredIdentityKey } from "./interface.ts";
import type { SerializedRatchetState } from "@edgerelay/core";

export class MemoryStorageAdapter implements StorageAdapter {
  private messages: Map<string, StoredMessage> = new Map();
  private conversations: Map<string, StoredConversation> = new Map();
  private ratchets: Map<string, SerializedRatchetState> = new Map();
  private identities: Map<string, StoredIdentityKey> = new Map();
  private peerIdentities: Map<string, string> = new Map();

  async init(): Promise<void> {
    // No-op for in-memory
  }

  async saveMessage(msg: StoredMessage): Promise<void> {
    this.messages.set(msg.id, { ...msg });
    
    // Update conversation summary
    const conv = this.conversations.get(msg.conversationId) || {
      id: msg.conversationId,
      unreadCount: 0,
    };
    conv.lastMessage = msg.text;
    conv.lastMessageTimestamp = msg.timestamp;
    if (!msg.isSelf && msg.status !== "read") {
      conv.unreadCount += 1;
    }
    this.conversations.set(msg.conversationId, conv);
  }

  async getMessage(id: string): Promise<StoredMessage | null> {
    const msg = this.messages.get(id);
    return msg ? { ...msg } : null;
  }

  async getMessages(conversationId: string, limit: number = 100, offset: number = 0): Promise<StoredMessage[]> {
    const list: StoredMessage[] = [];
    for (const msg of this.messages.values()) {
      if (msg.conversationId === conversationId) {
        list.push({ ...msg });
      }
    }
    list.sort((a, b) => a.timestamp - b.timestamp);
    return list.slice(offset, offset + limit);
  }

  async updateMessageStatus(id: string, status: MessageStatus): Promise<void> {
    const msg = this.messages.get(id);
    if (msg) {
      msg.status = status;
      this.messages.set(id, msg);
    }
  }

  async saveRatchetState(peerId: string, state: SerializedRatchetState): Promise<void> {
    this.ratchets.set(peerId, JSON.parse(JSON.stringify(state)));
  }

  async loadRatchetState(peerId: string): Promise<SerializedRatchetState | null> {
    const state = this.ratchets.get(peerId);
    return state ? JSON.parse(JSON.stringify(state)) : null;
  }

  async saveConversation(conv: StoredConversation): Promise<void> {
    this.conversations.set(conv.id, { ...conv });
  }

  async getConversations(): Promise<StoredConversation[]> {
    return Array.from(this.conversations.values()).sort(
      (a, b) => (b.lastMessageTimestamp || 0) - (a.lastMessageTimestamp || 0)
    );
  }

  async saveIdentityKey(identity: StoredIdentityKey): Promise<void> {
    this.identities.set(identity.userId, identity);
  }

  async loadIdentityKey(userId: string): Promise<StoredIdentityKey | null> {
    return this.identities.get(userId) || null;
  }

  async savePeerIdentityKey(peerId: string, publicKeyBase64: string): Promise<void> {
    this.peerIdentities.set(peerId, publicKeyBase64);
  }

  async loadPeerIdentityKey(peerId: string): Promise<string | null> {
    return this.peerIdentities.get(peerId) || null;
  }

  async clear(): Promise<void> {
    this.messages.clear();
    this.conversations.clear();
    this.ratchets.clear();
    this.identities.clear();
    this.peerIdentities.clear();
  }
}
