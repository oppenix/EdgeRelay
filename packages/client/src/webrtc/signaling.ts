/**
 * ERWP/1.0 WebRTC Signaling Bridge
 * Routes SDP offers, answers, ICE candidates, and hangup frames over EdgeRelay's
 * resilient WebSocket channel (`SIGNAL_RTC` packets).
 */

import type { SignalRtcPacket } from "../../../core/src/index.ts";

export type RtcSignalType = SignalRtcPacket["signal_type"];

export interface RtcSignalEvent {
  from: string;
  to: string;
  sid: string;
  signalType: RtcSignalType;
  data: any;
}

export type RtcSignalHandler = (event: RtcSignalEvent) => void;

export interface SignalingTransport {
  readonly clientId: string;
  sendSignalRtc: (to: string, signalType: RtcSignalType, data: unknown, sid?: string) => void;
  onSignalRtc: (listener: (event: RtcSignalEvent) => void) => () => void;
}

/**
 * Coordinates WebRTC SDP & ICE signaling over the EdgeRelay WebSocket connection.
 */
export class RtcSignalingBridge {
  private readonly transport: SignalingTransport;
  private readonly peerHandlers: Map<string, Set<RtcSignalHandler>> = new Map();
  private readonly globalHandlers: Set<RtcSignalHandler> = new Set();
  private unsubscribeTransport: (() => void) | null = null;

  constructor(transport: SignalingTransport) {
    this.transport = transport;
    this.unsubscribeTransport = this.transport.onSignalRtc((event) => {
      this.dispatch(event);
    });
  }

  /**
   * Sends an SDP offer to a peer.
   */
  public sendOffer(to: string, sdp: unknown, sid: string = "default"): void {
    this.transport.sendSignalRtc(to, "offer", sdp, sid);
  }

  /**
   * Sends an SDP answer to a peer.
   */
  public sendAnswer(to: string, sdp: unknown, sid: string = "default"): void {
    this.transport.sendSignalRtc(to, "answer", sdp, sid);
  }

  /**
   * Sends a trickled ICE candidate to a peer.
   */
  public sendIceCandidate(to: string, candidate: unknown, sid: string = "default"): void {
    this.transport.sendSignalRtc(to, "ice-candidate", candidate, sid);
  }

  /**
   * Sends a session teardown / hangup signal to a peer.
   */
  public sendHangup(to: string, reason: string = "closed", sid: string = "default"): void {
    this.transport.sendSignalRtc(to, "hangup", { reason }, sid);
  }

  /**
   * Subscribes to WebRTC signals from a specific peer.
   */
  public onPeerSignal(peerId: string, handler: RtcSignalHandler): () => void {
    if (!this.peerHandlers.has(peerId)) {
      this.peerHandlers.set(peerId, new Set());
    }
    this.peerHandlers.get(peerId)!.add(handler);
    return () => {
      const set = this.peerHandlers.get(peerId);
      if (set) {
        set.delete(handler);
        if (set.size === 0) this.peerHandlers.delete(peerId);
      }
    };
  }

  /**
   * Subscribes to all incoming WebRTC signals across all peers.
   */
  public onAnySignal(handler: RtcSignalHandler): () => void {
    this.globalHandlers.add(handler);
    return () => this.globalHandlers.delete(handler);
  }

  private dispatch(event: RtcSignalEvent): void {
    for (const handler of this.globalHandlers) {
      handler(event);
    }
    const peerSet = this.peerHandlers.get(event.from);
    if (peerSet) {
      for (const handler of peerSet) {
        handler(event);
      }
    }
  }

  public destroy(): void {
    if (this.unsubscribeTransport) {
      this.unsubscribeTransport();
      this.unsubscribeTransport = null;
    }
    this.peerHandlers.clear();
    this.globalHandlers.clear();
  }
}
