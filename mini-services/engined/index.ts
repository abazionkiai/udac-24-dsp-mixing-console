/**
 * engined — reference host for the UDAC native engine (protocol v1, ADR-0002).
 *
 * A thin, auditable host with zero audio logic: it dlopens the C++ engine
 * shared library through its pure-C ABI (bun:ffi), serves the versioned
 * control protocol over WebSocket + HTTP on :3010, polls telemetry on its own
 * timers, and forwards the OBS PCM tap to the obs-bridge service. Using a
 * non-C++ host proves the ABI is the real boundary (a future Rust engine only
 * has to satisfy the same contract — engine/protocol/v1.md).
 *
 * Thread model: all FFI calls happen on this process's control "thread"
 * (Bun's event loop is single-threaded per socket group), which is exactly
 * the C ABI's contract — none of these calls may be made from the audio
 * thread, and the library never calls back into the host.
 */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

const PORT = Number(process.env.UDAC_ENGINE_PORT) || 3010;
const HOST = process.env.UDAC_ENGINE_HOST || "127.0.0.1";
const PROTOCOL = 1;
const OBS_BRIDGE_PORT = Number(process.env.OBS_BRIDGE_PORT) || 3031;
const OBS_BRIDGE_TOKEN = process.env.OBS_BRIDGE_TOKEN || "";
const ENGINE_TOKEN = process.env.UDAC_ENGINE_TOKEN || "";

function tokensMatch(expected: string, candidate: string): boolean {
  const a = createHash("sha256").update(expected).digest();
  const b = createHash("sha256").update(candidate).digest();
  return timingSafeEqual(a, b);
}

function isAuthorized(req: Request, url: URL): boolean {
  if (!ENGINE_TOKEN) return true;
  const auth = req.headers.get("authorization") || "";
  if (auth.startsWith("Bearer ") && tokensMatch(ENGINE_TOKEN, auth.slice(7))) return true;
  const qTok = url.searchParams.get("token");
  if (qTok && tokensMatch(ENGINE_TOKEN, qTok)) return true;
  return false;
}

// Inside `bun build --compile` binaries, import.meta.dir points to the virtual
// `/$bunfs/...` filesystem which is read-only. Honour explicit env dirs first,
// then fall back to cwd when running compiled, or repo-relative in dev.
const IS_COMPILED_BUNFS = import.meta.dir.includes("$bunfs");
const DATA_DIR = process.env.UDAC_DATA_DIR
  ? resolve(process.env.UDAC_DATA_DIR)
  : IS_COMPILED_BUNFS
    ? resolve(process.cwd())
    : import.meta.dir;
const RECORDINGS_DIR = process.env.UDAC_RECORDINGS_DIR
  ? resolve(process.env.UDAC_RECORDINGS_DIR)
  : IS_COMPILED_BUNFS
    ? resolve(DATA_DIR, "recordings")
    : resolve(import.meta.dir, "../../recordings");
const STATE_PATH = resolve(DATA_DIR, "state.json");

/** Canonical containment check: prevents `..` and symlink traversal escapes. */
function isUnderDir(baseDir: string, candidatePath: string, mustExist: boolean): string | null {
  try {
    mkdirSync(baseDir, { recursive: true });
    const baseReal = realpathSync(baseDir);
    const resolved = resolve(candidatePath);
    const target = mustExist ? realpathSync(resolved) : resolved;
    const rel = relative(baseReal, target);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
    // For new files (recordStart), also ensure parent directory resolves inside baseReal.
    if (!mustExist) {
      const parentDir = resolve(target, "..");
      mkdirSync(parentDir, { recursive: true });
      const parentReal = realpathSync(parentDir);
      const parentRel = relative(baseReal, parentReal);
      if (parentRel.startsWith("..") || isAbsolute(parentRel)) return null;
    }
    return target;
  } catch {
    return null;
  }
}

/** Allow loopback origins, same-host (gateway), or non-browser (no Origin). */
function isAllowedOrigin(req: Request): string | null {
  const origin = req.headers.get("origin");
  if (!origin) return "";
  try {
    const u = new URL(origin);
    const h = u.hostname;
    if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]") return origin;
    const reqHost = req.headers.get("host")?.split(":")[0];
    if (reqHost && h === reqHost) return origin;
  } catch {
    return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Library loading (C ABI v1)
// ---------------------------------------------------------------------------

const PTR = FFIType.pointer;
const I32 = FFIType.i32;
const U64 = FFIType.u64;
const F64 = FFIType.f64;
const VOID = FFIType.void;

function findLibrary(): string {
  const fromEnv = process.env.UDAC_ENGINE_LIB;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const candidates = [
    // Linux make-style builds (single-config) ...
    resolve(import.meta.dir, "../../engine/build/release/libudac_engine.so"),
    // ... and Windows MSVC multi-config builds (cmake --build --config Release
    // emits build/release/Release/udac_engine.dll).
    resolve(import.meta.dir, "../../engine/build/release/Release/udac_engine.dll"),
    resolve(import.meta.dir, "../../engine/build/release/udac_engine.dll"),
    resolve(import.meta.dir, "libudac_engine.so"),
    resolve(import.meta.dir, "udac_engine.dll"),
    resolve(import.meta.dir, "../../engine/dist/udac_engine.dll"),
    resolve(import.meta.dir, "../../engine/dist/libudac_engine.so"),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error(
    "engine library not found: build engine/ first (cmake --build engine/build/release) " +
      "or set UDAC_ENGINE_LIB"
  );
}

const lib = dlopen(findLibrary(), {
  udac_engine_version: { args: [], returns: FFIType.cstring },
  udac_abi_version: { args: [], returns: I32 },
  udac_engine_create: { args: [PTR, PTR, FFIType.usize], returns: PTR },
  udac_engine_destroy: { args: [PTR], returns: VOID },
  udac_engine_running: { args: [PTR], returns: I32 },
  udac_engine_start: { args: [PTR, PTR, PTR, FFIType.usize], returns: I32 },
  udac_engine_stop: { args: [PTR], returns: VOID },
  udac_apply_config: { args: [PTR, PTR, PTR, FFIType.usize], returns: I32 },
  udac_apply_channel: { args: [PTR, PTR, PTR, PTR, FFIType.usize], returns: I32 },
  udac_remove_channel: { args: [PTR, PTR, PTR, FFIType.usize], returns: I32 },
  udac_snapshot: { args: [PTR, PTR, FFIType.usize], returns: FFIType.usize },
  udac_enumerate_devices: { args: [PTR, FFIType.usize], returns: FFIType.usize },
  udac_assign_input: { args: [PTR, PTR, PTR, PTR, FFIType.usize], returns: I32 },
  udac_load_file: { args: [PTR, PTR, PTR, PTR, FFIType.usize], returns: I32 },
  udac_set_monitor_sink: { args: [PTR, PTR, PTR, FFIType.usize], returns: I32 },
  udac_set_monitor_source: { args: [PTR, PTR, PTR, FFIType.usize], returns: I32 },
  udac_set_monitor_muted: { args: [PTR, I32], returns: I32 },
  udac_set_monitor_level: { args: [PTR, F64], returns: I32 },
  udac_set_obs_tap: { args: [PTR, I32], returns: I32 },
  udac_record_start: { args: [PTR, PTR, PTR, FFIType.usize], returns: I32 },
  udac_record_stop: { args: [PTR], returns: VOID },
  udac_recording: { args: [PTR], returns: I32 },
  udac_read_meters: { args: [PTR, PTR, I32], returns: I32 },
  udac_read_spectrum: { args: [PTR, I32, PTR, I32, PTR], returns: I32 },
  udac_stats: { args: [PTR, PTR, FFIType.usize], returns: FFIType.usize },
  udac_health: { args: [PTR, PTR, FFIType.usize], returns: FFIType.usize },
  udac_intel_status: { args: [PTR, PTR, FFIType.usize], returns: FFIType.usize },
  udac_events: { args: [PTR, I32, PTR, FFIType.usize], returns: FFIType.usize },
  udac_signal_trace: { args: [PTR, PTR, PTR, FFIType.usize], returns: FFIType.usize },
  udac_apply_suggestion: { args: [PTR, U64], returns: I32 },
  udac_dismiss_suggestion: { args: [PTR, U64], returns: VOID },
  udac_reset_guard: { args: [PTR], returns: VOID },
  udac_obs_drain: { args: [PTR, PTR, I32], returns: I32 },
});

const ENGINE_VERSION = (lib.symbols.udac_engine_version() as unknown as { toString(): string }).toString();
const ABI_VERSION = lib.symbols.udac_abi_version();
if (ABI_VERSION !== 1) {
  throw new Error(`engine ABI version ${ABI_VERSION} != 1 (this daemon speaks ABI 1)`);
}

// ---------------------------------------------------------------------------
// FFI helpers
// ---------------------------------------------------------------------------

const enc = new TextEncoder();
const dec = new TextDecoder();

/** JS string → NUL-terminated buffer pointer safe for the call duration. */
function cstr(s: string): Uint8Array {
  return enc.encode(s + "\0");
}

function readJsonOut(call: (buf: Uint8Array) => number, initialCap = 1 << 16): unknown {
  let buf = new Uint8Array(initialCap);
  let need = call(buf);
  if (need > buf.length) {
    buf = new Uint8Array(need + 64);
    need = call(buf);
  }
  let end = 0;
  while (end < buf.length && buf[end] !== 0) end++;
  const text = dec.decode(buf.subarray(0, end));
  return text.length ? JSON.parse(text) : {};
}

const errBuf = new Uint8Array(512);
function readErr(): string {
  let end = 0;
  while (end < errBuf.length && errBuf[end] !== 0) end++;
  return dec.decode(errBuf.subarray(0, end));
}
errBuf.fill(0);

class EngineHandle {
  handle: number | null = null;
  private meterBuf = new Float64Array(1100);
  private spectrumBuf = new Uint8Array(8192);
  private binHzBuf = new Float64Array(1);
  private obsBuf = new Float32Array(16384);

  create(initialConfig?: string): void {
    if (this.handle) lib.symbols.udac_engine_destroy(this.handle);
    errBuf.fill(0);
    const startJson = initialConfig ? cstr(initialConfig) : new Uint8Array([0]);
    const h = lib.symbols.udac_engine_create(ptr(startJson), ptr(errBuf), errBuf.length) as unknown as number;
    if (!h) throw new Error(readErr() || "engine create failed");
    this.handle = h;
  }

  destroy(): void {
    if (this.handle) {
      lib.symbols.udac_engine_destroy(this.handle);
      this.handle = null;
    }
  }

  get ok(): boolean {
    return this.handle !== null;
  }

  running(): boolean {
    return this.ok && (lib.symbols.udac_engine_running(this.handle) as number) !== 0;
  }

  start(device: string, sampleRate: number, bufferFrames: number): { ok: boolean; error?: string } {
    if (!this.ok) return { ok: false, error: "engine not created" };
    errBuf.fill(0);
    const j = cstr(JSON.stringify({ device, sampleRate, bufferFrames }));
    const r = lib.symbols.udac_engine_start(this.handle, ptr(j), ptr(errBuf), errBuf.length) as number;
    return r !== 0 ? { ok: true } : { ok: false, error: readErr() || "start failed" };
  }

  stop(): void {
    if (this.ok) lib.symbols.udac_engine_stop(this.handle);
  }

  applyConfig(config: unknown): { ok: boolean; error?: string } {
    if (!this.ok) return { ok: false, error: "engine not created" };
    errBuf.fill(0);
    const j = cstr(JSON.stringify(config));
    const r = lib.symbols.udac_apply_config(this.handle, ptr(j), ptr(errBuf), errBuf.length) as number;
    return r !== 0 ? { ok: true } : { ok: false, error: readErr() || "apply failed" };
  }

  applyChannel(id: string, channel: unknown): { ok: boolean; error?: string } {
    if (!this.ok) return { ok: false, error: "engine not created" };
    errBuf.fill(0);
    const cid = cstr(id);
    // null payload = removal (protocol v1); JSON.stringify(null) === "null",
    // which the engine's JSON parser reads as a Json null value.
    const j = cstr(channel === null ? "null" : JSON.stringify(channel));
    const r = lib.symbols.udac_apply_channel(
      this.handle, ptr(cid), ptr(j), ptr(errBuf), errBuf.length
    ) as number;
    return r !== 0 ? { ok: true } : { ok: false, error: readErr() || "applyChannel failed" };
  }

  removeChannel(id: string): { ok: boolean; error?: string } {
    if (!this.ok) return { ok: false, error: "engine not created" };
    errBuf.fill(0);
    const cid = cstr(id);
    const r = lib.symbols.udac_remove_channel(
      this.handle, ptr(cid), ptr(errBuf), errBuf.length
    ) as number;
    return r !== 0 ? { ok: true } : { ok: false, error: readErr() || "removeChannel failed" };
  }

  snapshot(): unknown {
    if (!this.ok) return {};
    return readJsonOut((buf) =>
      lib.symbols.udac_snapshot(this.handle!, ptr(buf), buf.length) as number
    );
  }

  devices(): unknown {
    return readJsonOut((buf) =>
      lib.symbols.udac_enumerate_devices(ptr(buf), buf.length) as number
    );
  }

  assignInput(channelId: string, endpoint: string): { ok: boolean; error?: string } {
    if (!this.ok) return { ok: false, error: "engine not created" };
    errBuf.fill(0);
    const cid = cstr(channelId);
    const ep = cstr(endpoint);
    const r = lib.symbols.udac_assign_input(this.handle, ptr(cid), ptr(ep), ptr(errBuf), errBuf.length) as number;
    return r !== 0 ? { ok: true } : { ok: false, error: readErr() || "assignInput failed" };
  }

  loadFile(channelId: string, path: string): { ok: boolean; error?: string } {
    if (!this.ok) return { ok: false, error: "engine not created" };
    errBuf.fill(0);
    const cid = cstr(channelId);
    const p = cstr(path);
    const r = lib.symbols.udac_load_file(this.handle, ptr(cid), ptr(p), ptr(errBuf), errBuf.length) as number;
    return r !== 0 ? { ok: true } : { ok: false, error: readErr() || "loadFile failed" };
  }

  setMonitorSink(deviceId: string | null): { ok: boolean; error?: string } {
    if (!this.ok) return { ok: false, error: "engine not created" };
    errBuf.fill(0);
    const d = cstr(deviceId ?? "");
    const r = lib.symbols.udac_set_monitor_sink(this.handle, ptr(d), ptr(errBuf), errBuf.length) as number;
    return r !== 0 ? { ok: true } : { ok: false, error: readErr() || "setMonitorSink failed" };
  }

  setMonitorSource(sourceId: string): { ok: boolean; error?: string } {
    if (!this.ok) return { ok: false, error: "engine not created" };
    errBuf.fill(0);
    const s = cstr(sourceId);
    const r = lib.symbols.udac_set_monitor_source(this.handle, ptr(s), ptr(errBuf), errBuf.length) as number;
    return r !== 0 ? { ok: true } : { ok: false, error: readErr() || "setMonitorSource failed" };
  }

  setMonitorMuted(muted: boolean): boolean {
    return this.ok && (lib.symbols.udac_set_monitor_muted(this.handle, muted ? 1 : 0) as number) !== 0;
  }

  setMonitorLevel(db: number): boolean {
    return this.ok && (lib.symbols.udac_set_monitor_level(this.handle, db) as number) !== 0;
  }

  setObsTap(on: boolean): boolean {
    return this.ok && (lib.symbols.udac_set_obs_tap(this.handle, on ? 1 : 0) as number) !== 0;
  }

  recordStart(path: string): { ok: boolean; error?: string } {
    if (!this.ok) return { ok: false, error: "engine not created" };
    errBuf.fill(0);
    const p = cstr(path);
    const r = lib.symbols.udac_record_start(this.handle, ptr(p), ptr(errBuf), errBuf.length) as number;
    return r !== 0 ? { ok: true } : { ok: false, error: readErr() || "recordStart failed" };
  }

  recordStop(): void {
    if (this.ok) lib.symbols.udac_record_stop(this.handle);
  }

  recording(): boolean {
    return this.ok && (lib.symbols.udac_recording(this.handle) as number) !== 0;
  }

  /** Decodes the binary meter frame (layout v1 — see udac_engine.h). */
  readMeters(): Record<string, unknown> | null {
    if (!this.ok) return null;
    const r = lib.symbols.udac_read_meters(this.handle, ptr(this.meterBuf), this.meterBuf.length) as number;
    if (r <= 0) return null;
    const m = this.meterBuf;
    if (m[0] !== 0x55444143 || m[1] !== 1) return null; // "UDAC", layout 1
    const nCh = m[3] | 0, nBus = m[4] | 0, nBands = m[5] | 0, nOut = m[6] | 0;
    let i = 7;
    const ch: number[][] = [];
    for (let c = 0; c < nCh; c++) {
      ch.push([m[i], m[i + 1], m[i + 2], m[i + 3], m[i + 4], m[i + 5], m[i + 6], m[i + 7]]);
      i += 12;
    }
    const bus: number[][] = [];
    for (let b = 0; b < nBus; b++) { bus.push([m[i], m[i + 1]]); i += 2; }
    const band: number[][] = [];
    for (let b = 0; b < nBands; b++) { band.push([m[i], m[i + 1]]); i += 2; }
    const sub = [m[i], m[i + 1], m[i + 2]]; i += 3;
    const master = [m[i], m[i + 1], m[i + 2], m[i + 3], m[i + 4], m[i + 5], m[i + 6]]; i += 7;
    const out: number[][] = [];
    for (let o = 0; o < nOut; o++) { out.push([m[i], m[i + 1]]); i += 2; }
    const stream = [m[i], m[i + 1]]; i += 2;
    return {
      t: m[2],
      nCh, nBus, nBands, nOut,
      ch, bus, band, sub, master, out, stream,
      roomLufs: m[i], streamLufs: m[i + 1], roomTp: m[i + 2], streamTp: m[i + 3],
    };
  }

  readSpectrum(target: number): { binHz: number; data: string } | null {
    if (!this.ok) return null;
    this.binHzBuf.fill(0);
    const n = lib.symbols.udac_read_spectrum(
      this.handle, target, ptr(this.spectrumBuf), this.spectrumBuf.length, ptr(this.binHzBuf)
    ) as number;
    if (n <= 0) return null;
    return {
      binHz: this.binHzBuf[0],
      data: Buffer.from(this.spectrumBuf.subarray(0, n)).toString("base64"),
    };
  }

  stats(): unknown {
    if (!this.ok) return {};
    return readJsonOut((buf) => lib.symbols.udac_stats(this.handle!, ptr(buf), buf.length) as number, 4096);
  }

  health(): unknown {
    if (!this.ok) return {};
    return readJsonOut((buf) => lib.symbols.udac_health(this.handle!, ptr(buf), buf.length) as number, 4096);
  }

  intelStatus(): unknown {
    if (!this.ok) return {};
    return readJsonOut((buf) => lib.symbols.udac_intel_status(this.handle!, ptr(buf), buf.length) as number, 1 << 15);
  }

  events(limit: number): Array<{ ts: number; level: string; message: string }> {
    if (!this.ok) return [];
    const arr = readJsonOut(
      (buf) => lib.symbols.udac_events(this.handle!, limit, ptr(buf), buf.length) as number,
      1 << 15
    ) as Array<{ ts: number; level: string; message: string }>;
    return Array.isArray(arr) ? arr : [];
  }

  signalTrace(channelId: string): unknown {
    if (!this.ok) return {};
    const cid = cstr(channelId);
    return readJsonOut((buf) =>
      lib.symbols.udac_signal_trace(this.handle!, ptr(cid), ptr(buf), buf.length) as number
    );
  }

  applySuggestion(id: number): boolean {
    return this.ok && (lib.symbols.udac_apply_suggestion(this.handle, BigInt(id)) as number) !== 0;
  }

  dismissSuggestion(id: number): void {
    if (this.ok) lib.symbols.udac_dismiss_suggestion(this.handle, BigInt(id));
  }

  resetGuard(): void {
    if (this.ok) lib.symbols.udac_reset_guard(this.handle);
  }

  /** Drains the broadcast tap as interleaved stereo float32 (fresh copy). */
  obsDrain(): Float32Array | null {
    if (!this.ok) return null;
    const frames = lib.symbols.udac_obs_drain(this.handle, ptr(this.obsBuf), this.obsBuf.length >> 1) as number;
    if (frames <= 0) return null;
    return this.obsBuf.slice(0, frames * 2);
  }
}

const engine = new EngineHandle();

// ---------------------------------------------------------------------------
// Persisted state (audio continuity across daemon restarts, ADR-0001).
// Shape v2: { device, sampleRate, bufferFrames, config }. The v1 shape (a
// bare ConsoleConfig) still loads — it predates device persistence.
// ---------------------------------------------------------------------------

interface PersistedState {
  device: string;
  sampleRate: number;
  bufferFrames: number;
  config: unknown | null;
}

function loadPersistedState(): PersistedState {
  try {
    if (existsSync(STATE_PATH)) {
      const parsed = JSON.parse(readFileSync(STATE_PATH, "utf8"));
      if (parsed && typeof parsed === "object" && "config" in parsed && "device" in parsed) {
        return {
          device: typeof parsed.device === "string" ? parsed.device : "",
          sampleRate: Number(parsed.sampleRate) || 48000,
          bufferFrames: Number(parsed.bufferFrames) || 256,
          config: parsed.config ?? null,
        };
      }
      // v1 shape: the file was the bare config.
      return { device: "", sampleRate: 48000, bufferFrames: 256, config: parsed };
    }
  } catch { /* first boot or corrupt state: start fresh */ }
  return { device: "", sampleRate: 48000, bufferFrames: 256, config: null };
}

function persistState(state: PersistedState): void {
  try {
    writeFileSync(STATE_PATH, JSON.stringify(state));
  } catch { /* non-fatal */ }
}

let currentDevice = "";  // "" = the platform default output (engine resolves)
let currentSampleRate = 48000;
let currentBufferFrames = 256;
let currentConfig: unknown = null;
let lastRecordingPath: string | null = null;
let obsArmed = false;

/** Persist the full engine state (authoritative snapshot + device). */
function persistEngineState(): void {
  currentConfig = engine.snapshot();
  persistState({
    device: currentDevice, sampleRate: currentSampleRate,
    bufferFrames: currentBufferFrames, config: currentConfig,
  });
}

/**
 * Debounced persistence for hot-path mutations (applyChannel, removals,
 * input assignment, monitor routing): every change schedules a persist
 * 500 ms later; bursts coalesce into one write. A full `apply` persists
 * immediately (see the command handler).
 */
let persistTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePersist(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistEngineState();
  }, 500);
}

// ---------------------------------------------------------------------------
// obs-bridge producer link (server-to-server; the browser left the audio path)
// ---------------------------------------------------------------------------

type BridgeStatus = {
  link: string; producer: boolean; consumers: number; mp3Listeners: number;
  ringMs: number; sampleRate: number | null; channels: number | null;
};

let bridgeStatus: BridgeStatus = {
  link: "off", producer: false, consumers: 0, mp3Listeners: 0,
  ringMs: 0, sampleRate: null, channels: null,
};
let bridgeWs: WebSocket | null = null;
let bridgeReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let bridgePcmQueue: Int16Array[] = [];
let bridgeQueuedSamples = 0;
const FLUSH_SAMPLES = 2048; // interleaved samples per frame (~21 ms @ 48k)
const MAX_BACKLOG_BYTES = 1_000_000;

function connectBridge(): void {
  if (bridgeWs) return;
  try {
    bridgeWs = new WebSocket(`ws://127.0.0.1:${OBS_BRIDGE_PORT}`);
  } catch {
    bridgeStatus = { ...bridgeStatus, link: "error" };
    return;
  }
  bridgeWs.binaryType = "arraybuffer";
  bridgeWs.onopen = () => {
    bridgeWs?.send(
      JSON.stringify({
        type: "hello-producer",
        sampleRate: currentSampleRate,
        channels: 2,
        ...(OBS_BRIDGE_TOKEN ? { token: OBS_BRIDGE_TOKEN } : {}),
      })
    );
    bridgeStatus = { ...bridgeStatus, link: "open", sampleRate: currentSampleRate, channels: 2 };
  };
  bridgeWs.onmessage = (e) => {
    if (typeof e.data !== "string") return;
    try {
      const msg = JSON.parse(e.data) as Record<string, unknown>;
      if (msg.type === "producer-ok") {
        bridgeStatus = { ...bridgeStatus, producer: true, link: "open" };
      } else if (msg.type === "bridge-status") {
        bridgeStatus = {
          link: bridgeStatus.link === "off" ? "open" : bridgeStatus.link,
          producer: !!msg.producer,
          consumers: Number(msg.consumers) || 0,
          mp3Listeners: Number(msg.mp3Listeners) || 0,
          ringMs: Number(msg.ringMs) || 0,
          sampleRate: bridgeStatus.sampleRate,
          channels: bridgeStatus.channels,
        };
      }
    } catch { /* ignore */ }
  };
  bridgeWs.onerror = () => { bridgeStatus = { ...bridgeStatus, link: "error" }; };
  bridgeWs.onclose = () => {
    bridgeWs = null;
    bridgeStatus = { ...bridgeStatus, link: obsArmed ? "connecting" : "off", producer: false };
    if (obsArmed && !bridgeReconnectTimer) {
      bridgeReconnectTimer = setTimeout(() => {
        bridgeReconnectTimer = null;
        if (obsArmed) connectBridge();
      }, 2000);
    }
  };
}

function disconnectBridge(): void {
  if (bridgeReconnectTimer) {
    clearTimeout(bridgeReconnectTimer);
    bridgeReconnectTimer = null;
  }
  const ws = bridgeWs;
  bridgeWs = null;
  bridgePcmQueue = [];
  bridgeQueuedSamples = 0;
  bridgeStatus = { ...bridgeStatus, link: "off", producer: false };
  try { ws?.close(); } catch { /* noop */ }
}

function sendBridgePcm(chunk: Float32Array): void {
  const ws = bridgeWs;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const pcm = new Int16Array(chunk.length);
  for (let i = 0; i < chunk.length; i++) {
    const s = Math.max(-1, Math.min(1, chunk[i]));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  bridgePcmQueue.push(pcm);
  bridgeQueuedSamples += pcm.length;
  if (bridgeQueuedSamples < FLUSH_SAMPLES) return;
  if (ws.bufferedAmount > MAX_BACKLOG_BYTES) {
    // consumer not keeping up — drop the backlog honestly
    bridgePcmQueue = [];
    bridgeQueuedSamples = 0;
    return;
  }
  const out = new Int16Array(bridgeQueuedSamples);
  let filled = 0;
  for (const part of bridgePcmQueue) { out.set(part, filled); filled += part.length; }
  bridgePcmQueue = [];
  bridgeQueuedSamples = 0;
  ws.send(out.buffer);
}

function setObsArmed(on: boolean): void {
  if (on === obsArmed) return;
  obsArmed = on;
  engine.setObsTap(on);
  if (on) connectBridge(); else disconnectBridge();
}

// ---------------------------------------------------------------------------
// Telemetry (cadences per frozen protocol v1: meters 30 Hz, spectrum ~20 Hz
// per target, stats 2 Hz, intel 4 Hz, events on change, obsBridge 1 Hz while
// armed). A slow client's socket backpressure drops spectra first, then the
// heavy pushes — meters always flow (daemon-side policy, never blocks the
// engine). All telemetry work is skipped entirely while no client is
// connected; the OBS PCM drain is armed-driven and always runs.
// ---------------------------------------------------------------------------

function statePayload() {
  return {
    running: engine.running(),
    device: currentDevice,
    sampleRate: currentSampleRate,
    bufferFrames: currentBufferFrames,
    recording: engine.recording(),
  };
}

let lastEventTs = 0;

function broadcastBackpressured(msg: unknown, kind: "spectrum" | "heavy"): void {
  if (!clients.size) return;
  const s = JSON.stringify(msg);
  // A stalled client's socket buffer grows without bound unless the producer
  // drops. Spectra are the largest, most redundant frames: drop them first
  // (> 512 KB backlog), then the heavy pushes (> 2 MB). Meters/state/ready
  // are tiny and are always sent.
  const limit = kind === "spectrum" ? 512 * 1024 : 2 * 1024 * 1024;
  for (const c of clients) {
    try {
      if (c.getBufferedAmount() > limit) continue;
      c.send(s);
    } catch { /* socket died mid-send; close handler reaps it */ }
  }
}

function broadcast(msg: unknown): void {
  if (!clients.size) return;
  const s = JSON.stringify(msg);
  for (const c of clients) {
    try {
      c.send(s);
    } catch { /* socket died mid-send */ }
  }
}

// Meters: 30 Hz.
setInterval(() => {
  if (!engine.ok || !clients.size) return;
  broadcast({ v: PROTOCOL, ev: "meters", meters: engine.readMeters() });
}, 33);

// Spectra: 20 Hz per target (50 ms).
setInterval(() => {
  if (!engine.ok || !clients.size) return;
  const post = engine.readSpectrum(0);
  if (post) broadcastBackpressured({ v: PROTOCOL, ev: "spectrum", target: 0, binHz: post.binHz, data: post.data }, "spectrum");
  const pre = engine.readSpectrum(1);
  if (pre) broadcastBackpressured({ v: PROTOCOL, ev: "spectrum", target: 1, binHz: pre.binHz, data: pre.data }, "spectrum");
}, 50);

// Intel: 4 Hz (250 ms).
setInterval(() => {
  if (!engine.ok || !clients.size) return;
  broadcastBackpressured({ v: PROTOCOL, ev: "intel", status: engine.intelStatus() }, "heavy");
}, 250);

// Stats + health: 2 Hz (500 ms).
setInterval(() => {
  if (!engine.ok || !clients.size) return;
  broadcastBackpressured({ v: PROTOCOL, ev: "stats", stats: engine.stats(), health: engine.health() }, "heavy");
}, 500);

// Engine events: polled 2 Hz, forwarded only when new.
setInterval(() => {
  if (!engine.ok || !clients.size) return;
  const evs = engine.events(50);
  const fresh = evs.filter((e) => e.ts > lastEventTs);
  if (fresh.length) {
    lastEventTs = fresh[fresh.length - 1].ts;
    broadcastBackpressured({ v: PROTOCOL, ev: "events", events: fresh }, "heavy");
  }
}, 500);

// obsBridge status: 1 Hz while armed.
setInterval(() => {
  if (!obsArmed || !clients.size) return;
  broadcastBackpressured({ v: PROTOCOL, ev: "obsBridge", status: bridgeStatus }, "heavy");
}, 1000);

// OBS PCM forwarding: ~30 Hz drain cadence matches the 21 ms frame flush
// with headroom (audio path stays server-side).
setInterval(() => {
  if (!obsArmed || !engine.ok) return;
  const pcm = engine.obsDrain();
  if (pcm) sendBridgePcm(pcm);
}, 33);

// ---------------------------------------------------------------------------
// WebSocket + HTTP server (protocol v1)
// ---------------------------------------------------------------------------

const clients = new Set<import("bun").ServerWebSocket<unknown>>();

function handleCommand(ws: import("bun").ServerWebSocket<unknown>, msg: Record<string, unknown>): void {
  const { cmd, id } = msg;
  const done = (ok: boolean, result?: unknown, error?: string) =>
    ws.send(JSON.stringify({ v: PROTOCOL, id, ok, result, error }));
  try {
    switch (cmd) {
      case "hello":
        done(true, {
          engineVersion: ENGINE_VERSION, abiVersion: ABI_VERSION, protocol: PROTOCOL,
          ...statePayload(), obsLink: bridgeStatus,
        });
        return;
      case "start": {
        const device = typeof msg.device === "string" ? msg.device : currentDevice;
        const sampleRate = Number(msg.sampleRate) || currentSampleRate;
        const bufferFrames = Number(msg.bufferFrames) || currentBufferFrames;
        const r = engine.start(device, sampleRate, bufferFrames);
        if (r.ok) {
          const st = engine.stats() as { sampleRate?: number };
          const hl = engine.health() as { device?: string };
          currentDevice = typeof hl.device === "string" && hl.device ? hl.device : device;
          currentSampleRate = Number(st.sampleRate) || sampleRate;
          currentBufferFrames = bufferFrames;
          broadcast({ v: PROTOCOL, ev: "state", ...statePayload() });
          persistEngineState();
        }
        done(r.ok, r.ok ? statePayload() : undefined, r.error);
        return;
      }
      case "stop":
        setObsArmed(false);
        engine.stop();
        broadcast({ v: PROTOCOL, ev: "state", ...statePayload() });
        done(true, statePayload());
        return;
      case "apply": {
        const config = msg.config;
        if (typeof config !== "object" || config === null) {
          done(false, undefined, "parse: config must be an object");
          return;
        }
        const r = engine.applyConfig(config);
        if (r.ok) { currentConfig = config; persistEngineState(); }
        done(r.ok, undefined, r.error);
        return;
      }
      case "applyChannel": {
        // channel === null removes the channel (protocol v1 removal semantics).
        if (msg.channel !== null && typeof msg.channel !== "object") {
          done(false, undefined, "parse: channel must be an object or null");
          return;
        }
        const r = engine.applyChannel(String(msg.channelId), msg.channel);
        if (r.ok) schedulePersist();
        done(r.ok, undefined, r.error);
        return;
      }
      case "removeChannel": {
        const r = engine.removeChannel(String(msg.channelId));
        if (r.ok) schedulePersist();
        done(r.ok, undefined, r.error);
        return;
      }
      case "snapshot":
        done(true, { config: engine.snapshot() });
        return;
      case "devices":
        done(true, { devices: engine.devices() });
        return;
      case "assignInput": {
        const r = engine.assignInput(String(msg.channelId), String(msg.endpoint));
        if (r.ok) schedulePersist();
        done(r.ok, undefined, r.error);
        return;
      }
      case "closeInput": {
        // Closing = reassign to the empty endpoint (engine contract).
        const r = engine.assignInput(String(msg.channelId), "");
        if (r.ok) schedulePersist();
        done(r.ok, undefined, r.error);
        return;
      }
      case "loadFile": {
        // Canonical path containment: only existing files inside RECORDINGS_DIR
        // (uploads land there via /upload) are loadable, unless explicitly opted out.
        const requested = String(msg.path ?? "");
        let targetPath: string | null = null;
        if (process.env.UDAC_ENGINE_ALLOW_ANY_PATH === "1") {
          targetPath = resolve(requested);
        } else {
          targetPath = isUnderDir(RECORDINGS_DIR, requested, true);
        }
        if (!targetPath) {
          done(false, undefined, "state: path must be an existing file under the recordings directory (upload via /upload first)");
          return;
        }
        const r = engine.loadFile(String(msg.channelId), targetPath);
        done(r.ok, { path: targetPath }, r.error);
        return;
      }
      case "setMonitorSink": {
        const d = msg.deviceId === null ? null : String(msg.deviceId ?? "");
        const r = engine.setMonitorSink(d);
        done(r.ok, undefined, r.error);
        return;
      }
      case "setMonitorSource": {
        const r = engine.setMonitorSource(String(msg.sourceId ?? "MAIN"));
        if (r.ok) schedulePersist();
        done(r.ok, undefined, r.error);
        return;
      }
      case "setMonitorMuted":
        done(engine.setMonitorMuted(!!msg.muted));
        return;
      case "setMonitorLevel": {
        const db = Number(msg.db);
        if (!Number.isFinite(db)) {
          done(false, undefined, "parse: db must be a finite number");
          return;
        }
        done(engine.setMonitorLevel(db));
        return;
      }
      case "setObsTap": {
        setObsArmed(!!msg.on);
        done(true, { armed: obsArmed, bridge: bridgeStatus });
        return;
      }
      case "recordStart": {
        mkdirSync(RECORDINGS_DIR, { recursive: true });
        let recPath: string | null;
        if (typeof msg.path === "string" && msg.path) {
          recPath = process.env.UDAC_ENGINE_ALLOW_ANY_PATH === "1"
            ? resolve(msg.path)
            : isUnderDir(RECORDINGS_DIR, msg.path, false);
          if (!recPath) {
            done(false, undefined, "state: recording path must stay inside the recordings directory");
            return;
          }
        } else {
          recPath = join(RECORDINGS_DIR, `udac-${new Date().toISOString().replace(/[:.]/g, "-")}.wav`);
        }
        const r = engine.recordStart(recPath);
        if (r.ok) {
          lastRecordingPath = recPath;
          broadcast({ v: PROTOCOL, ev: "state", ...statePayload() });
        }
        done(r.ok, r.ok ? { path: recPath } : undefined, r.error);
        return;
      }
      case "recordStop":
        engine.recordStop();
        broadcast({ v: PROTOCOL, ev: "state", ...statePayload() });
        done(true, { path: lastRecordingPath });
        return;
      case "applySuggestion":
        done(engine.applySuggestion(Number(msg.id)));
        return;
      case "dismissSuggestion":
        engine.dismissSuggestion(Number(msg.id));
        done(true);
        return;
      case "resetGuard":
        engine.resetGuard();
        done(true);
        return;
      case "signalTrace": {
        done(true, { trace: engine.signalTrace(String(msg.channelId ?? "")) });
        return;
      }
      default:
        done(false, undefined, `unknown: command "${String(cmd)}" is not part of protocol v1`);
        return;
    }
  } catch (e) {
    done(false, undefined, `engine: ${(e as Error).message}`);
  }
}

const server = Bun.serve({
  hostname: HOST,
  port: PORT,
  fetch(req: Request, srv: import("bun").Server<undefined>): Response | Promise<Response | undefined> | undefined {
    const url = new URL(req.url);
    const allowedOrigin = isAllowedOrigin(req);
    const corsHeaders: Record<string, string> = {
      ...(allowedOrigin ? { "access-control-allow-origin": allowedOrigin, vary: "Origin" } : {}),
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type, authorization",
    };

    if (req.method === "OPTIONS") {
      if (allowedOrigin === null) return new Response("forbidden origin", { status: 403 });
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    // WebSocket upgrade for any path (the gateway always uses /).
    // Reject cross-site browser origins (CSWSH) and unauthorized tokens.
    if (req.headers.get("upgrade")?.toLowerCase() === "websocket" || url.pathname === "/ws") {
      if (allowedOrigin === null) return new Response("forbidden origin", { status: 403 });
      if (!isAuthorized(req, url)) return new Response("unauthorized", { status: 401 });
      if (srv.upgrade(req)) return;
      return new Response("upgrade failed", { status: 400 });
    }

    if (allowedOrigin === null) {
      return new Response(JSON.stringify({ ok: false, error: "forbidden origin" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    }

    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json", ...corsHeaders },
      });

    if (url.pathname === "/health") {
      return json({
        ok: true,
        engine: ENGINE_VERSION,
        abi: ABI_VERSION,
        protocol: PROTOCOL,
        running: engine.running(),
        ...(isAuthorized(req, url) ? { device: currentDevice } : {}),
      });
    }

    if (!isAuthorized(req, url)) {
      return json({ ok: false, error: "unauthorized" }, 401);
    }

    switch (url.pathname) {
      case "/shutdown":
        if (req.method !== "POST") return json({ ok: false, error: "parse: POST required" }, 405);
        setTimeout(shutdown, 10);
        return json({ ok: true });
      case "/devices":
        return json({ devices: engine.devices() });
      case "/snapshot":
        return json({ config: engine.snapshot() });
      case "/stats":
        return json({ stats: engine.stats(), health: engine.health() });
      case "/intel":
        return json(engine.intelStatus());
      case "/events":
        return json({ events: engine.events(Number(url.searchParams.get("limit")) || 50) });
      case "/trace": {
        const ch = url.searchParams.get("channel") ?? "";
        return json({ trace: engine.signalTrace(ch) });
      }
      case "/config": {
        if (req.method !== "POST") return json({ ok: false, error: "parse: POST required" }, 405);
        return req.json().then((config) => {
          const r = engine.applyConfig(config);
          if (r.ok) { currentConfig = config; persistEngineState(); }
          return r.ok ? json({ ok: true }) : json({ ok: false, error: r.error }, 400);
        }).catch((e) => json({ ok: false, error: `parse: ${(e as Error).message}` }, 400));
      }
      case "/upload": {
        if (req.method !== "POST") return json({ ok: false, error: "parse: POST required" }, 405);
        return (async () => {
          try {
            const form = await req.formData();
            const file = form.get("file");
            if (!(file instanceof File)) return json({ ok: false, error: "parse: multipart field 'file' required" }, 400);
            if (file.size > 64 * 1024 * 1024) return json({ ok: false, error: "parse: file too large (64 MB cap)" }, 400);
            const raw = new Uint8Array(await file.arrayBuffer());
            // Verify RIFF/WAVE magic header (protocol v1: WAV only).
            if (
              raw.length < 12 ||
              raw[0] !== 0x52 || raw[1] !== 0x49 || raw[2] !== 0x46 || raw[3] !== 0x46 ||
              raw[8] !== 0x57 || raw[9] !== 0x41 || raw[10] !== 0x56 || raw[11] !== 0x45
            ) {
              return json({ ok: false, error: "parse: only RIFF/WAVE (.wav) files are accepted" }, 400);
            }
            const dir = join(RECORDINGS_DIR, "uploads");
            mkdirSync(dir, { recursive: true });
            const base = file.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(-80) || "upload.wav";
            const safe = base.toLowerCase().endsWith(".wav") ? base : `${base}.wav`;
            const target = join(dir, `${Date.now()}-${safe}`);
            writeFileSync(target, raw);
            return json({ ok: true, path: target });
          } catch (e) {
            return json({ ok: false, error: `parse: ${(e as Error).message}` }, 400);
          }
        })();
      }
      case "/recording/latest": {
        try {
          let target: string | null = null;
          if (!engine.recording() && lastRecordingPath && existsSync(lastRecordingPath)) {
            target = lastRecordingPath;
          } else {
            const wavs = readdirSync(RECORDINGS_DIR).filter((f) => f.endsWith(".wav")).sort();
            if (wavs.length) target = join(RECORDINGS_DIR, wavs[wavs.length - 1]);
          }
          if (!target) return new Response("no recordings", { status: 404, headers: corsHeaders });
          return new Response(Bun.file(target), {
            headers: { "content-type": "audio/wav", ...corsHeaders },
          });
        } catch {
          return new Response("no recordings", { status: 404, headers: corsHeaders });
        }
      }
      default:
        return json({ ok: false, error: `unknown: route ${url.pathname}` }, 404);
    }
  },
  websocket: {
    open(ws) {
      clients.add(ws);
      ws.send(JSON.stringify({
        v: PROTOCOL, ev: "ready",
        engineVersion: ENGINE_VERSION, abiVersion: ABI_VERSION, protocol: PROTOCOL,
        ...statePayload(), obsLink: bridgeStatus,
      }));
    },
    message(ws, message) {
      if (typeof message !== "string") {
        ws.send(JSON.stringify({ v: PROTOCOL, ev: "unknown", about: "binary frames are not commands" }));
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(message);
      } catch {
        ws.send(JSON.stringify({ v: PROTOCOL, ev: "unknown", about: "invalid JSON" }));
        return;
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        ws.send(JSON.stringify({ v: PROTOCOL, ev: "unknown", about: "message must be a JSON object" }));
        return;
      }
      const msg = parsed as Record<string, unknown>;
      if (msg.v !== PROTOCOL) {
        // Frozen contract: refuse unknown major versions with an error and
        // close the socket (protocol v1 "Versioning").
        ws.send(JSON.stringify({
          v: PROTOCOL, ev: "error",
          error: `protocol version ${JSON.stringify(msg.v)} is not supported (this daemon speaks v1)`,
        }));
        ws.close(1008, "unsupported protocol version");
        return;
      }
      if (typeof msg.cmd !== "string") {
        ws.send(JSON.stringify({ v: PROTOCOL, ev: "unknown", about: "missing cmd" }));
        return;
      }
      handleCommand(ws, msg);
    },
    close(ws) { clients.delete(ws); },
  },
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

const persisted = loadPersistedState();
currentDevice = persisted.device;
currentSampleRate = persisted.sampleRate;
currentBufferFrames = persisted.bufferFrames;
if (persisted.config) {
  try {
    engine.create(JSON.stringify(persisted.config));
    currentConfig = persisted.config;
  } catch (e) {
    console.warn(`engined: failed to restore persisted state (${(e as Error).message}); starting fresh`);
    engine.create();
    currentConfig = null;
  }
} else {
  engine.create();
}

// Audio continuity: restore the last session on boot (safe — restored state
// starts with every source it had; open sources are silent). Empty device =
// the platform default output (the engine resolves it; the virtual fallback
// is logged by the engine itself).
const boot = engine.start(currentDevice, currentSampleRate, currentBufferFrames);
if (boot.ok) {
  const st = engine.stats() as { sampleRate?: number };
  const hl = engine.health() as { device?: string };
  if (typeof hl.device === "string" && hl.device) currentDevice = hl.device;
  if (Number(st.sampleRate) > 0) currentSampleRate = Number(st.sampleRate);
}
console.log(
  `engined: UDAC engine ${ENGINE_VERSION} (ABI ${ABI_VERSION}) on ${HOST}:${PORT} — ` +
  `protocol v${PROTOCOL}, start=${boot.ok ? "ok" : `failed: ${boot.error}`}, ` +
  `state=${currentConfig ? "restored" : "fresh"}`
);

function shutdown() {
  setObsArmed(false);
  engine.stop();
  engine.destroy();
  server.stop();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
