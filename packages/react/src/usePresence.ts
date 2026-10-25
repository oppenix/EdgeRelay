import { useState, useEffect } from "react";
import { useEdgeRelay } from "./EdgeRelayContext.tsx";

/**
 * Hook to track a peer's real-time online/offline presence status.
 */
export function usePresence(userId: string): "online" | "offline" | "unknown" {
  const { client, connectionState } = useEdgeRelay();
  const [status, setStatus] = useState<"online" | "offline" | "unknown">("unknown");

  useEffect(() => {
    const unsub = client.onPresence((event) => {
      if (event.userId === userId) {
        setStatus(event.status);
      }
    });

    if (connectionState === "connected" && userId) {
      client.queryPresence([userId]);
    }

    return () => {
      unsub();
    };
  }, [client, connectionState, userId]);

  return status;
}
