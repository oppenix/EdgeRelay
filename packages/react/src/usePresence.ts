import { useState, useEffect } from "react";
import { useEdgeRelay } from "./EdgeRelayContext.tsx";

/**
 * Hook to track a peer's real-time online/offline presence status.
 */
export function usePresence(userId: string): "online" | "offline" | "unknown" {
  const { client } = useEdgeRelay();
  const [status, setStatus] = useState<"online" | "offline" | "unknown">("unknown");

  useEffect(() => {
    const unsub = client.onPresence((event) => {
      if (event.userId === userId) {
        setStatus(event.status);
      }
    });

    return () => {
      unsub();
    };
  }, [client, userId]);

  return status;
}
