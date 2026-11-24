/**
 * 31-BAND GRAPHIC EQUALIZER — engine module
 *
 * A GEQ instance is a genuine DSP chain: 31 peaking biquads in series at the
 * ISO 1/3-octave centers, wrapped between an input and output gain stage with
 * a true hard-bypass path. Instances live in the EQ RACK and are reproducible
 * across multiple channels / buses — any number of signal paths can share the
 * same instance (one curve, many destinations).
 */
import {
  GEQ_BAND_FREQS,
  GEQ_BAND_COUNT,
  GEQ_Q,
  biquadDesign,
  biquadMagnitude,
  gainToDb,
  dbToGain,
  clamp,
  logFreqAxis,
  cascadeMagnitudeDb,
  type EnabledSpec,
} from "./dsp";

export interface GeqRuntime {
  /** unique instance id */
  id: string;
  input: GainNode;
  output: GainNode;
  /** hard-bypass path gain (1 = bypassed, 0 = in circuit) */
  bypassGain: GainNode;
  bands: BiquadFilterNode[];
  /** cached band gains for change detection */
  bandGains: number[];
  bypassed: boolean;
  /**
   * Signal-intelligence guard cuts per band (dB, always ≤ 0). Composed with
   * the programmed band gains so the clip guard can attenuate individual ISO
   * bands dynamically without touching the operator's curve.
   */
  guardCuts: number[];
}

/** Create the full DSP chain for one GEQ instance (caller wires input/output) */
export function createGeqRuntime(ctx: AudioContext, id: string): GeqRuntime {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const bypassGain = ctx.createGain();
  bypassGain.gain.value = 0;

  const bands: BiquadFilterNode[] = [];
  let node: AudioNode = input;
  for (let i = 0; i < GEQ_BAND_COUNT; i++) {
    const bq = ctx.createBiquadFilter();
    bq.type = "peaking";
    bq.frequency.value = GEQ_BAND_FREQS[i];
    bq.Q.value = GEQ_Q;
    bq.gain.value = 0;
    node.connect(bq);
    node = bq;
    bands.push(bq);
  }
  node.connect(output);
  input.connect(bypassGain);
  bypassGain.connect(output);

  return {
    id,
    input,
    output,
    bypassGain,
    bands,
    bandGains: new Array(GEQ_BAND_COUNT).fill(0),
    bypassed: false,
    guardCuts: new Array(GEQ_BAND_COUNT).fill(0),
  };
}

/** Write one band as programmed-gain + guard-cut composed into the biquad */
function composeBand(rt: GeqRuntime, i: number, when?: number, tau = 0.015): void {
  const t = when ?? 0;
  const g = clamp(clamp(rt.bandGains[i] ?? 0, -15, 15) + (rt.guardCuts[i] ?? 0), -45, 15);
  rt.bands[i].gain.setTargetAtTime(g, t, tau);
}

/** Apply a full band array (dB) to the instance with smooth ramps */
export function applyGeqBands(rt: GeqRuntime, gains: number[], when?: number): void {
  const t = when ?? 0;
  for (let i = 0; i < GEQ_BAND_COUNT; i++) {
    const g = clamp(gains[i] ?? 0, -15, 15);
    if (Math.abs(g - rt.bandGains[i]) > 0.001) {
      rt.bandGains[i] = g;
      composeBand(rt, i, t);
    }
  }
}

/**
 * Set one band's intelligence guard cut (dB ≤ 0). The composed filter gain
 * becomes programmed + cut, so a boosted band can be pulled deep below unity
 * without disturbing the operator's programmed value. Guard moves ride a
 * smooth 60 ms exponential ramp (default) — fast enough to protect, smooth
 * enough to stay under the ear. Recovery passes pass a longer tau.
 */
export function setGeqGuardBand(rt: GeqRuntime, i: number, cutDb: number, when?: number, tau = 0.06): void {
  if (i < 0 || i >= GEQ_BAND_COUNT) return;
  rt.guardCuts[i] = clamp(cutDb, -45, 0);
  composeBand(rt, i, when, tau);
}

/** Replace the full guard-cut vector (dB values, ≤ 0) */
export function setGeqGuardCuts(rt: GeqRuntime, cuts: number[], when?: number): void {
  const t = when ?? 0;
  for (let i = 0; i < GEQ_BAND_COUNT; i++) rt.guardCuts[i] = clamp(cuts[i] ?? 0, -45, 0);
  for (let i = 0; i < GEQ_BAND_COUNT; i++) composeBand(rt, i, t);
}

/** Clear every guard cut — the EQ returns to the programmed curve */
export function resetGeqGuard(rt: GeqRuntime, when?: number): void {
  setGeqGuardCuts(rt, new Array(GEQ_BAND_COUNT).fill(0), when);
}

/** Set bypass (true = signal passes through the hard-bypass path) */
export function setGeqBypass(rt: GeqRuntime, bypass: boolean, when?: number): void {
  if (rt.bypassed === bypass) return;
  rt.bypassed = bypass;
  const t = when ?? 0;
  rt.bypassGain.gain.setTargetAtTime(bypass ? 1 : 0, t, 0.01);
}

// ---------------------------------------------------------------------------
// Response computation (display) — mirrors the live filter coefficients
// ---------------------------------------------------------------------------

/** Compute the instance's magnitude response (dB) over a log frequency axis */
export function geqResponseDb(
  gains: number[],
  bypass: boolean,
  freqPoints: number[],
  sampleRate: number
): number[] {
  if (bypass) return freqPoints.map(() => 0);
  const specs: EnabledSpec[] = GEQ_BAND_FREQS.map((f, i) => ({
    kind: "peaking",
    freq: f,
    q: GEQ_Q,
    gainDb: gains[i] ?? 0,
    sampleRate,
    enabled: Math.abs(gains[i] ?? 0) > 0.001,
  }));
  return freqPoints.map((f) => cascadeMagnitudeDb(specs, f, sampleRate));
}

/** Response of a single band's contribution (for band handle curves) */
export function geqBandResponseDb(
  bandIndex: number,
  gainDb: number,
  freqPoints: number[],
  sampleRate: number
): number[] {
  if (Math.abs(gainDb) < 0.001) return freqPoints.map(() => 0);
  const spec: EnabledSpec = {
    kind: "peaking",
    freq: GEQ_BAND_FREQS[bandIndex],
    q: GEQ_Q,
    gainDb,
    sampleRate,
  };
  return freqPoints.map((f) => gainToDb(biquadMagnitude(biquadDesign(spec), f, sampleRate)));
}

/** Default analysis axis used by all EQ displays */
export function geqAxis(sampleRate: number, n = 281): { freqs: number[]; xs: number[] } {
  const freqs = logFreqAxis(n);
  return { freqs, xs: freqs.map((f) => f) };
}

/** Convert band gains to a smooth interpolated curve (for the 31-fader trace) */
export function geqFaderCurve(gains: number[], range: number, width: number): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  const n = gains.length;
  for (let i = 0; i < n; i++) {
    pts.push({
      x: (i / (n - 1)) * width,
      y: (clamp(gains[i], -range, range) / range) * 0.5 + 0.5, // 0..1
    });
  }
  return pts;
}

export { GEQ_BAND_FREQS, GEQ_BAND_COUNT, GEQ_Q, dbToGain };
