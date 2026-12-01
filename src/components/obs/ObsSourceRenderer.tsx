"use client";
/**
 * OBS SOURCE RENDERER — the page loaded inside an OBS Browser Source
 * (?obs-source=1). It subscribes to the obs-bridge as a consumer and
 * reproduces the console's processed master mix locally; OBS captures
 * this page's audio natively via "Control audio via OBS".
 *
 * All DSP stays in the operator's console tab — this page only plays
 * what the bridge delivers. Scheduling is driven by incoming WebSocket
 * frames (never throttled) plus a timer used for underrun recovery only.
 */
import { useEffect, useRef, useState } from "react";

const BRIDGE_PORT = 3031;
const JITTER_MS = 150; // pre-roll before playback starts / recovers
const LOOKAHEAD_MS = 350; // how far ahead we schedule per pump

interface Format {
  sampleRate: number;
  channels: number;
}

export default function ObsSourceRenderer() {
  const [status, setStatus] = useState<string>("CONNECTING TO BRIDGE…");
  const [armed, setArmed] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const armRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let stopped = false;
    let ws: WebSocket | null = null;
    let ctx: AudioContext | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let nextTime = 0;
    let started = false;
    let isArmed = false;
    let arming = false;
    let queue: Int16Array[] = [];
    let queueFrames = 0;
    let format: Format | null = null;
    let lastFrameAt = 0;

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/?XTransformPort=${BRIDGE_PORT}`;

    const takeFrames = (frames: number): Int16Array | null => {
      const chs = format?.channels ?? 2;
      if (queueFrames < frames) return null;
      const total = frames * chs;
      const out = new Int16Array(total);
      let filled = 0;
      while (filled < total && queue.length > 0) {
        const head = queue[0];
        const take = Math.min(head.length, total - filled);
        out.set(head.subarray(0, take), filled);
        filled += take;
        if (take === head.length) queue.shift();
        else queue[0] = head.subarray(take);
        queueFrames -= take / chs;
      }
      return out;
    };

    const ensureContext = (): AudioContext | null => {
      if (ctx) return ctx;
      ctx = new AudioContext();
      return ctx;
    };

    const pump = () => {
      if (stopped || !ctx || !format) return;
      const framesFlowing = Date.now() - lastFrameAt < 1500;
      if (ctx.state !== "running") {
        if (framesFlowing) setStatus("AUDIO SUSPENDED — CLICK ARM AUDIO TO START PLAYBACK");
        return;
      }
      const now = ctx.currentTime;
      if (!started) {
        if ((queueFrames / format.sampleRate) * 1000 < JITTER_MS) return;
        started = true;
        nextTime = Math.max(nextTime, now + 0.05);
        setStatus("STREAMING — OBS IS RECEIVING THE PROCESSED MASTER MIX");
      }
      if (nextTime < now + 0.03) {
        // underrun — re-prime the jitter buffer
        nextTime = now + JITTER_MS / 1000;
        started = false;
        setStatus("BUFFER RECOVERY — RE-PRIMING JITTER BUFFER");
        return;
      }
      let scheduledMs = 0;
      while (queueFrames > 0 && nextTime < now + LOOKAHEAD_MS / 1000) {
        const frames = Math.min(queueFrames, Math.ceil(format.sampleRate * 0.1));
        const data = takeFrames(frames);
        if (!data) break;
        const buf = ctx.createBuffer(format.channels, frames, format.sampleRate);
        const chs = format.channels;
        for (let c = 0; c < chs; c++) {
          const plane = buf.getChannelData(c);
          for (let i = 0; i < frames; i++) plane[i] = data[i * chs + c] / 32768;
        }
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(nextTime);
        nextTime += frames / format.sampleRate;
        scheduledMs += (frames / format.sampleRate) * 1000;
        if (scheduledMs > LOOKAHEAD_MS) break;
      }
    };

    const arm = () => {
      if (isArmed || arming) return;
      const c = ensureContext();
      if (!c) return;
      if (c.state === "running") {
        isArmed = true;
        setArmed(true);
        return;
      }
      arming = true;
      void c.resume()
        .then(() => {
          if (c.state === "running") {
            isArmed = true;
            setArmed(true);
          }
        })
        .catch(() => { /* user gesture still required */ })
        .finally(() => {
          arming = false;
        });
    };
    armRef.current = arm;

    const connect = () => {
      if (stopped) return;
      try {
        ws = new WebSocket(url);
      } catch {
        setStatus("BRIDGE UNREACHABLE — RETRYING…");
        reconnectTimer = setTimeout(connect, 2500);
        return;
      }
      ws.binaryType = "arraybuffer";

      ws.onopen = () => {
        if (stopped) return;
        ws?.send(JSON.stringify({ type: "hello-consumer" }));
        setStatus("LINKED TO BRIDGE — WAITING FOR CONSOLE FEED");
        setWaiting(true);
        arm();
      };

      ws.onmessage = (e) => {
        if (stopped) return;
        if (typeof e.data === "string") {
          try {
            const msg = JSON.parse(e.data) as Record<string, unknown>;
            if (msg.type === "producer-format") {
              format = {
                sampleRate: Number(msg.sampleRate) || 48000,
                channels: Number(msg.channels) || 2,
              };
              queue = [];
              queueFrames = 0;
              started = false;
              setStatus("CONSOLE FEED LOCKED — BUFFERING");
            } else if (msg.type === "producer-off") {
              format = null;
              queue = [];
              queueFrames = 0;
              started = false;
              setWaiting(true);
              setStatus("CONSOLE FEED OFFLINE — WAITING FOR THE OPERATOR TO ARM THE BRIDGE");
            } else if (msg.type === "consumer-ok") {
              if (msg.sampleRate && msg.channels) {
                format = { sampleRate: Number(msg.sampleRate), channels: Number(msg.channels) };
              }
            } else if (msg.type === "bridge-status") {
              setWaiting(!msg.producer);
            }
          } catch {
            /* ignore control noise */
          }
          return;
        }
        // binary Int16 interleaved PCM
        if (!format) return; // drop frames until the format is announced
        const bytes = e.data as ArrayBuffer;
        if (bytes.byteLength % 2 !== 0) return;
        const pcm = new Int16Array(bytes);
        const chs = format.channels;
        if (pcm.length % chs !== 0) return;
        queue.push(pcm);
        queueFrames += pcm.length / chs;
        // Cap queued audio to ~2 s so a suspended AudioContext cannot grow RAM unboundedly.
        const maxFrames = format.sampleRate * 2;
        while (queueFrames > maxFrames && queue.length > 1) {
          const dropped = queue.shift()!;
          queueFrames -= dropped.length / chs;
        }
        lastFrameAt = Date.now();
        setWaiting(false);
        if (!isArmed) arm();
        pump(); // WS arrival cadence drives scheduling (immune to timer throttling)
      };

      ws.onerror = () => {
        if (!stopped) setStatus("BRIDGE ERROR — RETRYING…");
      };

      ws.onclose = () => {
        if (stopped) return;
        setStatus("BRIDGE LINK LOST — RECONNECTING…");
        started = false;
        reconnectTimer = setTimeout(connect, 2500);
      };
    };

    connect();
    const timer = setInterval(pump, 100); // underrun-recovery backup only

    return () => {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearInterval(timer);
      if (ws) {
        try {
          ws.close();
        } catch {
          /* noop */
        }
      }
      if (ctx) void ctx.close();
      ctx = null;
    };
  }, []);

  // Minimal chrome: OBS captures the page audio — visuals only aid debugging.
  return (
    <div className="min-h-screen w-full bg-black text-[10px] font-mono text-emerald-500/70 p-2 select-none">
      <div className="flex items-center gap-2">
        <span
          className={`inline-block w-2 h-2 rounded-full ${armed ? "bg-emerald-500 animate-pulse" : "bg-amber-600"}`}
        />
        <span>UDAC OBS SOURCE</span>
        <span className="text-emerald-500/40">|</span>
        <span className="truncate">{status}</span>
        {waiting && <span className="text-amber-600/70">· AWAITING CONSOLE FEED</span>}
      </div>
      {!armed && (
        <button
          onClick={() => armRef.current?.()}
          className="mt-2 px-2 py-1 border border-emerald-500/40 rounded-sm text-emerald-500/80 hover:bg-emerald-500/10"
        >
          ARM AUDIO
        </button>
      )}
    </div>
  );
}
