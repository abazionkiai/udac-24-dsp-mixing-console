/**
 * 31-BAND GRAPHIC EQUALIZER — response math for displays.
 *
 * A GEQ instance is a genuine native DSP chain: 31 peaking biquads in series
 * at the ISO 1/3-octave centers with a true hard-bypass crossfade. Instances
 * live in the EQ RACK and are reproducible across multiple channels / buses.
 * This module computes what the operator SEES — the live coefficient math
 * itself runs in the C++ engine (engine/src/routing, ADR-0005 parity).
 */
import {
  GEQ_BAND_FREQS,
  GEQ_BAND_COUNT,
  GEQ_Q,
  biquadDesign,
  biquadMagnitude,
  gainToDb,
  clamp,
  logFreqAxis,
  cascadeMagnitudeDb,
  type EnabledSpec,
} from "./display";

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

export { GEQ_BAND_FREQS, GEQ_BAND_COUNT, GEQ_Q };
