import { useState, useEffect, useCallback, useRef } from "react";
import { useEdgeRelay } from "./EdgeRelayContext.tsx";
import type { StoredMessage } from "@edgerelay/client";

export interface UseChatOptions {
  withUserId: string;
}

export interface UseChatReturn {
  messages: StoredMessage[];
  sendMessage: (text: string) => Promise<StoredMessage>;
  isTyping: boolean;
  sendTyping: (isTyping: boolean) => void;
  markAsRead: (messageId: string) => Promise<void>;
  loading: boolean;
}

/**
 * High-Level Conversational Hook for 1:1 E2EE Chat
 * Features: Local-first IndexedDB loading, live encrypted message streaming,
 * typing indicators, and delivery ticks (✓, ✓✓, ✓✓ Read).
 */
export function useChat({ withUserId }: UseChatOptions): UseChatReturn {
  const { client } = useEdgeRelay();
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [isTyping, setIsTyping] = useState(false);
  const [loading, setLoading] = useState(true);
  const typingTimeoutRef = useRef<any>(null);

  // 1. Load initial history from local device storage
  useEffect(() => {
    let isMounted = true;
    setLoading(true);

    client.storage
      .getMessages(withUserId)
      .then((history: StoredMessage[]) => {
        if (isMounted) {
          setMessages(history);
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
    // Listen for incoming or outbound messages
    const unsubMsg = client.onMessage((newMsg: StoredMessage) => {
      if (newMsg.conversationId === withUserId) {
        setMessages((prev: StoredMessage[]) => {
          // Prevent duplicates
          if (prev.some((m) => m.id === newMsg.id)) {
            return prev.map((m) => (m.id === newMsg.id ? newMsg : m));
          }
          return [...prev, newMsg];
        });
      }
    });

    // Listen for ACK receipt updates (single tick -> double tick -> blue tick)
    const unsubAck = client.onAck((ack) => {
      setMessages((prev: StoredMessage[]) =>
        prev.map((m) => (m.id === ack.mid ? { ...m, status: ack.status } : m))
      );
    });

    // Listen for typing events from peer
    const unsubTyping = client.onTyping((event) => {
      if (event.from === withUserId) {
        setIsTyping(event.isTyping);

        // Auto-clear typing after 3 seconds of silence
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

  // 3. Send message helper
  const sendMessage = useCallback(
    async (text: string): Promise<StoredMessage> => {
      if (!text.trim()) {
        throw new Error("Message text cannot be empty.");
      }
      return await client.sendMessage(withUserId, text.trim());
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
    isTyping,
    sendTyping,
    markAsRead,
    loading,
  };
}
