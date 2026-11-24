/**
 * ▸ REMOTE CONTROL PROTOCOL — PHONE ↔ PC CONSOLE.
 *
 * The security model (three strict roles, defense in depth):
 *
 *   PC CONSOLE (HOST)  — sole authority. Owns the audio engine and the state
 *                        store. Re-validates and clamps EVERY command before
 *                        applying it. Never accepts state pushes from phones.
 *   REMOTE HUB (BROKER)— mini-service :3035. Never interprets audio state.
 *                        Enforces pairing, rate limits, payload caps, the
 *                        read-only policy and room membership. Relays only.
 *   PHONE (REMOTE)     — untrusted thin client. Sends typed commands only,
 *                        receives compact snapshots + meter packets.
 *
 * Data flows one way per class:
 *   commands:  phone ──▶ hub ──▶ host (validated TWICE — hub and host)
 *   snapshots: host  ──▶ hub ──▶ phones (compact, no device/graph internals)
 *   meters:    host  ──▶ hub ──▶ phones (12 Hz, dB×10 ints — tiny)
 *
 * A phone NEVER receives hardware device ids, file paths, full graph state or
 * anything it does not strictly need to draw a control surface.
 */

/** The remote-hub mini-service port (reached through the gateway as
 *  `/?XTransformPort=3035` — never a direct URL). */
export const REMOTE_HUB_PORT = 3035;

// ---------------------------------------------------------------------------
// COMMANDS — the complete whitelist a phone may send
// ---------------------------------------------------------------------------

export type RemoteCommand =
  // channel mix law
  | { type: "ch.fader"; ch: string; v: number } // dB −60..+10
  | { type: "ch.pan"; ch: string; v: number } // −1..+1
  | { type: "ch.mute"; ch: string; on: boolean }
  | { type: "ch.solo"; ch: string; on: boolean }
  | { type: "ch.cue"; ch: string | null } // PFL absolute (null = release)
  | { type: "ch.main"; ch: string; on: boolean } // MAIN mix assign
  // channel preamp
  | { type: "ch.gain"; ch: string; db: number } // dB −60..0 (sourceLevel)
  | { type: "ch.pad"; ch: string; on: boolean }
  | { type: "ch.phantom"; ch: string; on: boolean } // host gates to MIC
  | { type: "ch.class"; ch: string; cls: "mic" | "line" | "di" }
  | { type: "ch.hpf"; ch: string; on: boolean }
  | { type: "ch.drive"; ch: string; db: number } // 0..12
  // channel DI box (real transformer isolation stage)
  | { type: "ch.di"; ch: string; on: boolean }
  | { type: "ch.diType"; ch: string; kind: "passive" | "active" }
  | { type: "ch.diLift"; ch: string; on: boolean }
  | { type: "ch.diPad"; ch: string; db: 0 | 15 | 30 }
  // channel AUX sends
  | { type: "ch.send"; ch: string; bus: string; v: number } // dB −60..+6
  | { type: "ch.sendOn"; ch: string; bus: string; on: boolean }
  // buses (MASTER = the MAIN bus fader, exactly like the console surface)
  | { type: "bus.fader"; bus: string; v: number } // dB −60..+10
  | { type: "bus.mute"; bus: string; on: boolean }
  // system
  | { type: "engine.start" }
  | { type: "engine.stop" }
  | { type: "muteAll"; on: boolean }
  | { type: "clearSolo" };

export const REMOTE_COMMAND_TYPES: ReadonlySet<string> = new Set([
  "ch.fader", "ch.pan", "ch.mute", "ch.solo", "ch.cue", "ch.main",
  "ch.gain", "ch.pad", "ch.phantom", "ch.class", "ch.hpf", "ch.drive",
  "ch.di", "ch.diType", "ch.diLift", "ch.diPad",
  "ch.send", "ch.sendOn",
  "bus.fader", "bus.mute",
  "engine.start", "engine.stop", "muteAll", "clearSolo",
]);

// ---------------------------------------------------------------------------
// RANGES — every numeric command is clamped at BOTH the hub and the host
// ---------------------------------------------------------------------------

export const REMOTE_RANGES = {
  fader: { min: -60, max: 10 }, // channel & bus faders
  pan: { min: -1, max: 1 },
  gain: { min: -60, max: 0 },
  drive: { min: 0, max: 12 },
  send: { min: -60, max: 6 },
} as const;

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

/**
 * Strict command guard — the FIRST validation layer (the hub runs an
 * equivalent copy; the host runs this one again before touching the store).
 * Returns a normalized, clamped command or null when malformed.
 */
export function normalizeRemoteCommand(raw: unknown): RemoteCommand | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const type = r.type;
  if (typeof type !== "string" || !REMOTE_COMMAND_TYPES.has(type)) return null;

  switch (type) {
    case "ch.fader":
      return isStr(r.ch) && isNum(r.v) ? { type, ch: r.ch, v: clamp(r.v, REMOTE_RANGES.fader.min, REMOTE_RANGES.fader.max) } : null;
    case "ch.pan":
      return isStr(r.ch) && isNum(r.v) ? { type, ch: r.ch, v: clamp(r.v, REMOTE_RANGES.pan.min, REMOTE_RANGES.pan.max) } : null;
    case "ch.mute":
    case "ch.solo":
    case "ch.main":
    case "ch.pad":
    case "ch.phantom":
    case "ch.hpf":
    case "ch.di":
    case "ch.diLift":
      return isStr(r.ch) && isBool(r.on) ? { type, ch: r.ch, on: r.on } : null;
    case "ch.cue":
      return r.ch === null || isStr(r.ch) ? { type, ch: (r.ch as string | null) ?? null } : null;
    case "ch.gain":
      return isStr(r.ch) && isNum(r.db) ? { type, ch: r.ch, db: clamp(r.db, REMOTE_RANGES.gain.min, REMOTE_RANGES.gain.max) } : null;
    case "ch.drive":
      return isStr(r.ch) && isNum(r.db) ? { type, ch: r.ch, db: clamp(r.db, REMOTE_RANGES.drive.min, REMOTE_RANGES.drive.max) } : null;
    case "ch.class":
      return isStr(r.ch) && (r.cls === "mic" || r.cls === "line" || r.cls === "di") ? { type, ch: r.ch, cls: r.cls } : null;
    case "ch.diType":
      return isStr(r.ch) && (r.kind === "passive" || r.kind === "active") ? { type, ch: r.ch, kind: r.kind } : null;
    case "ch.diPad":
      return isStr(r.ch) && (r.db === 0 || r.db === 15 || r.db === 30) ? { type, ch: r.ch, db: r.db } : null;
    case "ch.send":
      return isStr(r.ch) && isStr(r.bus) && isNum(r.v)
        ? { type, ch: r.ch, bus: r.bus, v: clamp(r.v, REMOTE_RANGES.send.min, REMOTE_RANGES.send.max) }
        : null;
    case "ch.sendOn":
      return isStr(r.ch) && isStr(r.bus) && isBool(r.on) ? { type, ch: r.ch, bus: r.bus, on: r.on } : null;
    case "bus.fader":
      return isStr(r.bus) && isNum(r.v) ? { type, bus: r.bus, v: clamp(r.v, REMOTE_RANGES.fader.min, REMOTE_RANGES.fader.max) } : null;
    case "bus.mute":
      return isStr(r.bus) && isBool(r.on) ? { type, bus: r.bus, on: r.on } : null;
    case "engine.start":
      return { type };
    case "engine.stop":
      return { type };
    case "muteAll":
      return isBool(r.on) ? { type, on: r.on } : null;
    case "clearSolo":
      return { type };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// SNAPSHOT — the compact live state a phone is allowed to see
// ---------------------------------------------------------------------------

export interface RemoteChSnapshot {
  id: string;
  name: string;
  color: string;
  /** mix law */
  fader: number; // dB
  pan: number; // −1..+1
  mute: boolean;
  solo: boolean;
  mainOn: boolean;
  /** preamp quick controls */
  gain: number; // dB
  pad: boolean;
  phantom: boolean;
  cls: "mic" | "line" | "di";
  hpfOn: boolean;
  drive: number; // dB
  /** DI box (real transformer isolation stage) */
  diOn: boolean;
  diType: "passive" | "active";
  diLift: boolean;
  diPad: number; // dB
  /** AUX sends (MAIN excluded) */
  sends: Array<{ bus: string; v: number; on: boolean }>;
}

export interface RemoteBusSnapshot {
  id: string; // MAIN | AUX1..AUX4
  name: string;
  fader: number; // dB
  mute: boolean;
}

export interface RemoteSnapshot {
  rev: number;
  host: string;
  scene: string;
  engine: boolean;
  readOnly: boolean;
  /** PFL-cued channel id (null = monitor on MAIN) */
  cue: string | null;
  channels: RemoteChSnapshot[];
  buses: RemoteBusSnapshot[];
}

export function isRemoteSnapshot(v: unknown): v is RemoteSnapshot {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  return (
    isNum(s.rev) && isStr(s.host) && isStr(s.scene) && isBool(s.engine) &&
    isBool(s.readOnly) && (s.cue === null || typeof s.cue === "string") &&
    Array.isArray(s.channels) && Array.isArray(s.buses)
  );
}

// ---------------------------------------------------------------------------
// METERS — host → phones, 12 Hz, quantized dB×10 ints (compact & private-safe)
// ---------------------------------------------------------------------------

export interface RemoteMeters {
  /** host monotonic timestamp (ms) */
  t: number;
  /** per-channel PEAK in dB×10 (int), same order as the last snapshot's channels */
  ch: number[];
  /** master L/R PEAK in dB×10 (int) */
  m: [number, number];
}

/** dBFS → dB×10 int, floored at −90 dB (quiet sentinel). */
export function peakToDb10(peak: number): number {
  const db = 20 * Math.log10(Math.max(peak, 1e-5)); // ≈ −100 dB floor
  return Math.round(Math.max(db, -90) * 10);
}

/** dB×10 int → dBFS float (phone-side display). */
export function db10ToDb(v: number): number {
  return v / 10;
}

// ---------------------------------------------------------------------------
// RATE LIMITS — mirrored by the hub (its token bucket is the enforcement)
// ---------------------------------------------------------------------------

export const REMOTE_LIMITS = {
  /** commands per second, sustained */
  cmdPerSec: 20,
  /** command burst bucket size */
  cmdBurst: 60,
  /** meter packets from host per second (12 Hz stream) */
  metersHz: 14,
  /** snapshots per second (throttled at the host) */
  snapshotPerSec: 5,
  /** max remotes per host room */
  maxRemotes: 8,
  /** pairing code TTL (ms) */
  codeTtlMs: 10 * 60 * 1000,
  /** failed pair attempts before lockout */
  maxFails: 5,
  /** lockout duration (ms) */
  lockoutMs: 60 * 1000,
  /** host-lost grace before the room closes (socket.io reconnect window) */
  hostGraceMs: 6000,
} as const;

/** 6-digit pairing code generation (crypto-random, no leading-zero bias). */
export function makePairingCode(): string {
  const buf = new Uint32Array(1);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(buf);
    return String(100000 + (buf[0] % 900000));
  }
  return String(100000 + Math.floor(Math.random() * 900000));
}

/** Device name a phone reports (sanitized, bounded). */
export function sanitizeDeviceName(raw: unknown): string {
  const s = typeof raw === "string" ? raw.replace(/[^\w \-.]/g, "").trim().slice(0, 24) : "";
  return s || "REMOTE";
}
