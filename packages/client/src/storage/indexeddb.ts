import type { StorageAdapter, StoredMessage, StoredConversation, MessageStatus, StoredIdentityKey } from "./interface.ts";
import type { SerializedRatchetState } from "@edgerelay/core";
import { MemoryStorageAdapter } from "./memory.ts";

const DB_NAME = "edgerelay_local_store";
const DB_VERSION = 2;

/**
 * Universal Browser IndexedDB Local Storage Driver
 * Preserves 100% of user history and cryptographic ratchet state on device.
 * Zero database costs in the cloud.
 */
export class IndexedDbStorageAdapter implements StorageAdapter {
  private db: IDBDatabase | null = null;
  private fallback: MemoryStorageAdapter | null = null;

  async init(): Promise<void> {
    const idb = typeof globalThis !== "undefined" ? globalThis.indexedDB : null;
    if (!idb) {
      console.warn("[EdgeRelay:Storage] IndexedDB not available in this environment. Falling back to in-memory.");
      this.fallback = new MemoryStorageAdapter();
      return this.fallback.init();
    }

    return new Promise((resolve, reject) => {
      const request = idb.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;
        
        // 1. Messages store
        if (!db.objectStoreNames.contains("messages")) {
          const msgStore = db.createObjectStore("messages", { keyPath: "id" });
          msgStore.createIndex("by_conversation", "conversationId", { unique: false });
          msgStore.createIndex("by_timestamp", "timestamp", { unique: false });
        }

        // 2. Conversations store
        if (!db.objectStoreNames.contains("conversations")) {
          db.createObjectStore("conversations", { keyPath: "id" });
        }

        // 3. Ratchet state store
        if (!db.objectStoreNames.contains("ratchets")) {
          db.createObjectStore("ratchets", { keyPath: "peerId" });
        }

        // 4. Long-term identity key store (v2 migration — preserves existing v1 data)
        if (!db.objectStoreNames.contains("identities")) {
          db.createObjectStore("identities", { keyPath: "userId" });
        }

        // 5. Trusted peer identity public keys (TOFU)
        if (!db.objectStoreNames.contains("peer_identities")) {
          db.createObjectStore("peer_identities", { keyPath: "peerId" });
        }
      };

      request.onsuccess = () => {
        this.db = request.result;
        resolve();
      };

      request.onerror = () => {
        reject(new Error(`Failed to open IndexedDB: ${request.error?.message}`));
      };
    });
  }

  async saveMessage(msg: StoredMessage): Promise<void> {
    if (this.fallback) return this.fallback.saveMessage(msg);
    if (!this.db) await this.init();

    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction(["messages", "conversations"], "readwrite");
      const msgStore = tx.objectStore("messages");
      const convStore = tx.objectStore("conversations");

      msgStore.put(msg);

      // Fetch or update conversation
      const getConvReq = convStore.get(msg.conversationId);
      getConvReq.onsuccess = () => {
        const conv: StoredConversation = getConvReq.result || {
          id: msg.conversationId,
          unreadCount: 0,
        };
        conv.lastMessage = msg.text;
        conv.lastMessageTimestamp = msg.timestamp;
        if (!msg.isSelf && msg.status !== "read") {
          conv.unreadCount += 1;
        }
        convStore.put(conv);
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async getMessage(id: string): Promise<StoredMessage | null> {
    if (this.fallback) return this.fallback.getMessage(id);
    if (!this.db) await this.init();

    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction("messages", "readonly");
      const store = tx.objectStore("messages");
      const req = store.get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async getMessages(conversationId: string, limit: number = 100, offset: number = 0): Promise<StoredMessage[]> {
    if (this.fallback) return this.fallback.getMessages(conversationId, limit, offset);
    if (!this.db) await this.init();

    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction("messages", "readonly");
      const store = tx.objectStore("messages");
      const index = store.index("by_conversation");
      const req = index.getAll(IDBKeyRange.only(conversationId));

      req.onsuccess = () => {
        const results: StoredMessage[] = req.result || [];
        results.sort((a, b) => a.timestamp - b.timestamp);
        resolve(results.slice(offset, offset + limit));
      };
      req.onerror = () => reject(req.error);
    });
  }

  async updateMessageStatus(id: string, status: MessageStatus): Promise<void> {
    if (this.fallback) return this.fallback.updateMessageStatus(id, status);
    if (!this.db) await this.init();

    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction("messages", "readwrite");
      const store = tx.objectStore("messages");
      const req = store.get(id);

      req.onsuccess = () => {
        const msg = req.result as StoredMessage | undefined;
        if (msg) {
          msg.status = status;
          store.put(msg);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async saveRatchetState(peerId: string, state: SerializedRatchetState): Promise<void> {
    if (this.fallback) return this.fallback.saveRatchetState(peerId, state);
    if (!this.db) await this.init();

    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction("ratchets", "readwrite");
      const store = tx.objectStore("ratchets");
      store.put({ peerId, state });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async loadRatchetState(peerId: string): Promise<SerializedRatchetState | null> {
    if (this.fallback) return this.fallback.loadRatchetState(peerId);
    if (!this.db) await this.init();

    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction("ratchets", "readonly");
      const store = tx.objectStore("ratchets");
      const req = store.get(peerId);
      req.onsuccess = () => resolve(req.result ? req.result.state : null);
      req.onerror = () => reject(req.error);
    });
  }

  async saveConversation(conv: StoredConversation): Promise<void> {
    if (this.fallback) return this.fallback.saveConversation(conv);
    if (!this.db) await this.init();

    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction("conversations", "readwrite");
      const store = tx.objectStore("conversations");
      store.put(conv);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async getConversations(): Promise<StoredConversation[]> {
    if (this.fallback) return this.fallback.getConversations();
    if (!this.db) await this.init();

    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction("conversations", "readonly");
      const store = tx.objectStore("conversations");
      const req = store.getAll();
      req.onsuccess = () => {
        const list: StoredConversation[] = req.result || [];
        list.sort((a, b) => (b.lastMessageTimestamp || 0) - (a.lastMessageTimestamp || 0));
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async saveIdentityKey(identity: StoredIdentityKey): Promise<void> {
    if (this.fallback) return this.fallback.saveIdentityKey(identity);
    if (!this.db) await this.init();

    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction("identities", "readwrite");
      tx.objectStore("identities").put(identity);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async loadIdentityKey(userId: string): Promise<StoredIdentityKey | null> {
    if (this.fallback) return this.fallback.loadIdentityKey(userId);
    if (!this.db) await this.init();

    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction("identities", "readonly");
      const req = tx.objectStore("identities").get(userId);
      req.onsuccess = () => resolve((req.result as StoredIdentityKey) || null);
      req.onerror = () => reject(req.error);
    });
  }

  async savePeerIdentityKey(peerId: string, publicKeyBase64: string): Promise<void> {
    if (this.fallback) return this.fallback.savePeerIdentityKey(peerId, publicKeyBase64);
    if (!this.db) await this.init();

    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction("peer_identities", "readwrite");
      tx.objectStore("peer_identities").put({ peerId, publicKeyBase64, updatedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async loadPeerIdentityKey(peerId: string): Promise<string | null> {
    if (this.fallback) return this.fallback.loadPeerIdentityKey(peerId);
    if (!this.db) await this.init();

    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction("peer_identities", "readonly");
      const req = tx.objectStore("peer_identities").get(peerId);
      req.onsuccess = () => resolve(req.result ? req.result.publicKeyBase64 : null);
      req.onerror = () => reject(req.error);
    });
  }

  async clear(): Promise<void> {
    if (this.fallback) return this.fallback.clear();
    if (!this.db) return;

    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction(
        ["messages", "conversations", "ratchets", "identities", "peer_identities"],
        "readwrite"
      );
      tx.objectStore("messages").clear();
      tx.objectStore("conversations").clear();
      tx.objectStore("ratchets").clear();
      tx.objectStore("identities").clear();
      tx.objectStore("peer_identities").clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}
