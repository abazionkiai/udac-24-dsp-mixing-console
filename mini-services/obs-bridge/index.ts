/**
 * OBS BRIDGE — processed-audio delivery service for OBS Studio.
 *
 * The console (producer) taps its post-limiter master mix and streams
 * Int16 interleaved PCM over WebSocket. This service fans the live mix
 * out to every consumer OBS can use:
 *
 *   WS consumers  — the OBS Browser Source page (/?obs-source=1) plays
 *                   the mix locally; OBS captures that page audio natively.
 *   HTTP MP3      — GET /stream.mp3 serves a continuous MP3 stream the
 *                   OBS Media Source can play directly.
 *
 * Protocol (WebSocket, any path — the gateway forwards XTransformPort):
 *   producer  → first message  { type: "hello-producer", sampleRate, channels }
 *             → binary frames: Int16 interleaved PCM
 *   consumer  → first message  { type: "hello-consumer" }
 *             ← binary Int16 interleaved PCM frames (real-time fan-out)
 *             ← { type: "bridge-status", ... } every second
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { Mp3Encoder } from "@breezystack/lamejs";

const PORT = Number(process.env.OBS_BRIDGE_PORT) || 3031;
const PRODUCER_TOKEN = process.env.OBS_BRIDGE_TOKEN || "";
const MP3_KBPS = 192;

function tokensMatch(expected: string, candidate: string): boolean {
  const a = createHash("sha256").update(expected).digest();
  const b = createHash("sha256").update(candidate).digest();
  return timingSafeEqual(a, b);
}

/** Allow native/OBS clients (no Origin), loopback origins, or explicit override. */
function isAllowedOrigin(req: Request): string | null {
  const origin = req.headers.get("origin");
  if (!origin) return "";
  const extra = process.env.OBS_BRIDGE_ALLOWED_ORIGIN;
  if (extra && origin === extra) return origin;
  try {
    const u = new URL(origin);
    if (u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "::1" || u.hostname === "[::1]") {
      return origin;
    }
    const host = req.headers.get("host");
    if (host && u.host === host) return origin;
  } catch {
    return null;
  }
  return null;
}
const MP3_BLOCK = 1152; // MP3 frames are 1152 samples
const RING_MAX_MS = 2000;
const PUMP_MS = 40;

interface SockData {
  role: "pending" | "producer" | "consumer";
}

interface Mp3Writer {
  write: (chunk: Uint8Array) => void;
  close: () => void;
}

interface Producer {
  sampleRate: number;
  channels: number;
  since: number;
}

const state = {
  producer: null as Producer | null,
  producerSock: null as unknown, // WS socket ref
  consumers: new Set<unknown>(),
  mp3Writers: new Set<Mp3Writer>(),
  ring: [] as Int16Array[],
  ringFrames: 0,
  lastDataAt: 0,
  startedAt: Date.now(),
  encoder: null as Mp3Encoder | null,
  encSampleRate: 0,
  encChannels: 0,
  droppedFrames: 0,
  encodedBytes: 0,
};

// ---------------------------------------------------------------------------
// Ring buffer (Int16 interleaved)
// ---------------------------------------------------------------------------
function ringPush(chunk: Int16Array, channels: number, sampleRate: number) {
  state.ring.push(chunk);
  state.ringFrames += chunk.length / channels;
  const maxFrames = Math.floor((RING_MAX_MS / 1000) * sampleRate);
  while (state.ringFrames > maxFrames && state.ring.length > 1) {
    const dropped = state.ring.shift()!;
    state.ringFrames -= dropped.length / channels;
    state.droppedFrames += dropped.length / channels;
  }
}

function ringPull(frames: number, channels: number): Int16Array | null {
  if (state.ringFrames < frames) return null;
  const need = frames * channels;
  const out = new Int16Array(need);
  let filled = 0;
  while (filled < need && state.ring.length > 0) {
    const head = state.ring[0];
    const take = Math.min(head.length, need - filled);
    out.set(head.subarray(0, take), filled);
    filled += take;
    if (take === head.length) {
      state.ring.shift();
    } else {
      state.ring[0] = head.subarray(take);
    }
  }
  state.ringFrames -= frames;
  return out;
}

function ringMs(): number {
  if (!state.producer) return 0;
  return (state.ringFrames / state.producer.sampleRate) * 1000;
}

// ---------------------------------------------------------------------------
// MP3 encoder pump — keeps the HTTP stream flowing in real time
// ---------------------------------------------------------------------------
function ensureEncoder(): Mp3Encoder | null {
  if (!state.producer) return null;
  if (
    state.encoder &&
    state.encSampleRate === state.producer.sampleRate &&
    state.encChannels === state.producer.channels
  ) {
    return state.encoder;
  }
  state.encoder = new Mp3Encoder(state.producer.channels, state.producer.sampleRate, MP3_KBPS);
  state.encSampleRate = state.producer.sampleRate;
  state.encChannels = state.producer.channels;
  state.ring = [];
  state.ringFrames = 0;
  return state.encoder;
}

function deinterleave(data: Int16Array, channels: number): Int16Array[] {
  if (channels === 1) return [data];
  const frames = data.length / channels;
  const planes: Int16Array[] = [];
  for (let c = 0; c < channels; c++) {
    const plane = new Int16Array(frames);
    for (let i = 0; i < frames; i++) plane[i] = data[i * channels + c];
    planes.push(plane);
  }
  return planes;
}

function encodeBlock(block: Int16Array, channels: number): Uint8Array | null {
  const enc = ensureEncoder();
  if (!enc) return null;
  const planes = deinterleave(block, channels);
  const mp3 = channels === 1 ? enc.encodeBuffer(planes[0]) : enc.encodeBuffer(planes[0], planes[1]);
  return mp3.length > 0 ? mp3 : null;
}

function silenceBlock(frames: number, channels: number): Int16Array {
  return new Int16Array(frames * channels);
}

let pumpCursor = 0; // real-time pacing marker (blocks emitted since start)
void pumpCursor;
const encPump = setInterval(() => {
  const prod = state.producer;
  const hasMp3Listeners = state.mp3Writers.size > 0;
  if (!prod) {
    // no producer — emit silence heartbeats so Media Sources stay connected
    if (hasMp3Listeners && Date.now() - state.lastDataAt > 250) {
      const enc = state.encoder ?? new Mp3Encoder(2, 48000, MP3_KBPS);
      if (!state.encoder) {
        state.encoder = enc;
        state.encSampleRate = 48000;
        state.encChannels = 2;
      }
      const block = silenceBlock(MP3_BLOCK, 2);
      const [left, right] = deinterleave(block, 2);
      const bytes = enc.encodeBuffer(left, right);
      if (bytes.length > 0) flushMp3(bytes);
      state.lastDataAt = Date.now() - 200; // heartbeat cadence ≈ every 80 ms
    }
    return;
  }
  const rate = prod.sampleRate;
  const ch = prod.channels;
  const budget = Math.min(16, Math.floor((PUMP_MS / 1000) * rate / MP3_BLOCK) + 1); // real-time pace + slack
  let emitted = 0;
  while (emitted < budget) {
    let block: Int16Array | null = null;
    if (state.ringFrames >= MP3_BLOCK) block = ringPull(MP3_BLOCK, ch);
    if (!hasMp3Listeners) {
      // No HTTP MP3 listeners: drain ring without burning LAME CPU.
      if (!block) break;
      emitted++;
      continue;
    }
    if (!block) {
      block = silenceBlock(MP3_BLOCK, ch); // keep clock alive
    }
    const bytes = encodeBlock(block, ch);
    if (bytes) flushMp3(bytes);
    emitted++;
    pumpCursor++;
  }
}, PUMP_MS);

function flushMp3(bytes: Uint8Array) {
  state.encodedBytes += bytes.length;
  for (const w of [...state.mp3Writers]) {
    try {
      w.write(bytes);
    } catch {
      state.mp3Writers.delete(w);
      try {
        w.close();
      } catch {
        /* already closed */
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Status broadcast
// ---------------------------------------------------------------------------
const statusTimer = setInterval(() => {
  const payload = JSON.stringify({
    type: "bridge-status",
    producer: !!state.producer,
    producerSampleRate: state.producer?.sampleRate ?? null,
    producerChannels: state.producer?.channels ?? null,
    consumers: state.consumers.size,
    mp3Listeners: state.mp3Writers.size,
    ringMs: Math.round(ringMs()),
    droppedFrames: state.droppedFrames,
    uptimeSec: Math.floor((Date.now() - state.startedAt) / 1000),
  });
  for (const sock of [...state.consumers]) {
    try {
      (sock as { send: (d: string) => void }).send(payload);
    } catch {
      /* dead socket cleaned on close */
    }
  }
  // Also send bridge-status to the active producer (engined) so the console UI
  // displays real consumer/MP3 listener counts and ring buffer depth.
  if (state.producerSock) {
    try {
      (state.producerSock as { send: (d: string) => void }).send(payload);
    } catch {
      /* dead socket cleaned on close */
    }
  }
}, 1000);

const VALID_MP3_RATES = new Set([8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000]);

// ---------------------------------------------------------------------------
// HTTP + WebSocket server
// ---------------------------------------------------------------------------
const server = Bun.serve({
  hostname: process.env.OBS_BRIDGE_HOST || "127.0.0.1",
  port: PORT,
  fetch(req, srv) {
    const url = new URL(req.url);
    const allowedOrigin = isAllowedOrigin(req);

    // WebSocket upgrade on any path (gateway forwards ?XTransformPort=3031).
    // Reject cross-site browser origins to prevent unauthorized stream hijack.
    if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
      if (allowedOrigin === null) return new Response("forbidden origin", { status: 403 });
      if (srv.upgrade(req, { data: { role: "pending" } as SockData })) {
        return; // upgraded
      }
      return new Response("upgrade failed", { status: 400 });
    }

    if (allowedOrigin === null) {
      return new Response("forbidden origin", { status: 403 });
    }

    const cors: Record<string, string> = {
      ...(allowedOrigin ? { "Access-Control-Allow-Origin": allowedOrigin, Vary: "Origin" } : {}),
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Cache-Control": "no-store",
    };

    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    if (url.pathname.endsWith("/status")) {
      return Response.json(
        {
          service: "obs-bridge",
          ok: true,
          producer: !!state.producer,
          producerSampleRate: state.producer?.sampleRate ?? null,
          producerChannels: state.producer?.channels ?? null,
          consumers: state.consumers.size,
          mp3Listeners: state.mp3Writers.size,
          ringMs: Math.round(ringMs()),
          droppedFrames: state.droppedFrames,
          encodedBytes: state.encodedBytes,
          kbps: MP3_KBPS,
          uptimeSec: Math.floor((Date.now() - state.startedAt) / 1000),
        },
        { headers: cors }
      );
    }

    if (url.pathname.endsWith("/stream.mp3")) {
      let cleanup: () => void = () => {};
      const readable = new ReadableStream<Uint8Array>({
        start(controller) {
          const writer: Mp3Writer = {
            write: (chunk) => {
              try {
                // Drop frame for slow HTTP clients instead of growing RAM unboundedly.
                if (controller.desiredSize !== null && controller.desiredSize <= 0) return;
                controller.enqueue(chunk);
              } catch {
                cleanup();
              }
            },
            close: () => {
              try {
                controller.close();
              } catch {
                /* noop */
              }
            },
          };
          state.mp3Writers.add(writer);
          cleanup = () => {
            state.mp3Writers.delete(writer);
          };
        },
        cancel() {
          cleanup();
        },
      });
      return new Response(readable, {
        headers: {
          ...cors,
          "Content-Type": "audio/mpeg",
          "icy-name": "UDAC OBS Bridge",
          "icy-mime-inline": "audio/mpeg",
        },
      });
    }

    return Response.json(
      { service: "obs-bridge", ok: true, endpoints: ["/stream.mp3", "/status"], ws: "upgrade any path" },
      { headers: cors }
    );
  },
  websocket: {
    maxPayloadLength: 1024 * 1024,
    open(ws) {
      // role assigned on first JSON hello
      void ws;
    },
    message(ws, message) {
      const data = (ws.data as SockData) ?? { role: "pending" };

      // binary → producer PCM frame
      if (typeof message !== "string") {
        if (data.role !== "producer") return;
        if (!state.producer) return;
        const bytes = new Uint8Array(message as ArrayBuffer | Uint8Array);
        if (bytes.length % 2 !== 0) return; // partial Int16 — drop
        const chunk = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
        const ch = state.producer.channels;
        if (chunk.length % ch !== 0) return;
        ringPush(chunk, ch, state.producer.sampleRate);
        state.lastDataAt = Date.now();
        // real-time fan-out to browser-source consumers
        for (const sock of [...state.consumers]) {
          try {
            (sock as { send: (d: unknown) => void }).send(chunk);
          } catch {
            /* cleaned up on close */
          }
        }
        return;
      }

      // JSON control
      let msg: { type?: string; sampleRate?: number; channels?: number; token?: string };
      try {
        msg = JSON.parse(message);
      } catch {
        return;
      }

      if (msg.type === "hello-producer") {
        if (PRODUCER_TOKEN && (typeof msg.token !== "string" || !tokensMatch(PRODUCER_TOKEN, msg.token))) {
          ws.send(JSON.stringify({ type: "error", error: "unauthorized producer" }));
          ws.close(1008, "unauthorized");
          return;
        }
        const rawRate = Number(msg.sampleRate);
        const sampleRate = VALID_MP3_RATES.has(rawRate) ? rawRate : 48000;
        const channels = msg.channels === 1 ? 1 : 2;
        state.consumers.delete(ws);
        // evict any previous producer — one authoritative mix at a time
        if (state.producerSock && state.producerSock !== ws) {
          try {
            (state.producerSock as { close: () => void }).close();
          } catch {
            /* noop */
          }
        }
        state.producerSock = ws;
        (ws.data as SockData).role = "producer";
        state.producer = { sampleRate, channels, since: Date.now() };
        state.ring = [];
        state.ringFrames = 0;
        state.encoder = null; // rebuild for the announced format
        ws.send(JSON.stringify({ type: "producer-ok", sampleRate, channels, kbps: MP3_KBPS }));
        // consumers must know the PCM geometry before they can schedule playback
        for (const sock of [...state.consumers]) {
          try {
            (sock as { send: (d: string) => void }).send(
              JSON.stringify({ type: "producer-format", sampleRate, channels })
            );
          } catch {
            /* cleaned on close */
          }
        }
        console.log(`[obs-bridge] producer online: ${sampleRate} Hz / ${channels}ch`);
        return;
      }

      if (msg.type === "hello-consumer") {
        if (state.producerSock === ws) {
          state.producerSock = null;
          state.producer = null;
        }
        (ws.data as SockData).role = "consumer";
        state.consumers.add(ws);
        ws.send(
          JSON.stringify({
            type: "consumer-ok",
            producer: !!state.producer,
            sampleRate: state.producer?.sampleRate ?? null,
            channels: state.producer?.channels ?? null,
          })
        );
        console.log(`[obs-bridge] consumer connected (${state.consumers.size} total)`);
        return;
      }
    },
    close(ws) {
      const data = (ws.data as SockData) ?? { role: "pending" };
      // Only clear active producer state if THIS socket is still the active producer
      // (prevents an evicted producer's async close event from wiping its replacement).
      if (data.role === "producer" && state.producerSock === ws) {
        state.producer = null;
        state.producerSock = null;
        state.ring = [];
        state.ringFrames = 0;
        for (const sock of [...state.consumers]) {
          try {
            (sock as { send: (d: string) => void }).send(JSON.stringify({ type: "producer-off" }));
          } catch {
            /* cleaned on close */
          }
        }
        console.log("[obs-bridge] producer offline");
      } else if (data.role === "consumer") {
        state.consumers.delete(ws);
        console.log(`[obs-bridge] consumer disconnected (${state.consumers.size} total)`);
      }
    },
    error(ws) {
      const data = (ws.data as SockData) ?? { role: "pending" };
      if (data.role === "producer" && state.producerSock === ws) {
        state.producer = null;
        state.producerSock = null;
      } else {
        state.consumers.delete(ws);
      }
    },
  },
});

console.log(`[obs-bridge] listening on :${PORT} — WS upgrade any path, GET /stream.mp3, GET /status`);

process.on("SIGTERM", () => {
  clearInterval(encPump);
  clearInterval(statusTimer);
  server.stop(true);
  process.exit(0);
});
process.on("SIGINT", () => {
  clearInterval(encPump);
  clearInterval(statusTimer);
  server.stop(true);
  process.exit(0);
});
