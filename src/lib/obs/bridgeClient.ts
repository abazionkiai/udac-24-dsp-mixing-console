"use client";
/**
 * OBS BRIDGE CLIENT — producer-side WebSocket link to the obs-bridge service
 * (mini-services/obs-bridge, port 3031, reached through the gateway via
 * XTransformPort). Streams the console's processed master mix as Int16
 * interleaved PCM frames. One authoritative producer at a time is enforced
 * server-side; reconnects are automatic while the feed is armed.
 */
import type { BridgeStatus } from "./types";

const BRIDGE_PORT = 3031;
const FLUSH_SAMPLES = 2048; // interleaved samples per WS frame (~21 ms @48k)
const MAX_BACKLOG_BYTES = 1_000_000;

function bridgeWsUrl(): string | null {
  if (typeof window === "undefined") return null;
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/?XTransformPort=${BRIDGE_PORT}`;
}

/** Absolute HTTP URL for the OBS Media Source stream (goes through the gateway). */
export function obsStreamUrl(): string | null {
  if (typeof window === "undefined") return null;
  return `${window.location.origin}/stream.mp3?XTransformPort=${BRIDGE_PORT}`;
}

/** Absolute URL for the OBS Browser Source page (same route, source mode). */
export function obsSourceUrl(): string | null {
  if (typeof window === "undefined") return null;
  return `${window.location.origin}/?obs-source=1`;
}

class ObsBridgeClient {
  private ws: WebSocket | null = null;
  private producerWanted = false;
  private sampleRate = 48000;
  private channels = 2;
  private queue: Int16Array[] = [];
  private queuedSamples = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private statusHandler: ((st: BridgeStatus) => void) | null = null;
  private status: BridgeStatus = {
    link: "off",
    producer: false,
    consumers: 0,
    mp3Listeners: 0,
    ringMs: 0,
    sampleRate: null,
    channels: null,
  };

  getStatus(): BridgeStatus {
    return this.status;
  }

  private setStatus(patch: Partial<BridgeStatus>) {
    this.status = { ...this.status, ...patch };
    this.statusHandler?.(this.status);
  }

  /**
   * Open the bridge link and register as the audio producer.
   * onStatus fires on every link/state change and every 1 s bridge heartbeat.
   */
  startProducer(sampleRate: number, channels: number, onStatus: (st: BridgeStatus) => void): void {
    this.stopProducer();
    this.producerWanted = true;
    this.sampleRate = sampleRate > 0 ? sampleRate : 48000;
    this.channels = channels === 1 ? 1 : 2;
    this.statusHandler = onStatus;
    this.generation++;
    const gen = this.generation;
    this.setStatus({ link: "connecting", producer: false });
    this.connect(gen);
  }

  private connect(gen: number) {
    const url = bridgeWsUrl();
    if (!url || !this.producerWanted || gen !== this.generation) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.setStatus({ link: "error" });
      this.scheduleReconnect(gen);
      return;
    }
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.onopen = () => {
      if (gen !== this.generation) return;
      ws.send(
        JSON.stringify({ type: "hello-producer", sampleRate: this.sampleRate, channels: this.channels })
      );
      this.setStatus({ link: "open", sampleRate: this.sampleRate, channels: this.channels });
    };

    ws.onmessage = (e) => {
      if (gen !== this.generation) return;
      if (typeof e.data !== "string") return; // binary frames are downstream-only
      try {
        const msg = JSON.parse(e.data) as Record<string, unknown>;
        if (msg.type === "producer-ok") {
          this.setStatus({ link: "open", producer: true, sampleRate: Number(msg.sampleRate) || this.sampleRate, channels: Number(msg.channels) || this.channels });
        } else if (msg.type === "bridge-status") {
          this.setStatus({
            producer: !!msg.producer,
            consumers: Number(msg.consumers) || 0,
            mp3Listeners: Number(msg.mp3Listeners) || 0,
            ringMs: Number(msg.ringMs) || 0,
          });
        }
      } catch {
        /* non-JSON control frame — ignore */
      }
    };

    ws.onerror = () => {
      if (gen !== this.generation) return;
      this.setStatus({ link: "error" });
    };

    ws.onclose = () => {
      if (gen !== this.generation) return;
      this.setStatus({ link: this.producerWanted ? "connecting" : "off", producer: false });
      this.scheduleReconnect(gen);
    };
  }

  private scheduleReconnect(gen: number) {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (!this.producerWanted || gen !== this.generation) return;
    this.reconnectTimer = setTimeout(() => this.connect(gen), 2000);
  }

  /** Convert a Float32 interleaved chunk to Int16 and buffer for transport. */
  sendPcm(chunk: Float32Array): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const pcm = new Int16Array(chunk.length);
    for (let i = 0; i < chunk.length; i++) {
      const s = Math.max(-1, Math.min(1, chunk[i]));
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    this.queue.push(pcm);
    this.queuedSamples += pcm.length;
    if (this.queuedSamples < FLUSH_SAMPLES) return;
    if (ws.bufferedAmount > MAX_BACKLOG_BYTES) {
      // consumer is not keeping up — drop the backlog honestly
      this.queue = [];
      this.queuedSamples = 0;
      return;
    }
    const total = this.queuedSamples;
    const out = new Int16Array(total);
    let filled = 0;
    for (const part of this.queue) {
      out.set(part, filled);
      filled += part.length;
    }
    this.queue = [];
    this.queuedSamples = 0;
    ws.send(out.buffer);
  }

  /** Tear the producer link down (idempotent). */
  stopProducer(): void {
    this.producerWanted = false;
    this.generation++;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        /* noop */
      }
      this.ws = null;
    }
    this.queue = [];
    this.queuedSamples = 0;
    this.setStatus({ link: "off", producer: false });
  }
}

let client: ObsBridgeClient | null = null;

export function getObsBridge(): ObsBridgeClient {
  if (!client) client = new ObsBridgeClient();
  return client;
}
