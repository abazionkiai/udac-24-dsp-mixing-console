"use client";
/**
 * CONSOLE STORE — one shared state model for every workspace.
 *
 * PRODUCTION RULES:
 *  - No mock/hardcoded channels. The channel list starts empty and is
 *    populated from LIVE audio input devices (enumerateDevices) — each
 *    channel is named after the input actually assigned to it.
 *  - An unassigned channel is "open": no source node, inactive, meters at
 *    -inf. It becomes active only when a live input, generator or file is
 *    explicitly assigned by the operator.
 *  - Every structural default (buses, master GEQ instance, outputs) uses
 *    neutral functional names; nothing pretends to carry a real signal.
 *
 * Actions mutate state AND immediately drive the real audio engine.
 * The engine is never part of the serialized state (it is a runtime object);
 * scene save/recall serializes the config slice only.
 */
import { create } from "zustand";
import { getEngine } from "@/lib/engine/client";
import {
  defaultIntelligence,
  defaultBroadcastDsp,
  defaultPatchModule,
  type InputDeviceInfo,
  type OutputDeviceInfo,
  type IntelligenceCfg,
  type PatchModule,
  type PatchModuleKind,
  type BroadcastDspParams,
} from "@/lib/engine/types";
import { findPreset } from "@/lib/engine/presets";
import type { BridgeStatus } from "@/lib/obs/types";
import type {
  ChannelParams,
  BusParams,
  CrossoverParams,
  MasterParams,
  SourceType,
  SubParams,
} from "@/lib/engine/types";
import {
  CHANNEL_COLORS,
  deriveChannelName,
  defaultComp,
  defaultPeqBands,
  type ChannelCfg,
  type ConsoleConfig,
  type GeqCfg,
  type LogEntry,
  type ObsMonitorMode,
  type OutputCfg,
  type WorkspaceId,
} from "@/lib/consoleTypes";

let logSeq = 1;

const mkChannel = (
  index: number,
  name: string,
  over: Partial<ChannelCfg> = {}
): ChannelCfg => ({
  id: `ch${index + 1}`,
  name,
  color: CHANNEL_COLORS[index % CHANNEL_COLORS.length],
  source: "open",
  sourceLevel: -12,
  sineFreq: 1000,
  hasFile: false,
  inputDeviceId: null,
  inputLabel: null,
  pad: false,
  phantom48: false,
  driveDb: 0,
  inputClass: "mic",
  instZ: 1000000,
  instPickup: "single",
  instCablePf: 300,
  // ▸DI BOX — defaults: out of circuit, passive iron, no pad, ground LIFTED
  // (isolation on — the reason a DI exists), 50 Hz mains (EU/Africa), THRU
  // jack not yet connected to an amp.
  diOn: false,
  diType: "passive",
  diPadDb: 0,
  diLift: true,
  diMainsHz: 50,
  diThruOn: false,
  // ground-loop test stack — off (engaged from the DI panel when wanted)
  diHumTest: false,
  driveChar: "tube",
  clipGuard: false,
  trim: 0,
  polarity: false,
  delayMs: 0,
  hpfOn: false,
  hpfFreq: 100,
  lpfOn: false,
  lpfFreq: 16000,
  peqOn: true,
  peqBands: defaultPeqBands(),
  compOn: false,
  comp: defaultComp(),
  geqInstanceId: null,
  fader: 0,
  pan: 0,
  mute: false,
  solo: false,
  sends: {},
  sendOns: {},
  mainOn: true,
  ...over,
});

/** Default sends map for the current bus structure (all sends OFF). */
function mkSends(buses: BusParams[]): Record<string, number> {
  return Object.fromEntries(buses.filter((b) => b.id !== "MAIN").map((b) => [b.id, -60]));
}

const mkGeq = (id: string, name: string, over: Partial<GeqCfg> = {}): GeqCfg => ({
  id,
  name,
  bands: new Array(31).fill(0),
  range: 12,
  bypass: false,
  presetId: null,
  presetName: null,
  presetModified: false,
  ...over,
});

// Structural defaults — neutral names only, no fabricated roles or signals.
const DEFAULT_BUSES: BusParams[] = [
  { id: "MAIN", name: "MAIN", fader: 0, mute: false, geqInstanceId: null },
  { id: "AUX1", name: "AUX 1", fader: 0, mute: false, geqInstanceId: null },
  { id: "AUX2", name: "AUX 2", fader: 0, mute: false, geqInstanceId: null },
  { id: "AUX3", name: "AUX 3", fader: 0, mute: false, geqInstanceId: null },
  { id: "AUX4", name: "AUX 4", fader: 0, mute: false, geqInstanceId: null },
];

const DEFAULT_GEQ: GeqCfg[] = [mkGeq("geq-main", "MAIN 31-BAND")];

const DEFAULT_SUB: SubParams = {
  enabled: false,
  freq: 80,
  slope: 24,
  gain: 0,
  polarity: false,
  delayMs: 0,
  rumbleOn: true,
  rumbleHz: 25,
  redirect: false,
  limiterOn: true,
  limiterDb: -6,
};

const DEFAULT_XOVER: CrossoverParams = {
  enabled: false,
  ways: 3,
  points: [110, 1200],
  slope: 24,
  bandGains: [0, 0, 0],
  bandPolarity: [false, false, false],
  bandDelays: [0, 0, 0],
  sub: DEFAULT_SUB,
  inputEqId: null,
};

const DEFAULT_MASTER: MasterParams = {
  monitorSource: "MAIN",
  limiterOn: true,
  limiterCeiling: -2,
  outGain: -6,
  masterGeqId: "geq-main",
};

const DEFAULT_OUTPUTS: OutputCfg[] = [
  { id: "OUT1", name: "OUT 1", source: "MAIN", chain: [], gain: 0, mute: false, delayMs: 0, invert: false, hwDeviceId: null, hwLabel: null },
  { id: "OUT2", name: "OUT 2", source: "MAIN", chain: [], gain: 0, mute: true, delayMs: 0, invert: false, hwDeviceId: null, hwLabel: null },
];

const DEFAULT_INTEL: IntelligenceCfg = defaultIntelligence();

const DEFAULT_BROADCAST: BroadcastDspParams = defaultBroadcastDsp();

/** Serializable console snapshot (config + scene label) for scenes / sync */
export interface SerializedConsole extends ConsoleConfig {
  activeSceneName?: string;
}

export interface ConsoleState {
  // meta
  engineStarted: boolean;
  clientId: string;
  syncRevision: number;
  lastOrigin: string | null;
  activeSceneName: string;

  // live hardware inputs (enumerateDevices — the only source of input names)
  availableInputs: InputDeviceInfo[];
  inputPermission: "unknown" | "granted" | "denied";

  // live hardware outputs + explicit monitor routing (setSinkId)
  availableOutputs: OutputDeviceInfo[];
  /** selected monitor output endpoint; null = follow the OS/browser default */
  monitorOutputId: string | null;
  /** whether the engine supports explicit monitor-sink selection (native: always) */
  outputSinkSupported: boolean;
  /** operator cue switch — local monitor leg silenced (breaks mic loopback/feedback) */
  monitorMuted: boolean;

  // OBS integration
  /** true while the console streams its processed master mix to the bridge */
  obsTapOn: boolean;
  obsLink: BridgeStatus;
  /** broadcast mastering rack — dedicated stream-bus DSP leg (serialized) */
  broadcastDsp: BroadcastDspParams;
  /** OBS audio-monitoring guidance (feedback-loop guard) — operator pref */
  obsMonitorMode: ObsMonitorMode;
  /** designated OBS input for the exclusive audio lock / A/V sync push */
  obsDesignatedInput: string | null;

  // configuration (the serializable console)
  channels: ChannelCfg[];
  buses: BusParams[];
  geqInstances: GeqCfg[];
  crossover: CrossoverParams;
  master: MasterParams;
  outputs: OutputCfg[];
  intelligence: IntelligenceCfg;

  // UI
  workspace: WorkspaceId;
  selectedChannel: string;
  selectedGeq: string;
  selectedOutput: string;
  bank: number;
  /**
   * SHARED PREAMP PIN — when set, the live console's universal preamp surface
   * stays bound to this channel id even as selection moves elsewhere
   * (wrong-channel-edit protection). Rail clicks on the preamp itself always
   * rebind. Runtime UI state — never serialized into scenes/sync.
   */
  preampPinnedTo: string | null;

  // logs
  logs: LogEntry[];

  // ---- actions ----
  startEngine: () => Promise<void>;
  stopEngine: () => void;
  pushLog: (level: LogEntry["level"], source: string, message: string) => void;

  refreshInputs: (requestPermission?: boolean) => Promise<void>;
  assignChannelInput: (channelId: string, deviceId: string | null) => Promise<void>;
  refreshOutputs: () => Promise<void>;
  setMonitorOutput: (deviceId: string | null) => Promise<void>;
  assignOutputDevice: (outputId: string, deviceId: string | null) => void;
  setMonitorMuted: (muted: boolean) => void;
  obsStartFeed: () => void;
  obsStopFeed: () => void;
  /** update the broadcast mastering rack (drives the real DSP chain) */
  updateBroadcastDsp: (patch: Partial<BroadcastDspParams>) => void;
  /** OBS audio-monitoring mode guidance (feedback-loop guard) */
  setObsMonitorMode: (mode: ObsMonitorMode) => void;
  /** designate the OBS input used by the exclusive lock + A/V sync push */
  setObsDesignatedInput: (name: string | null) => void;

  setWorkspace: (w: WorkspaceId) => void;
  selectChannel: (id: string) => void;
  selectGeq: (id: string) => void;
  selectOutput: (id: string) => void;
  setBank: (b: number) => void;
  /** Pin the shared preamp surface to the selected channel (null = unpin / follow selection) */
  togglePreampPin: () => void;
  /** 48 V phantom state change — carries the hardware advisory log */
  setChannelPhantom: (id: string, on: boolean) => void;

  addChannel: () => void;
  removeChannel: (id: string) => void;
  updateChannel: (id: string, patch: Partial<ChannelCfg>, origin?: string) => void;
  /** AUX send ON/OFF assign for a channel (send level untouched) */
  toggleChannelSendOn: (channelId: string, busId: string) => void;
  /** MAIN mix-bus assign — remove / return a channel to the main mix */
  toggleChannelMain: (channelId: string) => void;
  /** PFL — cue a channel pre-fader on the local monitor leg (null releases to MAIN) */
  cueChannel: (channelId: string | null) => void;
  updateChannelComp: (id: string, patch: Partial<ChannelParams["comp"]>) => void;
  updateChannelPeqBand: (id: string, band: number, patch: Partial<ChannelParams["peqBands"][number]>) => void;
  setChannelSource: (id: string, source: SourceType) => void;
  loadChannelFile: (id: string, file: File) => Promise<void>;

  addGeq: (name?: string) => string;
  removeGeq: (id: string) => void;
  renameGeq: (id: string, name: string) => void;
  setGeqBand: (id: string, band: number, gain: number) => void;
  setGeqBands: (id: string, bands: number[]) => void;
  /** Recall a library preset onto an instance — stays ENGAGED until flattened */
  applyGeqPreset: (id: string, preset: { id: string; name: string; bands: number[] }) => void;
  setGeqRange: (id: string, range: 12 | 15) => void;
  setGeqBypass: (id: string, bypass: boolean) => void;
  duplicateGeq: (id: string, name?: string) => string;
  copyGeqTo: (sourceId: string, targetId: string) => void;
  assignGeqToChannel: (channelId: string, geqId: string | null) => void;
  assignGeqToBus: (busId: string, geqId: string | null) => void;
  setMasterGeq: (geqId: string) => void;

  updateBus: (id: string, patch: Partial<BusParams>) => void;
  updateMaster: (patch: Partial<MasterParams>) => void;
  updateCrossover: (patch: Partial<CrossoverParams>) => void;
  updateOutput: (id: string, patch: Partial<OutputCfg>) => void;
  addOutput: () => void;
  removeOutput: (id: string) => void;
  muteAll: (mute: boolean) => void;
  clearSolo: () => void;

  // patch-chain operations (the digital patch-cable layer)
  /** Patch a new series module at the end of an output's chain. */
  insertOutputModule: (outputId: string, kind: PatchModuleKind) => void;
  /** Unpatch a module (its dedicated EQ instance is removed when unused elsewhere). */
  removeOutputModule: (outputId: string, moduleId: string) => void;
  /** Reorder a module within its chain (-1 left / +1 right). */
  moveOutputModule: (outputId: string, moduleId: string, dir: -1 | 1) => void;
  /** Update a module's parameters / bypass. */
  updateOutputModule: (outputId: string, moduleId: string, patch: Partial<PatchModule>) => void;
  /** Patch / unpatch a 31-band EQ instance at the crossover input. */
  patchCrossoverInputEq: (eqId: string | null) => void;

  // signal intelligence (clip guard + level harmonizer)
  updateIntelligence: (patch: Partial<IntelligenceCfg>) => void;
  setChannelAgcEngaged: (channelId: string, engaged: boolean) => void;
  setChannelManualGain: (channelId: string, db: number) => void;
  applyGuardSuggestion: (suggestionId: number) => void;
  dismissGuardSuggestion: (suggestionId: number) => void;
  resetGuardCuts: () => void;

  // audio-law restoration presets (Restore workspace)
  /** preset currently applied (null = operator state) */
  activePresetId: string | null;
  /** console snapshot captured just before the last preset / restore */
  restoreUndo: SerializedConsole | null;
  applyRestorePreset: (presetId: string) => void;
  restoreNeutral: () => void;
  undoRestore: () => void;

  recallConfig: (cfg: Partial<SerializedConsole>, sceneName: string, origin?: string) => void;
  remoteApply: (cfg: Partial<SerializedConsole>, revision: number) => void;
  config: () => ConsoleConfig;
}

function engineApplyAll(cfg: ConsoleConfig, soloRecompute = true) {
  const eng = getEngine();
  if (!eng.isStarted) return;
  eng.buildFromSnapshot({
    channels: cfg.channels,
    buses: cfg.buses,
    geqInstances: cfg.geqInstances,
    crossover: cfg.crossover,
    master: cfg.master,
    outputs: cfg.outputs,
    intelligence: cfg.intelligence,
    broadcastDsp: cfg.broadcastDsp,
  });
  if (soloRecompute) eng.recomputeSolo(cfg.channels);
}

// ---------------------------------------------------------------------------
// Config sanitizer — scene recall / remote sync only ever accepts well-formed
// structural data. Malformed payloads are rejected field-by-field.
// ---------------------------------------------------------------------------
function sanitizeChannels(raw: unknown, buses: BusParams[]): ChannelCfg[] {
  if (!Array.isArray(raw)) return [];
  const out: ChannelCfg[] = [];
  raw.forEach((c, i) => {
    if (!c || typeof c !== "object") return;
    const rec = c as Partial<ChannelCfg> & { sends?: unknown };
    if (typeof rec.id !== "string" || !rec.id) return;
    const sendsIn = (rec.sends && typeof rec.sends === "object" ? rec.sends : {}) as Record<string, unknown>;
    const sends: Record<string, number> = {};
    for (const b of buses) {
      if (b.id === "MAIN") continue;
      const v = sendsIn[b.id];
      sends[b.id] = typeof v === "number" && Number.isFinite(v) ? Math.max(-60, Math.min(10, v)) : -60;
    }
    const base = mkChannel(i, typeof rec.name === "string" && rec.name ? rec.name : "OPEN", { id: rec.id, sends });
    const ch: ChannelCfg = { ...base, ...rec, sends } as ChannelCfg;
    ch.source = ["open", "live", "pink", "white", "sine", "sweep", "file"].includes(ch.source as string)
      ? (ch.source as SourceType)
      : "open";
    ch.inputDeviceId = typeof ch.inputDeviceId === "string" ? ch.inputDeviceId : null;
    ch.inputLabel = typeof ch.inputLabel === "string" ? ch.inputLabel : null;
    // ▸PREAMP fields — booleans coerce strictly, drive clamps to the preamp law
    ch.pad = rec.pad === true;
    ch.phantom48 = rec.phantom48 === true;
    ch.driveDb =
      typeof rec.driveDb === "number" && Number.isFinite(rec.driveDb)
        ? Math.max(0, Math.min(12, rec.driveDb))
        : 0;
    ch.inputClass =
      rec.inputClass === "line" || rec.inputClass === "di" ? rec.inputClass : "mic";
    // ▸PREAMP instrument (Hi-Z) fields — Z-in, pickup model, cable pF
    ch.instZ = (rec.instZ === 470000 || rec.instZ === 220000 || rec.instZ === 47000
      ? rec.instZ
      : 1000000) as ChannelCfg["instZ"];
    ch.instPickup = (["single", "humbucker", "bass", "active", "flat"] as const).includes(
      rec.instPickup as ChannelCfg["instPickup"]
    )
      ? (rec.instPickup as ChannelCfg["instPickup"])
      : "single";
    ch.instCablePf =
      typeof rec.instCablePf === "number" && Number.isFinite(rec.instCablePf)
        ? Math.max(0, Math.min(1200, Math.round(rec.instCablePf)))
        : 300;
    // ▸DI BOX fields — booleans coerce strictly, pad/mains/type validate
    ch.diOn = rec.diOn === true;
    ch.diType = rec.diType === "active" ? "active" : "passive";
    ch.diPadDb = (rec.diPadDb === 15 || rec.diPadDb === 30 ? rec.diPadDb : 0) as ChannelCfg["diPadDb"];
    ch.diLift = rec.diLift !== false; // scenes from before the DI default to LIFT
    ch.diMainsHz = rec.diMainsHz === 60 ? 60 : 50;
    ch.diThruOn = rec.diThruOn === true;
    ch.diHumTest = rec.diHumTest === true;
    ch.driveChar =
      rec.driveChar === "tape" || rec.driveChar === "trans" ? rec.driveChar : "tube";
    ch.clipGuard = rec.clipGuard === true;
    // send assigns — default ON (level −60 keeps unused paths silent)
    const sendOnsIn =
      rec.sendOns && typeof rec.sendOns === "object" ? (rec.sendOns as Record<string, unknown>) : {};
    const sendOns: Record<string, boolean> = {};
    for (const b of buses) {
      if (b.id === "MAIN") continue;
      sendOns[b.id] = sendOnsIn[b.id] !== false;
    }
    ch.sendOns = sendOns;
    // MAIN assign — default true (a channel feeds the mix unless removed)
    ch.mainOn = rec.mainOn !== false;
    // PEQ: 8-band baseline. Legacy 4-band scenes keep their bands and gain
    // the new ones off (matching the engine parser's forward-fill ladder).
    if (!Array.isArray(ch.peqBands) || ch.peqBands.length < 4) {
      ch.peqBands = defaultPeqBands();
    } else if (ch.peqBands.length !== 8) {
      const bands = [...ch.peqBands].slice(0, 8);
      const fresh = defaultPeqBands();
      while (bands.length < 8) bands.push(fresh[bands.length]);
      ch.peqBands = bands;
    }
    if (!ch.comp || typeof ch.comp !== "object") ch.comp = defaultComp();
    ch.fader = Number.isFinite(ch.fader) ? Math.max(-60, Math.min(10, ch.fader)) : 0;
    ch.pan = Number.isFinite(ch.pan) ? Math.max(-1, Math.min(1, ch.pan)) : 0;
    out.push(ch);
  });
  return out;
}

function sanitizeBuses(raw: unknown): BusParams[] {
  if (!Array.isArray(raw)) return DEFAULT_BUSES;
  const out = raw.filter(
    (b): b is BusParams =>
      !!b && typeof b === "object" && typeof (b as BusParams).id === "string" && !!(b as BusParams).id
  );
  // MAIN bus is structural — it must exist
  if (!out.some((b) => b.id === "MAIN")) out.unshift({ id: "MAIN", name: "MAIN", fader: 0, mute: false, geqInstanceId: null });
  return out;
}

function sanitizeGeq(raw: unknown): GeqCfg[] {
  if (!Array.isArray(raw)) return DEFAULT_GEQ;
  const out: GeqCfg[] = [];
  for (const g of raw) {
    if (!g || typeof g !== "object" || typeof (g as GeqCfg).id !== "string") continue;
    const rec = g as GeqCfg;
    const bands =
      Array.isArray(rec.bands) && rec.bands.length === 31 && rec.bands.every((v) => typeof v === "number" && Number.isFinite(v))
        ? rec.bands.map((v) => Math.max(-18, Math.min(18, v)))
        : new Array(31).fill(0);
    out.push({
      id: rec.id,
      name: typeof rec.name === "string" && rec.name ? rec.name : "31-BAND",
      bands,
      range: rec.range === 15 ? 15 : 12,
      bypass: !!rec.bypass,
      presetId: typeof rec.presetId === "string" && rec.presetId ? rec.presetId : null,
      presetName: typeof rec.presetName === "string" && rec.presetName ? rec.presetName : null,
      presetModified: !!rec.presetModified,
    });
  }
  return out.length ? out : DEFAULT_GEQ;
}

function sanitizePatchChain(raw: unknown): PatchModule[] {
  if (!Array.isArray(raw)) return [];
  const out: PatchModule[] = [];
  const seen = new Set<string>();
  for (const m of raw) {
    if (!m || typeof m !== "object") continue;
    const r = m as Partial<PatchModule>;
    if (typeof r.id !== "string" || !r.id || seen.has(r.id)) continue;
    if (r.kind !== "eq" && r.kind !== "delay" && r.kind !== "gain" && r.kind !== "limiter") continue;
    seen.add(r.id);
    const num = (v: unknown, lo: number, hi: number, fb: number) =>
      typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fb;
    out.push({
      id: r.id,
      kind: r.kind,
      eqId: typeof r.eqId === "string" && r.eqId ? r.eqId : null,
      gainDb: num(r.gainDb, -24, 12, 0),
      delayMs: num(r.delayMs, 0, 1000, 0),
      thresholdDb: num(r.thresholdDb, -40, 0, -6),
      bypass: !!r.bypass,
    });
  }
  return out;
}

function sanitizeOutputs(raw: unknown): OutputCfg[] {
  if (!Array.isArray(raw)) return DEFAULT_OUTPUTS;
  const out: OutputCfg[] = [];
  for (const o of raw) {
    if (!o || typeof o !== "object" || typeof (o as OutputCfg).id !== "string") continue;
    const rec = o as OutputCfg;
    out.push({
      id: rec.id,
      name: typeof rec.name === "string" && rec.name ? rec.name : rec.id,
      source: typeof rec.source === "string" && rec.source ? rec.source : "MAIN",
      chain: sanitizePatchChain(rec.chain),
      gain: Number.isFinite(rec.gain) ? Math.max(-60, Math.min(12, rec.gain)) : 0,
      mute: !!rec.mute,
      delayMs: Number.isFinite(rec.delayMs) ? Math.max(0, Math.min(500, rec.delayMs)) : 0,
      invert: !!rec.invert,
      hwDeviceId: typeof rec.hwDeviceId === "string" && rec.hwDeviceId ? rec.hwDeviceId : null,
      hwLabel: typeof rec.hwLabel === "string" && rec.hwLabel ? rec.hwLabel : null,
    });
  }
  return out.length ? out : DEFAULT_OUTPUTS;
}

function sanitizeMaster(raw: unknown, geqIds: string[]): MasterParams {
  const m = (raw && typeof raw === "object" ? raw : {}) as Partial<MasterParams>;
  return {
    monitorSource: typeof m.monitorSource === "string" && m.monitorSource ? m.monitorSource : "MAIN",
    limiterOn: m.limiterOn !== false,
    limiterCeiling: Number.isFinite(m.limiterCeiling) ? Math.max(-24, Math.min(0, m.limiterCeiling!)) : -2,
    outGain: Number.isFinite(m.outGain) ? Math.max(-60, Math.min(12, m.outGain!)) : -6,
    masterGeqId: typeof m.masterGeqId === "string" && geqIds.includes(m.masterGeqId) ? m.masterGeqId : (geqIds[0] ?? ""),
  };
}

function sanitizeIntelligence(raw: unknown): IntelligenceCfg {
  const d = DEFAULT_INTEL;
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<IntelligenceCfg>;
  const num = (v: unknown, lo: number, hi: number, fb: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fb;
  const manual =
    r.manualChannelGain && typeof r.manualChannelGain === "object"
      ? Object.fromEntries(
          Object.entries(r.manualChannelGain as Record<string, unknown>)
            .filter(([, v]) => typeof v === "number" && Number.isFinite(v))
            .map(([k, v]) => [k, Math.max(-24, Math.min(24, v as number))])
        )
      : {};
  return {
    enabled: r.enabled ?? d.enabled,
    mode: r.mode === "manual" ? "manual" : "auto",
    agcOn: r.agcOn ?? d.agcOn,
    agcTargetDb: num(r.agcTargetDb, -40, -3, d.agcTargetDb),
    agcCeilingDb: num(r.agcCeilingDb, -18, -0.5, d.agcCeilingDb),
    agcDeadbandDb: num(r.agcDeadbandDb, 0.5, 6, d.agcDeadbandDb),
    agcResponse: r.agcResponse === "slow" || r.agcResponse === "fast" ? r.agcResponse : "standard",
    agcMaxBoostDb: num(r.agcMaxBoostDb, 0, 36, d.agcMaxBoostDb),
    agcMaxCutDb: num(r.agcMaxCutDb, 0, 24, d.agcMaxCutDb),
    agcExcluded: Array.isArray(r.agcExcluded)
      ? r.agcExcluded.filter((x): x is string => typeof x === "string")
      : [],
    masterAgcOn: r.masterAgcOn ?? d.masterAgcOn,
    guardOn: r.guardOn ?? d.guardOn,
    guardStressDb: num(r.guardStressDb, 2, 12, d.guardStressDb),
    guardStepDb: num(r.guardStepDb, 0.5, 12, d.guardStepDb),
    guardMaxCutDb: num(r.guardMaxCutDb, 0, 30, d.guardMaxCutDb),
    guardReleaseMs: num(r.guardReleaseMs, 500, 30000, d.guardReleaseMs),
    softCeilingOn: r.softCeilingOn ?? d.softCeilingOn,
    manualChannelGain: manual as Record<string, number>,
  };
}

function sanitizeBroadcastDsp(raw: unknown): BroadcastDspParams {
  const d = DEFAULT_BROADCAST;
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<BroadcastDspParams>;
  const num = (v: unknown, lo: number, hi: number, fb: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fb;
  return {
    enabled: r.enabled ?? d.enabled,
    targetLufs: num(r.targetLufs, -30, -9, d.targetLufs),
    speechCompThresholdDb: num(r.speechCompThresholdDb, -32, -8, d.speechCompThresholdDb),
    speechCompRatio: num(r.speechCompRatio, 1, 8, d.speechCompRatio),
    limiterCeilingDb: num(r.limiterCeilingDb, -6, 0, d.limiterCeilingDb),
    lowCutHz: num(r.lowCutHz, 40, 160, d.lowCutHz),
    presenceBoostDb: num(r.presenceBoostDb, -3, 6, d.presenceBoostDb),
    monoSum: !!r.monoSum,
    avSyncOffsetMs: num(r.avSyncOffsetMs, 0, 500, d.avSyncOffsetMs),
  };
}

function sanitizeSub(raw: unknown): SubParams {
  const d = DEFAULT_SUB;
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<SubParams>;
  const num = (v: unknown, lo: number, hi: number, fb: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fb;
  return {
    enabled: !!r.enabled,
    freq: num(r.freq, 30, 150, d.freq),
    slope: [12, 24, 48].includes(r.slope as number) ? (r.slope as SubParams["slope"]) : d.slope,
    gain: num(r.gain, -24, 10, d.gain),
    polarity: !!r.polarity,
    delayMs: num(r.delayMs, 0, 40, d.delayMs),
    rumbleOn: r.rumbleOn ?? d.rumbleOn,
    rumbleHz: num(r.rumbleHz, 15, 40, d.rumbleHz),
    redirect: !!r.redirect,
    limiterOn: r.limiterOn ?? d.limiterOn,
    limiterDb: num(r.limiterDb, -24, 0, d.limiterDb),
  };
}

function sanitizeConfig(cfg: Partial<SerializedConsole> | undefined | null): Partial<SerializedConsole> {
  if (!cfg || typeof cfg !== "object") return {};
  const out: Partial<SerializedConsole> = {};
  const buses = sanitizeBuses(cfg.buses);
  const geq = sanitizeGeq(cfg.geqInstances);
  if (cfg.channels !== undefined) out.channels = sanitizeChannels(cfg.channels, buses);
  if (cfg.buses !== undefined) out.buses = buses;
  if (cfg.geqInstances !== undefined) out.geqInstances = geq;
  if (cfg.outputs !== undefined) out.outputs = sanitizeOutputs(cfg.outputs);
  if (cfg.master !== undefined) out.master = sanitizeMaster(cfg.master, geq.map((g) => g.id));
  if (cfg.intelligence !== undefined) out.intelligence = sanitizeIntelligence(cfg.intelligence);
  if (cfg.broadcastDsp !== undefined) out.broadcastDsp = sanitizeBroadcastDsp(cfg.broadcastDsp);
  if (cfg.crossover && typeof cfg.crossover === "object") {
    const x = cfg.crossover as CrossoverParams;
    const ways = [2, 3, 4].includes(x.ways) ? x.ways : 3;
    const inputEqId =
      typeof x.inputEqId === "string" && geq.map((g) => g.id).includes(x.inputEqId) ? x.inputEqId : null;
    out.crossover = {
      enabled: !!x.enabled,
      ways,
      points: Array.isArray(x.points) && x.points.length === ways - 1 && x.points.every((v) => typeof v === "number") ? x.points : DEFAULT_XOVER.points.slice(0, ways - 1),
      slope: [12, 24, 48].includes(x.slope) ? x.slope : 24,
      bandGains: Array.isArray(x.bandGains) ? x.bandGains.slice(0, ways).map((v) => (Number.isFinite(v) ? v : 0)) : new Array(ways).fill(0),
      bandPolarity: Array.isArray(x.bandPolarity) ? x.bandPolarity.slice(0, ways).map((v) => !!v) : new Array(ways).fill(false),
      bandDelays: Array.isArray(x.bandDelays) ? x.bandDelays.slice(0, ways).map((v) => (Number.isFinite(v) ? v : 0)) : new Array(ways).fill(0),
      sub: sanitizeSub(x.sub),
      inputEqId,
    };
  }
  if (typeof cfg.activeSceneName === "string") out.activeSceneName = cfg.activeSceneName;
  return out;
}

export const useConsole = create<ConsoleState>((set, get) => ({
  engineStarted: false,
  clientId: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `c-${Date.now()}`,
  syncRevision: 0,
  lastOrigin: null,
  activeSceneName: "Live",

  availableInputs: [],
  inputPermission: "unknown",

  availableOutputs: [],
  monitorOutputId: null,
  outputSinkSupported: true,
  monitorMuted: false,

  obsTapOn: false,
  obsLink: { link: "off", producer: false, consumers: 0, mp3Listeners: 0, ringMs: 0, sampleRate: null, channels: null },
  broadcastDsp: DEFAULT_BROADCAST,
  obsMonitorMode: "Monitor Off",
  obsDesignatedInput: null,

  channels: [],
  buses: DEFAULT_BUSES,
  geqInstances: DEFAULT_GEQ,
  crossover: DEFAULT_XOVER,
  master: DEFAULT_MASTER,
  outputs: DEFAULT_OUTPUTS,
  intelligence: DEFAULT_INTEL,

  activePresetId: null,
  restoreUndo: null,

  workspace: "overview",
  selectedChannel: "",
  selectedGeq: "geq-main",
  selectedOutput: "OUT1",
  bank: 0,
  preampPinnedTo: null,

  logs: [{ id: logSeq++, ts: Date.now(), level: "info", source: "system", message: "Console workspace ready — start the audio engine" }],

  startEngine: async () => {
    const eng = getEngine();
    // Store-level idempotency. The daemon may already be running (it
    // auto-starts with restored state — ADR-0001); the surface still needs
    // its wiring pass (log sink, graph apply, device refresh) exactly once.
    if (get().engineStarted) return;
    eng.onLog = (level, msg) => get().pushLog(level, "engine", msg);
    eng.onStateChange = (running) => {
      if (running && !get().engineStarted) set({ engineStarted: true });
      if (!running && get().engineStarted) set({ engineStarted: false });
    };
    try {
      const ok = await eng.start();
      if (!ok) {
        set({ engineStarted: false });
        get().pushLog("error", "engine", "Audio engine daemon (engined :3010) is offline or failed to start");
        return;
      }
      // Hydrate from engined's persisted snapshot (ADR-0001) when the UI starts
      // blank so clicking START ENGINE preserves restored channels instead of wiping them.
      if (get().channels.length === 0) {
        const restored = await eng.fetchSnapshot();
        if (restored && Array.isArray(restored.channels) && restored.channels.length > 0) {
          const clean = sanitizeConfig(restored as Partial<SerializedConsole>);
          set((s) => ({
            channels: clean.channels ?? s.channels,
            buses: clean.buses ?? s.buses,
            geqInstances: clean.geqInstances ?? s.geqInstances,
            crossover: clean.crossover ?? s.crossover,
            master: clean.master ?? s.master,
            outputs: clean.outputs ?? s.outputs,
            intelligence: clean.intelligence ?? s.intelligence,
            broadcastDsp: clean.broadcastDsp ?? s.broadcastDsp,
            selectedChannel: clean.channels?.[0]?.id ?? s.selectedChannel,
            selectedGeq: clean.geqInstances?.some((g) => g.id === s.selectedGeq)
              ? s.selectedGeq
              : (clean.geqInstances?.[0]?.id ?? s.selectedGeq),
          }));
          get().pushLog("info", "engine", `Restored ${get().channels.length} channel(s) from engine daemon state`);
        }
      }
      engineApplyAll(get().config(), false);
      set({ engineStarted: true });
      // enumerate live inputs with permission (engine start is a user gesture),
      // patch one channel per available input, then open the capture streams
      await get().refreshInputs(true);
      // enumerate output endpoints so the operator can route the monitor bus
      // to the real speakers (essential for virtual audio cable setups)
      await get().refreshOutputs();
      // re-apply the operator's monitor endpoint selection on the fresh context
      const sink = get().monitorOutputId;
      if (sink) await getEngine().setMonitorSink(sink);
      // re-apply the operator's cue-switch state on the fresh context
      getEngine().setMonitorMuted(get().monitorMuted);
      engineApplyAll(get().config(), false);
      await getEngine().syncLiveInputs(get().channels);
      get().pushLog("info", "engine", "Runtime graph compiled from console state");
    } catch (e) {
      get().pushLog("error", "engine", `Failed to start audio engine: ${String(e)}`);
    }
  },

  stopEngine: () => {
    // release the OBS feed before the graph disappears
    get().obsStopFeed();
    getEngine().stop();
    set({ engineStarted: false });
  },

  pushLog: (level, source, message) =>
    set((s) => ({
      logs: [...s.logs.slice(-99), { id: logSeq++, ts: Date.now(), level, source, message }],
      syncRevision: s.syncRevision + 1,
    })),

  // -------------------------------------------------------------------------
  // Live input discovery + channel population
  // -------------------------------------------------------------------------
  refreshInputs: async (requestPermission = false) => {
    const eng = getEngine();
    if (requestPermission && eng.isStarted) {
      const granted = await eng.ensureInputPermission();
      set({ inputPermission: granted ? "granted" : "denied" });
      if (!granted) get().pushLog("warn", "inputs", "Microphone permission denied — inputs stay open until granted");
    }
    const devices = await eng.enumerateInputDevices();
    // "default" duplicates a physical endpoint once real ids are exposed
    const devices_ = devices.filter((d) => d.deviceId !== "default" || devices.length === 1);
    set((s) => ({ availableInputs: devices_, inputPermission: s.inputPermission }));

    // populate: one channel per unassigned live input, named from the device
    const s = get();
    const taken = new Set(s.channels.map((c) => c.inputDeviceId).filter((v): v is string => !!v));
    let nextIdx = s.channels.reduce((max, c) => {
      const m = /^ch(\d+)$/.exec(c.id);
      return m ? Math.max(max, Number(m[1])) : max;
    }, s.channels.length);
    const additions: ChannelCfg[] = [];
    for (const d of devices_) {
      if (taken.has(d.deviceId)) continue;
      const idx = nextIdx++;
      additions.push(
        mkChannel(idx, deriveChannelName(d.label, additions.length + 1), {
          source: "live",
          inputDeviceId: d.deviceId,
          inputLabel: d.label,
          sends: mkSends(s.buses),
        })
      );
    }
    if (additions.length === 0) {
      if (devices_.length === 0) get().pushLog("warn", "inputs", "No live audio inputs discovered — all channels stay open");
      return;
    }
    const channels = [...s.channels, ...additions];
    set({
      channels,
      selectedChannel: s.selectedChannel || channels[0].id,
      syncRevision: s.syncRevision + 1,
      lastOrigin: "devices",
    });
    if (getEngine().isStarted) {
      for (const ch of additions) getEngine().addChannel(ch);
      await getEngine().syncLiveInputs(channels);
      get().pushLog("info", "inputs", `${additions.length} live input(s) patched and named from hardware`);
    }
  },

  // -------------------------------------------------------------------------
  // Live output discovery + monitor routing (virtual-cable aware)
  // -------------------------------------------------------------------------
  refreshOutputs: async () => {
    const outs = await getEngine().enumerateOutputDevices();
    // drop OS pseudo-endpoints — the UI renders its own explicit "system default" row
    const outs_ = outs.filter((d) => d.deviceId !== "default" && d.deviceId !== "communications");
    set({ availableOutputs: outs_, outputSinkSupported: getEngine().canSelectSink });
  },

  setMonitorOutput: async (deviceId) => {
    const ok = await getEngine().setMonitorSink(deviceId);
    if (!ok) {
      get().pushLog("warn", "outputs", "Monitor endpoint not applied — the engine keeps the system default output");
      return;
    }
    set((s) => ({ monitorOutputId: deviceId, syncRevision: s.syncRevision + 1 }));
    get().pushLog(
      "info",
      "outputs",
      deviceId
        ? `Monitor bus routed to "${get().availableOutputs.find((d) => d.deviceId === deviceId)?.label ?? deviceId}"`
        : "Monitor bus set to system default output"
    );
  },

  setMonitorMuted: (muted) => {
    getEngine().setMonitorMuted(muted);
    set((s) => ({ monitorMuted: muted, syncRevision: s.syncRevision + 1, lastOrigin: "outputs" }));
    get().pushLog(
      "info",
      "monitor",
      muted
        ? "MONITOR MUTE — local monitor leg silenced (mic loopback / feedback broken). Channel faders, hardware output feeds and the OBS tap are unaffected."
        : "Monitor leg restored — the selected monitor output is live again"
    );
  },

  assignOutputDevice: (outputId, deviceId) => {
    const dev = deviceId ? get().availableOutputs.find((d) => d.deviceId === deviceId) : null;
    if (deviceId && !dev) return; // unknown endpoint — reject silently but honestly
    set((s) => ({
      outputs: s.outputs.map((o) =>
        o.id === outputId ? { ...o, hwDeviceId: dev ? dev.deviceId : null, hwLabel: dev ? dev.label : null } : o
      ),
      syncRevision: s.syncRevision + 1,
      lastOrigin: "outputs",
    }));
    const eng = getEngine();
    if (eng.isStarted) void eng.syncOutputHardware(get().outputs);
    get().pushLog(
      "info",
      "outputs",
      dev
        ? `${outputId} assigned to output endpoint "${dev.label}"`
        : `${outputId} unassigned — hardware feed open (inactive)`
    );
  },

  // -------------------------------------------------------------------------
  // OBS integration — processed master mix → obs-bridge → OBS Studio
  // -------------------------------------------------------------------------
  obsStartFeed: () => {
    const eng = getEngine();
    if (!eng.isStarted) {
      get().pushLog("warn", "obs", "Start the audio engine first — the OBS feed taps the live DSP chain");
      return;
    }
    const rate = eng.sampleRate ?? 48000;
    // The engined daemon is the bridge PRODUCER: the PCM tap is forwarded
    // server-side and the browser left the audio path entirely. The client
    // only mirrors the bridge status the daemon pushes.
    eng.onObsLink = (st) => set({ obsLink: st as BridgeStatus });
    if (!eng.setObsTap(true)) {
      eng.onObsLink = null;
      return;
    }
    set({ obsTapOn: true });
    get().pushLog("info", "obs", `OBS bridge feed live — ${rate} Hz stereo master mix streaming (192 kbps MP3 + browser sources)`);
  },

  obsStopFeed: () => {
    const eng = getEngine();
    eng.setObsTap(false);
    eng.onObsLink = null;
    if (get().obsTapOn) {
      set({ obsTapOn: false, obsLink: { ...get().obsLink, link: "off", producer: false } });
      get().pushLog("info", "obs", "OBS bridge feed stopped — tap released, bridge disconnected");
    }
  },

  updateBroadcastDsp: (patch) => {
    const s = get();
    const next = { ...s.broadcastDsp, ...patch };
    set({ broadcastDsp: next, syncRevision: s.syncRevision + 1, lastOrigin: "obs" });
    getEngine().applyBroadcastDsp(next);
  },

  setObsMonitorMode: (mode) => {
    const s = get();
    if (s.obsMonitorMode === mode) return;
    set({ obsMonitorMode: mode, syncRevision: s.syncRevision + 1, lastOrigin: "obs" });
    if (mode !== "Monitor Off") {
      get().pushLog(
        "warn",
        "obs",
        "OBS monitoring is ON — if the OBS output reaches PA speakers this creates a feedback loop (LOOP RISK)"
      );
    }
  },

  setObsDesignatedInput: (name) => {
    const s = get();
    if (s.obsDesignatedInput === name) return;
    set({ obsDesignatedInput: name, syncRevision: s.syncRevision + 1, lastOrigin: "obs" });
  },

  assignChannelInput: async (channelId, deviceId) => {
    const s = get();
    const ch = s.channels.find((c) => c.id === channelId);
    if (!ch) return;
    if (deviceId) {
      const dev = s.availableInputs.find((d) => d.deviceId === deviceId);
      if (!dev) return;
      const patch: Partial<ChannelCfg> = {
        source: "live",
        inputDeviceId: deviceId,
        inputLabel: dev.label,
        name: deriveChannelName(dev.label, s.channels.indexOf(ch) + 1),
      };
      get().updateChannel(channelId, patch);
      if (getEngine().isStarted) {
        const ok = await getEngine().assignLiveInput(channelId, deviceId);
        const updated = get().channels.find((c) => c.id === channelId);
        if (updated) getEngine().applyChannel(updated, get().channels.some((c) => c.solo));
        get().pushLog(
          ok ? "info" : "error",
          "inputs",
          ok
            ? `Channel ${ch.id.toUpperCase()} assigned to live input "${dev.label}"`
            : `Live input assignment failed for ${ch.id.toUpperCase()}`
        );
      } else {
        get().pushLog("info", "inputs", `Channel ${ch.id.toUpperCase()} staged for live input "${dev.label}"`);
      }
    } else {
      // unassign → open + inactive
      get().updateChannel(channelId, {
        source: "open",
        inputDeviceId: null,
        inputLabel: null,
        name: "OPEN",
      });
      getEngine().closeLiveInput(channelId);
      get().pushLog("info", "inputs", `Channel ${ch.id.toUpperCase()} unassigned — input open (inactive)`);
    }
  },

  setWorkspace: (w) => set((s) => ({ workspace: w, syncRevision: s.syncRevision + 1, lastOrigin: w })),
  selectChannel: (id) => set((s) => ({ selectedChannel: id, syncRevision: s.syncRevision + 1 })),
  selectGeq: (id) => set((s) => ({ selectedGeq: id, syncRevision: s.syncRevision + 1 })),
  selectOutput: (id) => set((s) => ({ selectedOutput: id, syncRevision: s.syncRevision + 1 })),
  setBank: (b) => set((s) => ({ bank: b, syncRevision: s.syncRevision + 1 })),

  togglePreampPin: () =>
    set((s) => ({
      preampPinnedTo: s.preampPinnedTo ? null : s.selectedChannel || null,
      syncRevision: s.syncRevision + 1,
    })),

  setChannelPhantom: (id, on) => {
    const s = get();
    const ch = s.channels.find((c) => c.id === id);
    if (!ch || ch.phantom48 === on) return;
    if (on && ch.inputClass !== "mic" && !(ch.inputClass === "di" && ch.diOn)) {
      get().pushLog(
        "warn",
        "preamp",
        `48 V refused on ${ch.id.toUpperCase()} — phantom power is only valid on MIC inputs or an active DI box`
      );
      return;
    }
    s.updateChannel(id, { phantom48: on });
    if (on) {
      get().pushLog(
        "warn",
        "preamp",
        `48 V engaged on ${ch.id.toUpperCase()} — advisory: phantom power must be supplied by the audio interface hardware`
      );
    } else {
      get().pushLog("info", "preamp", `48 V released on ${ch.id.toUpperCase()}`);
    }
  },

  addChannel: () => {
    const s = get();
    const maxNum = s.channels.reduce((acc, c) => {
      const m = /^ch(\d+)$/i.exec(c.id);
      return m ? Math.max(acc, Number(m[1])) : acc;
    }, s.channels.length);
    const ch = mkChannel(maxNum, "OPEN", { sends: mkSends(s.buses) });
    set({
      channels: [...s.channels, ch],
      selectedChannel: ch.id,
      syncRevision: s.syncRevision + 1,
      lastOrigin: "console",
    });
    const eng = getEngine();
    if (eng.isStarted) {
      eng.addChannel(ch);
      eng.ensureSends(ch, Object.keys(ch.sends));
    }
    get().pushLog("info", "console", `Channel ${ch.id.toUpperCase()} added — open, assign an input to activate`);
  },

  removeChannel: (id) => {
    const s = get();
    if (s.channels.length <= 0) return;
    const channels = s.channels.filter((c) => c.id !== id);
    getEngine().removeChannel(id);
    set({
      channels,
      selectedChannel: channels.some((c) => c.id === s.selectedChannel)
        ? s.selectedChannel
        : (channels[0]?.id ?? ""),
      // a removed channel can never be pinned — release the preamp to follow
      preampPinnedTo: s.preampPinnedTo === id ? null : s.preampPinnedTo,
      syncRevision: s.syncRevision + 1,
      lastOrigin: "console",
    });
  },

  updateChannel: (id, patch) => {
    const s = get();
    const channels = s.channels.map((c) => (c.id === id ? { ...c, ...patch } : c));
    set({ channels, syncRevision: s.syncRevision + 1, lastOrigin: s.workspace });
    const eng = getEngine();
    if (eng.isStarted) {
      const soloActive = channels.some((c) => c.solo);
      const ch = channels.find((c) => c.id === id);
      if (ch) eng.applyChannel(ch, soloActive);
    }
  },

  toggleChannelSendOn: (id, busId) => {
    const ch = get().channels.find((c) => c.id === id);
    if (!ch) return;
    const on = ch.sendOns ? ch.sendOns[busId] !== false : true;
    get().updateChannel(id, { sendOns: { ...(ch.sendOns ?? {}), [busId]: !on } });
    get().pushLog(
      "info",
      "routing",
      `${ch.id.toUpperCase()} · ${busId.toUpperCase()} send ${on ? "OFF" : "ON"} — the send level is kept, only the assign moves`
    );
  },

  toggleChannelMain: (id) => {
    const ch = get().channels.find((c) => c.id === id);
    if (!ch) return;
    const next = ch.mainOn === false;
    get().updateChannel(id, { mainOn: next });
    get().pushLog(
      "info",
      "routing",
      next
        ? `${ch.id.toUpperCase()} assigned to the MAIN mix`
        : `${ch.id.toUpperCase()} removed from the MAIN mix — AUX sends, meters and PFL keep working`
    );
  },

  cueChannel: (id) => {
    const s = get();
    const target = id && s.master.monitorSource !== `PFL:${id}` ? `PFL:${id}` : "MAIN";
    s.updateMaster({ monitorSource: target });
    // force a fresh resolve — the tap node may have been rebuilt since
    getEngine().setMonitorSource(target, true);
    if (!id) return;
    const ch = s.channels.find((c) => c.id === id);
    get().pushLog(
      "info",
      "monitor",
      target === "MAIN"
        ? `PFL released — monitor leg back on the MAIN mix (${ch?.id.toUpperCase() ?? id.toUpperCase()})`
        : `PFL — cueing ${ch?.name.toUpperCase() ?? id.toUpperCase()} pre-fader on the local monitor leg`
    );
  },

  updateChannelComp: (id, patch) => {
    const s = get();
    const channels = s.channels.map((c) =>
      c.id === id ? { ...c, comp: { ...c.comp, ...patch } } : c
    );
    set({ channels, syncRevision: s.syncRevision + 1, lastOrigin: s.workspace });
    const eng = getEngine();
    if (eng.isStarted) {
      const ch = channels.find((c) => c.id === id);
      if (ch) eng.applyChannel(ch, channels.some((c) => c.solo));
    }
  },

  updateChannelPeqBand: (id, band, patch) => {
    const s = get();
    const channels = s.channels.map((c) =>
      c.id === id
        ? {
            ...c,
            peqBands: c.peqBands.map((b, i) => (i === band ? { ...b, ...patch } : b)),
          }
        : c
    );
    set({ channels, syncRevision: s.syncRevision + 1, lastOrigin: s.workspace });
    const eng = getEngine();
    if (eng.isStarted) {
      const ch = channels.find((c) => c.id === id);
      if (ch) eng.applyChannel(ch, channels.some((c) => c.solo));
    }
  },

  setChannelSource: (id, source) => {
    // assigning a built-in generator or test signal replaces any live binding
    const patch: Partial<ChannelCfg> =
      source === "live" || source === "open"
        ? source === "open"
          ? { source, inputDeviceId: null, inputLabel: null, name: "OPEN" }
          : { source }
        : { source, inputDeviceId: null, inputLabel: null };
    get().updateChannel(id, patch);
    if (source === "open") getEngine().closeLiveInput(id);
  },

  loadChannelFile: async (id, file) => {
    const eng = getEngine();
    const ok = await eng.loadChannelFile(id, file);
    if (ok) {
      const s = get();
      const channels = s.channels.map((c) =>
        c.id === id ? { ...c, hasFile: true, source: "file" as const, inputDeviceId: null, inputLabel: null } : c
      );
      set({ channels, syncRevision: s.syncRevision + 1 });
      const ch = channels.find((c) => c.id === id);
      if (ch && eng.isStarted) eng.applyChannel(ch, channels.some((c) => c.solo));
    }
  },

  addGeq: (name) => {
    const s = get();
    const id = `geq-${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
    const inst: GeqCfg = mkGeq(id, name ?? `31-BAND ${s.geqInstances.length + 1}`);
    set({
      geqInstances: [...s.geqInstances, inst],
      selectedGeq: id,
      syncRevision: s.syncRevision + 1,
      lastOrigin: "geq",
    });
    const eng = getEngine();
    if (eng.isStarted) eng.applyGeq(id, inst.bands, inst.bypass);
    get().pushLog("info", "eq-rack", `31-band instance created: ${inst.name}`);
    return id;
  },

  removeGeq: (id) => {
    const s = get();
    if (s.geqInstances.length <= 1) return;
    // detach from all users
    const channels = s.channels.map((c) => (c.geqInstanceId === id ? { ...c, geqInstanceId: null } : c));
    const buses = s.buses.map((b) => (b.geqInstanceId === id ? { ...b, geqInstanceId: null } : b));
    const remaining = s.geqInstances.filter((g) => g.id !== id);
    const master = s.master.masterGeqId === id ? { ...s.master, masterGeqId: remaining[0].id } : s.master;
    // a removed rack unit also un-patches itself from the crossover input and
    // every output chain that references it (no dangling cables)
    const crossover = s.crossover.inputEqId === id ? { ...s.crossover, inputEqId: null } : s.crossover;
    const outputs = s.outputs.map((o) =>
      o.chain.some((m) => m.eqId === id) ? { ...o, chain: o.chain.filter((m) => m.eqId !== id) } : o
    );
    set({
      channels,
      buses,
      geqInstances: remaining,
      master,
      crossover,
      outputs,
      selectedGeq: remaining.some((g) => g.id === s.selectedGeq) ? s.selectedGeq : remaining[0].id,
      syncRevision: s.syncRevision + 1,
      lastOrigin: "geq",
    });
    engineApplyAll(get().config());
    get().pushLog("info", "eq-rack", `31-band instance removed: ${id}`);
  },

  renameGeq: (id, name) => {
    const s = get();
    set({
      geqInstances: s.geqInstances.map((g) => (g.id === id ? { ...g, name } : g)),
      syncRevision: s.syncRevision + 1,
      lastOrigin: "geq",
    });
  },

  setGeqBand: (id, band, gain) => {
    const s = get();
    const inst = s.geqInstances.find((g) => g.id === id);
    if (!inst) return;
    if (inst.bands[band] === gain) return;
    const bands = inst.bands.map((g, i) => (i === band ? gain : g));
    set({
      // hand edit after a preset recall → preset stays engaged but flagged EDITED
      geqInstances: s.geqInstances.map((g) =>
        g.id === id ? { ...g, bands, presetModified: g.presetId ? true : g.presetModified } : g
      ),
      syncRevision: s.syncRevision + 1,
      lastOrigin: "geq",
    });
    const eng = getEngine();
    if (eng.isStarted) eng.applyGeq(id, bands, inst.bypass);
  },

  setGeqBands: (id, bands) => {
    const s = get();
    // a hand-set curve drops the recall state: flat clears it, anything else flags EDITED
    const flat = bands.every((v) => Math.abs(v) < 0.05);
    set({
      geqInstances: s.geqInstances.map((g) =>
        g.id === id
          ? {
              ...g,
              bands,
              presetId: flat ? null : g.presetId,
              presetName: flat ? null : g.presetName,
              presetModified: flat ? false : g.presetId ? true : g.presetModified,
            }
          : g
      ),
      syncRevision: s.syncRevision + 1,
      lastOrigin: "geq",
    });
    const inst = get().geqInstances.find((g) => g.id === id);
    if (inst) getEngine().applyGeq(id, inst.bands, inst.bypass);
  },

  applyGeqPreset: (id, preset) => {
    const s = get();
    const inst = s.geqInstances.find((g) => g.id === id);
    if (!inst) return;
    const bands = preset.bands.map((v) => Math.max(-18, Math.min(18, v)));
    set({
      geqInstances: s.geqInstances.map((g) =>
        g.id === id
          ? { ...g, bands, presetId: preset.id, presetName: preset.name, presetModified: false }
          : g
      ),
      syncRevision: s.syncRevision + 1,
      lastOrigin: "geq",
    });
    getEngine().applyGeq(id, bands, inst.bypass);
    get().pushLog(
      "info",
      "eq-rack",
      `Preset ENGAGED on ${inst.name}: ${preset.name} — curve now active on every path assigned to this instance`
    );
  },

  setGeqRange: (id, range) => {
    const s = get();
    set({
      geqInstances: s.geqInstances.map((g) => (g.id === id ? { ...g, range } : g)),
      syncRevision: s.syncRevision + 1,
      lastOrigin: "geq",
    });
    const inst = get().geqInstances.find((g) => g.id === id);
    if (inst) getEngine().applyGeq(id, inst.bands, inst.bypass, range);
  },

  setGeqBypass: (id, bypass) => {
    const s = get();
    set({
      geqInstances: s.geqInstances.map((g) => (g.id === id ? { ...g, bypass } : g)),
      syncRevision: s.syncRevision + 1,
      lastOrigin: "geq",
    });
    const inst = get().geqInstances.find((g) => g.id === id);
    if (inst) getEngine().applyGeq(id, inst.bands, bypass);
  },

  duplicateGeq: (id) => {
    const s = get();
    const src = s.geqInstances.find((g) => g.id === id);
    if (!src) return "";
    const newId = `geq-${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
    const inst: GeqCfg = { ...src, id: newId, name: `${src.name} COPY`, bands: [...src.bands] };
    set({
      geqInstances: [...s.geqInstances, inst],
      selectedGeq: newId,
      syncRevision: s.syncRevision + 1,
      lastOrigin: "geq",
    });
    const eng = getEngine();
    if (eng.isStarted) eng.applyGeq(newId, inst.bands, inst.bypass);
    get().pushLog("info", "eq-rack", `31-band instance duplicated: ${src.name} → ${inst.name}`);
    return newId;
  },

  copyGeqTo: (sourceId, targetId) => {
    const s = get();
    const src = s.geqInstances.find((g) => g.id === sourceId);
    const dst = s.geqInstances.find((g) => g.id === targetId);
    if (!src || !dst || sourceId === targetId) return;
    set({
      geqInstances: s.geqInstances.map((g) =>
        g.id === targetId
          ? { ...g, bands: [...src.bands], presetId: null, presetName: null, presetModified: false }
          : g
      ),
      syncRevision: s.syncRevision + 1,
      lastOrigin: "geq",
    });
    const eng = getEngine();
    if (eng.isStarted) eng.applyGeq(targetId, src.bands, dst.bypass);
    get().pushLog("info", "eq-rack", `Curve copied: ${src.name} → ${dst.name}`);
  },

  assignGeqToChannel: (channelId, geqId) => {
    get().updateChannel(channelId, { geqInstanceId: geqId });
    const name = get().geqInstances.find((g) => g.id === geqId)?.name;
    get().pushLog(
      "info",
      "eq-rack",
      geqId
        ? `31-band EQ "${name}" inserted on channel ${get().channels.find((c) => c.id === channelId)?.name}`
        : `31-band EQ removed from channel ${get().channels.find((c) => c.id === channelId)?.name}`
    );
  },

  assignGeqToBus: (busId, geqId) => {
    const s = get();
    set({
      buses: s.buses.map((b) => (b.id === busId ? { ...b, geqInstanceId: geqId } : b)),
      syncRevision: s.syncRevision + 1,
      lastOrigin: "geq",
    });
    const bus = get().buses.find((b) => b.id === busId);
    if (bus) getEngine().applyBus(bus);
  },

  setMasterGeq: (geqId) => {
    const s = get();
    set({ master: { ...s.master, masterGeqId: geqId }, syncRevision: s.syncRevision + 1, lastOrigin: "geq" });
    getEngine().applyMaster(get().master);
  },

  updateBus: (id, patch) => {
    const s = get();
    const buses = s.buses.map((b) => (b.id === id ? { ...b, ...patch } : b));
    set({ buses, syncRevision: s.syncRevision + 1, lastOrigin: s.workspace });
    const bus = buses.find((b) => b.id === id);
    if (bus) getEngine().applyBus(bus);
  },

  updateMaster: (patch) => {
    const s = get();
    const master = { ...s.master, ...patch };
    set({ master, syncRevision: s.syncRevision + 1, lastOrigin: s.workspace });
    getEngine().applyMaster(master);
  },

  updateCrossover: (patch) => {
    const s = get();
    const prev = s.crossover;
    const next: CrossoverParams = { ...prev, ...patch };
    set({ crossover: next, syncRevision: s.syncRevision + 1, lastOrigin: s.workspace });
    const eng = getEngine();
    if (!eng.isStarted) return;
    const pa = prev.sub;
    const pb = next.sub;
    const subStructural =
      !pa || !pb ||
      pa.enabled !== pb.enabled ||
      pa.freq !== pb.freq ||
      pa.slope !== pb.slope ||
      pa.rumbleOn !== pb.rumbleOn ||
      pa.rumbleHz !== pb.rumbleHz ||
      pa.redirect !== pb.redirect;
    const structural =
      prev.enabled !== next.enabled ||
      prev.ways !== next.ways ||
      prev.slope !== next.slope ||
      prev.points.join() !== next.points.join() ||
      subStructural;
    if (structural) eng.rebuildCrossover(next);
    else eng.applyCrossoverParams(next);
  },

  updateOutput: (id, patch) => {
    const s = get();
    set({
      outputs: s.outputs.map((o) => (o.id === id ? { ...o, ...patch } : o)),
      syncRevision: s.syncRevision + 1,
      lastOrigin: s.workspace,
    });
    const eng = getEngine();
    if (eng.isStarted) void eng.syncOutputHardware(get().outputs);
  },

  addOutput: () => {
    const s = get();
    const maxNum = s.outputs.reduce((acc, o) => {
      const m = /^OUT(\d+)$/i.exec(o.id);
      return m ? Math.max(acc, Number(m[1])) : acc;
    }, s.outputs.length);
    const n = maxNum + 1;
    set({
      outputs: [
        ...s.outputs,
        { id: `OUT${n}`, name: `OUT ${n}`, source: "MAIN", chain: [], gain: 0, mute: true, delayMs: 0, invert: false, hwDeviceId: null, hwLabel: null },
      ],
      syncRevision: s.syncRevision + 1,
      lastOrigin: "outputs",
    });
    const eng = getEngine();
    if (eng.isStarted) eng.syncOutputHardware(get().outputs);
  },

  removeOutput: (id) => {
    const s = get();
    if (s.outputs.length <= 1) return;
    const removed = s.outputs.find((o) => o.id === id);
    // un-patch every dedicated EQ instance this output's chain owns
    if (removed) {
      for (const m of removed.chain) {
        if (m.kind !== "eq" || !m.eqId) continue;
        const stillUsed =
          get().channels.some((c) => c.geqInstanceId === m.eqId) ||
          get().buses.some((b) => b.geqInstanceId === m.eqId) ||
          get().master.masterGeqId === m.eqId ||
          get().crossover.inputEqId === m.eqId ||
          get().outputs.some((o) => o.id !== id && o.chain.some((x) => x.eqId === m.eqId));
        if (!stillUsed && get().geqInstances.length > 1) get().removeGeq(m.eqId);
      }
    }
    const fresh = get();
    set({ outputs: fresh.outputs.filter((o) => o.id !== id), syncRevision: fresh.syncRevision + 1, lastOrigin: "outputs" });
    const eng = getEngine();
    if (eng.isStarted) eng.syncOutputHardware(get().outputs);
  },

  // -------------------------------------------------------------------------
  // PATCH CHAIN — the digital patch-cable layer. Patching a module into an
  // output chain creates REAL DSP in the engine (an EQ module brings its own
  // dedicated 31-band instance into the rack — exactly like patching a
  // physical unit into a signal path with a cable).
  // -------------------------------------------------------------------------
  insertOutputModule: (outputId, kind) => {
    const s = get();
    const out = s.outputs.find((o) => o.id === outputId);
    if (!out) return;
    let eqId: string | null = null;
    if (kind === "eq") {
      // a dedicated rack unit materializes for this position — its curve is
      // edited live from the 31-BAND EQ workspace like any other instance
      eqId = get().addGeq(`${out.name} EQ`);
    }
    const mod = defaultPatchModule(kind, eqId);
    const fresh = get();
    set({
      outputs: fresh.outputs.map((o) => (o.id === outputId ? { ...o, chain: [...o.chain, mod] } : o)),
      syncRevision: fresh.syncRevision + 1,
      lastOrigin: "routing",
    });
    const eng = getEngine();
    if (eng.isStarted) void eng.syncOutputHardware(get().outputs);
    get().pushLog(
      "info",
      "patch",
      `${out.name}: ${kind === "eq" ? "31-band EQ" : kind.toUpperCase()} patched into the signal chain`
    );
  },

  removeOutputModule: (outputId, moduleId) => {
    const s = get();
    const out = s.outputs.find((o) => o.id === outputId);
    if (!out) return;
    const mod = out.chain.find((m) => m.id === moduleId);
    const chain = out.chain.filter((m) => m.id !== moduleId);
    set({
      outputs: s.outputs.map((o) => (o.id === outputId ? { ...o, chain } : o)),
      syncRevision: s.syncRevision + 1,
      lastOrigin: "routing",
    });
    // un-patch the module's dedicated EQ instance when nothing else uses it
    if (mod?.kind === "eq" && mod.eqId) {
      const stillUsed =
        get().channels.some((c) => c.geqInstanceId === mod.eqId) ||
        get().buses.some((b) => b.geqInstanceId === mod.eqId) ||
        get().master.masterGeqId === mod.eqId ||
        get().crossover.inputEqId === mod.eqId ||
        get().outputs.some((o) => o.chain.some((m) => m.eqId === mod.eqId));
      if (!stillUsed && get().geqInstances.length > 1) {
        get().removeGeq(mod.eqId); // full engine rebuild — chain state already updated
        get().pushLog("info", "patch", `${out.name}: module unpatched and its EQ instance returned to the rack`);
        return;
      }
    }
    const eng = getEngine();
    if (eng.isStarted) void eng.syncOutputHardware(get().outputs);
    get().pushLog("info", "patch", `${out.name}: module unpatched — cable removed`);
  },

  moveOutputModule: (outputId, moduleId, dir) => {
    const s = get();
    const out = s.outputs.find((o) => o.id === outputId);
    if (!out) return;
    const i = out.chain.findIndex((m) => m.id === moduleId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= out.chain.length) return;
    const chain = [...out.chain];
    const [m] = chain.splice(i, 1);
    chain.splice(j, 0, m);
    set({
      outputs: s.outputs.map((o) => (o.id === outputId ? { ...o, chain } : o)),
      syncRevision: s.syncRevision + 1,
      lastOrigin: "routing",
    });
    const eng = getEngine();
    if (eng.isStarted) void eng.syncOutputHardware(get().outputs);
  },

  updateOutputModule: (outputId, moduleId, patch) => {
    const s = get();
    set({
      outputs: s.outputs.map((o) =>
        o.id === outputId
          ? { ...o, chain: o.chain.map((m) => (m.id === moduleId ? { ...m, ...patch } : m)) }
          : o
      ),
      syncRevision: s.syncRevision + 1,
      lastOrigin: "routing",
    });
    const eng = getEngine();
    if (eng.isStarted) void eng.syncOutputHardware(get().outputs);
  },

  patchCrossoverInputEq: (eqId) => {
    const s = get();
    const prev = s.crossover.inputEqId;
    set({
      crossover: { ...s.crossover, inputEqId: eqId },
      syncRevision: s.syncRevision + 1,
      lastOrigin: "routing",
    });
    const eng = getEngine();
    if (eng.isStarted) eng.applyCrossoverParams(get().crossover);
    const name = eqId ? (s.geqInstances.find((g) => g.id === eqId)?.name ?? eqId) : null;
    if (eqId && eqId !== prev) {
      get().pushLog("info", "patch", `31-band EQ "${name}" patched at the CROSSOVER input (MAIN → EQ → split)`);
    } else if (!eqId && prev) {
      get().pushLog("info", "patch", "Crossover input EQ unpatched — MAIN feeds the split directly");
    }
  },

  muteAll: (mute) => {
    const s = get();
    const channels = s.channels.map((c) => ({ ...c, mute }));
    set({ channels, syncRevision: s.syncRevision + 1, lastOrigin: "system" });
    const eng = getEngine();
    if (eng.isStarted) eng.recomputeSolo(channels);
    get().pushLog("warn", "system", mute ? "MUTE ALL engaged — all channels muted" : "MUTE ALL released");
  },

  clearSolo: () => {
    const s = get();
    if (!s.channels.some((c) => c.solo)) return;
    const channels = s.channels.map((c) => ({ ...c, solo: false }));
    set({ channels, syncRevision: s.syncRevision + 1, lastOrigin: "system" });
    const eng = getEngine();
    if (eng.isStarted) eng.recomputeSolo(channels);
    get().pushLog("info", "system", "All solos cleared");
  },

  // -------------------------------------------------------------------------
  // Signal intelligence — clip guard + level harmonizer
  // -------------------------------------------------------------------------
  updateIntelligence: (patch) => {
    const intelligence = { ...get().intelligence, ...patch };
    set({ intelligence, syncRevision: get().syncRevision + 1, lastOrigin: "intelligence" });
    getEngine().applyIntelligence(intelligence);
  },

  setChannelAgcEngaged: (channelId, engaged) => {
    const cur = get().intelligence.agcExcluded;
    const next = engaged ? cur.filter((x) => x !== channelId) : [...new Set([...cur, channelId])];
    get().updateIntelligence({ agcExcluded: next });
    const ch = get().channels.find((c) => c.id === channelId);
    get().pushLog(
      "info",
      "intelligence",
      `${ch?.name ?? channelId.toUpperCase()} — level harmonizer ${engaged ? "engaged" : "bypassed"}`
    );
  },

  setChannelManualGain: (channelId, db) => {
    get().updateIntelligence({
      manualChannelGain: { ...get().intelligence.manualChannelGain, [channelId]: Math.max(-24, Math.min(24, db)) },
    });
  },

  applyGuardSuggestion: (suggestionId) => {
    const eng = getEngine();
    const sug = eng.getIntelligenceStatus().master.suggestions.find((s) => s.id === suggestionId);
    if (!sug) return;
    if (sug.kind === "channel" && sug.channelId) {
      // channel suggestions trim the operator's manual make-up gain
      const cur = get().intelligence.manualChannelGain[sug.channelId] ?? 0;
      get().setChannelManualGain(sug.channelId, cur - sug.cutDb);
      eng.dismissSuggestion(suggestionId);
    } else {
      eng.applySuggestion(suggestionId);
    }
    get().pushLog(
      "info",
      "intelligence",
      `Operator applied guard suggestion — −${sug.cutDb.toFixed(1)} dB ${
        sug.kind === "broadband" ? "master trim" : sug.kind === "channel" ? "channel trim" : "band cut"
      }`
    );
  },

  dismissGuardSuggestion: (suggestionId) => {
    getEngine().dismissSuggestion(suggestionId);
  },

  resetGuardCuts: () => {
    getEngine().resetGuard();
  },

  // -------------------------------------------------------------------------
  // Audio-law restoration presets — reset the whole output to a known
  // professional state. Routing, device assignments, mutes, solos, pans,
  // fader balances and sends are intentionally preserved: a restoration
  // repairs tone, dynamics and level staging, never the operator's mix.
  // -------------------------------------------------------------------------
  applyRestorePreset: (presetId) => {
    const preset = findPreset(presetId);
    if (!preset) return;
    const s = get();
    const undo: SerializedConsole = { ...s.config(), activeSceneName: s.activeSceneName };
    const channels = s.channels.map((c) => ({
      ...c,
      trim: 0,
      hpfOn: preset.channel.hpfOn,
      hpfFreq: preset.channel.hpfFreq,
      lpfOn: false,
      peqOn: true,
      peqBands: defaultPeqBands(),
      compOn: preset.channel.compOn,
      comp: { ...preset.channel.comp },
    }));
    const masterGeqId = s.master.masterGeqId;
    const geqInstances = s.geqInstances.map((g) =>
      g.id === masterGeqId
        ? { ...g, bands: [...preset.geqBands], bypass: false, presetId: null, presetName: preset.name, presetModified: false }
        : { ...g, bands: new Array(31).fill(0), bypass: false, presetId: null, presetName: null, presetModified: false }
    );
    const master = {
      ...s.master,
      limiterOn: preset.master.limiterOn,
      limiterCeiling: preset.master.limiterCeiling,
      outGain: preset.master.outGain,
    };
    const intelligence: IntelligenceCfg = {
      ...defaultIntelligence(),
      ...preset.intelligence,
      manualChannelGain: {},
    };
    set({
      channels,
      geqInstances,
      master,
      intelligence,
      activePresetId: presetId,
      restoreUndo: undo,
      syncRevision: s.syncRevision + 1,
      lastOrigin: "restore",
    });
    engineApplyAll(get().config());
    get().pushLog(
      "info",
      "restore",
      `Reference preset applied: ${preset.name} [${preset.badge}] — EQ curve, channel HPF/dynamics, master ceiling and intelligence posture restored`
    );
  },

  restoreNeutral: () => {
    const s = get();
    const undo: SerializedConsole = { ...s.config(), activeSceneName: s.activeSceneName };
    const channels = s.channels.map((c) => ({
      ...c,
      trim: 0,
      hpfOn: false,
      hpfFreq: 100,
      lpfOn: false,
      lpfFreq: 16000,
      peqOn: true,
      peqBands: defaultPeqBands(),
      compOn: false,
      comp: defaultComp(),
    }));
    const geqInstances = s.geqInstances.map((g) => ({
      ...g,
      bands: new Array(31).fill(0),
      bypass: false,
      presetId: null,
      presetName: null,
      presetModified: false,
    }));
    const safeMasterGeqId = geqInstances.some((g) => g.id === s.master.masterGeqId)
      ? s.master.masterGeqId
      : (geqInstances[0]?.id ?? "");
    set({
      channels,
      geqInstances,
      crossover: DEFAULT_XOVER,
      master: { ...DEFAULT_MASTER, masterGeqId: safeMasterGeqId },
      intelligence: { ...defaultIntelligence(), manualChannelGain: {} },
      activePresetId: null,
      restoreUndo: undo,
      syncRevision: s.syncRevision + 1,
      lastOrigin: "restore",
    });
    engineApplyAll(get().config());
    get().pushLog(
      "warn",
      "restore",
      "FULL SYSTEM RESTORE — EQ curves, channel processing, level staging and intelligence returned to reference neutral (mutes, solos, routing and device assignments preserved)"
    );
  },

  undoRestore: () => {
    const s = get();
    if (!s.restoreUndo) return;
    const undo = s.restoreUndo;
    set({ activePresetId: null, restoreUndo: null });
    get().recallConfig(undo, undo.activeSceneName ?? "Live", "restore");
    get().pushLog("info", "restore", "Preset application undone — console returned to the state captured before the restore");
  },

  recallConfig: (cfg, sceneName, origin) => {
    const clean = sanitizeConfig(cfg);
    set((s) => ({
      channels: clean.channels ?? s.channels,
      buses: clean.buses ?? s.buses,
      geqInstances: clean.geqInstances ?? s.geqInstances,
      crossover: clean.crossover ?? s.crossover,
      master: clean.master ?? s.master,
      outputs: clean.outputs ?? s.outputs,
      intelligence: clean.intelligence ?? s.intelligence,
      broadcastDsp: clean.broadcastDsp ?? s.broadcastDsp,
      activeSceneName: sceneName,
      selectedChannel:
        clean.channels && clean.channels.length
          ? clean.channels.some((c) => c.id === s.selectedChannel)
            ? s.selectedChannel
            : clean.channels[0].id
          : "",
      selectedGeq: clean.geqInstances?.some((g) => g.id === s.selectedGeq)
        ? s.selectedGeq
        : (clean.geqInstances?.[0]?.id ?? s.selectedGeq),
      syncRevision: s.syncRevision + 1,
      lastOrigin: origin ?? "scenes",
    }));
    engineApplyAll(get().config(), false);
    void getEngine().syncLiveInputs(get().channels);
    get().pushLog("info", "scenes", `Scene recalled: ${sceneName}`);
  },

  remoteApply: (cfg, revision) => {
    const clean = sanitizeConfig(cfg);
    set((s) => ({
      channels: clean.channels ?? s.channels,
      buses: clean.buses ?? s.buses,
      geqInstances: clean.geqInstances ?? s.geqInstances,
      crossover: clean.crossover ?? s.crossover,
      master: clean.master ?? s.master,
      outputs: clean.outputs ?? s.outputs,
      intelligence: clean.intelligence ?? s.intelligence,
      broadcastDsp: clean.broadcastDsp ?? s.broadcastDsp,
      activeSceneName: clean.activeSceneName ?? s.activeSceneName,
      syncRevision: Math.max(revision, s.syncRevision),
    }));
    engineApplyAll(get().config(), false);
    void getEngine().syncLiveInputs(get().channels);
  },

  config: () => {
    const s = get();
    return {
      channels: s.channels,
      buses: s.buses,
      geqInstances: s.geqInstances,
      crossover: s.crossover,
      master: s.master,
      outputs: s.outputs,
      intelligence: s.intelligence,
      broadcastDsp: s.broadcastDsp,
    };
  },
}));

/** Selector helper: channels with solo state computed */
export function selectEffectiveFaders(s: ConsoleState): Record<string, number> {
  const soloActive = s.channels.some((c) => c.solo);
  const out: Record<string, number> = {};
  for (const c of s.channels) out[c.id] = c.mute || (soloActive && !c.solo) ? -Infinity : c.fader;
  return out;
}
