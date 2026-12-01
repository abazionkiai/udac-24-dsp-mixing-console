/**
 * CONSOLE SCHEMA — the store's serialized state model.
 *
 * These types are the language-neutral control contract (engine/protocol/v1.md):
 * they cross the WebSocket boundary to `engined` and the native C++ engine
 * verbatim (parseConsoleConfig is the authoritative validator). They survived
 * the Web Audio engine's deletion (ADR-0001) unchanged so every scene, preset
 * and operator habit remains valid.
 *
 * This module is engine-free by construction: no Web Audio, no transport,
 * no device APIs. Display math lives in display.ts / geqDisplay.ts.
 */

// ---------------------------------------------------------------------------
// Sources and devices
// ---------------------------------------------------------------------------

export type SourceType = "open" | "live" | "pink" | "white" | "sine" | "sweep" | "file";

/** Input endpoint as reported by the native engine's device backends. */
export interface InputDeviceInfo {
  deviceId: string;
  label: string;
  default: boolean;
}

export interface OutputDeviceInfo {
  deviceId: string;
  label: string;
  default: boolean;
}

/** Hardware assignment state for one logical output (subset of the store's OutputCfg) */
export interface OutputHardwareCfg {
  id: string;
  source: string; // MAIN | AUXn | BAND:i
  gain: number;
  mute: boolean;
  delayMs: number;
  invert: boolean;
  hwDeviceId: string | null;
  /** serial processing chain patched between the source tap and the output stage */
  chain?: PatchModule[];
}

// ---------------------------------------------------------------------------
// Patch chain (output processing)
// ---------------------------------------------------------------------------

/**
 * PATCH CHAIN MODULE — one series processor the operator physically patches
 * into an output's signal path (the digital equivalent of joining gear with
 * real cables). Kinds map 1:1 to native DSP stages:
 *   eq      → a dedicated 31-band graphic EQ instance (real biquad rack)
 *   delay   → an alignment / zone delay line
 *   gain    → a trim stage (make-up / pad)
 *   limiter → a brickwall-style peak limiter
 * Every module carries a true hard-bypass crossfade (wet/dry gain pair), so
 * patching and unpatching never interrupts or clicks the signal.
 */
export type PatchModuleKind = "eq" | "delay" | "gain" | "limiter";

export interface PatchModule {
  /** unique position id inside its chain */
  id: string;
  kind: PatchModuleKind;
  /** EQ rack instance driving this module (kind=eq only; dedicated) */
  eqId: string | null;
  /** trim / make-up gain (dB) — gain modules and limiter make-up context */
  gainDb: number;
  /** delay time (ms) */
  delayMs: number;
  /** limiter threshold (dBFS) */
  thresholdDb: number;
  /** hard bypass (signal routes through the module's dry leg) */
  bypass: boolean;
}

export function defaultPatchModule(kind: PatchModuleKind, eqId: string | null = null): PatchModule {
  return {
    id: `pm-${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`,
    kind,
    eqId,
    gainDb: 0,
    delayMs: 0,
    thresholdDb: -6,
    bypass: false,
  };
}

// ---------------------------------------------------------------------------
// Channel strip
// ---------------------------------------------------------------------------

export interface PeqBandState {
  on: boolean;
  type:
    | "peaking"
    | "lowshelf"
    | "highshelf"
    | "notch"
    | "lowpass"
    | "highpass"
    | "bandpass"
    | "allpass"
    | "tilt";
  freq: number;
  gain: number;
  q: number;
}

export interface CompState {
  on: boolean;
  threshold: number;
  ratio: number;
  attack: number;
  release: number;
  knee: number;
  makeup: number;
}

export interface ChannelParams {
  id: string;
  name: string;
  source: SourceType;
  sourceLevel: number; // dB
  sineFreq: number;
  hasFile: boolean;
  /** live hardware input bound to this channel (null = unassigned/open) */
  inputDeviceId: string | null;
  /** device label at assignment time — drives the channel name */
  inputLabel: string | null;
  /** ▸PREAMP input pad — fixed −20 dB attenuation ahead of the gain stage */
  pad: boolean;
  /** ▸PREAMP phantom power state. Advisory: the engine reports intent; the
   *  physical audio interface must actually supply hardware 48 V. Tracked so
   *  the surface reflects the operator's intent and the log records the reminder. */
  phantom48: boolean;
  /** ▸PREAMP analog-style soft saturation drive, 0 = out of circuit (0…12 dB).
   *  True DSP: wet/dry crossfade around a normalized curve, unity slope at
   *  low level, so DRIVE adds density without hidden make-up. */
  driveDb: number;
  /** ▸PREAMP input class — MIC (balanced low-Z, 48 V available), LINE
   *  (+4 dBu pro line), DI (Hi-Z instrument). Sets the modeled input load
   *  (a DI feed gets the classic instrument-cable HF roll), the gain-staging
   *  law and gates 48 V to MIC. */
  inputClass: "mic" | "line" | "di";
  /** ▸PREAMP instrument input impedance — the "Z trick" (Focusrite ISA / UA
   *  610 / Radial Dragster style variable load). A passive magnetic pickup
   *  is an inductive source: loading it with 1 MΩ / 470 kΩ / 220 kΩ / 47 kΩ
   *  progressively damps its resonance — MODERN full-range, WARM classic,
   *  VINTAGE tamed bite, DARK like a rolled-down volume pot. */
  instZ: 1000000 | 470000 | 220000 | 47000;
  /** ▸PREAMP modeled instrument source — the series R+L of real magnetic
   *  pickups (SINGLE / HUMBUCKER / BASS), ACTIVE = buffered low-Z
   *  (load-immune, flat), FLAT = no model (honest, flat). */
  instPickup: "single" | "humbucker" | "bass" | "active" | "flat";
  /** ▸PREAMP instrument cable capacitance model (pF) — real instrument cable
   *  runs ~100 pF per metre; with the pickup inductance it sets the resonant
   *  corner (long cable = darker, exactly like the physical world). */
  instCablePf: number;
  /** ▸DI BOX in circuit — a real direct box between the instrument network
   *  and the preamp. OFF = the guitar feeds the console's own INST jack;
   *  ON = the pickup sees the DI's input Z instead, the signal crosses the
   *  modeled transformer/buffer (real isolation), and the channel's input
   *  becomes a DI-fed MIC input (48 V legal again). */
  diOn: boolean;
  /** ▸DI BOX topology — PASSIVE (transformer: galvanic isolation, iron
   *  saturation when hot, ~140 kΩ reflected primary load, 48 V immune) or
   *  ACTIVE (JFET buffer: flat and clean, 1 MΩ load, powered from the
   *  console's 48 V phantom when present, else its internal 9 V battery). */
  diType: "passive" | "active";
  /** ▸DI BOX input pad — dB ahead of the conversion stage (0/−15/−30).
   *  Real law: the pad exists to keep hot active instruments from saturating
   *  the transformer; the preamp gain then makes the level back up. */
  diPadDb: 0 | 15 | 30;
  /** ▸DI BOX ground lift — LIFT breaks the ground loop exactly like the real
   *  switch: the mains hum stack (fundamental + harmonics, 50 or 60 Hz) is
   *  removed by the notch bank while the music passes untouched. GND keeps
   *  pin-1 continuity (hum passes too — the honest failure mode). */
  diLift: boolean;
  /** ▸DI BOX mains frequency — 50 Hz (EU/Africa) or 60 Hz (US/JP) selects
   *  which harmonic stack the ground lift rejects. Set it to your local
   *  mains and the lift removes YOUR interface's real ground-loop hum. */
  diMainsHz: 50 | 60;
  /** ▸DI BOX THRU jack — the parallel pre-DI feed that drives the player's
   *  amp in the physical world. Digitally it becomes a patchable output
   *  source (THRU:chId → hardware output → real amp / reamp rig). */
  diThruOn: boolean;
  /** ▸DI BOX ground-loop test — injects a synthesized mains hum stack
   *  (fundamental + 6 harmonics, with the slow amplitude wobble a real loop
   *  shows) at the SOURCE point — exactly where shield-borne hum enters the
   *  physical world: in series with the instrument, ahead of the DI. The
   *  operator hears the real isolation law at work: DI OUT = raw buzz ·
   *  PASSIVE + GND = iron CMRR keeps it down · PASSIVE + LIFT = silence ·
   *  ACTIVE + GND = buzz · ACTIVE + LIFT = loop broken. The stack follows
   *  diMainsHz, so the test matches the operator's local mains. */
  diHumTest: boolean;
  /** ▸PREAMP saturation character — TUBE (tanh soft clip) · TAPE (soft
   *  shoulder) · TRANS (iron cubic knee). All odd curves: no DC shift, all
   *  unity-slope at low level, all ceiling 1/k — characters differ only in
   *  knee shape and harmonic balance. */
  driveChar: "tube" | "tape" | "trans";
  /** ▸PREAMP clip guard — 20:1 safety limiter at −1 dBFS on the preamp
   *  output, true hard-bypass crossfade when off (zero added latency). */
  clipGuard: boolean;
  trim: number; // dB
  polarity: boolean;
  delayMs: number;
  hpfOn: boolean;
  hpfFreq: number;
  lpfOn: boolean;
  lpfFreq: number;
  peqOn: boolean;
  peqBands: PeqBandState[];
  compOn: boolean;
  comp: CompState;
  geqInstanceId: string | null;
  fader: number; // dB (-60..+10)
  pan: number; // -1..1
  mute: boolean;
  solo: boolean;
  sends: Record<string, number>; // busId → dB
  /** AUX send enables — busId → on (level lives in sends; a real assign) */
  sendOns: Record<string, boolean>;
  /** MAIN mix bus assign — false removes the channel from the main mix while
   *  AUX sends, meters and PFL keep working (a true routing assign) */
  mainOn: boolean;
}

export interface BusParams {
  id: string; // MAIN | AUX1..AUX4
  name: string;
  fader: number;
  mute: boolean;
  geqInstanceId: string | null; // AUX buses only (MAIN uses the master GEQ)
}

// ---------------------------------------------------------------------------
// Crossover + subwoofer
// ---------------------------------------------------------------------------

export interface CrossoverParams {
  enabled: boolean;
  ways: 2 | 3 | 4;
  points: number[]; // ways-1 crossover frequencies
  slope: import("./display").SlopeDb;
  bandGains: number[]; // dB per band
  bandPolarity: boolean[];
  bandDelays: number[]; // ms
  /** dedicated deep-subwoofer path (parallel to the N-way split) */
  sub: SubParams;
  /** 31-band EQ instance patched directly into the crossover input feed —
   *  the digital equivalent of patching an EQ's OUT into the crossover's IN */
  inputEqId: string | null;
}

/**
 * SUBWOOFER — professional deep-bass management path.
 *
 * The sub channel is derived PARALLEL to the N-way tops split, off the same
 * post-limiter stereo master feed, exactly like a loudspeaker processor's
 * dedicated sub output (DCX / DriveCore style):
 *
 *   xoverFeed ── monoSum (L+R explicit downmix, the correct single-sub feed)
 *             ── rumble HP (infrasonic excursion guard, 15–40 Hz LR4)
 *             ── sub LP   (Linkwitz-Riley low-pass, 30–150 Hz)
 *             ── excursion limiter (slow ballistics — protects the driver,
 *                never races program transients like the master limiter)
 *             ── gain / polarity / delay ── analyser + output tap
 *
 * BASS REDIRECT (bass management): when enabled the tops' LOW band is
 * high-passed at the sub frequency (complementary LR pair), so everything
 * below the sub xover is removed from the mains and lives only in the sub —
 * the standard 2.1/3.1 satellite+sub architecture. When disabled, the sub
 * runs as an parallel extension layer with full-range tops (live-sound style).
 */
export interface SubParams {
  /** master subwoofer enable — independent of the N-way crossover */
  enabled: boolean;
  /** subwoofer low-pass frequency (Hz) — classic range 30..150, default 80 */
  freq: number;
  /** sub low-pass slope — Linkwitz-Riley family (LR4 = the sub standard) */
  slope: import("./display").SlopeDb;
  /** sub level trim (dB) */
  gain: number;
  /** polarity invert (180°) — aligns sub with tops at the crossover point */
  polarity: boolean;
  /** sub alignment delay (ms) — 2.86 ms per metre of physical offset */
  delayMs: number;
  /** infrasonic rumble filter — excursion protection for inaudible content */
  rumbleOn: boolean;
  /** rumble filter corner (Hz) */
  rumbleHz: number;
  /** bass management: high-pass the tops' LOW band at the sub frequency */
  redirect: boolean;
  /** dedicated sub excursion limiter */
  limiterOn: boolean;
  /** excursion limiter threshold (dBFS) */
  limiterDb: number;
}

export interface MasterParams {
  monitorSource: string; // MAIN | AUXn | BAND:i | SUB | PFL:chId
  limiterOn: boolean;
  limiterCeiling: number; // dB
  outGain: number; // dB
  masterGeqId: string;
}

// ---------------------------------------------------------------------------
// Signal intelligence
// ---------------------------------------------------------------------------

/**
 * Operator-facing configuration of the intelligence engine.
 *
 * ARCHITECTURE (the broadcast answer to "smooth, constant, uncolored"):
 *   1. LEVELER (slow)   — per-channel program-loudness rides. Deadband +
 *      hysteresis (no action inside ±agcDeadbandDb), dwell-qualified release
 *      (never chases musical dips or speech pauses), rate-limited dB/s rides
 *      on smooth 80 ms ramps. It corrects what the operator's source does
 *      over seconds — never what the music does over milliseconds.
 *   2. LIMITER (fast)   — the native engine's brickwall (20:1, 2 ms attack)
 *      plus the harmonic soft ceiling own ALL peak control, sample-accurate
 *      and transparent. The supervisor never races the limiter.
 *   3. GUARD (rare)     — watches SUSTAINED limiter stress (GR beyond
 *      guardStressDb for ≥ 600 ms) or a pinned output. Transient limiting is
 *      normal and transparent; the guard only fixes structural trouble
 *      (resonances, sustained overdrive) with attributed band cuts.
 *
 * AUTO  — the engine acts on its own as described above.
 * MANUAL — detection and attribution still run and are displayed live, but
 *          nothing is applied automatically; the intelligence workspace shows
 *          suggested strikes / trims the operator can apply or dismiss, and
 *          channel make-up gain becomes an explicit operator slider.
 */
export interface IntelligenceCfg {
  /** master arm for the whole intelligence engine */
  enabled: boolean;
  mode: "auto" | "manual";

  // LEVELER — slow program-loudness rides (per channel)
  agcOn: boolean;
  /** professional RMS drive threshold (dBFS) — broadcast convention −18 */
  agcTargetDb: number;
  /** peak protection ceiling (dBFS) the leveler never drives into */
  agcCeilingDb: number;
  /** deadband around the target where the ride holds perfectly still (dB).
  *  This stillness is what makes the output sound constant instead of pumped. */
  agcDeadbandDb: number;
  /** ballistics profile — how fast the leveler may ride once qualified */
  agcResponse: "slow" | "standard" | "fast";
  /** maximum upward compensation per channel (dB) */
  agcMaxBoostDb: number;
  /** maximum downward trim per channel (dB) */
  agcMaxCutDb: number;
  /** channel ids excluded from the leveler (default: none) */
  agcExcluded: string[];
  /** optional SLOW bus trim (default off — per-channel levelers do the work;
  *  two leveling AGCs in series breathe against each other) */
  masterAgcOn: boolean;

  // CLIP GUARD — sustained-stress frequency cutout
  guardOn: boolean;
  /** guard engages when the output limiter works harder than this (dB GR,
  *  sustained ≥ 600 ms) — 2 (touchy) … 12 (only real overdrive) */
  guardStressDb: number;
  /** per-strike attenuation (dB) */
  guardStepDb: number;
  /** per-band maximum attenuation (dB) */
  guardMaxCutDb: number;
  /** hold time after the last strike before cuts recover (ms) */
  guardReleaseMs: number;
  /** harmonic soft ceiling — final anti-hard-clip waveshaper */
  softCeilingOn: boolean;

  // MANUAL-mode operator make-up gain per channel (dB, applied to the leveler stage)
  manualChannelGain: Record<string, number>;
}

export function defaultIntelligence(): IntelligenceCfg {
  return {
    enabled: true,
    mode: "auto",
    agcOn: true,
    agcTargetDb: -18,
    agcCeilingDb: -6,
    agcDeadbandDb: 2,
    agcResponse: "standard",
    agcMaxBoostDb: 24,
    agcMaxCutDb: 12,
    agcExcluded: [],
    masterAgcOn: false,
    guardOn: true,
    guardStressDb: 5,
    guardStepDb: 3,
    guardMaxCutDb: 18,
    guardReleaseMs: 3000,
    softCeilingOn: true,
    manualChannelGain: {},
  };
}

/**
 * Per-channel leveler phase. The label is the honest answer to "what is the
 * leveler doing right now" — HOLD means it is deliberately still (inside the
 * deadband), which is the healthy resting state.
 */
export type LevelerPhase = "idle" | "hold" | "boost" | "trim" | "gated" | "manual";

export interface IntelChannelStatus {
  id: string;
  /** true when the channel has an active source (live stream or generator) */
  active: boolean;
  engaged: boolean;
  /** measured drive RMS post-filters pre-leveler (dBFS, −120 floor) */
  rmsDb: number;
  peakDb: number;
  /** gain currently applied by the leveler stage (dB) */
  gainDb: number;
  /** suggested make-up gain in MANUAL mode (dB) */
  suggestedDb: number;
  /** what the leveler is doing right now — "hold" is the healthy resting state */
  phase: LevelerPhase;
  /** latched channel hot indicator (post-fader peak ≥ 0.995 — detection only) */
  clip: boolean;
}

export interface IntelSuggestion {
  id: number;
  kind: "band" | "broadband" | "channel";
  /** band indices for kind=band */
  bands?: number[];
  /** channel id for kind=channel */
  channelId?: string;
  channelName?: string;
  /** proposed attenuation (dB, positive magnitude) */
  cutDb: number;
  ts: number;
}

export interface IntelMasterStatus {
  rmsDb: number;
  peakDb: number;
  /** optional slow bus trim currently applied (dB) */
  agcDb: number;
  /** what the bus trim is doing right now */
  agcPhase: LevelerPhase;
  /** smoothed output-limiter gain reduction (dB, ≤ 0) — the stress meter */
  limiterGrDb: number;
  /** true while the guard sees sustained limiter stress / pinned output */
  stress: boolean;
  /** broadband guard trim currently applied (dB, ≤ 0) */
  guardTrimDb: number;
  clip: boolean;
  /** guard stress episodes in the last 10 s */
  clipEvents10s: number;
  /** post-GEQ energy per ISO band (dB) — the attribution display */
  bandEnergyDb: number[];
  /** live guard cuts per band (dB, ≤ 0) */
  guardCuts: number[];
  /** lifetime strike counters per band */
  strikes: number[];
  suggestions: IntelSuggestion[];
  /** suggested master trim in MANUAL mode (dB, ≤ 0) */
  suggestedMasterDb: number;
}

export interface IntelStatus {
  running: boolean;
  cfg: IntelligenceCfg;
  channels: IntelChannelStatus[];
  master: IntelMasterStatus;
  lastEventTs: number | null;
}

// ---------------------------------------------------------------------------
// Snapshot (full console state — the `apply` payload)
// ---------------------------------------------------------------------------

export interface EngineSnapshot {
  channels: ChannelParams[];
  buses: BusParams[];
  geqInstances: Array<{ id: string; bands: number[]; bypass: boolean; range: number }>;
  crossover: CrossoverParams;
  master: MasterParams;
  /** logical output hardware assignments (optional — synced when present) */
  outputs?: OutputHardwareCfg[];
  /** signal intelligence configuration (optional — applied when present) */
  intelligence?: IntelligenceCfg;
  /** broadcast mastering rack configuration (optional — applied when present) */
  broadcastDsp?: BroadcastDspParams;
}

// ---------------------------------------------------------------------------
// Broadcast mastering rack
// ---------------------------------------------------------------------------

/**
 * BROADCAST MASTERING RACK — the dedicated stream-bus processing chain that
 * sits between the console master output and the OBS tap (and stream meter).
 * Native DSP, inserted only on the broadcast leg; the room feed, hardware
 * outputs and local monitor are never touched.
 *
 *   mainOut ─▶ bIn ─┬─ dry ───────────────────────────────┐ (bypass)
 *                   └─ lowCut ─▶ presence ─▶ comp ─▶ lim ▶ wet ─┐
 *                                                   both ─▶ mono/stereo crossfade
 *                   ─▶ avDelay ─▶ bOut ─▶ [obs tap · stream meter · K-weighted LUFS]
 */
export interface BroadcastDspParams {
  /** master arm — false = hard bypass (dry leg unity, wet leg silent) */
  enabled: boolean;
  /** loudness anchor for the drift meter (e.g. −14 LUFS for YouTube/Facebook) */
  targetLufs: number;
  /** speech compressor threshold (dB) */
  speechCompThresholdDb: number;
  /** speech compressor ratio (:1) */
  speechCompRatio: number;
  /** broadcast limiter ceiling (dBFS) */
  limiterCeilingDb: number;
  /** low-cut / rumble filter corner (Hz) */
  lowCutHz: number;
  /** presence lift around 2.8 kHz (dB) */
  presenceBoostDb: number;
  /** mono sum the broadcast leg (single-channel stream safety) */
  monoSum: boolean;
  /** audio delay injected on the broadcast leg to align with video (ms) */
  avSyncOffsetMs: number;
}

export function defaultBroadcastDsp(): BroadcastDspParams {
  return {
    enabled: true,
    targetLufs: -14,
    speechCompThresholdDb: -20,
    speechCompRatio: 2.5,
    limiterCeilingDb: -1,
    lowCutHz: 90,
    presenceBoostDb: 1.5,
    monoSum: false,
    avSyncOffsetMs: 0,
  };
}

// ---------------------------------------------------------------------------
// Telemetry shapes (pushed by engined, cached by the client)
// ---------------------------------------------------------------------------

export interface EngineStats {
  sampleRate: number;
  baseLatencyMs: number | null;
  outputLatencyMs: number | null;
  state: string;
  nodeCount: number;
  xruns: number;
  callbackTotal: number;
  stabilityPct: number | null;
}

export interface LevelSample {
  peak: number;
  rms: number;
}

// ---------------------------------------------------------------------------
// ▸PREAMP instrument input (Hi-Z) — physics-exact display constants
// ---------------------------------------------------------------------------

/** Real magnetic pickup models — series R (DCR) + L (inductance), measured
 *  values typical of the classic instruments. */
export const INST_PICKUP_MODELS: Record<
  ChannelParams["instPickup"],
  { r: number; l: number; note: string }
> = {
  single: { r: 6000, l: 2.2, note: "single coil — bright, high resonance" },
  humbucker: { r: 8000, l: 4.0, note: "PAF humbucker — hot, lower resonance" },
  bass: { r: 10000, l: 3.0, note: "P-bass — thick, mid resonance" },
  active: { r: 500, l: 0.05, note: "buffered low-Z — load-immune, flat" },
  flat: { r: 0, l: 0, note: "no model — honest flat input" },
};

/** The Hi-Z input impedance selections (the Z trick). */
export const INST_Z_OPTIONS: Array<{
  z: ChannelParams["instZ"];
  label: string;
  note: string;
}> = [
  { z: 1000000, label: "1M", note: "MODERN — the standard interface Hi-Z, full-range" },
  { z: 470000, label: "470k", note: "WARM — classic console DI load" },
  { z: 220000, label: "220k", note: "VINTAGE — vintage amp input, tamed bite" },
  { z: 47000, label: "47k", note: "DARK — heavy load, like a rolled-down volume pot" },
];

/** Computed instrument-load response (display + DSP application). */
export interface InstLoad {
  flat: boolean;
  /** resonance corner (Hz) */
  f0: number;
  /** resonance Q (0.707 = no peak) */
  q: number;
  /** resonant peak height (dB, 0 when Q ≤ 0.707) */
  peakDb: number;
  /** DC level loss of the loaded divider (dB, ≤ 0) */
  makeupDb: number;
}

/**
 * Solve the pickup + cable + input-Z network. Physics-exact:
 *
 *   H(s) = R_in / ( L·R_in·C·s² + (R·R_in·C + L)·s + (R + R_in) )
 *   f₀ = √((R+R_in)/(L·R_in·C)) / 2π   — the pickup resonance (2–6 kHz real)
 *   Q  = √((R+R_in)·L·R_in·C) / (R·R_in·C + L)
 *   DC loss = R_in/(R+R_in)             — the loaded level drop
 */
export function computeInstLoad(
  pickup: ChannelParams["instPickup"] | undefined,
  cablePf: number | undefined,
  zIn: number | undefined
): InstLoad {
  const model = INST_PICKUP_MODELS[pickup ?? "single"] ?? INST_PICKUP_MODELS.single;
  const rIn = zIn ?? 1000000;
  const c = Math.max(0, Math.min(1500, cablePf ?? 300)) * 1e-12;
  if (model.l <= 0 || c < 20e-12) {
    // no model (FLAT) or negligible capacitance → honest flat input
    return { flat: true, f0: 28000, q: 0.707, peakDb: 0, makeupDb: 0 };
  }
  const a0 = model.r + rIn;
  const a1 = model.r * rIn * c + model.l;
  const a2 = model.l * rIn * c;
  const f0 = Math.sqrt(a0 / a2) / (2 * Math.PI);
  let q = Math.sqrt(a0 * a2) / a1;
  if (!Number.isFinite(f0) || !Number.isFinite(q) || f0 < 100 || f0 > 18000) {
    // resonance beyond the audio band (active pickups, tiny L) → flat
    return { flat: true, f0: 28000, q: 0.707, peakDb: 0, makeupDb: 0 };
  }
  q = Math.max(0.5, Math.min(8, q)); // clamp ringing to real-pickup territory
  const makeupDb = 20 * Math.log10(rIn / a0);
  const peakDb = q > 0.7071 ? 20 * Math.log10(q / 0.7071) : 0;
  return { flat: false, f0, q, peakDb, makeupDb };
}

// ---------------------------------------------------------------------------
// ▸DI BOX — physics-exact display constants
// ---------------------------------------------------------------------------

/** Input impedance the DI presents to the pickup (the load that replaces the
 *  console's INST jack while the DI is in circuit).
 *  · passive: the transformer's reflected primary — a Jensen-class 12:1 iron
 *    loaded by a 1.5–2 kΩ mic preamp input works out to ≈ 140 kΩ (Radial JDI
 *    spec), which loads passive pickups noticeably more than a 1 MΩ Hi-Z jack
 *  · active: a 1 MΩ JFET buffer input (Radial J48 class) — transparent */
export const DI_INPUT_Z: Record<ChannelParams["diType"], number> = {
  passive: 140000,
  active: 1000000,
};

/** REAL TRANSFORMER ISOLATION — the notch-depth matrix per topology and
 *  ground state. This is the law that separates a passive direct box from an
 *  active one, and it is grounded in how each box physically stops hum:
 *
 *  PASSIVE (transformer): galvanic isolation is NOT the lift switch — it is
 *    the iron itself. There is no electrical path from primary to secondary,
 *    only the magnetic coupling the music rides on, so shield-borne
 *    (common-mode) hum cannot cross even with pin 1 tied. Measured CMRR of a
 *    Jensen-class toroid is 90+ dB at mains frequencies; the honest floor of
 *    this bank models −18 dB at GND (what leaks through inter-winding
 *    capacitance and imperfect pickup balance), and −30 dB at LIFT (the loop
 *    itself is broken AND the iron stands in the way — total isolation).
 *
 *  ACTIVE (JFET + electronic balance): the input is ground-referenced. At
 *    GND the differential receiver helps a little (−6 dB) but a real ground
 *    loop rides straight into the electronics — the honest active-DI failure
 *    mode. At LIFT pin 1 opens, the loop is broken: −24 dB. */
export const DI_NOTCH_DB_MATRIX: Record<
  ChannelParams["diType"],
  { gnd: number; lift: number; note: string }
> = {
  passive: {
    gnd: -18,
    lift: -30,
    note: "iron CMRR −18 dB (GND) · total galvanic isolation −30 dB (LIFT)",
  },
  active: {
    gnd: -6,
    lift: -24,
    note: "ground-referenced −6 dB (GND) · loop broken −24 dB (LIFT)",
  },
};

/** Transformer primary inductance (Henries) — the real iron of a Jensen /
 *  Radial-class toroidal passive DI. With the source impedance it sets the
 *  low-frequency corner: f₋₃dB = Z_source / (2π·L_p). 260 H keeps the corner
 *  sub-10 Hz for every real source, exactly the spec-sheet behaviour of the
 *  good boxes: flat, with honest physics behind it. */
export const DI_PRIMARY_L_H = 260;
