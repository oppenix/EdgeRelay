import { useState, useEffect, useCallback } from "react";
import { useEdgeRelay } from "./EdgeRelayContext.tsx";
import type { ConnectionState } from "../../client/src/index.ts";

export interface GroupMessage {
  mid: string;
  groupId: string;
  from: string;
  payload: any;
  timestamp: number;
  offlineQueued: boolean;
  isSelf?: boolean;
}

export interface GroupAckStats {
  mid: string;
  groupId: string;
  onlineCount: number;
  offlineCount: number;
  timestamp: number;
}

export interface GroupMembershipEvent {
  groupId: string;
  event: "created" | "joined" | "left" | "dissolved";
  actorId: string;
  affectedIds: string[];
  timestamp: number;
  groupInfo?: any;
}

export interface UseGroupChatOptions {
  groupId: string;
}

export interface UseGroupChatReturn {
  messages: GroupMessage[];
  events: GroupMembershipEvent[];
  lastAck: GroupAckStats | null;
  status: ConnectionState;
  sendGroupMessage: (payload: any, options?: { ephemeral?: boolean; mid?: string }) => Promise<string>;
  createGroup: (name: string, members?: string[], metadata?: Record<string, unknown>) => void;
  joinGroup: (memberIds: string[]) => void;
  leaveGroup: (memberIds?: string[]) => void;
  queryGroup: () => void;
}

/**
 * React Hook for Server-Side Group Broadcast (`ERWP-GROUP/0.1`).
 * Send a single O(1) packet to reach 1,000+ online and offline group members.
 */
export function useGroupChat({ groupId }: UseGroupChatOptions): UseGroupChatReturn {
  const { client, connectionState, clientId } = useEdgeRelay();
  const [messages, setMessages] = useState<GroupMessage[]>([]);
  const [events, setEvents] = useState<GroupMembershipEvent[]>([]);
  const [lastAck, setLastAck] = useState<GroupAckStats | null>(null);

  useEffect(() => {
    const unsubMsg = client.onGroupMessage((msg) => {
      if (msg.groupId === groupId) {
        setMessages((prev) => {
          if (prev.some((m) => m.mid === msg.mid)) return prev;
          return [...prev, { ...msg, isSelf: msg.from === clientId }];
        });
      }
    });

    const unsubAck = client.onGroupAck((ack) => {
      if (ack.groupId === groupId) {
        setLastAck(ack);
      }
    });

    const unsubEvent = client.onGroupEvent((ev) => {
      if (ev.groupId === groupId) {
        setEvents((prev) => [...prev, ev]);
      }
    });

    return () => {
      unsubMsg();
      unsubAck();
      unsubEvent();
    };
  }, [client, groupId, clientId]);

  const sendGroupMessage = useCallback(
    async (payload: any, options?: { ephemeral?: boolean; mid?: string }): Promise<string> => {
      const mid = await client.sendGroupMessage(groupId, payload, options);
      setMessages((prev) => [
        ...prev,
        {
          mid,
          groupId,
          from: clientId,
          payload,
          timestamp: Date.now(),
          offlineQueued: false,
          isSelf: true,
        },
      ]);
      return mid;
    },
    [client, groupId, clientId]
  );

  const createGroup = useCallback(
    (name: string, members: string[] = [], metadata?: Record<string, unknown>) => {
      client.createGroup(groupId, name, members, metadata);
    },
    [client, groupId]
  );

  const joinGroup = useCallback(
    (memberIds: string[]) => {
      client.joinGroup(groupId, memberIds);
    },
    [client, groupId]
  );

  const leaveGroup = useCallback(
    (memberIds?: string[]) => {
      client.leaveGroup(groupId, memberIds);
    },
    [client, groupId]
  );

  const queryGroup = useCallback(() => {
    client.queryGroup(groupId);
  }, [client, groupId]);

  return {
    messages,
    events,
    lastAck,
    status: connectionState,
    sendGroupMessage,
    createGroup,
    joinGroup,
    leaveGroup,
    queryGroup,
  };
}
