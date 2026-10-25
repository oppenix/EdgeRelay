import { useState, useEffect, useCallback, useMemo } from "react";
import { useEdgeRelay } from "./EdgeRelayContext.tsx";
import type {
  P2PConnectionState,
  P2PTransferProgress,
  P2PCompletedFile,
} from "../../client/src/index.ts";

export interface UseP2PChannelOptions {
  peerId: string;
  autoConnect?: boolean;
}

export interface UseP2PChannelReturn {
  p2pState: P2PConnectionState;
  connectP2P: () => Promise<void>;
  closeP2P: () => void;
  sendData: (payload: string | Uint8Array | ArrayBuffer) => void;
  sendFile: (file: {
    name: string;
    mimeType?: string;
    data: Uint8Array | ArrayBuffer;
  }) => Promise<string>;
  transferProgress: P2PTransferProgress | null;
  receivedFiles: P2PCompletedFile[];
  receivedData: Array<string | Uint8Array>;
}

/**
 * Declarative React Hook for Opportunistic WebRTC P2P Escalation (Breakthrough #4).
 * Negotiates direct peer-to-peer WebRTC DataChannels for zero-server-egress file & media transfer.
 */
export function useP2PChannel({
  peerId,
  autoConnect = false,
}: UseP2PChannelOptions): UseP2PChannelReturn {
  const { client } = useEdgeRelay();
  const [p2pState, setP2PState] = useState<P2PConnectionState>("idle");
  const [transferProgress, setTransferProgress] = useState<P2PTransferProgress | null>(null);
  const [receivedFiles, setReceivedFiles] = useState<P2PCompletedFile[]>([]);
  const [receivedData, setReceivedData] = useState<Array<string | Uint8Array>>([]);

  const channel = useMemo(() => {
    return client.getOrCreateP2PChannel(peerId);
  }, [client, peerId]);

  useEffect(() => {
    const unsubState = channel.onStateChange((state) => {
      setP2PState(state);
    });

    const unsubData = channel.onData((payload) => {
      setReceivedData((prev) => [...prev, payload]);
    });

    const unsubProgress = channel.onProgress((progress) => {
      setTransferProgress(progress);
    });

    const unsubFile = channel.onFileReceived((file) => {
      setReceivedFiles((prev) => [...prev, file]);
    });

    if (autoConnect) {
      channel.connect().catch((err) => {
        console.warn("[EdgeRelay:useP2PChannel] Auto-connect failed:", err);
      });
    }

    return () => {
      unsubState();
      unsubData();
      unsubProgress();
      unsubFile();
    };
  }, [channel, autoConnect]);

  const connectP2P = useCallback(async () => {
    await channel.connect();
  }, [channel]);

  const closeP2P = useCallback(() => {
    channel.close();
  }, [channel]);

  const sendData = useCallback(
    (payload: string | Uint8Array | ArrayBuffer) => {
      channel.sendData(payload);
    },
    [channel]
  );

  const sendFile = useCallback(
    async (file: { name: string; mimeType?: string; data: Uint8Array | ArrayBuffer }) => {
      return await channel.sendFile(file);
    },
    [channel]
  );

  return {
    p2pState,
    connectP2P,
    closeP2P,
    sendData,
    sendFile,
    transferProgress,
    receivedFiles,
    receivedData,
  };
}
