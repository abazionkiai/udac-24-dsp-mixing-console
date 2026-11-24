/**
 * UNIVERSAL DIGITAL AUDIO CONSOLE — Web Audio Engine
 *
 * One engine. One authoritative runtime graph. Real DSP.
 *
 * Signal flow (per channel — preamp stages marked with ▸):
 *   source → ▸srcGain (GAIN+PAD) → ▸trim → ▸saturation (DRIVE, wet/dry
 *   crossfade around a tanh soft-clip curve) → ▸polarity → [input meter tap]
 *   → ▸delay (TIME align) → HPF → LPF
 *   → [31-band GEQ instance (rack-assigned, shareable across paths)]
 *   → PEQ (4 biquads) → compressor → fader → pan
 *   → MAIN bus send + AUX1..4 sends (post-fader)
 *
 * MAIN bus:  input → [GEQ] → fader → output → master GEQ (31-band)
 *            → limiter → main out (full-range) ─┬→ analyser / record
 *                                                ├→ monitor (selectable)
 *                                                └→ crossover split (bands)
 * AUX buses: input → [GEQ] → fader → output
 */
import {
  dbToGain,
  gainToDb,
  clamp,
  renderPinkNoise,
  renderWhiteNoise,
  renderSweep,
  analysePcmBlock,
  crossoverSpecs,
  GEQ_BAND_FREQS,
  freqLabel,
  type SlopeDb,
} from "./dsp";
import {
  createGeqRuntime,
  applyGeqBands,
  setGeqBypass,
  setGeqGuardBand,
  setGeqGuardCuts,
  resetGeqGuard,
  type GeqRuntime,
} from "./geq31";

// ---------------------------------------------------------------------------
// Public types (mirrored by the Zustand store)
// ---------------------------------------------------------------------------
/**
 * Channel input source types.
 *  open  — unassigned: no source node, channel inactive (production default)
 *  live  — a real hardware input (microphone / line) captured via getUserMedia
 *  pink / white / sine / sweep — user-assigned test generators
 *  file  — user-loaded decoded audio playback
 */
export type SourceType = "open" | "live" | "pink" | "white" | "sine" | "sweep" | "file";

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

/**
 * PATCH CHAIN MODULE — one series processor the operator physically patches
 * into an output's signal path (the digital equivalent of joining gear with
 * real cables). Kinds map 1:1 to genuine Web Audio DSP:
 *   eq      → a dedicated 31-band graphic EQ instance (real biquad rack)
 *   delay   → a DelayNode (alignment / zone delay)
 *   gain    → a trim stage (make-up / pad)
 *   limiter → a brickwall-style DynamicsCompressor (peak protection)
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

export interface PeqBandState {
  on: boolean;
  type: "peaking" | "lowshelf" | "highshelf" | "notch" | "lowpass" | "highpass";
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
  /** ▸PREAMP phantom power state. Advisory in-browser: getUserMedia cannot
   *  switch hardware 48 V — the audio interface must supply it. Tracked so the
   *  surface reflects the operator's intent and the log records the reminder. */
  phantom48: boolean;
  /** ▸PREAMP analog-style soft saturation drive, 0 = out of circuit (0…12 dB).
   *  True DSP: wet/dry crossfade around a tanh curve normalized for unity
   *  gain at low level, so DRIVE adds density without hidden make-up. */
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

export interface CrossoverParams {
  enabled: boolean;
  ways: 2 | 3 | 4;
  points: number[]; // ways-1 crossover frequencies
  slope: SlopeDb;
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
  slope: SlopeDb;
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
// SIGNAL INTELLIGENCE v2 — broadcast leveling architecture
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
 *   2. LIMITER (fast)   — the native Web Audio compressor (20:1, 2 ms attack)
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
 * Per-channel leveler runtime state. The phase label is the honest answer to
 * "what is the leveler doing right now" — HOLD means it is deliberately
 * still (inside the deadband), which is the healthy resting state.
 */
export type LevelerPhase = "idle" | "hold" | "boost" | "trim" | "gated" | "manual";

interface LevelerState {
  /** smoothed drive RMS (dBFS) — asymmetric detector, updated by the tick */
  slowDb: number;
  /** peak-hold drive peak (dBFS) — display meters */
  fastPeakDb: number;
  /** quasi-peak EMA of the drive peak (dBFS) — the STABLE staging-cap input */
  slowPeakDb: number;
  /** gain currently applied by the leveler stage (dB) */
  gainDb: number;
  /** suggested make-up gain in MANUAL mode (dB) */
  suggestedDb: number;
  phase: LevelerPhase;
  /** wall ms when the drive first proved sustainably QUIET (boost side) */
  belowSince: number;
  /** wall ms when the drive first fell below the silence gate */
  gateSince: number;
  /** channel hot latch (post-fader peak ≥ 0.995) — detection only */
  clipUntil: number;
  /** sustained hot-channel tracker (info log / manual suggestions) */
  hotSince: number;
  /** log rate limit (phase transitions) */
  lastLogTs: number;
}

function newLevelerState(): LevelerState {
  return {
    slowDb: -120,
    fastPeakDb: -120,
    slowPeakDb: -120,
    gainDb: 0,
    suggestedDb: 0,
    phase: "idle",
    belowSince: 0,
    gateSince: 0,
    clipUntil: 0,
    hotSince: 0,
    lastLogTs: 0,
  };
}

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

/**
 * BROADCAST MASTERING RACK — the dedicated stream-bus processing chain that
 * sits between the console master output and the OBS tap (and stream meter).
 * Real Web Audio DSP, inserted only on the broadcast leg; the room feed,
 * hardware outputs and local monitor are never touched.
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
// Runtime records
// ---------------------------------------------------------------------------
interface SourceRt {
  node: AudioNode;
  type: SourceType;
  stop: () => void;
}

interface ChannelRt {
  id: string;
  source: SourceRt | null;
  srcGain: GainNode;
  /** ▸PREAMP input load model — first-order HF corner per input class
   *  (flat for MIC/LINE, instrument-cable model for DI). Sits between the
   *  gain stage and TRIM, where the physical source load lives. For DI the
   *  same biquad carries the exact pickup + cable + Z-in RLC response. */
  classLoad: BiquadFilterNode;
  /** ▸PREAMP instrument (Hi-Z) DC-loss makeup — the R_in/(R+R_in) divider
   *  loss of the loaded instrument network, restored (or applied, when the
   *  load really does drop level) in series after classLoad. */
  instMakeup: GainNode;
  /** ▸DI BOX input pad — 0/−15/−30 dB ahead of the conversion stage */
  diPad: GainNode;
  /** ▸DI BOX galvanic isolation — DC/subsonic block (transformer primary
   *  inductance on passive, coupling capacitor on active) */
  diDc: BiquadFilterNode;
  /** ▸DI BOX transformer iron — passive-only core saturation, wet/dry pair */
  diSat: WaveShaperNode;
  diSatWet: GainNode;
  diSatDry: GainNode;
  /** ▸DI BOX ground lift — notch bank at n × mains (gain per the topology
   *  matrix: see DI_NOTCH_DB_MATRIX — 0 = fully open, the hum passes) */
  diNotches: BiquadFilterNode[];
  /** ▸DI BOX THRU jack — parallel pre-DI tap, patchable as "THRU:chId" */
  thruTap: GainNode;
  /** ▸DI BOX ground-loop test — gain gate on the injected mains hum stack
   *  (sums at the classLoad input, the physical shield summing point) */
  humTest: GainNode;
  /** the looping hum-stack source (created lazily per channel, always
   *  running — gated silent by humTest; cheaper than re-spawning nodes) */
  humSrc: AudioBufferSourceNode | null;
  trim: GainNode;
  /** ▸PREAMP saturation — wet/dry crossfade around a tanh soft-clip curve */
  sat: WaveShaperNode;
  satWet: GainNode;
  satDry: GainNode;
  /** drive value the current curve was computed for (recompute only on change) */
  satCurveDb: number;
  /** character the current curve was computed for */
  satChar: "tube" | "tape" | "trans";
  /** ▸PREAMP clip guard — wet/dry crossfade around a 20:1 safety limiter */
  clipWet: GainNode;
  clipDry: GainNode;
  clipOut: GainNode;
  clip: DynamicsCompressorNode;
  /** ▸PREAMP output tap — post gain+pad+trim+sat+polarity, pre delay/filters.
   *  The gain-staging meter: operators ride GAIN for ≈ −18 dBFS RMS here. */
  inputAnalyser: AnalyserNode;
  inputPcm: Float32Array<ArrayBuffer>;
  pol: GainNode;
  delay: DelayNode;
  hpf: BiquadFilterNode;
  lpf: BiquadFilterNode;
  /** LEVEL HARMONIZER stage — engine-owned gain after the filters, pre-EQ */
  agcGain: GainNode;
  /** measurement tap: post-filters, pre-AGC drive level */
  agcAnalyser: AnalyserNode;
  agcPcm: Float32Array<ArrayBuffer>;
  preGeq: GainNode;
  postGeq: GainNode;
  peq: BiquadFilterNode[];
  compIn: GainNode;
  compWet: GainNode;
  compDry: GainNode;
  comp: DynamicsCompressorNode;
  compOn: boolean;
  makeup: GainNode;
  fader: GainNode;
  panner: StereoPannerNode;
  /** MAIN bus assign — post-panner gate (0 = removed from the main mix) */
  mainGain: GainNode;
  analyser: AnalyserNode;
  sends: Map<string, GainNode>; // AUX sends (post-fader)
  fileBuffer: AudioBuffer | null;
  /** persistent hardware input tap (live source) */
  streamNode: MediaStreamAudioSourceNode | null;
  streamDeviceId: string | null;
  pcm: Float32Array<ArrayBuffer>;
}

interface BusRt {
  id: string;
  input: GainNode;
  preGeq: GainNode;
  postGeq: GainNode;
  fader: GainNode;
  analyser: AnalyserNode;
  output: GainNode;
  pcm: Float32Array<ArrayBuffer>;
}

interface BandRt {
  input: GainNode;
  filters: BiquadFilterNode[];
  gain: GainNode;
  pol: GainNode;
  delay: DelayNode;
  analyser: AnalyserNode;
  output: GainNode;
  pcm: Float32Array<ArrayBuffer>;
}

/** Subwoofer path runtime — see SubParams for the signal chain. */
interface SubRt {
  /** forced-mono L+R downmix (channelCount=1, explicit) — the single-sub feed */
  monoSum: GainNode;
  /** rumble HP cascade + sub LP cascade (in signal order) */
  filters: BiquadFilterNode[];
  /** slow-ballistics excursion protection (threshold rides params) */
  limiter: DynamicsCompressorNode;
  gain: GainNode;
  pol: GainNode;
  delay: DelayNode;
  analyser: AnalyserNode;
  output: GainNode;
  pcm: Float32Array<ArrayBuffer>;
}

/**
 * Logical output hardware feed runtime.
 * Web Audio nodes cannot cross AudioContexts, so each assigned endpoint gets
 * its own playback AudioContext fed through a MediaStream bridge from the
 * main context: source → chain modules → gain → delay → polarity → streamDest ⇒ outCtx.
 */
/**
 * Runtime for one series patch-chain module. Structure:
 *   in ──▶ wet ──▶ [core DSP] ──▶ out
 *     └──▶ dry ────────────────────▶ out
 * bypass = wet 0 / dry 1 (a true hard-bypass crossfade).
 */
interface ChainModuleRt {
  id: string;
  kind: PatchModuleKind;
  eqId: string | null;
  in: GainNode;
  wet: GainNode;
  dry: GainNode;
  out: GainNode;
  delay: DelayNode | null;
  gain: GainNode | null;
  limiter: DynamicsCompressorNode | null;
}

interface OutputRt {
  id: string;
  sourceId: string;
  sourceNode: AudioNode | null;
  srcTap: GainNode;
  gain: GainNode; // dB + mute (0 when muted)
  delay: DelayNode;
  pol: GainNode; // -1 when inverted
  streamDest: MediaStreamAudioDestinationNode;
  outCtx: AudioContext | null; // playback context pinned to the endpoint
  deviceId: string | null;
  /** patched series modules (empty = direct srcTap → gain) */
  chain: ChainModuleRt[];
  /** structural signature of the chain the runtime was built from */
  chainKey: string;
  /** true delivered level meter (post chain + output stage) */
  meter: AnalyserNode | null;
  meterPcm: Float32Array<ArrayBuffer>;
}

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

const CPU_PROBE_CODE = `
class CpuProbeProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.last = -1;
    this.late = 0;
    this.total = 0;
    this.period = 128 / sampleRate;
  }
  process(_inputs, _outputs) {
    const now = currentTime;
    if (this.last >= 0) {
      const delta = now - this.last;
      this.total++;
      if (delta > this.period * 1.75) this.late++;
      if (this.total % 200 === 0) {
        this.port.postMessage({ late: this.late, total: this.total });
      }
    }
    this.last = now;
    return true;
  }
}
registerProcessor('cpu-probe', CpuProbeProcessor);
`;

/**
 * OBS TAP — gates the post-limiter master mix out of the audio thread.
 * Enabled only while the operator arms the OBS bridge feed; posts Float32
 * interleaved chunks to the main thread for WebSocket transport.
 */
const OBS_TAP_CODE = `
class ObsTapProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.enabled = false;
    this.port.onmessage = (e) => {
      if (e.data && e.data.type === 'enable') this.enabled = !!e.data.value;
    };
  }
  process(inputs) {
    if (!this.enabled) return true;
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0] || input[0].length === 0) return true;
    const chs = input.length;
    const len = input[0].length;
    const out = new Float32Array(len * chs);
    for (let i = 0; i < len; i++) {
      for (let c = 0; c < chs; c++) out[i * chs + c] = input[c][i];
    }
    this.port.postMessage(out, [out.buffer]);
    return true;
  }
}
registerProcessor('obs-tap', ObsTapProcessor);
`;

// ---------------------------------------------------------------------------
// Guard ramp shaping — shared by the auto strike path and the operator path.
// Every guard move rides a smooth exponential ramp (setTargetAtTime), so the
// frequency cutout is protective but never audible as a step or click.
// ---------------------------------------------------------------------------
/** guard strike ramp (s) — smooth enough to stay under the ear, fast enough to protect */
const GUARD_STRIKE_TAU = 0.06;
/** operator-applied suggestion ramp (s) — deliberate and gentle */
const GUARD_APPLY_TAU = 0.12;

// ---------------------------------------------------------------------------
// ▸PREAMP soft-saturation curve — the analog-style output stage.
//
// y = tanh(k·x) / k, with k = 10^(drive/20). At k = 1 the curve is
// transparent for small signals; as drive rises the knee moves in and
// peaks compress toward ±1/k. Because the 1/k normalisation holds the
// small-signal slope at exactly unity, DRIVE never acts as hidden make-up
// gain — level changes come only from real harmonic density (which the
// preamp meter then shows, so the operator compensates with TRIM).
// ---------------------------------------------------------------------------
const SAT_CURVE_N = 1024;

/** Input-load corner per class (Hz) — flat for MIC and LINE (honest: a good
 *  preamp does not color), a gentle instrument-cable model for DI. */
const CLASS_LOAD_HZ: Record<"mic" | "line" | "di", number> = {
  mic: 28000,
  line: 32000,
  di: 15000,
};

// ---------------------------------------------------------------------------
// ▸PREAMP INSTRUMENT INPUT (Hi-Z) — the digitally-exact real-world model.
//
// The physics of a real instrument/DI input (Focusrite ISA, UA 610, Avalon,
// SSL Big Six, Radial): a passive magnetic pickup is a series R+L source;
// the instrument cable adds shunt capacitance C (~100 pF/m); the console's
// Hi-Z input is a shunt resistance R_in. The connector network is therefore
// a passive 2nd-order lowpass:
//
//   H(s) = R_in / ( L·R_in·C·s² + (R·R_in·C + L)·s + (R + R_in) )
//        = (R_in/(R+R_in)) · 1 / ( 1 + s/(Qω₀) + (s/ω₀)² )
//
//   f₀ = √((R+R_in)/(L·R_in·C)) / 2π   — the pickup resonance (2–6 kHz real)
//   Q  = √((R+R_in)·L·R_in·C) / (R·R_in·C + L)
//   DC loss = R_in/(R+R_in)             — the loaded level drop
//
// That is EXACTLY the topology of a Web Audio lowpass biquad (DC gain 1,
// resonance Q) + one series makeup gain for the DC loss — so the model is
// sample-accurate to the analog divider, not an approximation. Lower R_in
// damps the resonance (the "Z trick"); longer cable lowers f₀ (darker);
// active/buffered instruments are load-immune (flat).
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

/** Solve the pickup + cable + input-Z network. Physics-exact (see above). */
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
  let f0 = Math.sqrt(a0 / a2) / (2 * Math.PI);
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
// ▸DI BOX — the digitally-exact direct injection stage.
//
// Research-grounded on how a real DI works in the physical world (Radial JDI /
// J48, Countryman Type 85, Klark Teknik DN-100, Whirlwind IMP) and how each
// part is modeled here:
//
//   PHYSICAL WORLD                         DIGITAL MODEL
//   ─────────────────────────────────────  ─────────────────────────────────────
//   guitar → 1/4" TS → DI IN (Hi-Z)        pickup network re-solves with the
//                                           DI's own input Z (see DI_INPUT_Z)
//   input pad 0/−15/−30 dB                  diPad gain ahead of the conversion
//   transformer (passive): galvanic         diDc highpass (primary inductance
//   isolation, DC blocked, core saturates   DC-blocks the path) + diSat iron
//   when hot, ~−20 dB step to mic level     curve (odd cubic, gentle) on a
//                                           wet/dry crossfade; the −20 dB
//                                           conversion loss is made up by the
//                                           preamp's mic gain law (bookkeeping:
//                                           a digital console has no analog
//                                           headroom cliff, the staged level
//                                           at PRE OUT is what matters)
//   active buffer: flat, clean, powered     no saturation, flat path; power
//   by 48 V phantom or a 9 V battery        state = 48 V when phantom on (the
//                                           console's mic input feeds it), else
//                                           the internal battery
//   GROUND LIFT breaks the hum loop:        notch bank at n × mains (50/60 Hz),
//   mains fundamental + harmonics vanish    n = 1..7, Q 12, −24 dB — real DSP
//   (mains hum rides the shield, the        that removes a REAL interface
//   transformer blocks it)                  ground-loop hum, not a simulation
//   THRU jack — parallel pre-DI feed to     thruTap → patchable output source
//   the player's amp                        "THRU:chId" (OUTPUTS workspace)
//
// POSITION IN THE SIGNAL GRAPH — physically exact:
//
//   source → [pickup + cable + Z-in network] → [DI: pad → DC block/iron →
//   ground lift] → [PREAMP GAIN] → TRIM → …
//                └→ THRU (parallel, pre-DI) → output patch → real amp
//
// The transformer model sits AHEAD of the console's gain stage — a real DI is
// an external box upstream of the preamp, so console gain never changes how
// hard the iron is driven; only the source level and the DI pad do.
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

/** Ground-lift notch count — mains fundamental + 6 harmonics. Real ground-loop
 *  hum is harmonically rich (50/100/150/200/250/300/350 Hz or the 60 Hz
 *  family); seven surgical notches take the whole stack down. */
const DI_NOTCH_COUNT = 7;
/** notch Q — deep enough to kill the hum, narrow enough that sustained notes
 *  at those exact frequencies survive */
const DI_NOTCH_Q = 12;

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
 *    mode. At LIFT pin 1 opens, the loop is broken: −24 dB.
 *
 *  n × mains notches carry the depth; the notch bank is real DSP, so it also
 *  removes a REAL interface ground-loop hum that arrives through the capture. */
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
 *  low-frequency corner: f₋₃dB = Z_source / (2π·L_p) — the real
 *  source-impedance-dependent low-end law (hot passive pickups load the iron
 *  slightly more; active instruments see a flat path). 260 H keeps the corner
 *  sub-10 Hz for every real source, exactly the spec-sheet behaviour of the
 *  good boxes: flat, with honest physics behind it. */
export const DI_PRIMARY_L_H = 260;

/** Transformer core saturation — the passive DI's iron curve. Odd (symmetric,
 *  no DC shift), unity-slope at low level so quiet signals cross untouched;
 *  bends gently above ≈ −6 dBFS and ceilings near −2.5 dB, exactly the
 *  thickening a real transformer shows when a hot instrument hits it with no
 *  pad. The DI pad is the real-world cure (that's what it exists for). */
const DI_SAT_A = 0.25; // y = x − A·x³
function makeDiTransformerCurve(): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(SAT_CURVE_N);
  for (let i = 0; i < SAT_CURVE_N; i++) {
    const x = (i / (SAT_CURVE_N - 1)) * 2 - 1;
    curve[i] = x - DI_SAT_A * x * x * x;
  }
  return curve;
}

// ---------------------------------------------------------------------------
// ▸DI GROUND-LOOP TEST — the synthesized mains hum stack.
//
// A real ground loop puts the mains harmonic family in SERIES with the
// instrument signal: the fundamental strongest, harmonics decaying ~6 dB per
// order, the whole stack slowly wobbling (±10%) as the loop's ground
// impedance drifts with the mains. Rendered once per mains frequency (2 s
// seamless loop, wobble period divides the loop exactly) and gated by the
// channel's humTest gain at the classLoad summing point — the physical
// position where shield-borne hum enters. The DI's isolation law (matrix
// above) then acts on it exactly as it would on a real interface hum.
// ---------------------------------------------------------------------------
/** hum fundamental level (linear ≈ −27 dBFS) — clearly audible, honest */
const HUM_F0 = 0.045;
/** loop length (s) — one integer number of wobble cycles for a seamless wrap */
const HUM_LOOP_S = 2;
function renderHumStack(ctx: AudioContext, mainsHz: 50 | 60): AudioBuffer {
  const sr = ctx.sampleRate;
  const n = Math.round(HUM_LOOP_S * sr);
  const buf = ctx.createBuffer(1, n, sr);
  const d = buf.getChannelData(0);
  const wobbleHz = 0.5; // slow real-loop drift, one cycle per loop second × 2
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let v = 0;
    for (let h = 1; h <= DI_NOTCH_COUNT; h++) {
      // decaying harmonic family: −6 dB per order after the fundamental
      const a = HUM_F0 * Math.pow(10, (-6 * (h - 1)) / 20);
      v += a * Math.sin(2 * Math.PI * mainsHz * h * t);
    }
    // the drift wobble real loops show (mains impedance breathing)
    v *= 1 + 0.1 * Math.sin(2 * Math.PI * wobbleHz * t);
    d[i] = v;
  }
  // exact seamless wrap (phase-lock the loop boundary)
  d[n - 1] = d[0];
  return buf;
}


/**
 * Three saturation characters, one shared gain law. Every curve is an ODD
 * function (no DC shift), unity-slope at the origin (no hidden make-up) and
 * reaches 1/k at x = 1 (the same ceiling the tanh law always had) — the
 * characters differ only in knee shape and harmonic balance:
 *
 *   TUBE  tanh(k·x)/k            — the heritage soft clip, harmonics build early
 *   TAPE  x / (1 + (k−1)·|x|)    — soft shoulder, gentlest transition
 *   TRANS x − (1 − 1/k)·x³       — iron cubic knee: linear, then a fast bend
 */
function makeSaturationCurve(
  driveDb: number,
  char: "tube" | "tape" | "trans" = "tube"
): Float32Array<ArrayBuffer> {
  const k = Math.max(1, Math.pow(10, Math.max(0, driveDb) / 20));
  const curve = new Float32Array(SAT_CURVE_N);
  for (let i = 0; i < SAT_CURVE_N; i++) {
    const x = (i / (SAT_CURVE_N - 1)) * 2 - 1;
    let y: number;
    if (char === "tape") {
      y = x / (1 + (k - 1) * Math.abs(x));
    } else if (char === "trans") {
      const a = 1 - 1 / k;
      y = x - a * x * x * x;
    } else {
      y = Math.tanh(k * x) / k;
    }
    curve[i] = y;
  }
  return curve;
}


// ---------------------------------------------------------------------------
// LEVELER constants — the broadcast ballistics shared by every leveler stage
// ---------------------------------------------------------------------------
/** silence-gate hold (ms): how long true silence must persist before the
 *  frozen ride may decay back toward unity. Pauses shorter than this never
 *  move the gain at all. */
const GATE_HOLD_MS = 2000;
/** silence-gate decay (dB/s) — a crawl, never a dump */
const GATE_DECAY_DBPS = 1;
/** leveler gain-application ramp (s) — every ride lands on a smooth
 *  exponential; no steps, no corners, no zipper */
const LEVELER_APPLY_TAU = 0.08;
/** ride-settled tolerance (dB): once within this of its target the ride
 *  freezes inside the deadband (hysteresis — no hunting around the target) */
const SETTLE_TOL_DB = 0.75;
/** peak-follower decay (dB/s) — a real peak hold, for display meters */
const PEAK_DECAY_DBPS = 6;
/** quasi-peak EMA time constant (s) — the STABLE peak estimate that feeds the
 *  leveler's staging cap (windowed peaks wiggle ±1 dB; this flattens it) */
const QUASI_PEAK_TAU = 0.6;
/** staging-cap engagement margin (dB): the cap only pulls the ride when it
 *  exceeds the cap by this much — short-window peak statistics never cross it */
const CAP_MARGIN_DB = 1.0;

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------
export class AudioEngine {
  ctx: AudioContext | null = null;
  private started = false;

  private channels = new Map<string, ChannelRt>();
  private buses = new Map<string, BusRt>();
  private rack = new Map<string, GeqRuntime>();
  private bands: BandRt[] = [];
  /** subwoofer path runtime (parallel to bands — exists even when the N-way crossover is off) */
  private subRt: SubRt | null = null;
  private outputRts = new Map<string, OutputRt>();
  /** 31-band EQ instance currently patched into the crossover input feed */
  private xoverInputEqId: string | null = null;
  private nodeCount = 0;

  // master chain (built in start())
  private masterPreGeq: GainNode | null = null;
  private masterPostGeq: GainNode | null = null;
  /** optional slow bus trim — rides the pre-limiter trim (default off) */
  private masterAgc: GainNode | null = null;
  /** clip-guard broadband attenuation (owned entirely by the guard, never by the AGC) */
  private guardTrim: GainNode | null = null;
  private limiterIn: GainNode | null = null;
  private limiterWet: GainNode | null = null;
  private limiterDry: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  /** harmonic soft ceiling — anti-hard-clip waveshaper, final stage before mainOut */
  private ceiling: WaveShaperNode | null = null;
  private ceilingSoft: Float32Array<ArrayBuffer> | null = null;
  private ceilingIdentity: Float32Array<ArrayBuffer> | null = null;
  private mainOut: GainNode | null = null;
  private xoverFeed: GainNode | null = null;
  private monitorGain: GainNode | null = null;
  private monitorSelectId = "MAIN";
  private monitorSelectNode: AudioNode | null = null;
  /** operator cue-switch — silences ONLY the local monitor leg (speakers);
   *  hardware output feeds and the OBS tap are completely unaffected */
  private monitorMuted = false;
  /** monitor listening level in dB (0.9 linear ≈ −0.9 dB) */
  private monitorLevelDb = -0.92;
  /** explicit output endpoint the monitor bus is routed to (null = system default) */
  activeSinkId: string | null = null;

  // analysis
  masterAnalyser: AnalyserNode | null = null; // post main-out (sum)
  masterAnalyserL: AnalyserNode | null = null; // left channel tap
  masterAnalyserR: AnalyserNode | null = null; // right channel tap
  preEqAnalyser: AnalyserNode | null = null; // pre master-GEQ
  /** post master-GEQ FFT — the clip-guard frequency-attribution tap */
  guardAnalyser: AnalyserNode | null = null;
  private guardFft = new Float32Array(4096);
  /** time-domain buffer for the master bus drive measurement (pre-AGC tap) */
  private masterDrivePcm = new Float32Array(8192);
  private masterPcm = new Float32Array(2048);
  private masterPcmL = new Float32Array(1024);
  private masterPcmR = new Float32Array(1024);

  // buffers
  private pinkBuf: AudioBuffer | null = null;
  private whiteBuf: AudioBuffer | null = null;
  private sweepBuf: AudioBuffer | null = null;
  /** ground-loop test stacks, one per mains reference (rendered at start) */
  private humBuf50: AudioBuffer | null = null;
  private humBuf60: AudioBuffer | null = null;

  // live hardware input streams, shared per device across channels
  private inputStreams = new Map<string, MediaStream>();

  // telemetry
  private probe: AudioWorkletNode | null = null;
  private xruns = 0;
  private callbackTotal = 0;

  // recording
  private recDest: MediaStreamAudioDestinationNode | null = null;
  private recorder: MediaRecorder | null = null;
  private recChunks: Blob[] = [];

  // OBS bridge tap (post-limiter master mix)
  private obsTap: AudioWorkletNode | null = null;
  obsTapEnabled = false;
  /** main-thread sink for interleaved Float32 chunks of the processed master mix */
  onObsChunk: ((chunk: Float32Array) => void) | null = null;

  // BROADCAST MASTERING RACK — see BroadcastDspParams for the chain diagram.
  // Runs ONLY on the broadcast leg (mainOut → … → obsTap); the room feeds,
  // hardware outputs and the local monitor leg are untouched.
  private bIn: GainNode | null = null;
  private bDry: GainNode | null = null;
  private bLowCut: BiquadFilterNode | null = null;
  private bPresence: BiquadFilterNode | null = null;
  private bComp: DynamicsCompressorNode | null = null;
  private bLimiter: DynamicsCompressorNode | null = null;
  private bWet: GainNode | null = null;
  private bStereo: GainNode | null = null;
  private bMono: GainNode | null = null;
  private bAvDelay: DelayNode | null = null;
  private bOut: GainNode | null = null;
  /** true delivered broadcast-leg level (post rack, pre tap) */
  private bStreamAnalyser: AnalyserNode | null = null;
  private bStreamPcm = new Float32Array(1024);
  /** K-weighted LUFS measurement taps (ITU-R BS.1770 pre-filter, momentary) */
  private kWRoom: BiquadFilterNode[] = [];
  private kWStream: BiquadFilterNode[] = [];
  private lufsRoomAnalyser: AnalyserNode | null = null;
  private lufsStreamAnalyser: AnalyserNode | null = null;
  private lufsRoomPcm = new Float32Array(2048);
  private lufsStreamPcm = new Float32Array(2048);
  /** 20 Hz sampler feeding the 400 ms mean-square rings */
  private lufsTimer: ReturnType<typeof setInterval> | null = null;
  private lufsRoomRing: number[] = [];
  private lufsStreamRing: number[] = [];
  private lufsRoom = -120;
  private lufsStream = -120;

  // ---------------------------------------------------------------------------
  // SIGNAL INTELLIGENCE runtime
  // ---------------------------------------------------------------------------
  private intelCfg: IntelligenceCfg = defaultIntelligence();
  private intelTimer: ReturnType<typeof setInterval> | null = null;
  private intelCh = new Map<string, LevelerState>();
  /** bus-trim leveler state (optional slow master trim) */
  private intelBusTrim = newLevelerState();
  private intelMaster = {
    slowDb: -120,
    fastPeakDb: -120,
    /** program level at the bus, measured PRE bus-trim (open loop) */
    driveSlowDb: -120,
    driveFastPeakDb: -120,
    /** quasi-peak EMA of the bus drive peak — stable staging-cap input */
    driveQuasiPeakDb: -120,
    agcDb: 0,
    guardTrimDb: 0,
    suggestedMasterDb: 0,
    /** smoothed output-limiter gain reduction (dB, ≤ 0) */
    limiterGrDb: 0,
    /** wall ms when sustained limiter stress began (0 = none) */
    stressSince: 0,
    /** true while a stress episode is latched */
    stressActive: false,
    lastEventTs: 0,
    lastStrikeLogTs: 0,
    events: [] as number[],
    bandEnergyDb: new Array(31).fill(-120) as number[],
    strikes: new Array(31).fill(0) as number[],
    suggestions: [] as IntelSuggestion[],
    suggestionSeq: 1,
    recoveredLogged: new Set<number>(),
  };

  // events
  onLog: ((level: "info" | "warn" | "error", msg: string) => void) | null = null;

  get isStarted(): boolean {
    return this.started && this.ctx !== null;
  }

  private log(level: "info" | "warn" | "error", msg: string) {
    this.onLog?.(level, msg);
  }

  // -- node factories (count every real node for honest telemetry) -----------
  private g(): GainNode {
    this.nodeCount++;
    return this.ctx!.createGain();
  }
  private bq(type: BiquadFilterType): BiquadFilterNode {
    this.nodeCount++;
    const n = this.ctx!.createBiquadFilter();
    n.type = type;
    return n;
  }
  private an(fft = 512): AnalyserNode {
    this.nodeCount++;
    const n = this.ctx!.createAnalyser();
    n.fftSize = fft;
    n.smoothingTimeConstant = 0.55;
    return n;
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------
  async start(): Promise<void> {
    if (this.started) return;
    const ctx = new AudioContext({ latencyHint: "interactive" });
    this.ctx = ctx;
    await ctx.resume();

    this.pinkBuf = renderPinkNoise(ctx);
    this.whiteBuf = renderWhiteNoise(ctx);
    this.sweepBuf = renderSweep(ctx);
    this.humBuf50 = renderHumStack(ctx, 50);
    this.humBuf60 = renderHumStack(ctx, 60);

    // ---- master chain ----
    this.masterPreGeq = this.g(); // fed by MAIN bus output
    this.masterPostGeq = this.g();
    this.masterPreGeq.connect(this.masterPostGeq); // direct until a GEQ is assigned
    this.preEqAnalyser = this.an(4096);
    this.masterPreGeq.connect(this.preEqAnalyser);

    this.limiterIn = this.g();
    this.limiterWet = this.g();
    this.limiterDry = this.g();
    this.limiter = ctx.createDynamicsCompressor();
    this.nodeCount++;

    // SIGNAL INTELLIGENCE insertion — master chain becomes:
    //   masterPostGeq → masterAgc (harmonizer trim) → guardTrim (guard attenuation)
    //   → limiter → ceiling (harmonic soft ceiling) → mainOut
    // All master signal flows through the intelligence stages — when the AGC
    // and guard are disengaged their gains sit at unity (transparent).
    this.masterAgc = this.g();
    this.masterAgc.gain.value = 1;
    this.guardTrim = this.g();
    this.guardTrim.gain.value = 1;
    this.ceiling = ctx.createWaveShaper();
    this.nodeCount++;
    this.ceiling.oversample = "4x";
    this.buildCeilingCurves();
    this.ceiling.curve = this.ceilingIdentity;
    this.mainOut = this.g();
    this.xoverFeed = this.g();

    this.masterPostGeq.connect(this.masterAgc);
    this.masterAgc.connect(this.guardTrim);
    this.guardTrim.connect(this.limiterIn);
    this.limiterIn.connect(this.limiterWet);
    this.limiterIn.connect(this.limiterDry);
    this.limiterWet.connect(this.limiter);
    this.limiterDry.connect(this.limiter);
    this.limiter.connect(this.ceiling);
    this.ceiling.connect(this.mainOut);

    this.masterAnalyser = this.an(8192);
    this.mainOut.connect(this.masterAnalyser);
    this.mainOut.connect(this.xoverFeed);

    // clip-guard attribution tap: post master-GEQ, pre-limiter
    this.guardAnalyser = this.an(8192);
    this.guardAnalyser.smoothingTimeConstant = 0;
    this.masterPostGeq.connect(this.guardAnalyser);
    this.guardFft = new Float32Array(this.guardAnalyser.frequencyBinCount);

    // true L/R output metering (post main-out channel splitter)
    const splitter = ctx.createChannelSplitter(2);
    this.nodeCount++;
    this.masterAnalyserL = this.an(1024);
    this.masterAnalyserR = this.an(1024);
    this.mainOut.connect(splitter);
    splitter.connect(this.masterAnalyserL, 0);
    splitter.connect(this.masterAnalyserR, 1);

    // ---- buses ----
    for (const id of ["MAIN", "AUX1", "AUX2", "AUX3", "AUX4"]) this.createBus(id);

    // ---- monitor path ----
    this.monitorGain = this.g();
    this.monitorGain.gain.value = this.monitorMuted ? 0 : Math.pow(10, this.monitorLevelDb / 20);
    this.monitorGain.connect(ctx.destination);
    this.setMonitorSource("MAIN", true);

    // ---- record tap ----
    this.recDest = ctx.createMediaStreamDestination();
    this.mainOut.connect(this.recDest);

    // ---- CPU telemetry worklet (best effort) ----
    try {
      const url = URL.createObjectURL(new Blob([CPU_PROBE_CODE], { type: "text/javascript" }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      this.probe = new AudioWorkletNode(ctx, "cpu-probe");
      this.nodeCount++;
      this.probe.port.onmessage = (e) => {
        const d = e.data as { late: number; total: number };
        this.xruns = d.late;
        this.callbackTotal = d.total;
      };
      const silent = this.g();
      silent.gain.value = 0;
      silent.connect(this.probe);
      this.probe.connect(ctx.destination);
    } catch {
      this.log("warn", "Audio telemetry worklet unavailable — stability meter disabled");
    }

    // ---- OBS bridge tap (post-limiter master mix, operator-gated) ----
    try {
      const tapUrl = URL.createObjectURL(new Blob([OBS_TAP_CODE], { type: "text/javascript" }));
      await ctx.audioWorklet.addModule(tapUrl);
      URL.revokeObjectURL(tapUrl);
      this.obsTap = new AudioWorkletNode(ctx, "obs-tap");
      this.nodeCount++;
      this.obsTap.port.onmessage = (e) => {
        if (this.obsTapEnabled && this.onObsChunk) this.onObsChunk(e.data as Float32Array);
      };
      // NOTE: the tap input is fed by the broadcast mastering rack below;
      // if the rack cannot be built, the catch block wires mainOut directly.
      this.obsTapEnabled = false;
    } catch {
      this.log("warn", "OBS bridge tap unavailable — browser-source and Media-Source delivery disabled");
    }

    // ---- BROADCAST MASTERING RACK (dedicated stream leg) ----
    // mainOut ─▶ bIn ─┬─ bDry ─────────────────────────────────┐
    //                 └─ bLowCut ─▶ bPresence ─▶ bComp ─▶ bLimiter ─▶ bWet ┐
    //                                                             both ▶ bAvDelay
    //                 ─▶ [bStereo | bMono] crossfade ─▶ bOut ─▶ obsTap + meters
    // A hard dry/wet crossfade mirrors the channel comp bypass pattern; the
    // mono stage is a second crossfade around a channelCount=1 downmix node.
    try {
      const bIn = this.g();
      const bDry = this.g();
      const bLowCut = ctx.createBiquadFilter();
      bLowCut.type = "highpass";
      bLowCut.frequency.value = 90;
      bLowCut.Q.value = 0.707;
      const bPresence = ctx.createBiquadFilter();
      bPresence.type = "peaking";
      bPresence.frequency.value = 2800;
      bPresence.Q.value = 0.9;
      bPresence.gain.value = 0;
      const bComp = ctx.createDynamicsCompressor();
      bComp.threshold.value = -20;
      bComp.ratio.value = 2.5;
      bComp.attack.value = 0.01;
      bComp.release.value = 0.25;
      bComp.knee.value = 6;
      const bLimiter = ctx.createDynamicsCompressor();
      bLimiter.threshold.value = -1;
      bLimiter.ratio.value = 20;
      bLimiter.attack.value = 0.001;
      bLimiter.release.value = 0.12;
      bLimiter.knee.value = 0;
      const bWet = this.g();
      const bStereo = this.g();
      const bMono = this.g();
      bMono.channelCountMode = "explicit";
      bMono.channelCount = 1;
      bMono.channelInterpretation = "speakers";
      const bAvDelay = ctx.createDelay(1.0);
      bAvDelay.delayTime.value = 0;
      const bOut = this.g();

      // dry + wet legs
      bIn.connect(bDry).connect(bAvDelay);
      bIn.connect(bLowCut);
      bLowCut.connect(bPresence).connect(bComp).connect(bLimiter).connect(bWet).connect(bAvDelay);
      // stereo / mono crossfade into the shared output
      bAvDelay.connect(bStereo).connect(bOut);
      bAvDelay.connect(bMono).connect(bOut);

      // delivery + measurement taps
      if (this.obsTap) bOut.connect(this.obsTap);
      const bStreamAnalyser = this.an(1024);
      bOut.connect(bStreamAnalyser);

      // K-weighted LUFS taps: ITU-R BS.1770 pre-filter = high-shelf (+4 dB @ ~1.7 kHz)
      // in series with a highpass (~38 Hz). One chain for the room (mainOut),
      // one for the stream leg (bOut) — measurement only, never audible.
      const kRoom = this.buildKWeight();
      const kStream = this.buildKWeight();
      this.mainOut?.connect(kRoom[0]);
      bOut.connect(kStream[0]);
      const lufsRoomAnalyser = this.an(2048);
      const lufsStreamAnalyser = this.an(2048);
      kRoom[kRoom.length - 1].connect(lufsRoomAnalyser);
      kStream[kStream.length - 1].connect(lufsStreamAnalyser);

      this.bIn = bIn;
      this.bDry = bDry;
      this.bLowCut = bLowCut;
      this.bPresence = bPresence;
      this.bComp = bComp;
      this.bLimiter = bLimiter;
      this.bWet = bWet;
      this.bStereo = bStereo;
      this.bMono = bMono;
      this.bAvDelay = bAvDelay;
      this.bOut = bOut;
      this.bStreamAnalyser = bStreamAnalyser;
      this.kWRoom = kRoom;
      this.kWStream = kStream;
      this.lufsRoomAnalyser = lufsRoomAnalyser;
      this.lufsStreamAnalyser = lufsStreamAnalyser;
      if (this.mainOut) this.mainOut.connect(bIn);
      this.nodeCount += 13;

      // momentary-LUFS sampler: 20 Hz blocks into a 400 ms mean-square ring
      this.lufsTimer = setInterval(() => this.sampleLufs(), 50);
    } catch {
      // rack unavailable — feed the tap straight from the master output
      if (this.mainOut && this.obsTap) this.mainOut.connect(this.obsTap);
      this.log("warn", "Broadcast mastering rack unavailable — OBS tap runs unprocessed");
    }

    this.started = true;
    this.log(
      "info",
      `Audio engine started — ${ctx.sampleRate} Hz, base latency ${((ctx.baseLatency ?? 0) * 1000).toFixed(1)} ms`
    );

    // SIGNAL INTELLIGENCE — arm the configured state on the fresh graph
    this.applyIntelligence(this.intelCfg);
  }

  /** Precompute the soft-ceiling (harmonic soft-knee) and identity curves */
  private buildCeilingCurves(): void {
    const n = 4096;
    const identity = new Float32Array(n);
    const soft = new Float32Array(n);
    const knee = 0.6; // linear below −4.4 dBFS, asymptote at 1.0 (0 dBFS)
    for (let i = 0; i < n; i++) {
      const x = -1 + (2 * i) / (n - 1);
      identity[i] = x;
      const a = Math.abs(x);
      const y = a < knee ? a : knee + (1 - knee) * Math.tanh((a - knee) / (1 - knee));
      soft[i] = Math.sign(x) * Math.min(y, 1);
    }
    this.ceilingIdentity = identity;
    this.ceilingSoft = soft;
  }

  stop(): void {
    if (!this.ctx) return;
    if (this.recorder?.state === "recording") void this.recorder.stop();
    if (this.lufsTimer) {
      clearInterval(this.lufsTimer);
      this.lufsTimer = null;
    }
    void this.ctx.close();
    this.ctx = null;
    this.started = false;
    this.activeSinkId = null;
    this.channels.clear();
    this.buses.clear();
    this.rack.clear();
    this.xoverInputEqId = null;
    this.bands = [];
    for (const rt of this.outputRts.values()) this.teardownOutputRt(rt);
    this.outputRts.clear();
    this.nodeCount = 0;
    this.probe = null;
    this.obsTap = null;
    this.obsTapEnabled = false;
    this.onObsChunk = null;
    // broadcast mastering rack teardown
    this.bIn = null;
    this.bDry = null;
    this.bLowCut = null;
    this.bPresence = null;
    this.bComp = null;
    this.bLimiter = null;
    this.bWet = null;
    this.bStereo = null;
    this.bMono = null;
    this.bAvDelay = null;
    this.bOut = null;
    this.bStreamAnalyser = null;
    this.kWRoom = [];
    this.kWStream = [];
    this.lufsRoomAnalyser = null;
    this.lufsStreamAnalyser = null;
    this.lufsRoomRing = [];
    this.lufsStreamRing = [];
    this.lufsRoom = -120;
    this.lufsStream = -120;
    // signal intelligence teardown
    this.stopIntelLoop();
    this.intelCh.clear();
    this.intelBusTrim = newLevelerState();
    this.intelMaster.suggestions = [];
    this.intelMaster.events = [];
    this.intelMaster.agcDb = 0;
    this.intelMaster.limiterGrDb = 0;
    this.intelMaster.stressSince = 0;
    this.intelMaster.stressActive = false;
    this.intelMaster.guardTrimDb = 0;
    this.intelMaster.strikes = new Array(31).fill(0);
    this.intelMaster.bandEnergyDb = new Array(31).fill(-120);
    this.masterAgc = null;
    this.guardTrim = null;
    this.ceiling = null;
    this.guardAnalyser = null;
    this.log("info", "Audio engine stopped");
  }

  // ---------------------------------------------------------------------------
  // Buses
  // ---------------------------------------------------------------------------
  private createBus(id: string): BusRt {
    const ctx = this.ctx!;
    const input = this.g();
    const preGeq = this.g();
    const postGeq = this.g();
    const fader = this.g();
    const analyser = this.an(1024);
    const output = this.g();
    input.connect(preGeq);
    preGeq.connect(postGeq);
    postGeq.connect(fader);
    fader.connect(analyser);
    fader.connect(output);
    if (id === "MAIN" && this.masterPreGeq) output.connect(this.masterPreGeq);
    const rt: BusRt = { id, input, preGeq, postGeq, fader, analyser, output, pcm: new Float32Array(1024) };
    this.buses.set(id, rt);
    return rt;
  }

  getBusInput(id: string): GainNode | null {
    return this.buses.get(id)?.input ?? null;
  }

  // ---------------------------------------------------------------------------
  // Channels
  // ---------------------------------------------------------------------------
  addChannel(p: ChannelParams): void {
    if (!this.ctx || this.channels.has(p.id)) return;
    const ctx = this.ctx;

    const srcGain = this.g();

    // ▸PREAMP input load model — the input-class filter. Flat for MIC/LINE
    // (a good preamp never colors the source); DI feeds carry the exact
    // pickup + cable + Z-in RLC response (see computeInstLoad). This is the
    // CONNECTOR network: the source node feeds it directly, and it lives
    // ahead of the DI box (the DI plugs into the instrument, the console
    // plugs into the DI) — with a series makeup gain for the loaded
    // divider's DC loss.
    const classLoad = this.bq("lowpass");
    classLoad.frequency.value = CLASS_LOAD_HZ.mic;
    classLoad.Q.value = 0.707;
    const instMakeup = this.g();

    // ▸DI BOX — the direct injection stage, physically between the
    // instrument network and the preamp gain:
    //   [load network] → PAD → DC-BLOCK/IRON (wet·dry) → LIFT notches → [GAIN]
    //   [load network] → THRU (parallel, pre-DI) → output patch → real amp
    // The pad feeds the conversion; the DC block models the transformer
    // primary (passive) or coupling cap (active); the iron curve only ever
    // crosses the passive path; the notch bank is the ground lift. All
    // stages bypass to exact unity, so DI OUT = the console's own INST jack.
    const diPad = this.g();
    const diDc = this.bq("highpass");
    diDc.frequency.value = 2;
    diDc.Q.value = 0.707;
    const diSat = ctx.createWaveShaper();
    diSat.curve = makeDiTransformerCurve();
    diSat.oversample = "2x";
    this.nodeCount++;
    const diSatWet = this.g();
    const diSatDry = this.g();
    const diNotches: BiquadFilterNode[] = [];
    for (let i = 0; i < DI_NOTCH_COUNT; i++) {
      const n = this.bq("peaking");
      n.frequency.value = 50 * (i + 1);
      n.Q.value = DI_NOTCH_Q;
      n.gain.value = 0; // GND — transparent until the lift opens the loop
      diNotches.push(n);
    }
    // THRU jack — parallel pre-DI tap; patched out via "THRU:chId" only
    const thruTap = this.g();

    // ▸DI GROUND-LOOP TEST — the synthesized hum stack, summed at the source
    // point (the physical position where shield-borne hum enters: in series
    // with the instrument, ahead of the DI box). One looping source per
    // channel, gated by humTest; the mains variant follows the channel's
    // diMainsHz setting (buffer selected at apply time).
    const humTest = this.g();
    humTest.gain.value = 0;
    const humSrc = ctx.createBufferSource();
    humSrc.loop = true;
    humSrc.buffer = this.humBuf50;
    try {
      humSrc.start();
    } catch {
      /* already started or context closed — gated silent either way */
    }
    this.nodeCount++;
    humSrc.connect(humTest);
    humTest.connect(classLoad);

    const trim = this.g();

    // ▸PREAMP saturation stage — true analog-style soft clip. Wet/dry gain
    // pair around a WaveShaper gives a click-free hard bypass exactly like
    // the compressor's crossfade; the curve carries the drive amount and is
    // normalized (tanh(k·x)/k) so low-level signals pass at unity — DRIVE adds
    // harmonic density, never hidden make-up gain.
    const sat = ctx.createWaveShaper();
    sat.curve = makeSaturationCurve(0);
    sat.oversample = "2x";
    this.nodeCount++;
    const satWet = this.g();
    const satDry = this.g();

    // ▸PREAMP output tap — the gain-staging meter point (see ChannelRt).
    const inputAnalyser = this.an(512);

    // ▸PREAMP CLIP GUARD — analog-style peak protection at the preamp output.
    // True hard-bypass crossfade (wet/dry gain pair exactly like the comp and
    // saturation stages), so when OFF the path is pure gain nodes with zero
    // added latency — the DynamicsCompressor's ~6 ms algorithmic delay only
    // ever engages when the operator asks for protection.
    const clip = ctx.createDynamicsCompressor();
    this.nodeCount++;
    clip.threshold.value = -1;
    clip.ratio.value = 20;
    clip.knee.value = 0;
    clip.attack.value = 0.001;
    clip.release.value = 0.08;
    const clipWet = this.g();
    const clipDry = this.g();
    const clipOut = this.g();

    const pol = this.g();
    const delay = ctx.createDelay(0.5);
    this.nodeCount++;
    const hpf = this.bq("highpass");
    hpf.frequency.value = 5;
    hpf.Q.value = 0.707;
    const lpf = this.bq("lowpass");
    lpf.frequency.value = 21000;
    lpf.Q.value = 0.707;

    // LEVEL HARMONIZER stage — engine-owned gain after the filters, pre-EQ.
    // Measurement taps the filter output so HPF/LPF remove rumble/hiss that
    // would otherwise fool the level detector.
    const preGeq = this.g();
    const postGeq = this.g();
    preGeq.connect(postGeq);
    const agcGain = this.g();
    agcGain.gain.value = 1;
    const agcAnalyser = this.an(2048);
    lpf.connect(agcGain);
    lpf.connect(agcAnalyser);
    agcGain.connect(preGeq);

    const peq: BiquadFilterNode[] = [];
    let node: AudioNode = postGeq;
    for (let i = 0; i < 4; i++) {
      const b = this.bq("peaking");
      b.frequency.value = [100, 400, 1600, 6300][i];
      b.Q.value = 1;
      b.gain.value = 0;
      node.connect(b);
      node = b;
      peq.push(b);
    }

    const compIn = this.g();
    const compWet = this.g();
    const compDry = this.g();
    const comp = ctx.createDynamicsCompressor();
    this.nodeCount++;
    const makeup = this.g();
    node.connect(compIn);
    compIn.connect(compWet);
    compIn.connect(compDry);
    compWet.connect(comp);
    compDry.connect(makeup);
    comp.connect(makeup);

    const fader = this.g();
    const panner = ctx.createStereoPanner();
    this.nodeCount++;
    const analyser = this.an(512);
    makeup.connect(fader);
    fader.connect(panner);
    // single post-panner meter tap — a second feed from the fader would
    // SUM into the analyser and read ~+6 dB hot (mono + panned copy)
    panner.connect(analyser);

    const sends = new Map<string, GainNode>();
    // MAIN bus assign — a post-panner gate so a channel can be removed from
    // the main mix while AUX sends, meters and PFL keep working.
    const mainGain = this.g();
    const mainIn = this.buses.get("MAIN")?.input;
    panner.connect(mainGain);
    if (mainIn) mainGain.connect(mainIn);

    // ── input chain, in physical order ──────────────────────────────────
    // source → classLoad (pickup + Z-in network) → instMakeup
    //        → DI BOX (pad → dc/iron → lift) → srcGain (GAIN+PAD) → trim
    // humTest (ground-loop test stack) also sums into classLoad — the
    // shield's physical summing point, ahead of the DI box.
    // The source node itself connects to classLoad (startSource /
    // assignLiveInput); the DI sits ahead of the console's gain stage so the
    // transformer's drive point is the SOURCE level, never console gain —
    // exactly like an external box. All LTI stages bypass to unity.
    classLoad.connect(instMakeup);
    instMakeup.connect(thruTap); // THRU — parallel pre-DI jack
    instMakeup.connect(diPad); // series leg — the DI in circuit
    diPad.connect(diDc);
    diDc.connect(diSatWet);
    diDc.connect(diSatDry);
    diSatWet.connect(diSat);
    diSat.connect(diNotches[0]);
    diSatDry.connect(diNotches[0]);
    for (let i = 0; i + 1 < diNotches.length; i++) diNotches[i].connect(diNotches[i + 1]);
    diNotches[diNotches.length - 1].connect(srcGain);
    srcGain.connect(trim);
    trim.connect(satWet);
    satWet.connect(sat);
    sat.connect(pol);
    trim.connect(satDry);
    satDry.connect(pol);
    pol.connect(clipWet);
    clipWet.connect(clip);
    clip.connect(clipOut);
    pol.connect(clipDry);
    clipDry.connect(clipOut);
    clipOut.connect(inputAnalyser); // preamp output tap (no downstream load)
    clipOut.connect(delay);
    delay.connect(hpf);
    hpf.connect(lpf);
    lpf.connect(preGeq);

    const rt: ChannelRt = {
      id: p.id,
      source: null,
      streamNode: null,
      streamDeviceId: null,
      srcGain,
      classLoad,
      instMakeup,
      diPad,
      diDc,
      diSat,
      diSatWet,
      diSatDry,
      diNotches,
      thruTap,
      humTest,
      humSrc,
      trim,
      sat,
      satWet,
      satDry,
      satCurveDb: 0,
      satChar: "tube",
      clipWet,
      clipDry,
      clipOut,
      clip,
      inputAnalyser,
      inputPcm: new Float32Array(512),
      pol,
      delay,
      hpf,
      lpf,
      agcGain,
      agcAnalyser,
      agcPcm: new Float32Array(2048),
      preGeq,
      postGeq,
      peq,
      compIn,
      compWet,
      compDry,
      comp,
      compOn: false,
      makeup,
      fader,
      panner,
      mainGain,
      analyser,
      sends,
      fileBuffer: null,
      pcm: new Float32Array(512),
    };
    this.channels.set(p.id, rt);
    this.applyChannel(p);
    this.log("info", `Channel online: ${p.name}`);
  }

  removeChannel(id: string): void {
    const rt = this.channels.get(id);
    if (!rt) return;
    this.stopSource(id);
    this.closeLiveInput(id);
    try {
      rt.srcGain.disconnect();
      try { rt.classLoad.disconnect(); } catch { /* noop */ }
      try { rt.instMakeup.disconnect(); } catch { /* noop */ }
      try { rt.diPad.disconnect(); } catch { /* noop */ }
      try { rt.diDc.disconnect(); } catch { /* noop */ }
      try { rt.diSatWet.disconnect(); } catch { /* noop */ }
      try { rt.diSatDry.disconnect(); } catch { /* noop */ }
      try { rt.diSat.disconnect(); } catch { /* noop */ }
      for (const n of rt.diNotches) {
        try { n.disconnect(); } catch { /* noop */ }
      }
      try { rt.thruTap.disconnect(); } catch { /* noop */ }
      try {
        if (rt.humSrc) rt.humSrc.stop();
      } catch { /* noop */ }
      try { if (rt.humSrc) rt.humSrc.disconnect(); } catch { /* noop */ }
      try { rt.humTest.disconnect(); } catch { /* noop */ }
      rt.trim.disconnect();
      rt.satWet.disconnect();
      rt.satDry.disconnect();
      try { rt.sat.disconnect(); } catch { /* noop */ }
      try { rt.clipWet.disconnect(); } catch { /* noop */ }
      try { rt.clipDry.disconnect(); } catch { /* noop */ }
      try { rt.clip.disconnect(); } catch { /* noop */ }
      try { rt.clipOut.disconnect(); } catch { /* noop */ }
      try { rt.inputAnalyser.disconnect(); } catch { /* noop */ }
      rt.panner.disconnect();
      try { rt.mainGain.disconnect(); } catch { /* noop */ }
      rt.fader.disconnect();
    } catch {
      /* noop */
    }
    this.channels.delete(id);
    this.intelCh.delete(id);
    this.nodeCount = Math.max(0, this.nodeCount - 30);
    this.log("info", `Channel offline: ${id}`);
  }

  /** Apply full channel params. Called on every parameter change (diffed). */
  applyChannel(p: ChannelParams, soloActive = false): void {
    const rt = this.channels.get(p.id);
    if (!rt || !this.ctx) return;
    const t = this.ctx.currentTime;
    const set = (param: AudioParam, v: number, tc = 0.02) => param.setTargetAtTime(v, t, tc);

    // source assignment — "open" means unassigned: no source node, inactive
    if (p.source !== "live" && rt.streamNode) this.closeLiveInput(p.id);
    if (p.source === "open") {
      this.stopSource(p.id);
    } else if (!rt.source || rt.source.type !== p.source) {
      this.startSource(p.id, p.source, p.sineFreq, p.sourceLevel);
    } else if (p.source === "sine") {
      const osc = rt.source.node as OscillatorNode;
      osc.frequency?.setTargetAtTime(p.sineFreq, t, 0.02);
    }
    const inactive =
      p.source === "open" ||
      (p.source === "file" && !rt.fileBuffer) ||
      (p.source === "live" && !rt.streamNode);
    // ▸PREAMP GAIN stage — input attenuation with the PAD folded in ahead of
    // the gain law (a −20 dB pad sits between the connector and the first
    // stage, exactly like the hardware switch).
    const preampDb = p.sourceLevel + (p.pad ? -20 : 0);
    set(rt.srcGain.gain, inactive ? 0 : dbToGain(preampDb));

    // ▸PREAMP saturation — crossfade wet/dry on drive changes; rebuild the
    // curve only when the drive value or character actually moved
    // (applyChannel runs on every parameter change, curve tables are
    // 1024-point and not free).
    const driveDb = Math.max(0, Math.min(24, p.driveDb || 0));
    const char: "tube" | "tape" | "trans" =
      p.driveChar === "tape" || p.driveChar === "trans" ? p.driveChar : "tube";
    set(rt.satWet.gain, driveDb > 0 ? 1 : 0, 0.01);
    set(rt.satDry.gain, driveDb > 0 ? 0 : 1, 0.01);
    if (driveDb !== rt.satCurveDb || char !== rt.satChar) {
      rt.satCurveDb = driveDb;
      rt.satChar = char;
      rt.sat.curve = makeSaturationCurve(driveDb, char);
    }

    // ▸PREAMP input class + instrument (Hi-Z) load model.
    // MIC/LINE stay flat (honest: a good preamp never colors the source).
    // DI carries the exact pickup + cable + Z-in network: the classLoad
    // biquad is the RLC 2nd-order lowpass (f₀, Q from the divider math) and
    // instMakeup applies the loaded divider's DC loss — the whole "Z trick".
    // With the DI BOX in circuit the pickup sees the DI's own input Z
    // (140 kΩ reflected iron on passive / 1 MΩ JFET on active), exactly like
    // plugging into a real direct box instead of the console's INST jack.
    const diOn = p.inputClass === "di" && p.diOn === true;
    const diType: ChannelParams["diType"] = p.diType === "active" ? "active" : "passive";
    const effZ = diOn ? DI_INPUT_Z[diType] : p.instZ;
    if (p.inputClass === "di") {
      const load = computeInstLoad(p.instPickup, p.instCablePf, effZ);
      if (load.flat) {
        set(rt.classLoad.frequency, CLASS_LOAD_HZ.mic, 0.03);
        set(rt.classLoad.Q, 0.707, 0.03);
        set(rt.instMakeup.gain, 1, 0.03);
      } else {
        set(rt.classLoad.frequency, load.f0, 0.03);
        set(rt.classLoad.Q, load.q, 0.03);
        set(rt.instMakeup.gain, dbToGain(load.makeupDb), 0.03);
      }
    } else {
      set(rt.classLoad.frequency, CLASS_LOAD_HZ[p.inputClass ?? "mic"] ?? CLASS_LOAD_HZ.mic, 0.03);
      set(rt.classLoad.Q, 0.707, 0.03);
      set(rt.instMakeup.gain, 1, 0.03);
    }

    // ▸DI BOX — the direct injection stage (see the research block). Every
    // stage bypasses to exact unity, so DI OUT restores the console's own
    // INST input with zero residue.
    // PAD: ahead of the conversion, the real hot-instrument protection.
    set(rt.diPad.gain, diOn ? dbToGain(-(p.diPadDb ?? 0)) : 1, 0.01);
    // Galvanic isolation — the DC/subsonic block, with the REAL primary-
    // inductance law: f₋₃dB = Z_source / (2π·L_p). A passive DI's iron corner
    // scales with the modeled source impedance (hot passive pickups load the
    // iron slightly more; an active instrument sees it flat). ACTIVE: the
    // coupling capacitor ≈ 20 Hz. Out of circuit: 2 Hz (subsonic guard only
    // — the console's own INST path stays honest).
    const zs = INST_PICKUP_MODELS[p.instPickup ?? "single"].r;
    const fDcPassive = clamp(zs / (2 * Math.PI * DI_PRIMARY_L_H), 2, 12);
    set(
      rt.diDc.frequency,
      diOn ? (diType === "active" ? 20 : fDcPassive) : 2,
      0.02
    );
    // Transformer iron — the passive core saturation curve, crossfaded like
    // every stage (active buffers are clean by design).
    set(rt.diSatWet.gain, diOn && diType === "passive" ? 1 : 0, 0.01);
    set(rt.diSatDry.gain, diOn && diType === "passive" ? 0 : 1, 0.01);
    // REAL TRANSFORMER ISOLATION — the notch depth follows the topology
    // matrix, not a single switch law. PASSIVE: the iron blocks shield-borne
    // hum by physics even at GND (CMRR floor −18 dB) and LIFT is total
    // galvanic isolation (−30 dB). ACTIVE: ground-referenced electronics
    // pass hum at GND (−6 dB residual) and LIFT breaks the loop (−24 dB).
    // The notch bank is real DSP, so it removes a REAL interface ground-loop
    // hum exactly as it does the synthesized test stack.
    const mainsHz = p.diMainsHz === 60 ? 60 : 50;
    const notchDb = diOn
      ? p.diLift !== false
        ? DI_NOTCH_DB_MATRIX[diType].lift
        : DI_NOTCH_DB_MATRIX[diType].gnd
      : 0;
    for (let i = 0; i < rt.diNotches.length; i++) {
      const n = rt.diNotches[i];
      set(n.frequency, mainsHz * (i + 1), 0.05);
      set(n.Q, DI_NOTCH_Q, 0.05);
      set(n.gain, notchDb, 0.05);
    }
    // THRU jack — the parallel pre-DI amp feed, live only while the DI is in
    // circuit and the thru cable is connected.
    set(rt.thruTap.gain, diOn && p.diThruOn === true ? 1 : 0, 0.02);
    // GROUND-LOOP TEST — the synthesized mains hum stack at the source point
    // (ahead of the DI, where the shield rides in the physical world). The
    // buffer follows the channel's mains reference so the test targets the
    // operator's local ground-loop family.
    if (rt.humSrc && rt.humSrc.buffer !== (mainsHz === 60 ? this.humBuf60 : this.humBuf50)) {
      rt.humSrc.buffer = mainsHz === 60 ? this.humBuf60 : this.humBuf50;
    }
    set(rt.humTest.gain, p.diHumTest === true ? 1 : 0, 0.05);

    // ▸PREAMP clip guard — hard-bypass crossfade (transparent when off)
    set(rt.clipWet.gain, p.clipGuard ? 1 : 0, 0.01);
    set(rt.clipDry.gain, p.clipGuard ? 0 : 1, 0.01);

    set(rt.trim.gain, dbToGain(p.trim));
    set(rt.pol.gain, p.polarity ? -1 : 1);
    set(rt.delay.delayTime, p.delayMs / 1000, 0.05);
    set(rt.hpf.frequency, p.hpfOn ? p.hpfFreq : 5, 0.03);
    set(rt.lpf.frequency, p.lpfOn ? p.lpfFreq : 21000, 0.03);

    // PEQ
    for (let i = 0; i < 4; i++) {
      const b = rt.peq[i];
      const st = p.peqBands[i];
      if (!st) continue;
      const transparent =
        !p.peqOn ||
        !st.on ||
        ((st.type === "peaking" || st.type === "lowshelf" || st.type === "highshelf") && st.gain === 0);
      if (transparent) {
        b.type = "peaking";
        b.gain.setTargetAtTime(0, t, 0.02);
      } else {
        b.type = st.type;
        b.frequency.setTargetAtTime(clamp(st.freq, 10, 21000), t, 0.02);
        b.Q.setTargetAtTime(Math.max(0.1, st.q), t, 0.02);
        b.gain.setTargetAtTime(st.gain, t, 0.02);
      }
    }

    // compressor
    const c = p.comp;
    rt.compOn = p.compOn;
    rt.comp.threshold.setTargetAtTime(c.threshold, t, 0.02);
    rt.comp.ratio.setTargetAtTime(c.ratio, t, 0.02);
    rt.comp.attack.setTargetAtTime(c.attack, t, 0.02);
    rt.comp.release.setTargetAtTime(c.release, t, 0.02);
    rt.comp.knee.setTargetAtTime(c.knee, t, 0.02);
    set(rt.compWet.gain, p.compOn ? 1 : 0, 0.01);
    set(rt.compDry.gain, p.compOn ? 0 : 1, 0.01);
    set(rt.makeup.gain, dbToGain(p.compOn ? c.makeup : 0));

    // fader + solo-in-place
    const muted = p.mute || (soloActive && !p.solo);
    const faderDb = muted ? -Infinity : p.fader;
    set(rt.fader.gain, faderDb <= -59.5 ? 0 : dbToGain(faderDb), 0.015);

    set(rt.panner.pan, clamp(p.pan, -1, 1), 0.02);

    // MAIN bus assign — a removed channel keeps its meters, sends and PFL
    set(rt.mainGain.gain, p.mainOn === false ? 0 : 1, 0.015);

    // AUX sends (post-fader) — create any missing send paths on demand;
    // each send carries its own ON/OFF assign (level lives in sends)
    this.ensureSends(p, Object.keys(p.sends));
    for (const [busId, level] of Object.entries(p.sends)) {
      if (busId === "MAIN") continue;
      const send = rt.sends.get(busId);
      const on = p.sendOns ? p.sendOns[busId] !== false : true;
      if (send) set(send.gain, on ? dbToGain(level) : 0);
    }

    // GEQ instance assignment
    this.rewireChannelGeq(rt, p.geqInstanceId);
  }

  ensureSends(p: ChannelParams, busIds: string[]): void {
    const rt = this.channels.get(p.id);
    if (!rt || !this.ctx) return;
    for (const busId of busIds) {
      if (busId === "MAIN" || rt.sends.has(busId)) continue;
      const send = this.g();
      rt.fader.connect(send);
      const bus = this.buses.get(busId);
      if (bus) send.connect(bus.input);
      rt.sends.set(busId, send);
      const on = p.sendOns ? p.sendOns[busId] !== false : true;
      send.gain.value = on ? dbToGain(p.sends[busId] ?? -60) : 0;
    }
  }

  private rewireChannelGeq(rt: ChannelRt, instanceId: string | null): void {
    const cur = (rt.preGeq as unknown as { __geq?: string }).__geq ?? null;
    if (cur === instanceId) return;
    try {
      rt.preGeq.disconnect();
      if (cur) {
        const inst = this.rack.get(cur);
        if (inst) {
          try {
            inst.output.disconnect(rt.postGeq);
          } catch {
            /* noop */
          }
        }
      }
    } catch {
      /* noop */
    }
    (rt.preGeq as unknown as { __geq?: string }).__geq = instanceId ?? undefined;
    if (instanceId && this.rack.has(instanceId)) {
      const inst = this.rack.get(instanceId)!;
      rt.preGeq.connect(inst.input);
      inst.output.connect(rt.postGeq);
    } else {
      rt.preGeq.connect(rt.postGeq);
    }
  }

  // ---------------------------------------------------------------------------
  // Sources
  // ---------------------------------------------------------------------------
  startSource(id: string, type: SourceType, sineFreq = 1000, levelDb = -12): void {
    const rt = this.channels.get(id);
    if (!rt || !this.ctx) return;
    this.stopSource(id);
    const ctx = this.ctx;
    let node: AudioNode;
    let stop: () => void = () => {};

    const bufferSource = (buf: AudioBuffer) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.start();
      return {
        node: src as AudioNode,
        stop: () => {
          try {
            src.stop();
            src.disconnect();
          } catch {
            /* noop */
          }
        },
      };
    };

    if (type === "live") {
      if (rt.streamNode) {
        // persistent hardware tap — reused, never duplicated
        node = rt.streamNode;
        stop = () => {};
      } else {
        const g = this.g();
        g.gain.value = 0;
        node = g;
        stop = () => {
          try {
            g.disconnect();
          } catch {
            /* noop */
          }
        };
      }
    } else if (type === "pink" && this.pinkBuf) {
      const s = bufferSource(this.pinkBuf);
      node = s.node;
      stop = s.stop;
    } else if (type === "white" && this.whiteBuf) {
      const s = bufferSource(this.whiteBuf);
      node = s.node;
      stop = s.stop;
    } else if (type === "sweep" && this.sweepBuf) {
      const s = bufferSource(this.sweepBuf);
      node = s.node;
      stop = s.stop;
    } else if (type === "sine") {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = sineFreq;
      osc.start();
      node = osc;
      stop = () => {
        try {
          osc.stop();
          osc.disconnect();
        } catch {
          /* noop */
        }
      };
    } else if (type === "file" && rt.fileBuffer) {
      const s = bufferSource(rt.fileBuffer);
      node = s.node;
      stop = s.stop;
    } else {
      const g = this.g();
      g.gain.value = 0;
      node = g;
      stop = () => {
        try {
          g.disconnect();
        } catch {
          /* noop */
        }
      };
    }
    node.connect(rt.classLoad);
    rt.srcGain.gain.value = dbToGain(
      type === "open" || (type === "file" && !rt.fileBuffer) || (type === "live" && !rt.streamNode)
        ? -Infinity
        : levelDb
    );
    rt.source = { node, type, stop };
  }

  stopSource(id: string): void {
    const rt = this.channels.get(id);
    if (!rt || !rt.source) return;
    if (rt.source.type === "live") {
      // persistent hardware tap — torn down only via closeLiveInput
      rt.source = null;
      return;
    }
    rt.source.stop();
    try {
      rt.source.node.disconnect();
    } catch {
      /* noop */
    }
    rt.source = null;
  }

  // -------------------------------------------------------------------------
  // Live hardware inputs (getUserMedia) — assignment & permission handling
  // -------------------------------------------------------------------------

  /** Request microphone permission so enumerateDevices() can reveal labels. */
  async ensureInputPermission(): Promise<boolean> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return false;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      return true;
    } catch {
      return false;
    }
  }

  /** Enumerate real audio input devices. Labels need a prior permission grant. */
  async enumerateInputDevices(): Promise<InputDeviceInfo[]> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const inputs = list.filter((d) => d.kind === "audioinput" && d.deviceId);
      return inputs.map((d, i) => ({
        deviceId: d.deviceId,
        label: d.label || `INPUT ${i + 1}`,
        default: d.deviceId === "default" || inputs.length === 1,
      }));
    } catch {
      return [];
    }
  }

  /** True when this runtime can route audio to an explicit output endpoint. */
  get canSelectSink(): boolean {
    if (this.ctx) {
      return typeof (this.ctx as unknown as { setSinkId?: unknown }).setSinkId === "function";
    }
    if (typeof AudioContext === "undefined") return false;
    return typeof (AudioContext.prototype as unknown as Record<string, unknown>).setSinkId === "function";
  }

  /** Enumerate real audio output endpoints (labels need a prior permission grant). */
  async enumerateOutputDevices(): Promise<OutputDeviceInfo[]> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const outs = list.filter((d) => d.kind === "audiooutput" && d.deviceId);
      return outs.map((d, i) => ({
        deviceId: d.deviceId,
        label: d.label || `OUTPUT ${i + 1}`,
        default: d.deviceId === "default" || outs.length === 1,
      }));
    } catch {
      return [];
    }
  }

  /**
   * Route the monitor bus to an explicit output endpoint via setSinkId.
   * null (or "default") returns the monitor to the OS/browser default device.
   * This is what lets a virtual audio cable feed the console input while the
   * processed audio still leaves through the real PC speakers.
   */
  async setMonitorSink(deviceId: string | null): Promise<boolean> {
    const ctx = this.ctx as unknown as { setSinkId?: (id: string) => Promise<void> } | null;
    if (!ctx) return false;
    if (typeof ctx.setSinkId !== "function") {
      this.log("warn", "Output endpoint selection unsupported in this browser — monitor follows the system default");
      return false;
    }
    try {
      await ctx.setSinkId(deviceId && deviceId !== "default" ? deviceId : "");
      this.activeSinkId = deviceId && deviceId !== "default" ? deviceId : null;
      this.log("info", this.activeSinkId ? `Monitor bus routed to output endpoint ${deviceId}` : "Monitor bus returned to system default output");
      return true;
    } catch (e) {
      this.log("error", `Failed to route monitor output: ${String(e)}`);
      return false;
    }
  }

  /**
   * Operator cue switch — mute or unmute the LOCAL MONITOR leg only.
   * This breaks the mic→speaker loopback (echo / acoustic feedback) without
   * touching the channel faders, the hardware output feeds or the OBS tap.
   * Returns the resulting muted state.
   */
  setMonitorMuted(muted: boolean): boolean {
    this.monitorMuted = muted;
    if (this.monitorGain && this.ctx) {
      const target = muted ? 0 : Math.pow(10, this.monitorLevelDb / 20);
      this.monitorGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
    }
    return this.monitorMuted;
  }

  /** Monitor listening level in dB (−60..+6). Unmutes nothing — level only. */
  setMonitorLevelDb(db: number): boolean {
    const v = Math.max(-60, Math.min(6, db));
    this.monitorLevelDb = v;
    if (this.monitorGain && this.ctx && !this.monitorMuted) {
      this.monitorGain.gain.setTargetAtTime(Math.pow(10, v / 20), this.ctx.currentTime, 0.02);
    }
    return true;
  }

  getMonitorMuted(): boolean {
    return this.monitorMuted;
  }

  /** Gate the OBS bridge tap (post-limiter master mix) on/off. */
  setObsTap(enabled: boolean): boolean {
    if (enabled && !this.obsTap) {
      this.log("warn", "OBS tap unavailable in this runtime — bridge feed not armed");
      return false;
    }
    this.obsTapEnabled = enabled;
    this.obsTap?.port.postMessage({ type: "enable", value: enabled });
    this.log("info", enabled ? "OBS bridge tap armed — processed master mix streaming to bridge" : "OBS bridge tap released");
    return true;
  }

  // ---------------------------------------------------------------------------
  // BROADCAST MASTERING RACK — live parameter control + measurement
  // ---------------------------------------------------------------------------
  /** ITU-R BS.1770 K-weighting pre-filter (measurement-only chain). */
  private buildKWeight(): BiquadFilterNode[] {
    const ctx = this.ctx!;
    const shelf = ctx.createBiquadFilter();
    shelf.type = "highshelf";
    shelf.frequency.value = 1681.97; // Hz
    shelf.Q.value = 0.7071;
    shelf.gain.value = 3.999; // dB
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 38.13; // Hz
    hp.Q.value = 0.5;
    shelf.connect(hp);
    return [shelf, hp];
  }

  /** Apply broadcast rack parameters live (click-free crossfades). */
  applyBroadcastDsp(p: BroadcastDspParams): void {
    const t = this.ctx?.currentTime ?? 0;
    const ramp = 0.01;
    if (this.bDry && this.bWet) {
      this.bDry.gain.setTargetAtTime(p.enabled ? 0 : 1, t, ramp);
      this.bWet.gain.setTargetAtTime(p.enabled ? 1 : 0, t, ramp);
    }
    this.bLowCut?.frequency.setTargetAtTime(p.lowCutHz, t, 0.02);
    this.bPresence?.gain.setTargetAtTime(p.presenceBoostDb, t, 0.02);
    if (this.bComp) {
      this.bComp.threshold.setTargetAtTime(p.speechCompThresholdDb, t, 0.02);
      this.bComp.ratio.setTargetAtTime(Math.max(1, p.speechCompRatio), t, 0.02);
    }
    if (this.bLimiter) {
      this.bLimiter.threshold.setTargetAtTime(p.limiterCeilingDb, t, 0.02);
    }
    if (this.bStereo && this.bMono) {
      this.bStereo.gain.setTargetAtTime(p.monoSum ? 0 : 1, t, ramp);
      this.bMono.gain.setTargetAtTime(p.monoSum ? 1 : 0, t, ramp);
    }
    this.bAvDelay?.delayTime.setTargetAtTime(Math.max(0, p.avSyncOffsetMs) / 1000, t, 0.05);
  }

  /** Momentary-LUFS sampler: 50 ms blocks → 400 ms mean-square ring → LUFS. */
  private sampleLufs(): void {
    const push = (analyser: AnalyserNode | null, pcm: Float32Array<ArrayBuffer>, ring: number[]): number => {
      if (!analyser) return -120;
      analyser.getFloatTimeDomainData(pcm);
      let sum = 0;
      for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
      const ms = sum / pcm.length;
      ring.push(ms);
      if (ring.length > 8) ring.shift(); // 8 × 50 ms = 400 ms momentary window
      let acc = 0;
      for (const v of ring) acc += v;
      const mean = acc / ring.length;
      if (mean <= 1e-12) return -120;
      return -0.691 + 10 * Math.log10(mean);
    };
    this.lufsRoom = push(this.lufsRoomAnalyser, this.lufsRoomPcm, this.lufsRoomRing);
    this.lufsStream = push(this.lufsStreamAnalyser, this.lufsStreamPcm, this.lufsStreamRing);
  }

  /** Delivered broadcast-leg level (post rack, feeds the OBS tap). */
  getStreamLevel(): LevelSample {
    if (!this.bStreamAnalyser) return { peak: 0, rms: 0 };
    this.bStreamAnalyser.getFloatTimeDomainData(this.bStreamPcm);
    return analysePcmBlock(this.bStreamPcm);
  }

  /** Momentary K-weighted loudness of the room mix (post master, LUFS). */
  getRoomLufs(): number {
    return this.lufsRoom;
  }

  /** Momentary K-weighted loudness of the broadcast leg (LUFS). */
  getStreamLufs(): number {
    return this.lufsStream;
  }

  /** Current engine sample rate (null while stopped). */
  get sampleRate(): number | null {
    return this.ctx?.sampleRate ?? null;
  }

  /** Bind a hardware input to a channel (opens a shared capture stream). */
  async assignLiveInput(channelId: string, deviceId: string): Promise<boolean> {
    const rt = this.channels.get(channelId);
    if (!rt || !this.ctx || typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return false;
    if (rt.streamDeviceId === deviceId && rt.streamNode) return true;
    try {
      let stream = this.inputStreams.get(deviceId);
      if (!stream || stream.getTracks().every((t) => t.readyState === "ended")) {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: { exact: deviceId },
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        this.inputStreams.set(deviceId, stream);
        this.log("info", `Capture stream opened: ${deviceId}`);
      }
      this.closeLiveInput(channelId);
      const node = this.ctx.createMediaStreamSource(stream);
      node.connect(rt.classLoad);
      rt.streamNode = node;
      rt.streamDeviceId = deviceId;
      this.nodeCount++;
      return true;
    } catch (e) {
      this.log("error", `Failed to open live input: ${String(e)}`);
      return false;
    }
  }

  /** Release the hardware tap on a channel (the capture stream stays cached). */
  closeLiveInput(channelId: string): void {
    const rt = this.channels.get(channelId);
    if (!rt || !rt.streamNode) return;
    try {
      rt.streamNode.disconnect();
    } catch {
      /* noop */
    }
    rt.streamNode = null;
    rt.streamDeviceId = null;
  }

  /** Reconcile every channel's live-input binding with the config snapshot. */
  async syncLiveInputs(channels: ChannelParams[]): Promise<void> {
    if (!this.ctx) return;
    for (const c of channels) {
      const rt = this.channels.get(c.id);
      if (!rt) continue;
      if (c.source === "live" && c.inputDeviceId && rt.streamDeviceId !== c.inputDeviceId) {
        const ok = await this.assignLiveInput(c.id, c.inputDeviceId);
        if (ok) this.applyChannel(c, channels.some((x) => x.solo));
      } else if (c.source !== "live" && rt.streamNode) {
        this.closeLiveInput(c.id);
      }
    }
  }

  async loadChannelFile(id: string, file: File): Promise<boolean> {
    const rt = this.channels.get(id);
    if (!rt || !this.ctx) return false;
    try {
      const buf = await this.ctx.decodeAudioData(await file.arrayBuffer());
      rt.fileBuffer = buf;
      this.log("info", `Audio file loaded on ${id}: ${file.name} (${buf.duration.toFixed(1)}s, ${buf.numberOfChannels}ch)`);
      return true;
    } catch {
      this.log("error", `Failed to decode audio file on ${id}: ${file.name}`);
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // EQ Rack (31-band instances — reproducible across multiple paths)
  // ---------------------------------------------------------------------------
  addGeqInstance(id: string): GeqRuntime | null {
    if (!this.ctx) return null;
    if (this.rack.has(id)) return this.rack.get(id)!;
    const rt = createGeqRuntime(this.ctx, id);
    this.nodeCount += 34;
    this.rack.set(id, rt);
    return rt;
  }

  removeGeqInstance(id: string): void {
    const rt = this.rack.get(id);
    if (!rt) return;
    try {
      rt.input.disconnect();
      rt.bypassGain.disconnect();
      rt.output.disconnect();
    } catch {
      /* noop */
    }
    this.rack.delete(id);
    this.nodeCount = Math.max(0, this.nodeCount - 34);
  }

  applyGeq(id: string, bands: number[], bypass: boolean): void {
    if (!this.ctx) return;
    let rt: GeqRuntime | null | undefined = this.rack.get(id);
    if (!rt) rt = this.addGeqInstance(id); // create on demand — a rack unit materializes the moment it is patched
    if (!rt) return;
    applyGeqBands(rt, bands, this.ctx.currentTime);
    setGeqBypass(rt, bypass, this.ctx.currentTime);
  }

  // ---------------------------------------------------------------------------
  // Buses
  // ---------------------------------------------------------------------------
  applyBus(p: BusParams): void {
    const rt = this.buses.get(p.id);
    if (!rt || !this.ctx) return;
    const t = this.ctx.currentTime;
    rt.fader.gain.setTargetAtTime(p.mute ? 0 : dbToGain(p.fader), t, 0.02);
    // bus GEQ assignment (AUX buses)
    this.rewireBusGeq(rt, p.geqInstanceId);
  }

  private rewireBusGeq(rt: BusRt, instanceId: string | null): void {
    const cur = (rt.preGeq as unknown as { __geq?: string }).__geq ?? null;
    if (cur === instanceId) return;
    try {
      rt.preGeq.disconnect();
      if (cur) {
        const inst = this.rack.get(cur);
        if (inst) {
          try {
            inst.output.disconnect(rt.postGeq);
          } catch {
            /* noop */
          }
        }
      }
    } catch {
      /* noop */
    }
    (rt.preGeq as unknown as { __geq?: string }).__geq = instanceId ?? undefined;
    if (instanceId && this.rack.has(instanceId)) {
      const inst = this.rack.get(instanceId)!;
      rt.preGeq.connect(inst.input);
      inst.output.connect(rt.postGeq);
    } else {
      rt.preGeq.connect(rt.postGeq);
    }
  }

  // ---------------------------------------------------------------------------
  // Master / limiter / monitor
  // ---------------------------------------------------------------------------
  applyMaster(p: MasterParams): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (this.limiter) {
      this.limiter.threshold.setTargetAtTime(p.limiterCeiling - 2, t, 0.02);
      this.limiter.ratio.setTargetAtTime(20, t, 0.02);
      // BRICKWALL-STYLE: knee MUST be ~0. The DynamicsCompressorNode default
      // knee is 30 dB — a giant soft zone around the threshold that turns the
      // "limiter" into a slow soft compressor leaning on the program at
      // working level (it fought the leveler and pumped with the beat
      // envelope). A hard knee means zero gain reduction below the
      // threshold: the leveler's ride passes untouched, and only true
      // overshoots are caught.
      this.limiter.knee.setTargetAtTime(0, t, 0.02);
      this.limiter.attack.setTargetAtTime(0.002, t, 0.02);
      this.limiter.release.setTargetAtTime(0.2, t, 0.02);
    }
    this.limiterWet?.gain.setTargetAtTime(p.limiterOn ? 1 : 0, t, 0.01);
    this.limiterDry?.gain.setTargetAtTime(p.limiterOn ? 0 : 1, t, 0.01);
    this.mainOut?.gain.setTargetAtTime(dbToGain(p.outGain), t, 0.02);
    this.rewireMasterGeq(p.masterGeqId);
    this.setMonitorSource(p.monitorSource);
  }

  private rewireMasterGeq(instanceId: string): void {
    if (!this.masterPreGeq || !this.masterPostGeq) return;
    const cur = (this.masterPreGeq as unknown as { __geq?: string }).__geq ?? null;
    if (cur === instanceId) return;
    try {
      this.masterPreGeq.disconnect();
      if (cur) {
        const inst = this.rack.get(cur);
        if (inst) {
          try {
            inst.output.disconnect(this.masterPostGeq);
          } catch {
            /* noop */
          }
        }
      }
    } catch {
      /* noop */
    }
    (this.masterPreGeq as unknown as { __geq?: string }).__geq = instanceId ?? undefined;
    if (instanceId && this.rack.has(instanceId)) {
      const inst = this.rack.get(instanceId)!;
      this.masterPreGeq.connect(inst.input);
      inst.output.connect(this.masterPostGeq);
    } else {
      this.masterPreGeq.connect(this.masterPostGeq);
    }
  }

  setMonitorSource(sourceId: string, force = false): void {
    if (!this.ctx) return;
    if (!force && this.monitorSelectId === sourceId && this.monitorSelectNode) return;
    const node = this.resolveMonitorNode(sourceId);
    if (!node) return;
    if (this.monitorSelectNode && this.monitorGain) {
      try {
        this.monitorSelectNode.disconnect(this.monitorGain);
      } catch {
        /* noop */
      }
    }
    if (this.monitorGain) node.connect(this.monitorGain);
    this.monitorSelectId = sourceId;
    this.monitorSelectNode = node;
  }

  private resolveMonitorNode(sourceId: string): AudioNode | null {
    // PFL:chId — pre-fader listen: taps the channel POST preamp/EQ/DYN but
    // PRE fader, so cueing works even while the channel is muted, cut from
    // the mix or under solo-in-place (exactly what a cue bus is for).
    if (sourceId.startsWith("PFL:")) {
      const rt = this.channels.get(sourceId.slice(4));
      return rt ? rt.makeup : null;
    }
    if (sourceId === "SUB") return this.subRt?.output ?? null;
    if (sourceId.startsWith("BAND:")) {
      const idx = parseInt(sourceId.slice(5), 10);
      return this.bands[idx]?.output ?? null;
    }
    if (sourceId === "MAIN") return this.mainOut;
    return this.buses.get(sourceId)?.output ?? null;
  }

  // -------------------------------------------------------------------------
  // Logical outputs — per-endpoint hardware feeds
  // -------------------------------------------------------------------------

  /** Resolve the physical tap node for a logical output source (same grammar as monitor sources). */
  private resolveOutputNode(sourceId: string): AudioNode | null {
    if (sourceId === "SUB") return this.subRt?.output ?? null;
    if (sourceId.startsWith("BAND:")) {
      const idx = parseInt(sourceId.slice(5), 10);
      return this.bands[idx]?.output ?? null;
    }
    // THRU:chId — a DI box's parallel pre-DI jack, patched out to a hardware
    // output exactly like running a cable from the DI's THRU to the amp.
    if (sourceId.startsWith("THRU:")) {
      return this.channels.get(sourceId.slice(5))?.thruTap ?? null;
    }
    if (sourceId === "MAIN") return this.mainOut;
    return this.buses.get(sourceId)?.output ?? null;
  }

  /** True when playback AudioContexts can be pinned to an explicit endpoint. */
  private sinkSupported(): boolean {
    if (typeof AudioContext === "undefined") return false;
    return typeof (AudioContext.prototype as unknown as Record<string, unknown>).setSinkId === "function";
  }

  private teardownOutputRt(rt: OutputRt): void {
    if (rt.sourceNode) {
      try {
        rt.sourceNode.disconnect(rt.srcTap);
      } catch {
        /* noop */
      }
    }
    this.teardownChainRt(rt);
    try {
      rt.srcTap.disconnect();
    } catch {
      /* noop */
    }
    try {
      rt.gain.disconnect();
    } catch {
      /* noop */
    }
    try {
      rt.delay.disconnect();
    } catch {
      /* noop */
    }
    try {
      rt.pol.disconnect();
    } catch {
      /* noop */
    }
    try {
      rt.streamDest.disconnect();
    } catch {
      /* noop */
    }
    if (rt.meter) {
      try {
        rt.meter.disconnect();
      } catch {
        /* noop */
      }
      rt.meter = null;
    }
    if (rt.outCtx) {
      try {
        void rt.outCtx.close();
      } catch {
        /* noop */
      }
    }
  }

  // -------------------------------------------------------------------------
  // PATCH CHAIN — series modules the operator physically joins between a
  // source and an output stage (the digital patch-cable layer)
  // -------------------------------------------------------------------------

  /** Build one patch module's DSP (true hard-bypass crossfade). */
  private createChainModule(m: PatchModule): ChainModuleRt | null {
    const ctx = this.ctx;
    if (!ctx) return null;
    if (m.kind === "eq" && (!m.eqId || !this.rack.has(m.eqId))) return null;
    const inNode = this.g();
    const wet = this.g();
    const dry = this.g();
    const outNode = this.g();
    this.nodeCount += 3;
    let delay: DelayNode | null = null;
    let gain: GainNode | null = null;
    let limiter: DynamicsCompressorNode | null = null;
    if (m.kind === "eq" && m.eqId) {
      // the EQ module's core is the dedicated rack instance (real biquad rack);
      // instance identity is what the 31-BAND EQ workspace edits live.
      const inst = this.rack.get(m.eqId)!;
      wet.connect(inst.input);
      inst.output.connect(outNode);
    } else if (m.kind === "delay") {
      delay = ctx.createDelay(1.0);
      this.nodeCount++;
      wet.connect(delay);
      delay.connect(outNode);
    } else if (m.kind === "gain") {
      gain = this.g();
      wet.connect(gain);
      gain.connect(outNode);
    } else if (m.kind === "limiter") {
      limiter = ctx.createDynamicsCompressor();
      this.nodeCount++;
      limiter.ratio.value = 20;
      limiter.knee.value = 0;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.15;
      limiter.threshold.value = m.thresholdDb;
      wet.connect(limiter);
      limiter.connect(outNode);
    }
    inNode.connect(wet);
    inNode.connect(dry);
    dry.connect(outNode);
    return { id: m.id, kind: m.kind, eqId: m.eqId ?? null, in: inNode, wet, dry, out: outNode, delay, gain, limiter };
  }

  /** Tear down an output's chain and restore the direct srcTap → gain leg. */
  private teardownChainRt(rt: OutputRt): void {
    if (rt.chain.length) {
      for (const m of rt.chain) {
        if (m.eqId) {
          const inst = this.rack.get(m.eqId);
          if (inst) {
            try {
              m.wet.disconnect(inst.input);
            } catch {
              /* noop */
            }
            try {
              inst.output.disconnect(m.out);
            } catch {
              /* noop */
            }
          }
        }
        try {
          m.in.disconnect();
        } catch {
          /* noop */
        }
        try {
          m.wet.disconnect();
        } catch {
          /* noop */
        }
        try {
          m.dry.disconnect();
        } catch {
          /* noop */
        }
        try {
          m.out.disconnect();
        } catch {
          /* noop */
        }
        if (m.delay) {
          try {
            m.delay.disconnect();
          } catch {
            /* noop */
          }
        }
        if (m.gain) {
          try {
            m.gain.disconnect();
          } catch {
            /* noop */
          }
        }
        if (m.limiter) {
          try {
            m.limiter.disconnect();
          } catch {
            /* noop */
          }
        }
      }
      // restore the direct leg the chain replaced
      try {
        rt.srcTap.connect(rt.gain);
      } catch {
        /* noop */
      }
      this.nodeCount = Math.max(0, this.nodeCount - rt.chain.length * 4);
    }
    rt.chain = [];
    rt.chainKey = "";
  }

  /**
   * Reconcile logical output hardware feeds with the config snapshot.
   * An output with hwDeviceId=null stays OPEN: chain exists but no playback
   * context, so it drives no hardware (mirrors the open-input discipline).
   * The patched series chain is rebuilt only when its STRUCTURE changes;
   * parameter edits ride smooth ramps on the existing nodes.
   */
  async syncOutputHardware(outputs: OutputHardwareCfg[]): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const wanted = new Set(outputs.map((o) => o.id));

    for (const [id, rt] of [...this.outputRts]) {
      if (!wanted.has(id)) {
        this.teardownOutputRt(rt);
        this.outputRts.delete(id);
        this.log("info", `Hardware feed removed: ${id}`);
      }
    }

    for (const o of outputs) {
      let rt = this.outputRts.get(o.id);
      if (!rt) {
        const srcTap = this.g();
        const gain = this.g();
        const delay = ctx.createDelay(0.6);
        this.nodeCount++;
        const pol = this.g();
        const streamDest = ctx.createMediaStreamDestination();
        this.nodeCount++;
        const meter = ctx.createAnalyser();
        meter.fftSize = 1024;
        srcTap.connect(gain);
        gain.connect(delay);
        delay.connect(pol);
        pol.connect(streamDest);
        pol.connect(meter);
        rt = {
          id: o.id,
          sourceId: "",
          sourceNode: null,
          srcTap,
          gain,
          delay,
          pol,
          streamDest,
          outCtx: null,
          deviceId: null,
          chain: [],
          chainKey: "",
          meter,
          meterPcm: new Float32Array(1024),
        };
        this.outputRts.set(o.id, rt);
      }

      // (re)bind the signal source
      const node = this.resolveOutputNode(o.source);
      if (node !== rt.sourceNode || o.source !== rt.sourceId) {
        if (rt.sourceNode) {
          try {
            rt.sourceNode.disconnect(rt.srcTap);
          } catch {
            /* noop */
          }
        }
        if (node) node.connect(rt.srcTap);
        rt.sourceNode = node;
        rt.sourceId = o.source;
      }

      // patch chain — structural rebuild only when the module lineup changes
      const chainCfg = o.chain ?? [];
      const chainKey = chainCfg.map((m) => `${m.id}:${m.kind}:${m.eqId ?? ""}`).join("|");
      if (rt.chainKey !== chainKey) {
        this.teardownChainRt(rt);
        rt.chainKey = chainKey;
        const mods: ChainModuleRt[] = [];
        for (const m of chainCfg) {
          const crt = this.createChainModule(m);
          if (crt) mods.push(crt);
        }
        if (mods.length) {
          try {
            rt.srcTap.disconnect(rt.gain);
          } catch {
            /* noop */
          }
          rt.srcTap.connect(mods[0].in);
          for (let i = 0; i < mods.length - 1; i++) mods[i].out.connect(mods[i + 1].in);
          mods[mods.length - 1].out.connect(rt.gain);
          rt.chain = mods;
        }
      }

      // chain module parameters (every sync — cheap smooth ramps)
      const now = ctx.currentTime;
      const cfgById = new Map(chainCfg.map((m) => [m.id, m]));
      for (const m of rt.chain) {
        const cfg = cfgById.get(m.id);
        if (!cfg) continue;
        m.wet.gain.setTargetAtTime(cfg.bypass ? 0 : 1, now, 0.01);
        m.dry.gain.setTargetAtTime(cfg.bypass ? 1 : 0, now, 0.01);
        if (m.delay) m.delay.delayTime.setTargetAtTime(Math.max(0, Math.min(1, cfg.delayMs / 1000)), now, 0.05);
        if (m.gain) m.gain.gain.setTargetAtTime(dbToGain(cfg.gainDb), now, 0.02);
        if (m.limiter) m.limiter.threshold.setTargetAtTime(cfg.thresholdDb, now, 0.02);
      }

      // gain / mute / delay / polarity
      rt.gain.gain.setTargetAtTime(o.mute ? 0 : dbToGain(o.gain), now, 0.02);
      rt.delay.delayTime.setTargetAtTime(Math.max(0, Math.min(0.6, o.delayMs / 1000)), now, 0.05);
      rt.pol.gain.setTargetAtTime(o.invert ? -1 : 1, now, 0.02);

      // endpoint pinning — one playback context per assigned device
      const dev = o.hwDeviceId && typeof o.hwDeviceId === "string" ? o.hwDeviceId : null;
      if (dev !== rt.deviceId) {
        if (rt.outCtx) {
          try {
            void rt.outCtx.close();
          } catch {
            /* noop */
          }
          rt.outCtx = null;
        }
        rt.deviceId = dev;
        if (dev) {
          if (!this.sinkSupported()) {
            rt.deviceId = null;
            this.log("warn", `${o.id}: endpoint routing unsupported in this browser — hardware feed stays inactive`);
          } else {
            try {
              const outCtx = new AudioContext({
                latencyHint: "interactive",
                sinkId: dev,
              } as AudioContextOptions & { sinkId: string });
              await outCtx.resume();
              outCtx.createMediaStreamSource(rt.streamDest.stream).connect(outCtx.destination);
              rt.outCtx = outCtx;
              this.log("info", `${o.id} hardware feed opened on output endpoint ${dev}`);
            } catch (e) {
              rt.deviceId = null;
              this.log("error", `${o.id}: failed to open output endpoint: ${String(e)}`);
            }
          }
        } else {
          this.log("info", `${o.id}: hardware feed unassigned — output open (inactive)`);
        }
      }
    }
  }

  /** True delivered level of a logical output (post chain + output stage). */
  getOutputLevel(id: string): LevelSample {
    const rt = this.outputRts.get(id);
    if (!rt || !rt.meter) return { peak: 0, rms: 0 };
    rt.meter.getFloatTimeDomainData(rt.meterPcm);
    return analysePcmBlock(rt.meterPcm);
  }

  /** Monitor patch points — derived from the live runtime bus list. */
  getMonitorSources(): Array<{ id: string; label: string }> {
    const list: Array<{ id: string; label: string }> = [];
    for (const id of this.buses.keys()) {
      list.push({
        id,
        label: id === "MAIN" ? "MAIN MIX (full-range)" : id.replace(/^(AUX)(\d+)$/i, "$1 $2").toUpperCase(),
      });
    }
    this.bands.forEach((_b, i) => {
      list.push({ id: `BAND:${i}`, label: `CROSSOVER BAND ${i + 1}` });
    });
    if (this.subRt) list.push({ id: "SUB", label: "SUBWOOFER (L+R MONO SUM)" });
    return list;
  }

  // ---------------------------------------------------------------------------
  // Crossover (post-limiter split into band chains + parallel subwoofer path)
  // ---------------------------------------------------------------------------
  rebuildCrossover(x: CrossoverParams): void {
    if (!this.ctx || !this.xoverFeed) return;
    const ctx = this.ctx;
    for (const b of this.bands) {
      try {
        this.xoverFeed.disconnect(b.input);
        b.input.disconnect();
        b.output.disconnect();
        for (const f of b.filters) f.disconnect();
      } catch {
        /* noop */
      }
    }
    this.bands = [];

    // subwoofer path — independent of the N-way split (a sub is useful with
    // full-range mains too), so it is built/torn down on its own enable
    this.teardownSub();
    if (x.sub?.enabled) this.buildSub(x.sub);

    if (!x.enabled) return;

    // bass management: when the sub redirects, the tops' LOW band is
    // high-passed at the sub frequency (complementary LR pair)
    const sub = x.sub;
    const redirectHz = sub?.enabled && sub.redirect ? sub.freq : null;

    for (let i = 0; i < x.ways; i++) {
      const input = this.g();
      const filters: BiquadFilterNode[] = [];
      let node: AudioNode = input;
      const loEdge = i === 0 ? redirectHz : i > 0 ? x.points[i - 1] : null;
      const hiEdge = i < x.ways - 1 ? x.points[i] : null;
      if (loEdge != null) {
        for (const s of crossoverSpecs("hp", loEdge, x.slope, ctx.sampleRate)) {
          const f = this.bq("highpass");
          f.frequency.value = s.freq;
          f.Q.value = s.q;
          node.connect(f);
          node = f;
          filters.push(f);
        }
      }
      if (hiEdge != null) {
        for (const s of crossoverSpecs("lp", hiEdge, x.slope, ctx.sampleRate)) {
          const f = this.bq("lowpass");
          f.frequency.value = s.freq;
          f.Q.value = s.q;
          node.connect(f);
          node = f;
          filters.push(f);
        }
      }
      const gain = this.g();
      const pol = this.g();
      const delay = ctx.createDelay(0.5);
      this.nodeCount++;
      const analyser = this.an(1024);
      const output = this.g();
      node.connect(gain);
      gain.connect(pol);
      pol.connect(delay);
      delay.connect(analyser);
      delay.connect(output);

      gain.gain.value = dbToGain(x.bandGains[i] ?? 0);
      pol.gain.value = x.bandPolarity[i] ? -1 : 1;
      delay.delayTime.value = (x.bandDelays[i] ?? 0) / 1000;

      this.xoverFeed.connect(input);
      this.bands.push({ input, filters, gain, pol, delay, analyser, output, pcm: new Float32Array(1024) });
    }

    // reconcile the operator's input patch (EQ before the split) with the
    // rebuilt feed — the input wiring survives band rebuilds untouched
    this.rewireXoverInputEq(x.inputEqId ?? null);
  }

  /**
   * PATCH — the crossover input feed. Physical equivalent: joining a cable
   * from the master output (or an EQ's OUT) into the crossover's IN.
   *   direct:  mainOut ────────────────────────────▶ xoverFeed
   *   patched: mainOut ─▶ [31-band EQ instance] ─▶ xoverFeed
   */
  rewireXoverInputEq(instanceId: string | null): void {
    if (!this.ctx || !this.mainOut || !this.xoverFeed) return;
    if (this.xoverInputEqId === instanceId) return;
    const cur = this.xoverInputEqId;
    try {
      if (cur) {
        const inst = this.rack.get(cur);
        if (inst) {
          try {
            this.mainOut.disconnect(inst.input);
          } catch {
            /* noop */
          }
          try {
            inst.output.disconnect(this.xoverFeed);
          } catch {
            /* noop */
          }
        }
      } else {
        this.mainOut.disconnect(this.xoverFeed);
      }
    } catch {
      /* noop */
    }
    this.xoverInputEqId = instanceId;
    const inst = instanceId ? this.rack.get(instanceId) : null;
    if (instanceId && inst) {
      this.mainOut.connect(inst.input);
      inst.output.connect(this.xoverFeed);
      this.log("info", `Patch: 31-band EQ "${instanceId}" inserted at the crossover input`);
    } else {
      this.mainOut.connect(this.xoverFeed);
      this.log("info", "Patch: crossover input direct — no input EQ inserted");
    }
  }

  private teardownSub(): void {
    const s = this.subRt;
    if (!s) return;
    try {
      this.xoverFeed?.disconnect(s.monoSum);
      s.monoSum.disconnect();
      s.output.disconnect();
      for (const f of s.filters) f.disconnect();
      try {
        s.limiter.disconnect();
      } catch {
        /* noop */
      }
      try {
        s.analyser.disconnect();
      } catch {
        /* noop */
      }
    } catch {
      /* noop */
    }
    this.subRt = null;
  }

  private buildSub(p: SubParams): void {
    const ctx = this.ctx;
    if (!ctx || !this.xoverFeed) return;

    // 1. L+R mono sum — the correct feed for a single subwoofer.
    //    channelCount=1 + explicit mode forces the spec down-mix (L+R)/2;
    //    program bass is near-mono so this is lossless in practice, and the
    //    sub trim handles absolute level.
    const monoSum = this.g();
    monoSum.channelCount = 1;
    monoSum.channelCountMode = "explicit";
    this.nodeCount++;

    const filters: BiquadFilterNode[] = [];
    let node: AudioNode = monoSum;

    // 2. infrasonic rumble filter — protects cone excursion from content
    //    below hearing (stage rumble, mic handling, vinyl warp, DC drift)
    if (p.rumbleOn) {
      for (const s of crossoverSpecs("hp", p.rumbleHz, p.slope, ctx.sampleRate)) {
        const f = this.bq("highpass");
        f.frequency.value = s.freq;
        f.Q.value = s.q;
        node.connect(f);
        node = f;
        filters.push(f);
      }
    }

    // 3. sub low-pass — Linkwitz-Riley cascade (LR4 default: 24 dB/oct)
    for (const s of crossoverSpecs("lp", p.freq, p.slope, ctx.sampleRate)) {
      const f = this.bq("lowpass");
      f.frequency.value = s.freq;
      f.Q.value = s.q;
      node.connect(f);
      node = f;
      filters.push(f);
    }

    // 4. excursion limiter — SLOW ballistics. Unlike the master peak limiter
    //    (2 ms attack), this catches SUSTAINED deep-bass energy that moves
    //    the cone; transients pass untouched. 4:1, soft knee, 250 ms release.
    const limiter = ctx.createDynamicsCompressor();
    this.nodeCount++;
    limiter.ratio.value = 4;
    limiter.knee.value = 6;
    limiter.attack.value = 0.01;
    limiter.release.value = 0.25;
    limiter.threshold.value = p.limiterOn ? p.limiterDb : 0;
    node.connect(limiter);

    const gain = this.g();
    const pol = this.g();
    const delay = ctx.createDelay(0.5);
    this.nodeCount++;
    const analyser = this.an(1024);
    const output = this.g();
    limiter.connect(gain);
    gain.connect(pol);
    pol.connect(delay);
    delay.connect(analyser);
    delay.connect(output);

    gain.gain.value = dbToGain(p.gain);
    pol.gain.value = p.polarity ? -1 : 1;
    delay.delayTime.value = p.delayMs / 1000;

    this.xoverFeed.connect(monoSum);
    this.subRt = { monoSum, filters, limiter, gain, pol, delay, analyser, output, pcm: new Float32Array(1024) };
  }

  applyCrossoverParams(x: CrossoverParams): void {
    const t = this.ctx?.currentTime ?? 0;
    for (let i = 0; i < this.bands.length; i++) {
      const b = this.bands[i];
      b.gain.gain.setTargetAtTime(dbToGain(x.bandGains[i] ?? 0), t, 0.02);
      b.pol.gain.setTargetAtTime(x.bandPolarity[i] ? -1 : 1, t, 0.02);
      b.delay.delayTime.setTargetAtTime((x.bandDelays[i] ?? 0) / 1000, t, 0.05);
    }
    // input EQ patch is a pure rewire — never needs a band rebuild
    this.rewireXoverInputEq(x.inputEqId ?? null);
    // subwoofer continuous params — structural ones (freq/slope/rumble/redirect)
    // are handled by rebuildCrossover via the store's structural check
    const s = this.subRt;
    if (s && x.sub) {
      s.gain.gain.setTargetAtTime(dbToGain(x.sub.gain), t, 0.02);
      s.pol.gain.setTargetAtTime(x.sub.polarity ? -1 : 1, t, 0.02);
      s.delay.delayTime.setTargetAtTime(x.sub.delayMs / 1000, t, 0.05);
      // threshold 0 dBFS = effectively transparent when the limiter is off
      s.limiter.threshold.setTargetAtTime(x.sub.limiterOn ? x.sub.limiterDb : 0, t, 0.05);
    }
  }

  // ---------------------------------------------------------------------------
  // Full build from state snapshot
  // ---------------------------------------------------------------------------
  buildFromSnapshot(s: EngineSnapshot): void {
    if (!this.ctx) return;
    // buses are structural — create any the runtime does not have yet
    for (const b of s.buses) if (!this.buses.has(b.id)) this.createBus(b.id);
    const wantedGeq = new Set(s.geqInstances.map((g) => g.id));
    for (const id of [...this.rack.keys()]) if (!wantedGeq.has(id)) this.removeGeqInstance(id);
    for (const g of s.geqInstances) {
      this.addGeqInstance(g.id);
      this.applyGeq(g.id, g.bands, g.bypass);
    }
    const chIds = new Set(s.channels.map((c) => c.id));
    for (const id of [...this.channels.keys()]) if (!chIds.has(id)) this.removeChannel(id);
    const soloActive = s.channels.some((c) => c.solo);
    for (const c of s.channels) {
      if (!this.channels.has(c.id)) this.addChannel(c);
      this.ensureSends(c, Object.keys(c.sends));
      this.applyChannel(c, soloActive);
    }
    for (const b of s.buses) this.applyBus(b);
    this.rebuildCrossover(s.crossover);
    this.applyMaster(s.master);
    if (s.outputs) void this.syncOutputHardware(s.outputs);
    if (s.intelligence) this.applyIntelligence(s.intelligence);
    if (s.broadcastDsp) this.applyBroadcastDsp(s.broadcastDsp);
  }

  recomputeSolo(channels: ChannelParams[]): void {
    const soloActive = channels.some((c) => c.solo);
    for (const c of channels) this.applyChannel(c, soloActive);
  }

  // ---------------------------------------------------------------------------
  // SIGNAL INTELLIGENCE — detection + decision loop (25 Hz control rate)
  // ---------------------------------------------------------------------------
  /**
   * Web Audio parameters are sample-accurate; the intelligence is a SUPERVISOR
   * layered on top of the real-time graph. Division of labor (broadcast
   * practice): the LEVELER owns program loudness with slow, deadbanded,
   * rate-limited rides; the native LIMITER + harmonic soft ceiling own every
   * peak, sample-accurate and transparent; the GUARD watches the limiter's
   * own gain reduction and only intervenes on SUSTAINED stress (structural
   * overdrive / resonance) — never on transients the limiter already handled.
   * Audio never stops; only gains move, and every move is a smooth ramp.
   */

  /**
   * One control tick of the broadcast leveler.
   *
   * Gain computer: deadband + hysteresis → dwell-qualified release →
   * rate-limited ride. Inside the deadband — and once the ride has settled
   * within 0.75 dB of its target — the gain is FROZEN: that stillness is
   * what makes the output sound constant instead of pumped. Upward rides
   * must prove the deficit is real (dwell) so musical dips and speech pauses
   * are never chased. Downward rides act without dwell (the safe direction)
   * but are rate-limited so musical swells are never crushed. The silence
   * gate HOLDS the gain — only after a long true silence does it drift back
   * toward unity at a crawl (dumping it on every speech pause was the
   * classic audible pump).
   */
  private levelerStep(
    st: LevelerState,
    o: {
      engaged: boolean;
      auto: boolean;
      manualDb: number;
      target: number;
      deadband: number;
      /** max gain (dB) the peak ceiling allows — protection cap */
      ceilingCap: number;
      maxBoost: number;
      maxCut: number;
      /** gain-reduction rate (dB/s) */
      attackRate: number;
      /** gain-increase rates (dB/s) by deficit size (big / mid / small) */
      releaseRates: [number, number, number];
      /** sustained-deficit qualification before an upward ride may start (ms) */
      dwellMs: number;
      gateDb: number;
      wall: number;
      dt: number;
    },
  ): LevelerPhase {
    const { wall, dt } = o;
    if (!o.engaged) {
      // stage transparent — ease back to unity, never a jump
      const step = 6 * dt;
      st.gainDb = st.gainDb > 0 ? Math.max(0, st.gainDb - step) : Math.min(0, st.gainDb + step);
      st.phase = "idle";
      st.suggestedDb = 0;
      st.belowSince = 0;
      st.gateSince = 0;
      return st.phase;
    }
    if (!o.auto) {
      // MANUAL — detection only; the operator's fader IS the gain
      st.gainDb = o.manualDb;
      st.phase = "manual";
      st.suggestedDb = clamp(o.target - st.slowDb, -o.maxCut, o.maxBoost);
      st.belowSince = 0;
      st.gateSince = 0;
      return st.phase;
    }
    st.suggestedDb = 0;

    // ---- silence gate: HOLD, never dump ----
    if (st.slowDb < o.gateDb) {
      if (!st.gateSince) st.gateSince = wall;
      if (wall - st.gateSince > GATE_HOLD_MS) {
        const step = GATE_DECAY_DBPS * dt;
        st.gainDb = st.gainDb > 0 ? Math.max(0, st.gainDb - step) : Math.min(0, st.gainDb + step);
      }
      st.phase = "gated";
      st.belowSince = 0;
      return st.phase;
    }
    st.gateSince = 0;

    // ---- peak-ceiling staging — margin-gated and STABLE. The native
    // limiter + soft ceiling own instantaneous peaks; this cap only keeps
    // the leveler from driving the program INTO the ceiling long-term. It
    // is built from the quasi-peak EMA (±0.15 dB stable) and only pulls
    // the ride when the ride exceeds the cap by the margin — windowed
    // peak statistics can never cross it, so the cap never flaps the ride
    // (a flapping cap was the last audible pump).
    if (st.gainDb > o.ceilingCap + CAP_MARGIN_DB) {
      st.gainDb = Math.max(o.ceilingCap, st.gainDb - o.attackRate * dt);
      st.phase = "trim";
      st.belowSince = 0;
      return st.phase;
    }

    // ---- deadband + hysteresis + dwell → rate-limited ride ----
    const error = o.target - st.slowDb; // >0 too quiet, <0 too loud
    const desired = clamp(error, -o.maxCut, o.maxBoost);
    const settled = Math.abs(desired - st.gainDb) < SETTLE_TOL_DB;
    // frozen while the error is inside the deadband AND the ride is where
    // it wants to be; if the ride is off-target it converges first (this is
    // what removes the over-boost smoothly when the operator restores the
    // input level — the limiter covers the meanwhile)
    let move: number | null = Math.abs(error) > o.deadband || !settled ? desired : null;
    if (move !== null && move > st.gainDb + 0.05) {
      // upward ride — the deficit must prove itself (dwell) before boosting
      if (error > o.deadband) {
        if (!st.belowSince) st.belowSince = wall;
        if (wall - st.belowSince < o.dwellMs) move = null;
      } else {
        st.belowSince = 0;
      }
    } else {
      st.belowSince = 0;
    }
    if (move === null) {
      st.phase = "hold"; // deliberately still — the healthy resting state
    } else if (move > st.gainDb + 0.01) {
      const prev = st.gainDb;
      const rate = error > 8 ? o.releaseRates[0] : error > 3 ? o.releaseRates[1] : o.releaseRates[2];
      st.gainDb = Math.min(Math.min(move, o.ceilingCap), st.gainDb + rate * dt);
      st.phase = st.gainDb > prev + 0.001 ? "boost" : "hold";
    } else if (move < st.gainDb - 0.01) {
      st.gainDb = Math.max(move, st.gainDb - o.attackRate * dt);
      st.phase = "trim";
    } else {
      st.phase = "hold";
    }
    st.gainDb = clamp(st.gainDb, -o.maxCut, o.maxBoost);
    return st.phase;
  }

  private intelTick(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const cfg = this.intelCfg;
    const now = ctx.currentTime;
    const wall = Date.now();
    const dt = 0.04; // keep in sync with the supervisor interval (40 ms → 25 Hz)
    const armed = cfg.enabled;
    const auto = cfg.mode === "auto";
    const m = this.intelMaster;
    const f = GEQ_BAND_FREQS;
    const clampDb = (v: number) => clamp(v, -120, 12);
    const fmt1 = (v: number) => (v <= -119.5 ? "-inf" : v.toFixed(1));
    const RECOVER_TAU = 1.2; // guard recovery fade (continuous, inaudible)

    // LEVELER ballistics — asymmetric RMS detector + profile rates. The
    // leveler corrects what the operator's source does over seconds, never
    // what the music does over milliseconds.
    const RISE_TAU = { slow: 0.7, standard: 0.5, fast: 0.35 }[cfg.agcResponse];
    const DETECT_DOWN = 1 - Math.exp(-dt / 0.15); // level falls → register fast
    const DETECT_UP = 1 - Math.exp(-dt / RISE_TAU); // level rises → integrate slow
    const CH_ATTACK = { slow: 6, standard: 10, fast: 16 }[cfg.agcResponse];
    const CH_RELEASE: [number, number, number] =
      { slow: [4, 3, 2], standard: [8, 6, 4], fast: [12, 9, 6] }[cfg.agcResponse] as [number, number, number];
    const CH_DWELL = { slow: 500, standard: 300, fast: 150 }[cfg.agcResponse];
    const GATE_DB = -55;
    // optional bus trim — a gentle long-term loudness keeper, never a
    // second leveling AGC racing the channel stages
    const BUS_ATTACK = 3;
    const BUS_RELEASE: [number, number, number] = [1.5, 1.5, 1.5];
    const BUS_DWELL = 1500;

    // ---- per-channel LEVELER + hot-channel detection ----
    for (const [id, rt] of this.channels) {
      let st = this.intelCh.get(id);
      if (!st) {
        st = newLevelerState();
        this.intelCh.set(id, st);
      }

      // drive measurement (post HPF/LPF, pre-leveler) — OPEN LOOP: the ride
      // converges to the target exactly and never fights downstream stages
      rt.agcAnalyser.getFloatTimeDomainData(rt.agcPcm);
      let sum = 0;
      let peak = 0;
      for (let i = 0; i < rt.agcPcm.length; i++) {
        const v = rt.agcPcm[i];
        sum += v * v;
        const a = v < 0 ? -v : v;
        if (a > peak) peak = a;
      }
      const rmsDb = gainToDb(Math.sqrt(sum / rt.agcPcm.length));
      const peakDb = gainToDb(peak);
      const dAlpha = rmsDb < st.slowDb ? DETECT_DOWN : DETECT_UP;
      st.slowDb += (rmsDb - st.slowDb) * dAlpha;
      // two peak followers:
      // · fastPeakDb — peak-HOLD (6 dB/s decay) for display meters
      // · slowPeakDb — quasi-peak EMA (τ 600 ms) for the leveler's staging
      //   cap. Short-window peak statistics wiggle ±1 dB window-to-window;
      //   the EMA flattens that to ±0.15 dB so the cap NEVER flaps the ride
      //   (a flapping cap was the last audible pump).
      st.fastPeakDb = Math.max(peakDb, st.fastPeakDb - dt * PEAK_DECAY_DBPS);
      st.slowPeakDb += (peakDb - st.slowPeakDb) * (1 - Math.exp(-dt / QUASI_PEAK_TAU));

      // channel hot latch (post-fader tap) — DETECTION ONLY. Inside the
      // graph everything is floating point: nothing clips mid-chain. The
      // leveler (or the operator's fader) is the correct fix; yanking the
      // ride around here only unbalances the mix.
      rt.analyser.getFloatTimeDomainData(rt.pcm);
      let chPeak = 0;
      for (let i = 0; i < rt.pcm.length; i++) {
        const a = rt.pcm[i] < 0 ? -rt.pcm[i] : rt.pcm[i];
        if (a > chPeak) chPeak = a;
      }
      if (chPeak >= 0.995) st.clipUntil = wall + 1500;
      if (chPeak >= 0.9) {
        if (!st.hotSince) st.hotSince = wall;
      } else {
        st.hotSince = 0;
      }

      const hasSignal = !!rt.source || !!rt.streamNode;
      const engaged = armed && cfg.agcOn && !cfg.agcExcluded.includes(id);
      const manualDb = clamp(cfg.manualChannelGain[id] ?? 0, -24, 24);
      const prevPhase = st.phase;
      // staging cap from the STABLE quasi-peak — never from the wiggly
      // window-peak follower
      const ceilingCap =
        st.slowPeakDb <= -100 ? cfg.agcMaxBoostDb : Math.min(cfg.agcCeilingDb - st.slowPeakDb, cfg.agcMaxBoostDb);

      st.phase = this.levelerStep(st, {
        engaged: engaged && hasSignal,
        auto,
        manualDb,
        target: cfg.agcTargetDb,
        deadband: cfg.agcDeadbandDb,
        ceilingCap,
        maxBoost: cfg.agcMaxBoostDb,
        maxCut: cfg.agcMaxCutDb,
        attackRate: CH_ATTACK,
        releaseRates: CH_RELEASE,
        dwellMs: CH_DWELL,
        gateDb: GATE_DB,
        wall,
        dt,
      });

      // apply on a smooth exponential ramp — no steps, no corners
      rt.agcGain.gain.setTargetAtTime(dbToGain(st.gainDb), now, LEVELER_APPLY_TAU);

      // honest phase-transition logging (rate-limited)
      if (engaged && hasSignal && auto && st.phase !== prevPhase && wall - st.lastLogTs > 2500) {
        const riding = st.phase === "boost" || st.phase === "trim";
        const settling = (st.phase === "hold" || st.phase === "gated") && (prevPhase === "boost" || prevPhase === "trim");
        if (riding || settling) {
          st.lastLogTs = wall;
          if (st.phase === "boost")
            this.log("info", `LEVELER: ${id.toUpperCase()} — drive ${fmt1(st.slowDb)} dBFS below target, riding up smoothly`);
          else if (st.phase === "trim")
            this.log("info", `LEVELER: ${id.toUpperCase()} — drive ${fmt1(st.slowDb)} dBFS above target, easing down`);
          else this.log("info", `LEVELER: ${id.toUpperCase()} — settled at ${fmt1(st.gainDb)} dB (drive ${fmt1(st.slowDb)} dBFS)`);
        }
      }

      // sustained hot channel — AUTO warns (rate-limited), MANUAL queues a
      // suggestion. Never a silent automatic gain pull.
      if (engaged && hasSignal && st.hotSince && wall - st.hotSince > 800) {
        if (auto) {
          if (wall - st.lastLogTs > 4000) {
            st.lastLogTs = wall;
            this.log("warn", `CLIP GUARD: channel ${id.toUpperCase()} running hot post-fader — pull its fader or trim down`);
          }
        } else if (!m.suggestions.some((s) => s.kind === "channel" && s.channelId === id)) {
          m.suggestions.push({
            id: m.suggestionSeq++,
            kind: "channel",
            channelId: id,
            channelName: id.toUpperCase(),
            cutDb: cfg.guardStepDb,
            ts: wall,
          });
          this.log("warn", `CLIP GUARD: channel ${id.toUpperCase()} running hot — suggested trim −${cfg.guardStepDb.toFixed(1)} dB`);
        }
      }
    }

    // ---- master metering + limiter-stress watch (GUARD v2) ----
    // The native limiter + soft ceiling already own every peak,
    // sample-accurate and transparent. Transient gain reduction is NORMAL
    // — the guard only acts on SUSTAINED stress: the limiter working
    // harder than guardStressDb for ≥ 600 ms, or the true output pinned
    // against the ceiling. Single-sample "clip events" are ignored: by the
    // time a JS supervisor could react, the limiter has already handled
    // the transient, and cutting EQ bands afterwards only pumps the tone.
    if (this.masterAnalyser) {
      this.masterAnalyser.getFloatTimeDomainData(this.masterPcm);
      let sum = 0;
      let peak = 0;
      for (let i = 0; i < this.masterPcm.length; i++) {
        const v = this.masterPcm[i];
        sum += v * v;
        const a = v < 0 ? -v : v;
        if (a > peak) peak = a;
      }
      const rmsDb = gainToDb(Math.sqrt(sum / this.masterPcm.length));
      const peakDb = gainToDb(peak);
      // display detector — SYMMETRIC smoothing: this value feeds readouts and
      // the LEVEL TRACE, so it must report the program level without the
      // asymmetric low-bias a control detector would have.
      const mAlpha = 1 - Math.exp(-dt / 0.3);
      m.slowDb += (rmsDb - m.slowDb) * mAlpha;
      m.fastPeakDb = Math.max(peakDb, m.fastPeakDb - dt * PEAK_DECAY_DBPS);

      // the guard's real sensor: the output limiter's own gain reduction
      const gr = this.limiter?.reduction ?? 0;
      m.limiterGrDb += (gr - m.limiterGrDb) * (1 - Math.exp(-dt / 0.25));

      const stressed = m.limiterGrDb <= -cfg.guardStressDb || peakDb >= -0.3;
      if (stressed) {
        if (!m.stressSince) m.stressSince = wall;
        if (!m.stressActive && wall - m.stressSince >= 600) {
          m.stressActive = true;
          m.lastEventTs = wall;
          m.events.push(wall);
          while (m.events.length > 40) m.events.shift();
          if (armed && cfg.guardOn) {
            if (auto) this.handleClipEvent();
            else this.queueClipSuggestion(wall);
          }
        } else if (m.stressActive && wall - m.lastEventTs > 1500) {
          // stress persists — keep striking while it lasts (rare)
          m.lastEventTs = wall;
          if (armed && cfg.guardOn) {
            if (auto) this.handleClipEvent();
            else this.queueClipSuggestion(wall);
          }
        }
      } else {
        m.stressSince = 0;
        m.stressActive = false;
      }
    }

    // ---- optional SLOW BUS TRIM (default off) ----
    // With per-channel levelers at work the bus stays limiter-only: two
    // leveling AGCs in series breathe against each other (the whole mix
    // re-levels whenever a source pauses). When the operator enables it,
    // it acts as a gentle long-term loudness keeper: wide deadband, slow
    // rates, long dwell.
    if (this.masterAgc && this.guardAnalyser) {
      // bus drive measurement — same asymmetric detector as the channels
      this.guardAnalyser.getFloatTimeDomainData(this.masterDrivePcm);
      let dSum = 0;
      let dPeak = 0;
      for (let i = 0; i < this.masterDrivePcm.length; i++) {
        const v = this.masterDrivePcm[i];
        dSum += v * v;
        const a = v < 0 ? -v : v;
        if (a > dPeak) dPeak = a;
      }
      const driveRmsDb = gainToDb(Math.sqrt(dSum / this.masterDrivePcm.length));
      const drivePeakDb = gainToDb(dPeak);
      const dAlpha = driveRmsDb < m.driveSlowDb ? DETECT_DOWN : DETECT_UP;
      m.driveSlowDb += (driveRmsDb - m.driveSlowDb) * dAlpha;
      m.driveFastPeakDb = Math.max(drivePeakDb, m.driveFastPeakDb - dt * PEAK_DECAY_DBPS);
      m.driveQuasiPeakDb += (drivePeakDb - m.driveQuasiPeakDb) * (1 - Math.exp(-dt / QUASI_PEAK_TAU));

      const st = this.intelBusTrim;
      st.slowDb = m.driveSlowDb;
      st.fastPeakDb = m.driveFastPeakDb;
      st.slowPeakDb = m.driveQuasiPeakDb;
      const busCeilingCap =
        st.slowPeakDb <= -100 ? cfg.agcMaxBoostDb : Math.min(cfg.agcCeilingDb - st.slowPeakDb, cfg.agcMaxBoostDb);
      st.phase = this.levelerStep(st, {
        engaged: armed && cfg.masterAgcOn,
        auto,
        manualDb: 0, // operator trims through suggestions / out gain in MANUAL
        target: cfg.agcTargetDb,
        deadband: Math.max(2.5, cfg.agcDeadbandDb),
        ceilingCap: busCeilingCap,
        maxBoost: cfg.agcMaxBoostDb,
        maxCut: cfg.agcMaxCutDb,
        attackRate: BUS_ATTACK,
        releaseRates: BUS_RELEASE,
        dwellMs: BUS_DWELL,
        gateDb: GATE_DB,
        wall,
        dt,
      });
      if (!auto && armed && cfg.masterAgcOn) {
        // MANUAL — suggest only cuts at the bus (never boost the whole mix)
        m.suggestedMasterDb = clamp(Math.min(0, cfg.agcTargetDb - st.slowDb), -cfg.agcMaxCutDb, 0);
        st.suggestedDb = m.suggestedMasterDb;
      } else {
        m.suggestedMasterDb = 0;
      }
      m.agcDb = st.gainDb;
      this.masterAgc.gain.setTargetAtTime(dbToGain(m.agcDb), now, LEVELER_APPLY_TAU);
    }

    // ---- post-GEQ band energy (attribution display + strike input) ----
    if (this.guardAnalyser) {
      this.guardAnalyser.getFloatFrequencyData(this.guardFft);
      const binHz = ctx.sampleRate / this.guardAnalyser.fftSize;
      for (let i = 0; i < 31; i++) {
        const lo = i === 0 ? 8 : Math.sqrt(f[i - 1] * f[i]);
        const hi = i === 30 ? ctx.sampleRate / 2 : Math.sqrt(f[i] * f[i + 1]);
        let energy = 0;
        const k0 = Math.max(0, Math.floor(lo / binHz));
        const k1 = Math.min(this.guardFft.length - 1, Math.ceil(hi / binHz));
        for (let k = k0; k <= k1; k++) {
          const db = clamp(this.guardFft[k], -160, 0);
          energy += Math.pow(10, db / 10);
        }
        m.bandEnergyDb[i] = energy > 0 ? clampDb(10 * Math.log10(energy)) : -120;
      }
    }

    // ---- guard recovery: hold, then hand the frequencies back on a smooth
    // continuous exponential fade — every band eases to zero, no staircasing ----
    if (armed && cfg.guardOn && wall - m.lastEventTs > cfg.guardReleaseMs) {
      const inst = this.masterGeqRuntime();
      if (inst) {
        for (let i = 0; i < 31; i++) {
          const cut = inst.guardCuts[i] ?? 0;
          if (cut < -0.05) {
            const next = Math.min(0, cut + (0 - cut) * (1 - Math.exp(-dt / RECOVER_TAU)));
            setGeqGuardBand(inst, i, next, now, 0.25);
          } else if (cut < -0.001) {
            setGeqGuardBand(inst, i, 0, now, 0.25);
            if (!m.recoveredLogged.has(i)) {
              m.recoveredLogged.add(i);
              this.log("info", `CLIP GUARD: ${freqLabel(f[i])} Hz band fully recovered`);
            }
          }
        }
      }
      if (m.guardTrimDb < -0.05) {
        m.guardTrimDb = Math.min(0, m.guardTrimDb + (0 - m.guardTrimDb) * (1 - Math.exp(-dt / RECOVER_TAU)));
        this.guardTrim?.gain.setTargetAtTime(dbToGain(m.guardTrimDb), now, 0.25);
      } else if (m.guardTrimDb < -0.001) {
        m.guardTrimDb = 0;
        this.guardTrim?.gain.setTargetAtTime(1, now, 0.25);
      }
    }
    // fresh strikes invalidate recovery markers
    if (wall - m.lastEventTs < 400) m.recoveredLogged.clear();

    // expire stale suggestions
    if (m.suggestions.length) m.suggestions = m.suggestions.filter((s) => wall - s.ts < 20000);
  }

  private startIntelLoop(): void {
    if (this.intelTimer) return;
    this.intelTimer = setInterval(() => this.intelTick(), 40);
    this.log(
      "info",
      `SIGNAL INTELLIGENCE active — ${this.intelCfg.mode.toUpperCase()} mode · leveler ${this.intelCfg.agcOn ? "ON" : "OFF"} · clip guard ${this.intelCfg.guardOn ? "ON" : "OFF"}`
    );
  }

  private stopIntelLoop(): void {
    if (this.intelTimer) {
      clearInterval(this.intelTimer);
      this.intelTimer = null;
    }
  }

  /** The GEQ instance currently wired into the master chain (guard target). */
  private masterGeqRuntime(): GeqRuntime | null {
    const id = (this.masterPreGeq as unknown as { __geq?: string } | null)?.__geq;
    return id ? (this.rack.get(id) ?? null) : null;
  }

  /**
   * Auto-mode clip response. Attribution compares post-GEQ ISO-band energies:
   * energy concentrated in a few bands → cut exactly those bands (smart
   * frequency cutout); energy spread across the spectrum → pull the guard
   * trim instead of mangling the operator's EQ curve.
   */
  private handleClipEvent(): void {
    const cfg = this.intelCfg;
    const m = this.intelMaster;
    const inst = this.masterGeqRuntime();
    if (!inst || !this.ctx) return;
    const now = this.ctx.currentTime;
    const wall = Date.now();
    const f = GEQ_BAND_FREQS;
    const energies = m.bandEnergyDb;
    const loudest = Math.max(...energies);
    if (loudest <= -80) return; // nothing measurable to attribute

    const candidates: number[] = [];
    for (let i = 0; i < 31; i++) if (energies[i] >= loudest - 10) candidates.push(i);

    if (candidates.length <= 3) {
      // frequency-concentrated — strike the bands (operator-boosted bands first)
      candidates.sort(
        (a, b) => (inst.bandGains[b] ?? 0) - (inst.bandGains[a] ?? 0) || energies[b] - energies[a]
      );
      const struck: string[] = [];
      for (const i of candidates.slice(0, 3)) {
        const cut = inst.guardCuts[i] ?? 0;
        if (cut > -cfg.guardMaxCutDb + 0.01) {
          setGeqGuardBand(inst, i, Math.max(cut - cfg.guardStepDb, -cfg.guardMaxCutDb), now, GUARD_STRIKE_TAU);
          m.strikes[i]++;
          struck.push(`${freqLabel(f[i])}Hz`);
        }
      }
      if (struck.length) {
        if (wall - m.lastStrikeLogTs > 400) {
          m.lastStrikeLogTs = wall;
          this.log(
            "warn",
            `CLIP GUARD: sustained limiter stress (−${Math.abs(m.limiterGrDb).toFixed(1)} dB GR) — auto-cut −${cfg.guardStepDb.toFixed(1)} dB @ ${struck.join(", ")}`
          );
        }
      } else {
        this.broadbandStrike(now);
      }
    } else {
      this.broadbandStrike(now);
    }
  }

  private broadbandStrike(now: number): void {
    const cfg = this.intelCfg;
    const m = this.intelMaster;
    if (m.guardTrimDb > -cfg.guardMaxCutDb + 0.01) {
      m.guardTrimDb = Math.max(m.guardTrimDb - cfg.guardStepDb, -cfg.guardMaxCutDb);
      this.guardTrim?.gain.setTargetAtTime(dbToGain(m.guardTrimDb), now, GUARD_STRIKE_TAU);
      this.log("warn", `CLIP GUARD: sustained broadband stress — guard trim ${m.guardTrimDb.toFixed(1)} dB`);
    }
  }

  /** MANUAL mode — the same attribution becomes an operator suggestion.
   *  (Channel-level hot suggestions are raised by the tick itself.) */
  private queueClipSuggestion(wall: number): void {
    const cfg = this.intelCfg;
    const m = this.intelMaster;
    const inst = this.masterGeqRuntime();
    const energies = m.bandEnergyDb;
    const loudest = Math.max(...energies);
    if (loudest > -80 && inst) {
      const candidates: number[] = [];
      for (let i = 0; i < 31; i++) if (energies[i] >= loudest - 10) candidates.push(i);
      if (candidates.length <= 3) {
        candidates.sort(
          (a, b) => (inst.bandGains[b] ?? 0) - (inst.bandGains[a] ?? 0) || energies[b] - energies[a]
        );
        const bands = candidates.slice(0, 3);
        const key = bands.join(",");
        if (!m.suggestions.some((s) => s.kind === "band" && (s.bands ?? []).join(",") === key)) {
          m.suggestions.push({ id: m.suggestionSeq++, kind: "band", bands, cutDb: cfg.guardStepDb, ts: wall });
          this.log(
            "warn",
            `CLIP GUARD: sustained limiter stress — suggested cut −${cfg.guardStepDb.toFixed(1)} dB @ ${bands
              .map((i) => `${freqLabel(GEQ_BAND_FREQS[i])}Hz`)
              .join(", ")}`
          );
        }
      } else if (!m.suggestions.some((s) => s.kind === "broadband")) {
        m.suggestions.push({ id: m.suggestionSeq++, kind: "broadband", cutDb: cfg.guardStepDb, ts: wall });
        this.log("warn", `CLIP GUARD: sustained broadband stress — suggested master trim −${cfg.guardStepDb.toFixed(1)} dB`);
      }
    }
    if (m.suggestions.length > 4) m.suggestions.splice(0, m.suggestions.length - 4);
  }

  /** Operator applied a band/broadband suggestion (MANUAL mode). */
  applySuggestion(suggestionId: number): boolean {
    const m = this.intelMaster;
    const idx = m.suggestions.findIndex((s) => s.id === suggestionId);
    if (idx < 0 || !this.ctx) return false;
    const sug = m.suggestions[idx];
    m.suggestions.splice(idx, 1);
    const now = this.ctx.currentTime;
    const cfg = this.intelCfg;
    if (sug.kind === "band" && sug.bands) {
      const inst = this.masterGeqRuntime();
      if (inst) {
        for (const i of sug.bands) {
          setGeqGuardBand(inst, i, Math.max((inst.guardCuts[i] ?? 0) - sug.cutDb, -cfg.guardMaxCutDb), now, GUARD_APPLY_TAU);
          m.strikes[i]++;
        }
        this.log(
          "info",
          `CLIP GUARD: operator cut −${sug.cutDb.toFixed(1)} dB @ ${sug.bands.map((i) => `${freqLabel(GEQ_BAND_FREQS[i])}Hz`).join(", ")}`
        );
      }
    } else if (sug.kind === "broadband") {
      m.guardTrimDb = Math.max(m.guardTrimDb - sug.cutDb, -cfg.guardMaxCutDb);
      this.guardTrim?.gain.setTargetAtTime(dbToGain(m.guardTrimDb), now, GUARD_APPLY_TAU);
      this.log("info", `CLIP GUARD: operator master trim ${m.guardTrimDb.toFixed(1)} dB`);
    }
    return true;
  }

  dismissSuggestion(suggestionId: number): void {
    this.intelMaster.suggestions = this.intelMaster.suggestions.filter((s) => s.id !== suggestionId);
  }

  /** Clear all guard cuts / trim / counters — EQ returns to the programmed curve. */
  resetGuard(logIt = true): void {
    const inst = this.masterGeqRuntime();
    if (inst) resetGeqGuard(inst, this.ctx?.currentTime);
    const m = this.intelMaster;
    m.strikes = new Array(31).fill(0);
    m.guardTrimDb = 0;
    m.suggestions = [];
    m.recoveredLogged.clear();
    if (this.guardTrim && this.ctx) this.guardTrim.gain.setTargetAtTime(1, this.ctx.currentTime, 0.05);
    if (logIt) this.log("info", "CLIP GUARD: cleared — all bands restored to the programmed curve");
  }

  /** Push a new intelligence configuration into the runtime (safe pre-start). */
  applyIntelligence(cfg: IntelligenceCfg): void {
    this.intelCfg = {
      ...cfg,
      agcExcluded: [...cfg.agcExcluded],
      manualChannelGain: { ...cfg.manualChannelGain },
    };
    if (!this.ctx) return; // staged — applied on start()
    const now = this.ctx.currentTime;
    if (this.ceiling && this.ceilingSoft && this.ceilingIdentity) {
      this.ceiling.curve = cfg.enabled && cfg.softCeilingOn ? this.ceilingSoft : this.ceilingIdentity;
    }
    if (cfg.enabled) {
      this.startIntelLoop();
    } else {
      this.stopIntelLoop();
      this.resetGuard(false);
      // unwind every ride to unity on smooth ramps — states and nodes agree
      this.intelMaster.agcDb = 0;
      this.intelBusTrim = newLevelerState();
      this.masterAgc?.gain.setTargetAtTime(1, now, LEVELER_APPLY_TAU);
      for (const st of this.intelCh.values()) {
        st.gainDb = 0;
        st.phase = "idle";
        st.belowSince = 0;
        st.gateSince = 0;
      }
      for (const rt of this.channels.values()) rt.agcGain.gain.setTargetAtTime(1, now, LEVELER_APPLY_TAU);
    }
  }

  /** Live intelligence snapshot for the UI (polled, no React state churn). */
  getIntelligenceStatus(): IntelStatus {
    const wall = Date.now();
    const cfg = this.intelCfg;
    const channels: IntelChannelStatus[] = [];
    for (const [id, rt] of this.channels) {
      const st = this.intelCh.get(id);
      const active = !!rt.source || !!rt.streamNode;
      channels.push({
        id,
        active,
        engaged: cfg.enabled && cfg.agcOn && !cfg.agcExcluded.includes(id),
        rmsDb: st ? clamp(st.slowDb, -120, 12) : -120,
        peakDb: st ? clamp(st.fastPeakDb, -120, 12) : -120,
        gainDb: st ? st.gainDb : 0,
        suggestedDb: st ? st.suggestedDb : 0,
        phase: st ? st.phase : "idle",
        clip: !!st && wall < st.clipUntil,
      });
    }
    const m = this.intelMaster;
    const inst = this.masterGeqRuntime();
    return {
      running: !!this.intelTimer && this.started,
      cfg,
      channels,
      master: {
        rmsDb: clamp(m.slowDb, -120, 12),
        peakDb: clamp(m.fastPeakDb, -120, 12),
        agcDb: m.agcDb,
        agcPhase: this.intelBusTrim.phase,
        limiterGrDb: m.limiterGrDb,
        stress: m.stressActive,
        guardTrimDb: m.guardTrimDb,
        clip: m.stressActive || wall - m.lastEventTs < 1200,
        clipEvents10s: m.events.filter((t) => wall - t < 10000).length,
        bandEnergyDb: m.bandEnergyDb.slice(),
        guardCuts: inst ? inst.guardCuts.slice() : new Array(31).fill(0),
        strikes: m.strikes.slice(),
        suggestions: m.suggestions.slice(),
        suggestedMasterDb: m.suggestedMasterDb,
      },
      lastEventTs: m.lastEventTs || null,
    };
  }

  // ---------------------------------------------------------------------------
  // Metering (polled by UI meters, no React state churn)
  // ---------------------------------------------------------------------------
  getChannelLevel(id: string): LevelSample {
    const rt = this.channels.get(id);
    if (!rt) return { peak: 0, rms: 0 };
    rt.analyser.getFloatTimeDomainData(rt.pcm);
    return analysePcmBlock(rt.pcm);
  }

  /**
   * ▸PREAMP output level — the gain-staging tap. Post GAIN+PAD+TRIM+DRIVE+Ø,
   * pre delay/filters/EQ: exactly what a console's input meter shows. Ride
   * GAIN for ≈ −18 dBFS RMS here, peaks under −6 dBFS.
   */
  getChannelInputLevel(id: string): LevelSample {
    const rt = this.channels.get(id);
    if (!rt) return { peak: 0, rms: 0 };
    rt.inputAnalyser.getFloatTimeDomainData(rt.inputPcm);
    return analysePcmBlock(rt.inputPcm);
  }

  /** Drive level at the harmonizer stage (post-filters, pre-AGC) — for UI */
  getChannelDriveLevel(id: string): LevelSample {
    const rt = this.channels.get(id);
    if (!rt) return { peak: 0, rms: 0 };
    rt.agcAnalyser.getFloatTimeDomainData(rt.agcPcm);
    return analysePcmBlock(rt.agcPcm);
  }

  getChannelGr(id: string): number {
    const rt = this.channels.get(id);
    if (!rt || !rt.compOn) return 0;
    return rt.comp.reduction;
  }

  getBusLevel(id: string): LevelSample {
    const rt = this.buses.get(id);
    if (!rt) return { peak: 0, rms: 0 };
    rt.analyser.getFloatTimeDomainData(rt.pcm);
    return analysePcmBlock(rt.pcm);
  }

  getBandLevel(i: number): LevelSample {
    const b = this.bands[i];
    if (!b) return { peak: 0, rms: 0 };
    b.analyser.getFloatTimeDomainData(b.pcm);
    return analysePcmBlock(b.pcm);
  }

  /** subwoofer output path level (post gain/polarity/delay) */
  getSubLevel(): LevelSample {
    const s = this.subRt;
    if (!s) return { peak: 0, rms: 0 };
    s.analyser.getFloatTimeDomainData(s.pcm);
    return analysePcmBlock(s.pcm);
  }

  /** live excursion-limiter gain reduction (dB, 0 = idle) */
  getSubGr(): number {
    const s = this.subRt;
    if (!s) return 0;
    return s.limiter.reduction;
  }

  getMasterLevel(): LevelSample {
    if (!this.masterAnalyser) return { peak: 0, rms: 0 };
    this.masterAnalyser.getFloatTimeDomainData(this.masterPcm);
    return analysePcmBlock(this.masterPcm);
  }

  /** true left-channel output level (post main-out) */
  getMasterLevelL(): LevelSample {
    if (!this.masterAnalyserL) return { peak: 0, rms: 0 };
    this.masterAnalyserL.getFloatTimeDomainData(this.masterPcmL);
    return analysePcmBlock(this.masterPcmL);
  }

  /** true right-channel output level (post main-out) */
  getMasterLevelR(): LevelSample {
    if (!this.masterAnalyserR) return { peak: 0, rms: 0 };
    this.masterAnalyserR.getFloatTimeDomainData(this.masterPcmR);
    return analysePcmBlock(this.masterPcmR);
  }

  /** Live FFT spectrum (0..255 bytes). post=false taps pre-master-GEQ. */
  getSpectrum(post = true): Uint8Array | null {
    const a = post ? this.masterAnalyser : this.preEqAnalyser;
    if (!a) return null;
    const out = new Uint8Array(a.frequencyBinCount);
    a.getByteFrequencyData(out);
    return out;
  }

  getSpectrumBinHz(post = true): number {
    const a = post ? this.masterAnalyser : this.preEqAnalyser;
    if (!a || !this.ctx) return 1;
    return this.ctx.sampleRate / a.fftSize;
  }

  getStats(): EngineStats {
    const ctx = this.ctx;
    return {
      sampleRate: ctx?.sampleRate ?? 0,
      baseLatencyMs: ctx ? (ctx.baseLatency ?? 0) * 1000 : null,
      outputLatencyMs: ctx ? (ctx.outputLatency ?? 0) * 1000 : null,
      state: ctx?.state ?? "closed",
      nodeCount: this.nodeCount,
      xruns: this.xruns,
      callbackTotal: this.callbackTotal,
      stabilityPct: this.callbackTotal > 200 ? (1 - this.xruns / this.callbackTotal) * 100 : null,
    };
  }

  // ---------------------------------------------------------------------------
  // Recording (main output → webm download)
  // ---------------------------------------------------------------------------
  startRecording(): boolean {
    if (!this.recDest || !this.ctx) return false;
    if (typeof MediaRecorder === "undefined") return false;
    try {
      this.recChunks = [];
      const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : "audio/webm";
      this.recorder = new MediaRecorder(this.recDest.stream, { mimeType: mime });
      this.recorder.ondataavailable = (e) => {
        if (e.data.size > 0) this.recChunks.push(e.data);
      };
      this.recorder.start(500);
      this.log("info", "Master-bus recording started");
      return true;
    } catch {
      this.log("error", "Recording not supported in this browser");
      return false;
    }
  }

  stopRecording(): Promise<Blob | null> {
    return new Promise((resolve) => {
      if (!this.recorder || this.recorder.state !== "recording") return resolve(null);
      this.recorder.onstop = () => {
        const blob = new Blob(this.recChunks, { type: "audio/webm" });
        this.log("info", `Recording finished (${(blob.size / 1024).toFixed(0)} kB)`);
        resolve(blob);
      };
      this.recorder.stop();
    });
  }

  get isRecording(): boolean {
    return this.recorder?.state === "recording";
  }

  channelCount(): number {
    return this.channels.size;
  }
  rackCount(): number {
    return this.rack.size;
  }
}

// ---------------------------------------------------------------------------
// Singleton
// ---------------------------------------------------------------------------
let _engine: AudioEngine | null = null;
export function getEngine(): AudioEngine {
  if (!_engine) _engine = new AudioEngine();
  return _engine;
}
