import { useState, useEffect, useCallback, useRef } from "react";
import { useEdgeRelay } from "./EdgeRelayContext.tsx";
import type { StoredMessage, ConnectionState } from "../../client/src/index.ts";
import type { SafetyFingerprint } from "../../core/src/index.ts";

export interface UseChatOptions {
  withUserId: string;
}

export type SendMessageInput = string | { text: string };

export interface UseChatReturn {
  messages: StoredMessage[];
  sendMessage: (input: SendMessageInput) => Promise<StoredMessage>;
  status: ConnectionState;
  isTyping: boolean;
  sendTyping: (isTyping: boolean) => void;
  markAsRead: (messageId: string) => Promise<void>;
  safetyFingerprint: SafetyFingerprint | null;
  loading: boolean;
}

/**
 * High-Level Conversational Hook for 1:1 E2EE Chat
 * Features: Local-first IndexedDB loading, live encrypted message streaming,
 * typing indicators, delivery ticks (✓, ✓✓, ✓✓ Read), and safety fingerprints.
 */
export function useChat({ withUserId }: UseChatOptions): UseChatReturn {
  const { client, connectionState } = useEdgeRelay();
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [isTyping, setIsTyping] = useState(false);
  const [safetyFingerprint, setSafetyFingerprint] = useState<SafetyFingerprint | null>(null);
  const [loading, setLoading] = useState(true);
  const typingTimeoutRef = useRef<any>(null);

  // 1. Load initial history & safety fingerprint from local device storage
  useEffect(() => {
    let isMounted = true;
    setLoading(true);

    Promise.all([
      client.storage.getMessages(withUserId),
      client.getSafetyFingerprint(withUserId).catch(() => null),
    ])
      .then(([history, fp]) => {
        if (isMounted) {
          setMessages(history);
          setSafetyFingerprint(fp);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        console.error("[EdgeRelay:useChat] Failed to load local message history:", err);
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [client, withUserId]);

  // 2. Subscribe to incoming messages and receipts
  useEffect(() => {
    const unsubMsg = client.onMessage((newMsg: StoredMessage) => {
      if (newMsg.conversationId === withUserId) {
        setMessages((prev: StoredMessage[]) => {
          if (prev.some((m) => m.id === newMsg.id)) {
            return prev.map((m) => (m.id === newMsg.id ? newMsg : m));
          }
          return [...prev, newMsg];
        });
      }
    });

    const unsubAck = client.onAck((ack) => {
      setMessages((prev: StoredMessage[]) =>
        prev.map((m) => (m.id === ack.mid ? { ...m, status: ack.status } : m))
      );
    });

    const unsubTyping = client.onTyping((event) => {
      if (event.from === withUserId) {
        setIsTyping(event.isTyping);

        if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
        if (event.isTyping) {
          typingTimeoutRef.current = setTimeout(() => {
            setIsTyping(false);
          }, 3000);
        }
      }
    });

    return () => {
      unsubMsg();
      unsubAck();
      unsubTyping();
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    };
  }, [client, withUserId]);

  // 3. Send message helper (supports string or { text: string })
  const sendMessage = useCallback(
    async (input: SendMessageInput): Promise<StoredMessage> => {
      const rawText = typeof input === "string" ? input : input?.text || "";
      if (!rawText.trim()) {
        throw new Error("Message text cannot be empty.");
      }
      return await client.sendMessage(withUserId, rawText.trim());
    },
    [client, withUserId]
  );

  // 4. Send typing indicator helper
  const sendTyping = useCallback(
    (typing: boolean) => {
      client.sendTyping(withUserId, typing);
    },
    [client, withUserId]
  );

  // 5. Mark as read helper
  const markAsRead = useCallback(
    async (messageId: string) => {
      await client.markAsRead(messageId, withUserId);
      setMessages((prev: StoredMessage[]) =>
        prev.map((m) => (m.id === messageId ? { ...m, status: "read" } : m))
      );
    },
    [client, withUserId]
  );

  return {
    messages,
    sendMessage,
    status: connectionState,
    isTyping,
    sendTyping,
    markAsRead,
    safetyFingerprint,
    loading,
  };
}
