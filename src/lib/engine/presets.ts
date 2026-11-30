/**
 * RESTORATION PRESETS — the audio laws of clean, clear, balanced sound,
 * codified into one-click reference states.
 *
 * RESEARCH BASIS (the precepts every preset below embodies):
 *
 *  1. ITU-R BS.1770-4 / EBU R128 (loudness) — program loudness is measured in
 *     LUFS with a gated ITU-R BS.1770 meter. Broadcast masters −23 LUFS
 *     (±0.5 LU); web/streaming platforms normalize around −14 LUFS.
 *     Loudness is a delivery target, not a knob to slam.
 *
 *  2. True-peak discipline (ITU-R BS.1770-4 §6 / inter-sample peaks) — DAC
 *     oversampling and lossy codecs overshoot sample peaks by up to ~3 dB.
 *     Delivery ceilings: −1 dBTP (broadcast/streaming), −2 dBFS gives extra
 *     analog-chain safety margin.
 *
 *  3. Alignment & headroom (SMPTE RP 155, EBU R68, Bob Katz K-System) — a
 *     reference alignment tone of −18/−20 dBFS equals the analog +4 dBu
 *     operating point; average program RMS rides around −18 dBFS, leaving
 *     ≥ 6 dB of peak headroom. Digital full scale is a brick wall, never a
 *     musical target.
 *
 *  4. Crest factor — natural acoustic program keeps 12–20 dB between RMS and
 *     peaks. Below ~8 dB the material sounds crushed and fatiguing; the
 *     console must preserve crest, not destroy it.
 *
 *  5. Cut-before-boost (AES EQ hygiene) — correct tonal problems subtractively
 *     first: cuts remove mud/rumble without consuming headroom; boosts raise
 *     noise floor and feedback risk. Keep boosts ≤ +3 dB in the 31-band
 *     graphic; use narrow cuts (the 1/3-octave Q ≈ 4.3) on offending bands.
 *
 *  6. Rumble removal (high-pass hygiene) — energy below ~30 Hz is felt, not
 *     heard, yet consumes amplifier headroom and excursion; speech content
 *     carries no useful information below ~100 Hz. A high-pass at 40–120 Hz
 *     is the cheapest clarity gain available.
 *
 *  7. Critical bands of perception — mud lives at 200–400 Hz; the speech
 *     intelligibility band is 1–4 kHz (ANSI S3.5 / STI weighting); sibilance
 *     and harshness sit 5–9 kHz; "air" is a gentle 10 kHz+ lift, never a boost.
 *
 *  8. Feedback stability margin (live-sound practice) — a sound system needs
 *     ≥ 6 dB of gain-before-ring margin. Pre-emptive narrow cuts at known
 *     hotspots plus fast automatic notch protection buy that margin.
 *
 *  9. Gain staging — set the level once at the first stage (input trim /
 *     harmonizer target −18 dBFS RMS) and keep every following stage near
 *     unity. Corrections late in the chain amplify accumulated noise.
 *
 * 10. Dynamics that respect transients — program compression 2:1–4:1, attack
 *     5–30 ms (let transients through), release 100–300 ms (avoid pumping),
 *     makeup gain restoring RMS — not peak — toward the alignment point.
 *
 * Every preset therefore carries: a 31-band ISO curve (master graphic EQ),
 * a per-channel template (HPF + compressor), a master section (limiter +
 * output gain) and an intelligence-engine posture (AUTO clip guard + level
 * harmonizer thresholds). Applying a preset restores the whole output to a
 * known-professional state; routing, device assignments, mutes and faders
 * are intentionally preserved so the operator never loses the room.
 */
import type { CompState, IntelligenceCfg } from "@/lib/engine/types";
import { GEQ_BAND_COUNT } from "@/lib/engine/display";

// ---------------------------------------------------------------------------
// Audio laws — displayed verbatim in the Restore workspace
// ---------------------------------------------------------------------------
export interface AudioLaw {
  n: number;
  title: string;
  standard: string;
  detail: string;
}

export const AUDIO_LAWS: AudioLaw[] = [
  { n: 1, title: "Loudness is measured, not slammed", standard: "ITU-R BS.1770-4 · EBU R128", detail: "Program loudness rides at −23 LUFS (broadcast) or ≈ −14 LUFS (streaming). The meter decides the target; the console never drives into the ceiling to feel louder." },
  { n: 2, title: "Respect the true-peak ceiling", standard: "BS.1770-4 §6 (dBTP)", detail: "Sample peaks undershoot what the DAC and codecs really output. Keep true peaks ≤ −1 dBTP (−2 dBFS when feeding analog stages) — distortion-free by construction." },
  { n: 3, title: "Align to the professional operating point", standard: "SMPTE RP 155 · K-System", detail: "−18 dBFS RMS ≈ analog +4 dBu = 0 VU. Average program rides there, leaving ≥ 6 dB of headroom. Full scale is a limit, never a target." },
  { n: 4, title: "Preserve the crest factor", standard: "Engineering practice", detail: "Natural program keeps 12–20 dB between average and peak. Below ~8 dB sounds crushed. Dynamics processing must buy loudness without spending crest." },
  { n: 5, title: "Cut before you boost", standard: "AES EQ hygiene", detail: "Subtractive correction first: cuts remove mud and rumble without eating headroom. Boosts stay ≤ +3 dB on a 1/3-octave graphic; offending bands get narrow cuts." },
  { n: 6, title: "High-pass the rumble", standard: "Live-sound practice", detail: "Nothing musical lives below ~30 Hz; speech has nothing below ~100 Hz. Subsonic energy only consumes headroom and driver excursion. HPF 40–120 Hz is free clarity." },
  { n: 7, title: "Know the critical bands", standard: "ANSI S3.5 / STI", detail: "Mud 200–400 Hz · speech intelligibility 1–4 kHz · sibilance 5–9 kHz · air 10 kHz+. Correct each region by name, not by ear fatigue." },
  { n: 8, title: "Keep a ring margin", standard: "Live-sound practice", detail: "≥ 6 dB of gain-before-feedback. Pre-emptive narrow cuts at hotspots plus automatic notch protection hold the margin all night." },
  { n: 9, title: "Stage the gain early", standard: "Broadcast practice", detail: "Set level once at the input (harmonizer target −18 dBFS RMS); keep every later stage near unity. Late corrections amplify accumulated noise." },
  { n: 10, title: "Compress transients kindly", standard: "Engineering practice", detail: "2:1–4:1 ratio, 5–30 ms attack, 100–300 ms release, makeup to RMS target. Pumping and breathing are faults, not style." },
];

// ---------------------------------------------------------------------------
// Preset definition
// ---------------------------------------------------------------------------
export interface PresetTargets {
  loudness: string;
  truePeak: string;
  crest: string;
  headroom: string;
}

export interface RestorePreset {
  id: string;
  name: string;
  badge: string;
  tagline: string;
  /** master 31-band graphic EQ curve in dB (index-aligned with GEQ_BAND_FREQS) */
  geqBands: number[];
  /** per-channel template applied to every channel */
  channel: {
    hpfOn: boolean;
    hpfFreq: number;
    compOn: boolean;
    comp: CompState;
  };
  /** master section */
  master: {
    limiterOn: boolean;
    limiterCeiling: number;
    outGain: number;
  };
  /** intelligence posture merged onto factory defaults */
  intelligence: Partial<IntelligenceCfg>;
  targets: PresetTargets;
  /** the laws this preset enforces (indices into AUDIO_LAWS) */
  laws: number[];
}

const flat31 = (): number[] => new Array(GEQ_BAND_COUNT).fill(0);

/** Helper: place dB values at ISO band indices onto a flat 31-band curve */
function curve(values: Record<number, number>): number[] {
  const b = flat31();
  for (const [k, v] of Object.entries(values)) b[Number(k)] = v;
  return b;
}

const comp = (over: Partial<CompState> = {}): CompState => ({
  on: true,
  threshold: -20,
  ratio: 2,
  attack: 0.02,
  release: 0.25,
  knee: 6,
  makeup: 0,
  ...over,
});

// ---------------------------------------------------------------------------
// The six audio-law presets
// ---------------------------------------------------------------------------
export const RESTORE_PRESETS: RestorePreset[] = [
  {
    id: "reference-flat",
    name: "REFERENCE FLAT",
    badge: "ZERO ALIGNMENT",
    tagline: "The known-neutral state — every tone, dynamics and level stage returns to unity alignment.",
    geqBands: flat31(),
    channel: { hpfOn: false, hpfFreq: 100, compOn: false, comp: comp({ on: false }) },
    master: { limiterOn: true, limiterCeiling: -2, outGain: -6 },
    intelligence: {
      enabled: true,
      mode: "auto",
      agcOn: true,
      agcTargetDb: -18,
      agcCeilingDb: -6,
      agcDeadbandDb: 2,
      agcResponse: "standard",
      masterAgcOn: false,
      guardOn: true,
      guardStressDb: 5,
      guardStepDb: 3,
      guardMaxCutDb: 18,
      guardReleaseMs: 3000,
      softCeilingOn: true,
    },
    targets: { loudness: "program (−18 dBFS RMS drive)", truePeak: "≤ −2 dBFS", crest: "≥ 12 dB", headroom: "≥ 6 dB" },
    laws: [1, 2, 3, 5, 9],
  },
  {
    id: "broadcast-r128",
    name: "BROADCAST BALANCE",
    badge: "EBU R128 · −23 LUFS",
    tagline: "European broadcast loudness law: −23 LUFS program, −1 dBTP ceiling, gentle subtractive curve.",
    geqBands: curve({ 0: -12, 1: -12, 2: -8, 3: -3, 11: -2, 12: -1, 22: 1, 23: 1, 27: 1 }),
    channel: { hpfOn: true, hpfFreq: 40, compOn: true, comp: comp({ threshold: -22, ratio: 2 }) },
    master: { limiterOn: true, limiterCeiling: -2, outGain: -6 },
    intelligence: {
      enabled: true,
      mode: "auto",
      agcOn: true,
      agcTargetDb: -18,
      agcCeilingDb: -6,
      agcResponse: "slow",
      masterAgcOn: false,
      guardOn: true,
      softCeilingOn: true,
    },
    targets: { loudness: "−23 LUFS ±0.5", truePeak: "≤ −1 dBTP", crest: "≥ 12 dB", headroom: "≥ 6 dB" },
    laws: [1, 2, 3, 6, 7],
  },
  {
    id: "streaming-lufs14",
    name: "STREAMING STANDARD",
    badge: "−14 LUFS · TP −1 dBFS",
    tagline: "The platform-normalized state Spotify / YouTube / Apple match against — loud but never crushed.",
    geqBands: curve({ 0: -12, 1: -8, 2: -3, 7: 1, 11: -1.5, 12: -1, 23: 1, 27: 1.5, 28: 1 }),
    channel: { hpfOn: true, hpfFreq: 30, compOn: true, comp: comp({ threshold: -20, ratio: 2, release: 0.2 }) },
    master: { limiterOn: true, limiterCeiling: -1, outGain: -4 },
    intelligence: {
      enabled: true,
      mode: "auto",
      agcOn: true,
      agcTargetDb: -18,
      agcCeilingDb: -4,
      agcResponse: "standard",
      masterAgcOn: false,
      guardOn: true,
      softCeilingOn: true,
    },
    targets: { loudness: "−14 LUFS", truePeak: "≤ −1 dBTP", crest: "≥ 10 dB", headroom: "≥ 4 dB" },
    laws: [1, 2, 4, 6],
  },
  {
    id: "voice-clarity",
    name: "VOICE CLARITY",
    badge: "SPEECH · STI-OPTIMIZED",
    tagline: "Speech intelligibility first: rumble and mud gone, the 1–4 kHz band present, sibilance tamed.",
    geqBands: curve({
      0: -12, 1: -12, 2: -12, 3: -12, 4: -12, 5: -12, 6: -6, 7: -3,
      10: -2, 11: -3, 12: -2, 13: -2,
      21: 1.5, 22: 3, 23: 2, 24: 1, 25: -2, 26: -1.5,
    }),
    channel: { hpfOn: true, hpfFreq: 100, compOn: true, comp: comp({ threshold: -18, ratio: 3, attack: 0.005, release: 0.15, makeup: 2 }) },
    master: { limiterOn: true, limiterCeiling: -2, outGain: -6 },
    intelligence: {
      enabled: true,
      mode: "auto",
      agcOn: true,
      agcTargetDb: -18,
      agcCeilingDb: -6,
      agcResponse: "fast",
      masterAgcOn: false,
      guardOn: true,
      softCeilingOn: true,
    },
    targets: { loudness: "−16 LUFS", truePeak: "≤ −1.5 dBTP", crest: "≥ 10 dB", headroom: "≥ 5 dB" },
    laws: [5, 6, 7, 10],
  },
  {
    id: "music-presence",
    name: "MUSIC PRESENCE",
    badge: "FULL-RANGE · CREST-SAFE",
    tagline: "Balanced full-range music: tight low end, mud pulled, presence and air lifted — never harsh.",
    geqBands: curve({ 0: -12, 1: -6, 2: -3, 12: -1.5, 13: -2.5, 22: 1, 23: 1.5, 27: 1.5, 28: 1 }),
    channel: { hpfOn: true, hpfFreq: 30, compOn: true, comp: comp({ threshold: -20, ratio: 2, attack: 0.01, release: 0.25 }) },
    master: { limiterOn: true, limiterCeiling: -1, outGain: -5 },
    intelligence: {
      enabled: true,
      mode: "auto",
      agcOn: true,
      agcTargetDb: -18,
      agcCeilingDb: -4,
      agcResponse: "slow",
      masterAgcOn: false,
      guardOn: true,
      softCeilingOn: true,
    },
    targets: { loudness: "−14 LUFS", truePeak: "≤ −1 dBTP", crest: "≥ 12 dB", headroom: "≥ 4 dB" },
    laws: [2, 4, 5, 7],
  },
  {
    id: "feedback-shield",
    name: "FEEDBACK SHIELD",
    badge: "LIVE · ≥6 dB RING MARGIN",
    tagline: "Live-restoration posture: rumble out, hotspot bands pre-cut, guard deep and fast — the ring never wins.",
    geqBands: curve({ 0: -12, 1: -12, 2: -12, 3: -12, 4: -12, 5: -12, 6: -6, 7: -2, 11: -4, 22: -4, 23: -4 }),
    channel: { hpfOn: true, hpfFreq: 80, compOn: true, comp: comp({ threshold: -20, ratio: 4, release: 0.2 }) },
    master: { limiterOn: true, limiterCeiling: -3, outGain: -8 },
    intelligence: {
      enabled: true,
      mode: "auto",
      agcOn: true,
      agcTargetDb: -18,
      agcCeilingDb: -6,
      agcResponse: "fast",
      masterAgcOn: false,
      guardOn: true,
      guardStressDb: 4,
      guardStepDb: 4,
      guardMaxCutDb: 24,
      guardReleaseMs: 5000,
      softCeilingOn: true,
    },
    targets: { loudness: "−20 LUFS (safe drive)", truePeak: "≤ −3 dBFS", crest: "≥ 10 dB", headroom: "≥ 8 dB" },
    laws: [6, 8, 2, 5],
  },
];

export function findPreset(id: string): RestorePreset | undefined {
  return RESTORE_PRESETS.find((p) => p.id === id);
}
