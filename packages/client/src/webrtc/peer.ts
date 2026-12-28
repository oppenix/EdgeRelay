/**
 * Opportunistic P2P Escalation Engine (Breakthrough #4)
 * Negotiates direct peer-to-peer WebRTC DataChannels over ERWP/1.0 SIGNAL_RTC frames,
 * enabling zero-server-egress transfer for heavy media (>10MB), files, and binary streams.
 */

import { RtcSignalingBridge, type RtcSignalEvent, type SignalingTransport } from "./signaling.ts";
import { bufferToBase64, base64ToBuffer } from "../../../core/src/index.ts";

export type P2PConnectionState = "idle" | "connecting" | "connected" | "closed" | "error";

export interface P2PFileMetadata {
  transferId: string;
  name: string;
  mimeType: string;
  totalBytes: number;
  totalChunks: number;
}

export interface P2PTransferProgress {
  transferId: string;
  name: string;
  transferredBytes: number;
  totalBytes: number;
  percentage: number;
  direction: "upload" | "download";
}

export interface P2PCompletedFile {
  transferId: string;
  from: string;
  name: string;
  mimeType: string;
  data: Uint8Array;
  timestamp: number;
}

export interface P2PChannelOptions {
  peerId: string;
  transport: SignalingTransport;
  sid?: string;
  iceServers?: Array<{ urls: string | string[]; username?: string; credential?: string }>;
  chunkSizeBytes?: number;
}

const DEFAULT_ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

const DEFAULT_CHUNK_SIZE = 16384; // 16 KB safe WebRTC DataChannel chunk size

interface InFlightDownload {
  meta: P2PFileMetadata;
  chunks: Uint8Array[];
  receivedBytes: number;
}

/**
 * Manages a direct P2P WebRTC connection and DataChannel with a remote peer.
 * Automatically falls back to framed signaling transport when running in headless/Node test environments
 * without native `RTCPeerConnection`.
 */
export class P2PChannelManager {
  public readonly peerId: string;
  public readonly sid: string;
  private readonly signaling: RtcSignalingBridge;
  private readonly iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }>;
  private readonly chunkSize: number;

  private pc: any = null;
  private dc: any = null;
  private state: P2PConnectionState = "idle";
  private usingSimulatedDirectChannel = false;

  private stateListeners: Set<(state: P2PConnectionState) => void> = new Set();
  private dataListeners: Set<(payload: string | Uint8Array) => void> = new Set();
  private progressListeners: Set<(progress: P2PTransferProgress) => void> = new Set();
  private fileListeners: Set<(file: P2PCompletedFile) => void> = new Set();

  private activeDownloads: Map<string, InFlightDownload> = new Map();
  private unsubPeerSignal: (() => void) | null = null;

  constructor(options: P2PChannelOptions) {
    this.peerId = options.peerId;
    this.sid = options.sid || `p2p_${[options.transport.clientId, options.peerId].sort().join("_")}`;
    this.signaling = new RtcSignalingBridge(options.transport);
    this.iceServers = options.iceServers || DEFAULT_ICE_SERVERS;
    this.chunkSize = options.chunkSizeBytes || DEFAULT_CHUNK_SIZE;

    this.unsubPeerSignal = this.signaling.onPeerSignal(this.peerId, (event) => {
      this.handleSignalEvent(event).catch((err) => {
        console.error("[EdgeRelay:P2P] Signaling error:", err);
        this.setState("error");
      });
    });
  }

  public getState(): P2PConnectionState {
    return this.state;
  }

  public onStateChange(listener: (state: P2PConnectionState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.state);
    return () => this.stateListeners.delete(listener);
  }

  public onData(listener: (payload: string | Uint8Array) => void): () => void {
    this.dataListeners.add(listener);
    return () => this.dataListeners.delete(listener);
  }

  public onProgress(listener: (progress: P2PTransferProgress) => void): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  public onFileReceived(listener: (file: P2PCompletedFile) => void): () => void {
    this.fileListeners.add(listener);
    return () => this.fileListeners.delete(listener);
  }

  private setState(next: P2PConnectionState): void {
    if (this.state !== next) {
      this.state = next;
      for (const listener of this.stateListeners) {
        listener(next);
      }
    }
  }

  /**
   * Initiates the P2P DataChannel negotiation (caller side).
   */
  public async connect(): Promise<void> {
    if (this.state === "connected" || this.state === "connecting") return;
    this.setState("connecting");

    const RtcPeerConn = (globalThis as any).RTCPeerConnection;
    if (!RtcPeerConn) {
      // Headless / Node.js fallback using direct SIGNAL_RTC data relay for deterministic testing
      this.usingSimulatedDirectChannel = true;
      this.signaling.sendOffer(this.peerId, { type: "offer", simulatedP2P: true }, this.sid);
      return;
    }

    this.pc = new RtcPeerConn({ iceServers: this.iceServers });
    this.setupPeerConnectionListeners();

    const channel = this.pc.createDataChannel("edgerelay-p2p", { ordered: true });
    this.attachDataChannel(channel);

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    this.signaling.sendOffer(this.peerId, offer, this.sid);
  }

  /**
   * Sends a string or binary buffer directly over the P2P DataChannel.
   */
  public sendData(payload: string | Uint8Array | ArrayBuffer): void {
    if (this.state !== "connected") {
      throw new Error("P2P DataChannel is not connected.");
    }

    const bytes =
      typeof payload === "string"
        ? null
        : payload instanceof Uint8Array
          ? payload
          : new Uint8Array(payload);

    if (this.usingSimulatedDirectChannel) {
      const envelope = bytes
        ? { kind: "p2p_raw_bytes", b64: bufferToBase64(bytes) }
        : { kind: "p2p_raw_text", text: payload };
      this.signaling.sendIceCandidate(this.peerId, envelope, this.sid);
      return;
    }

    if (this.dc && this.dc.readyState === "open") {
      this.dc.send(bytes ? bytes : payload);
    }
  }

  /**
   * Streams a large file or binary buffer in chunks over the P2P DataChannel.
   */
  public async sendFile(file: {
    name: string;
    mimeType?: string;
    data: Uint8Array | ArrayBuffer;
  }): Promise<string> {
    if (this.state !== "connected") {
      await this.connect();
    }

    const bytes = file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data);
    const transferId = `file_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const totalBytes = bytes.byteLength;
    const totalChunks = Math.max(1, Math.ceil(totalBytes / this.chunkSize));
    const mimeType = file.mimeType || "application/octet-stream";

    const meta: P2PFileMetadata = {
      transferId,
      name: file.name,
      mimeType,
      totalBytes,
      totalChunks,
    };

    // 1. Send file header frame
    this.sendControlFrame({
      type: "file_meta",
      meta,
    });

    // 2. Stream chunks
    let sentBytes = 0;
    for (let index = 0; index < totalChunks; index++) {
      const start = index * this.chunkSize;
      const end = Math.min(totalBytes, start + this.chunkSize);
      const slice = bytes.subarray(start, end);
      sentBytes += slice.byteLength;

      this.sendControlFrame({
        type: "file_chunk",
        transferId,
        index,
        chunkBase64: bufferToBase64(slice),
      });

      this.emitProgress({
        transferId,
        name: file.name,
        transferredBytes: sentBytes,
        totalBytes,
        percentage: totalBytes === 0 ? 100 : Math.round((sentBytes / totalBytes) * 100),
        direction: "upload",
      });
    }

    // 3. Send file completion frame
    this.sendControlFrame({
      type: "file_complete",
      transferId,
    });

    return transferId;
  }

  private sendControlFrame(frame: Record<string, unknown>): void {
    const serialized = JSON.stringify({ __edgerelay_p2p: true, ...frame });
    if (this.usingSimulatedDirectChannel) {
      this.signaling.sendIceCandidate(
        this.peerId,
        { kind: "p2p_control", serialized },
        this.sid
      );
      return;
    }
    if (this.dc && this.dc.readyState === "open") {
      this.dc.send(serialized);
    }
  }

  private async handleSignalEvent(event: RtcSignalEvent): Promise<void> {
    const { signalType, data } = event;

    if (signalType === "hangup") {
      this.cleanupLocal();
      this.setState("closed");
      return;
    }

    const RtcPeerConn = (globalThis as any).RTCPeerConnection;
    if (!RtcPeerConn || (data && typeof data === "object" && (data as any).simulatedP2P)) {
      this.usingSimulatedDirectChannel = true;
      if (signalType === "offer") {
        this.setState("connected");
        this.signaling.sendAnswer(this.peerId, { type: "answer", simulatedP2P: true }, this.sid);
      } else if (signalType === "answer") {
        this.setState("connected");
      } else if (signalType === "candidate" || signalType === "ice-candidate") {
        this.handleSimulatedPayload(data);
      }
      return;
    }

    if (signalType === "offer") {
      this.setState("connecting");
      this.pc = new RtcPeerConn({ iceServers: this.iceServers });
      this.setupPeerConnectionListeners();

      this.pc.ondatachannel = (ev: any) => {
        this.attachDataChannel(ev.channel);
      };

      await this.pc.setRemoteDescription(data);
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      this.signaling.sendAnswer(this.peerId, answer, this.sid);
    } else if (signalType === "answer" && this.pc) {
      await this.pc.setRemoteDescription(data);
    } else if ((signalType === "candidate" || signalType === "ice-candidate") && this.pc && data) {
      try {
        await this.pc.addIceCandidate(data);
      } catch (err) {
        console.warn("[EdgeRelay:P2P] Failed to add ICE candidate:", err);
      }
    }
  }

  private handleSimulatedPayload(data: any): void {
    if (!data || typeof data !== "object") return;
    if (data.kind === "p2p_raw_text") {
      for (const listener of this.dataListeners) listener(data.text);
    } else if (data.kind === "p2p_raw_bytes") {
      const bytes = base64ToBuffer(data.b64);
      for (const listener of this.dataListeners) listener(bytes);
    } else if (data.kind === "p2p_control" && typeof data.serialized === "string") {
      this.handleIncomingChannelMessage(data.serialized);
    }
  }

  private setupPeerConnectionListeners(): void {
    if (!this.pc) return;

    this.pc.onicecandidate = (ev: any) => {
      if (ev.candidate) {
        this.signaling.sendIceCandidate(this.peerId, ev.candidate, this.sid);
      }
    };

    this.pc.onconnectionstatechange = () => {
      const connState = this.pc?.connectionState;
      if (connState === "failed" || connState === "closed") {
        this.setState(connState === "failed" ? "error" : "closed");
      }
    };
  }

  private attachDataChannel(channel: any): void {
    this.dc = channel;
    this.dc.binaryType = "arraybuffer";

    this.dc.onopen = () => {
      this.setState("connected");
    };

    this.dc.onclose = () => {
      this.setState("closed");
    };

    this.dc.onerror = () => {
      this.setState("error");
    };

    this.dc.onmessage = (ev: MessageEvent) => {
      this.handleIncomingChannelMessage(ev.data);
    };
  }

  private handleIncomingChannelMessage(rawData: unknown): void {
    if (typeof rawData === "string") {
      try {
        const parsed = JSON.parse(rawData);
        if (parsed && parsed.__edgerelay_p2p) {
          this.handleControlFrame(parsed);
          return;
        }
      } catch {
        // Regular text message
      }
      for (const listener of this.dataListeners) {
        listener(rawData);
      }
      return;
    }

    if (rawData instanceof ArrayBuffer) {
      const bytes = new Uint8Array(rawData);
      for (const listener of this.dataListeners) {
        listener(bytes);
      }
    } else if (rawData instanceof Uint8Array) {
      for (const listener of this.dataListeners) {
        listener(rawData);
      }
    }
  }

  private handleControlFrame(frame: any): void {
    switch (frame.type) {
      case "file_meta": {
        const meta = frame.meta as P2PFileMetadata;
        this.activeDownloads.set(meta.transferId, {
          meta,
          chunks: new Array(meta.totalChunks),
          receivedBytes: 0,
        });
        break;
      }

      case "file_chunk": {
        const download = this.activeDownloads.get(frame.transferId);
        if (!download) return;

        const chunkBytes = base64ToBuffer(frame.chunkBase64);
        download.chunks[frame.index] = chunkBytes;
        download.receivedBytes += chunkBytes.byteLength;

        const total = download.meta.totalBytes;
        this.emitProgress({
          transferId: download.meta.transferId,
          name: download.meta.name,
          transferredBytes: download.receivedBytes,
          totalBytes: total,
          percentage: total === 0 ? 100 : Math.round((download.receivedBytes / total) * 100),
          direction: "download",
        });
        break;
      }

      case "file_complete": {
        const download = this.activeDownloads.get(frame.transferId);
        if (!download) return;
        this.activeDownloads.delete(frame.transferId);

        const combined = new Uint8Array(download.meta.totalBytes);
        let offset = 0;
        for (const chunk of download.chunks) {
          if (chunk) {
            combined.set(chunk, offset);
            offset += chunk.byteLength;
          }
        }

        const completedFile: P2PCompletedFile = {
          transferId: download.meta.transferId,
          from: this.peerId,
          name: download.meta.name,
          mimeType: download.meta.mimeType,
          data: combined,
          timestamp: Date.now(),
        };

        for (const listener of this.fileListeners) {
          listener(completedFile);
        }
        break;
      }
    }
  }

  private emitProgress(progress: P2PTransferProgress): void {
    for (const listener of this.progressListeners) {
      listener(progress);
    }
  }

  private cleanupLocal(): void {
    if (this.dc) {
      try {
        this.dc.close();
      } catch {}
      this.dc = null;
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch {}
      this.pc = null;
    }
  }

  /**
   * Closes the P2P DataChannel and notifies the remote peer.
   */
  public close(): void {
    if (this.state !== "closed" && this.state !== "idle") {
      this.signaling.sendHangup(this.peerId, "closed", this.sid);
    }
    this.cleanupLocal();
    this.setState("closed");
  }

  public destroy(): void {
    this.close();
    if (this.unsubPeerSignal) {
      this.unsubPeerSignal();
      this.unsubPeerSignal = null;
    }
    this.signaling.destroy();
    this.stateListeners.clear();
    this.dataListeners.clear();
    this.progressListeners.clear();
    this.fileListeners.clear();
  }
}
