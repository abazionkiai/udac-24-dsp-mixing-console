/**
 * Universal Digital Audio Console — shared DSP mathematics
 *
 * All filter response math mirrors the Web Audio BiquadFilterNode
 * (RBJ Audio-EQ-Cookbook formulas) so that displayed curves match the
 * actual audio processing performed by the engine.
 */

// ---------------------------------------------------------------------------
// ISO 266 1/3-octave center frequencies (20 Hz – 20 kHz) — 31 bands
// ---------------------------------------------------------------------------
export const GEQ_BAND_FREQS: readonly number[] = [
  20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160,
  200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600,
  2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000,
] as const;

export const GEQ_BAND_COUNT = 31;

/** Q of a 1/3-octave band (constant percentage bandwidth) */
export const GEQ_Q = 4.318;

/** Compact label for a frequency (for GEQ faders / axis) */
export function freqLabel(f: number): string {
  if (f >= 1000) {
    const k = f / 1000;
    return `${k % 1 === 0 ? k : k.toFixed(k < 10 ? 2 : 1)}k`;
  }
  return `${f}`;
}

// ---------------------------------------------------------------------------
// dB helpers
// ---------------------------------------------------------------------------
export const dbToGain = (db: number): number => Math.pow(10, db / 20);
export const gainToDb = (g: number): number => 20 * Math.log10(Math.max(g, 1e-9));
export const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));

// ---------------------------------------------------------------------------
// Complex helpers (for biquad frequency response)
// ---------------------------------------------------------------------------
interface Complex {
  re: number;
  im: number;
}
const cAdd = (a: Complex, b: Complex): Complex => ({ re: a.re + b.re, im: a.im + b.im });
const cMul = (a: Complex, b: Complex): Complex => ({
  re: a.re * b.re - a.im * b.im,
  im: a.re * b.im + a.im * b.re,
});
const cDiv = (a: Complex, b: Complex): Complex => {
  const d = b.re * b.re + b.im * b.im || 1e-30;
  return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d };
};
const cAbs = (a: Complex): number => Math.hypot(a.re, a.im);

// ---------------------------------------------------------------------------
// Biquad coefficient sets (RBJ cookbook — matches Web Audio implementation)
// ---------------------------------------------------------------------------
export type BiquadKind =
  | "peaking"
  | "lowpass"
  | "highpass"
  | "lowshelf"
  | "highshelf"
  | "notch"
  | "allpass";

export interface BiquadSpec {
  kind: BiquadKind;
  freq: number; // Hz
  q: number;
  gainDb?: number; // for peaking/shelf
  sampleRate: number;
}

export interface BiquadCoefs {
  b0: number;
  b1: number;
  b2: number;
  a0: number;
  a1: number;
  a2: number;
}

export function biquadDesign(spec: BiquadSpec): BiquadCoefs {
  const { kind, freq, q, sampleRate } = spec;
  const gainDb = spec.gainDb ?? 0;
  const w0 = (2 * Math.PI * clamp(freq, 1, sampleRate / 2 - 1)) / sampleRate;
  const cw0 = Math.cos(w0);
  const sw0 = Math.sin(w0);
  const alpha = sw0 / (2 * Math.max(q, 0.01));
  const A = Math.pow(10, gainDb / 40);

  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;

  switch (kind) {
    case "peaking":
      b0 = 1 + alpha * A;
      b1 = -2 * cw0;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cw0;
      a2 = 1 - alpha / A;
      break;
    case "lowpass":
      b0 = (1 - cw0) / 2;
      b1 = 1 - cw0;
      b2 = (1 - cw0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cw0;
      a2 = 1 - alpha;
      break;
    case "highpass":
      b0 = (1 + cw0) / 2;
      b1 = -(1 + cw0);
      b2 = (1 + cw0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cw0;
      a2 = 1 - alpha;
      break;
    case "lowshelf":
      b0 = A * ((A + 1) - (A - 1) * cw0 + 2 * Math.sqrt(A) * alpha);
      b1 = 2 * A * ((A - 1) - (A + 1) * cw0);
      b2 = A * ((A + 1) - (A - 1) * cw0 - 2 * Math.sqrt(A) * alpha);
      a0 = (A + 1) + (A - 1) * cw0 + 2 * Math.sqrt(A) * alpha;
      a1 = -2 * ((A - 1) + (A + 1) * cw0);
      a2 = (A + 1) + (A - 1) * cw0 - 2 * Math.sqrt(A) * alpha;
      break;
    case "highshelf":
      b0 = A * ((A + 1) + (A - 1) * cw0 + 2 * Math.sqrt(A) * alpha);
      b1 = -2 * A * ((A - 1) + (A + 1) * cw0);
      b2 = A * ((A + 1) + (A - 1) * cw0 - 2 * Math.sqrt(A) * alpha);
      a0 = (A + 1) - (A - 1) * cw0 + 2 * Math.sqrt(A) * alpha;
      a1 = 2 * ((A - 1) - (A + 1) * cw0);
      a2 = (A + 1) - (A - 1) * cw0 - 2 * Math.sqrt(A) * alpha;
      break;
    case "notch":
      b0 = 1;
      b1 = -2 * cw0;
      b2 = 1;
      a0 = 1 + alpha;
      a1 = -2 * cw0;
      a2 = 1 - alpha;
      break;
    case "allpass":
      b0 = 1 - alpha;
      b1 = -2 * cw0;
      b2 = 1 + alpha;
      a0 = 1 + alpha;
      a1 = -2 * cw0;
      a2 = 1 - alpha;
      break;
  }
  return { b0, b1, b2, a0, a1, a2 };
}

/** Magnitude (linear) of one biquad at frequency f */
export function biquadMagnitude(c: BiquadCoefs, f: number, sampleRate: number): number {
  const w = (2 * Math.PI * f) / sampleRate;
  // z^-1 = e^-jw, z^-2 = e^-2jw
  const z1: Complex = { re: Math.cos(-w), im: Math.sin(-w) };
  const z2: Complex = { re: Math.cos(-2 * w), im: Math.sin(-2 * w) };
  const num = cAdd(
    cAdd({ re: c.b0, im: 0 }, cMul({ re: c.b1, im: 0 }, z1)),
    cMul({ re: c.b2, im: 0 }, z2)
  );
  const den = cAdd(
    cAdd({ re: c.a0, im: 0 }, cMul({ re: c.a1, im: 0 }, z1)),
    cMul({ re: c.a2, im: 0 }, z2)
  );
  return cAbs(cDiv(num, den));
}

/** A biquad spec with optional bypass flag for cascade response computation */
export interface EnabledSpec extends BiquadSpec {
  enabled?: boolean;
}

/** Magnitude in dB of a biquad cascade at frequency f (skips disabled specs) */
export function cascadeMagnitudeDb(specs: EnabledSpec[], f: number, sampleRate: number): number {
  let total = 0;
  for (const s of specs) {
    if (s.enabled === false) continue;
    total += gainToDb(biquadMagnitude(biquadDesign(s), f, sampleRate));
  }
  return total;
}

// ---------------------------------------------------------------------------
// Crossover section helpers (Linkwitz-Riley cascades)
// ---------------------------------------------------------------------------
export type SlopeDb = 12 | 24 | 48;

/** Build the biquad cascade for one crossover filter edge (Linkwitz-Riley family) */
export function crossoverSpecs(
  edge: "hp" | "lp",
  freq: number,
  slope: SlopeDb,
  sampleRate: number
): BiquadSpec[] {
  const sections = slope === 12 ? 1 : slope === 24 ? 2 : 4;
  const q = slope === 12 ? 0.5 : Math.SQRT1_2; // LR2 uses Q=0.5; LR4/LR8 cascade Q=1/√2
  return Array.from({ length: sections }, () => ({
    kind: edge === "hp" ? ("highpass" as const) : ("lowpass" as const),
    freq,
    q,
    sampleRate,
  }));
}

/** Combined band response (dB) for a crossover band at frequency f */
export function crossoverBandResponseDb(
  loEdge: number | null, // HP frequency (null = no HP)
  hiEdge: number | null, // LP frequency (null = no LP)
  slope: SlopeDb,
  f: number,
  sampleRate: number
): number {
  let db = 0;
  if (loEdge != null) {
    for (const s of crossoverSpecs("hp", loEdge, slope, sampleRate))
      db += gainToDb(biquadMagnitude(biquadDesign(s), f, sampleRate));
  }
  if (hiEdge != null) {
    for (const s of crossoverSpecs("lp", hiEdge, slope, sampleRate))
      db += gainToDb(biquadMagnitude(biquadDesign(s), f, sampleRate));
  }
  return db;
}

// ---------------------------------------------------------------------------
// Frequency axis utilities
// ---------------------------------------------------------------------------
/** N log-spaced frequency points between f0 and f1 */
export function logFreqAxis(n: number, f0 = 20, f1 = 20000): number[] {
  const out: number[] = new Array(n);
  const r = Math.log(f1 / f0);
  for (let i = 0; i < n; i++) out[i] = f0 * Math.exp((r * i) / (n - 1));
  return out;
}

/** Map frequency to normalized X (0..1) on a log scale */
export function freqToX(f: number, f0 = 20, f1 = 20000): number {
  return Math.log(Math.max(f, f0) / f0) / Math.log(f1 / f0);
}

/** Inverse of freqToX */
export function xToFreq(x: number, f0 = 20, f1 = 20000): number {
  return f0 * Math.exp(clamp(x, 0, 1) * Math.log(f1 / f0));
}

// ---------------------------------------------------------------------------
// Test-signal generators (rendered to AudioBuffers, looped by the engine)
// ---------------------------------------------------------------------------

/** Paul Kellet's refined pink noise filter */
export function renderPinkNoise(ctx: BaseAudioContext, seconds = 4): AudioBuffer {
  const sr = ctx.sampleRate;
  const buf = ctx.createBuffer(1, Math.floor(sr * seconds), sr);
  const d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < d.length; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.969 * b2 + white * 0.153852;
    b3 = 0.8665 * b3 + white * 0.3104856;
    b4 = 0.55 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.016898;
    d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
    b6 = white * 0.115926;
  }
  return buf;
}

export function renderWhiteNoise(ctx: BaseAudioContext, seconds = 4): AudioBuffer {
  const sr = ctx.sampleRate;
  const buf = ctx.createBuffer(1, Math.floor(sr * seconds), sr);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * 0.5;
  return buf;
}

/** Logarithmic sine sweep 20 Hz → 20 kHz with 1 s silence tail, looped */
export function renderSweep(ctx: BaseAudioContext, seconds = 5): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * seconds);
  const buf = ctx.createBuffer(1, len, sr);
  const d = buf.getChannelData(0);
  const sweepLen = Math.floor(len * 0.8);
  const f0 = 20;
  const f1 = Math.min(20000, sr / 2 - 2000);
  const k = Math.log(f1 / f0);
  let phase = 0;
  for (let i = 0; i < sweepLen; i++) {
    const t = i / sweepLen;
    const f = f0 * Math.exp(k * t);
    phase += (2 * Math.PI * f) / sr;
    // Hann-ish fade at the very start/end to avoid clicks
    const fade = Math.min(1, i / (sr * 0.01), (sweepLen - i) / (sr * 0.05));
    d[i] = Math.sin(phase) * 0.5 * fade;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Meter ballistics helpers
// ---------------------------------------------------------------------------
export interface MeterSample {
  peak: number; // linear 0..1+
  rms: number; // linear 0..1+
}

export function analysePcmBlock(data: Float32Array): MeterSample {
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    const av = Math.abs(v);
    if (av > peak) peak = av;
    sumSq += v * v;
  }
  return { peak, rms: Math.sqrt(sumSq / Math.max(1, data.length)) };
}

/** dB → normalized 0..1 for meter scale with -60 dB floor */
export function meterDbToNorm(db: number): number {
  return clamp((db + 60) / 60, 0, 1);
}
