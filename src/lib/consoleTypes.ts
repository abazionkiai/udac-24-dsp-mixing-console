/**
 * Shared console configuration types — the single source of truth schema
 * used by the Zustand store, the signal-graph model, and persistence.
 */
import type {
  ChannelParams,
  BusParams,
  CrossoverParams,
  MasterParams,
  IntelligenceCfg,
  PatchModule,
  PatchModuleKind,
  BroadcastDspParams,
} from "@/lib/engine/types";

export type { IntelligenceCfg, PatchModule, PatchModuleKind, BroadcastDspParams } from "@/lib/engine/types";

/** Channel strip configuration (engine params + console identity) */
export interface ChannelCfg extends ChannelParams {
  color: string;
}

/** Re-exported for workspace UIs */
export type { InputDeviceInfo } from "@/lib/engine/types";

/**
 * Derive a console channel name from a live input's device label.
 * Strips parentheticals, transport keywords and punctuation, truncates to 16
 * chars. Falls back to a neutral INPUT n name when nothing usable remains.
 */
export function deriveChannelName(label: string, index: number): string {
  const cleaned = label
    .replace(/\([^)]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\b(default|communications|built[- ]?in|internal|microphone of|virtual)\b/gi, " ")
    .replace(/[^A-Za-z0-9+\- ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase()
    .slice(0, 16)
    .trim();
  return cleaned || `INPUT ${index}`;
}

/** A 31-band graphic EQ instance in the EQ rack */
export interface GeqCfg {
  id: string;
  name: string;
  /** 31 band gains in dB (ISO 1/3-octave) */
  bands: number[];
  /** fader range: ±12 or ±15 dB */
  range: 12 | 15;
  bypass: boolean;
  /**
   * PRESET ENGAGEMENT — set when a library preset is recalled. The preset stays
   * visibly ENGAGED (green) until the curve is flattened; hand edits switch the
   * display to EDITED (yellow) instead of silently dropping the recall state.
   */
  presetId: string | null;
  presetName: string | null;
  /** true once bands were hand-edited after the preset was engaged */
  presetModified: boolean;
}

/** Logical output patch point — source + patched chain + hardware endpoint */
export interface OutputCfg {
  id: string;
  name: string;
  source: string; // MAIN | AUXn | BAND:i | SUB
  /** serial processing modules patched between the source and the output stage */
  chain: PatchModule[];
  gain: number; // dB
  mute: boolean;
  delayMs: number;
  invert: boolean;
  /** hardware output endpoint assigned by the operator (null = open, no feed) */
  hwDeviceId: string | null;
  /** endpoint label captured at assignment time — display fallback only */
  hwLabel: string | null;
}

/** Signal intelligence runtime configuration is re-exported above */

export interface ConsoleConfig {
  channels: ChannelCfg[];
  buses: BusParams[];
  geqInstances: GeqCfg[];
  crossover: CrossoverParams;
  master: MasterParams;
  outputs: OutputCfg[];
  intelligence: IntelligenceCfg;
  /** broadcast mastering rack — the dedicated OBS / stream-bus DSP leg */
  broadcastDsp: BroadcastDspParams;
}

/** OBS control preferences (durable operator prefs, not audio graph state) */
export type ObsMonitorMode = "Monitor Off" | "Monitor Only" | "Monitor and Output";

export type WorkspaceId =
  | "overview"
  | "console"
  | "channel"
  | "geq"
  | "dynamics"
  | "intelligence"
  | "restore"
  | "routing"
  | "crossover"
  | "analyzer"
  | "outputs"
  | "devices"
  | "obs"
  | "scenes"
  | "hardware";

export const WORKSPACES: Array<{ id: WorkspaceId; label: string; hint: string }> = [
  { id: "overview", label: "Overview", hint: "System health and signal summary" },
  { id: "console", label: "Live Console", hint: "Channel strips, faders, meters" },
  { id: "channel", label: "Channel", hint: "Selected channel processing" },
  { id: "geq", label: "31-Band EQ", hint: "Main graphic EQ rack — multi-channel" },
  { id: "dynamics", label: "Dynamics", hint: "Compressors, limiters, GR" },
  { id: "intelligence", label: "Intelligence", hint: "Clip guard — smart frequency cutout · level harmonizer — weak-signal compensation" },
  { id: "restore", label: "Restore", hint: "Audio-law presets — reset the whole output to clean, clear, balanced sound" },
  { id: "routing", label: "Routing", hint: "Patchbay and signal trace" },
  { id: "crossover", label: "Crossover", hint: "Speaker management" },
  { id: "analyzer", label: "Analyzer", hint: "RTA, spectrogram, meters" },
  { id: "outputs", label: "Outputs", hint: "Output patch and recording" },
  { id: "devices", label: "Devices", hint: "Hardware and virtual sources" },
  { id: "obs", label: "OBS Stream", hint: "OBS Studio control — scenes, stream transport, broadcast mastering rack, OBS audio mixer" },
  { id: "scenes", label: "Scenes", hint: "Snapshots and presets" },
  { id: "hardware", label: "Hardware", hint: "UHAC-24 interface build guide + schematics" },
];

export interface LogEntry {
  id: number;
  ts: number;
  level: "info" | "warn" | "error";
  source: string;
  message: string;
}

export const CHANNEL_COLORS = [
  "#f5a623",
  "#fb923c",
  "#facc15",
  "#34d17b",
  "#2dd4bf",
  "#e879a9",
  "#a3e635",
  "#f87171",
  "#c084fc",
  "#94a3b8",
  "#f5a623",
  "#fb923c",
  "#facc15",
  "#34d17b",
  "#2dd4bf",
  "#e879a9",
];

export function defaultPeqBands() {
  // 8-band parametric baseline (production prompt). The first four match the
  // legacy 4-band defaults so old scenes look identical; bands 5-8 fill the
  // gaps (engine parser uses the same ladder for absent bands).
  return [
    { on: false, type: "peaking" as const, freq: 100, gain: 0, q: 1 },
    { on: false, type: "peaking" as const, freq: 400, gain: 0, q: 1 },
    { on: false, type: "peaking" as const, freq: 1600, gain: 0, q: 1 },
    { on: false, type: "peaking" as const, freq: 6300, gain: 0, q: 1 },
    { on: false, type: "peaking" as const, freq: 200, gain: 0, q: 1 },
    { on: false, type: "peaking" as const, freq: 800, gain: 0, q: 1 },
    { on: false, type: "peaking" as const, freq: 3150, gain: 0, q: 1 },
    { on: false, type: "peaking" as const, freq: 12500, gain: 0, q: 1 },
  ];
}

export function defaultComp() {
  return { on: false, threshold: -18, ratio: 3, attack: 0.01, release: 0.18, knee: 6, makeup: 0 };
}
