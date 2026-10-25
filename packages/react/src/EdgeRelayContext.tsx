import React, { createContext, useContext, useEffect, useState, useMemo } from "react";
import { EdgeRelayClient, type ConnectionState, type StorageAdapter } from "../../client/src/index.ts";

export interface EdgeRelayContextValue {
  client: EdgeRelayClient;
  connectionState: ConnectionState;
  clientId: string;
}

export const EdgeRelayContext = createContext<EdgeRelayContextValue | null>(null);

export interface EdgeRelayProviderProps {
  endpoint: string;
  clientId?: string;
  deviceId?: string;
  token?: string;
  storage?: StorageAdapter;
  children: React.ReactNode;
}

/**
 * Root React Provider managing EdgeRelay connection lifecycle.
 */
export function EdgeRelayProvider({
  endpoint,
  clientId = "user_" + Math.random().toString(36).substring(2, 7),
  deviceId,
  token,
  storage,
  children,
}: EdgeRelayProviderProps) {
  const [connectionState, setConnectionState] = useState<ConnectionState>("disconnected");

  const client = useMemo(() => {
    return new EdgeRelayClient({
      endpoint,
      clientId,
      deviceId,
      token,
      storage,
    });
  }, [endpoint, clientId, deviceId, token, storage]);

  useEffect(() => {
    const unsub = client.onConnectionStateChange((state: ConnectionState) => {
      setConnectionState(state);
    });

    client.connect().catch((err: unknown) => {
      console.warn("[EdgeRelay:React] Connection failed on mount:", err);
    });

    return () => {
      unsub();
      client.disconnect();
    };
  }, [client]);

  return (
    <EdgeRelayContext.Provider value={{ client, connectionState, clientId }}>
      {children}
    </EdgeRelayContext.Provider>
  );
}

/**
 * Hook to access the raw EdgeRelayClient instance.
 */
export function useEdgeRelay(): EdgeRelayContextValue {
  const ctx = useContext(EdgeRelayContext);
  if (!ctx) {
    throw new Error("useEdgeRelay must be used within an <EdgeRelayProvider />");
  }
  return ctx;
}
