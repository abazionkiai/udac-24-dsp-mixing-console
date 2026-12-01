"use client";
/**
 * SpectrumCanvas — live FFT spectrum on a log-frequency axis with an
 * optional EQ response-curve overlay and grid. High-performance canvas
 * rendering (draws on rAF only when visible).
 */
import { useEffect, useRef } from "react";
import { getEngine } from "@/lib/engine/client";
import { freqToX, freqLabel, meterDbToNorm } from "@/lib/engine/display";

export interface SpectrumCanvasProps {
  height?: number;
  /** EQ curve in dB at 241 log points (20Hz..20kHz), or null */
  curveDb?: number[] | null;
  curveColor?: string;
  curveFill?: boolean;
  /** show live spectrum behind the curve */
  showSpectrum?: boolean;
  /** tap point: post (master out) or pre (before master GEQ) */
  spectrumTap?: "post" | "pre";
  smoothing?: number;
  peakHold?: boolean;
  className?: string;
  /** extra static curves: {db points, color, dashed} */
  extraCurves?: Array<{ curve: number[]; color: string; dashed?: boolean }>;
}

const FMIN = 20;
const FMAX = 20000;
const NPTS = 241;

export function logAxisPoints(): number[] {
  const pts: number[] = [];
  for (let i = 0; i < NPTS; i++) pts.push(FMIN * Math.pow(FMAX / FMIN, i / (NPTS - 1)));
  return pts;
}

export default function SpectrumCanvas({
  height = 320,
  curveDb = null,
  curveColor = "var(--console-amber)",
  curveFill = true,
  showSpectrum = true,
  spectrumTap = "post",
  smoothing = 0.82,
  peakHold = true,
  className = "",
  extraCurves = [],
}: SpectrumCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const peaksRef = useRef<Float32Array | null>(null);
  const propsRef = useRef({ curveDb, curveColor, curveFill, showSpectrum, spectrumTap, smoothing, peakHold, extraCurves });
  useEffect(() => {
    propsRef.current = { curveDb, curveColor, curveFill, showSpectrum, spectrumTap, smoothing, peakHold, extraCurves };
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let alive = true;

    const draw = () => {
      if (!alive) return;
      const p = propsRef.current;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const pw = Math.round(w * dpr);
      const ph = Math.round(h * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // background
      ctx.fillStyle = "#0b0d11";
      ctx.fillRect(0, 0, w, h);

      // grid — vertical freq lines
      ctx.strokeStyle = "rgba(140,150,170,0.10)";
      ctx.fillStyle = "rgba(154,163,178,0.55)";
      ctx.font = "9px ui-monospace, monospace";
      ctx.lineWidth = 1;
      const gridFreqs = [20, 31.5, 50, 80, 125, 200, 315, 500, 800, 1250, 2000, 3150, 5000, 8000, 12500, 20000];
      for (const f of gridFreqs) {
        const x = freqToX(f, FMIN, FMAX) * w;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h - (p.showSpectrum ? 12 : 0));
        ctx.stroke();
        ctx.fillText(freqLabel(f), x + 2, h - 2);
      }
      // horizontal dB lines (relative to curve space ±18 dB when curve shown, else spectrum scale)
      const dbRange = 18;
      const yFor = (db: number) => ((-db + dbRange) / (2 * dbRange)) * (p.showSpectrum ? h - 14 : h);

      if (p.showSpectrum) {
        // spectrum occupies full height as dBFS -100..0
        const ySpec = (db: number) => ((db + 100) / 100) * (h - 14);
        const eng = getEngine();
        const data = eng.getSpectrum(p.spectrumTap === "post");
        if (data && data.length > 0) {
          const binHz = eng.getSpectrumBinHz(p.spectrumTap === "post");
          if (!peaksRef.current || peaksRef.current.length !== NPTS) peaksRef.current = new Float32Array(NPTS).fill(-100);
          const peaks = peaksRef.current;

          // build path over log axis
          ctx.beginPath();
          ctx.moveTo(0, h - 14);
          let prevDb = -100;
          for (let i = 0; i < NPTS; i++) {
            const f = FMIN * Math.pow(FMAX / FMIN, i / (NPTS - 1));
            const bin = Math.min(data.length - 1, Math.round(f / binHz));
            // average a few bins around for stability
            let v = 0;
            let n = 0;
            for (let k = Math.max(0, bin - 1); k <= Math.min(data.length - 1, bin + 1); k++) {
              v += data[k];
              n++;
            }
            const byte = v / n;
            const db = (byte / 255) * 100 - 100;
            const sm = prevDb * p.smoothing + db * (1 - p.smoothing);
            prevDb = sm;
            if (sm > peaks[i]) peaks[i] = sm;
            else peaks[i] = peaks[i] - Math.min(1.2, 0.25 + (peaks[i] - sm) * 0.08);
            const x = (i / (NPTS - 1)) * w;
            ctx.lineTo(x, ySpec(sm));
          }
          ctx.lineTo(w, h - 14);
          ctx.closePath();
          const grad = ctx.createLinearGradient(0, 0, 0, h);
          grad.addColorStop(0, "rgba(52,209,123,0.34)");
          grad.addColorStop(0.6, "rgba(45,212,191,0.12)");
          grad.addColorStop(1, "rgba(45,212,191,0.02)");
          ctx.fillStyle = grad;
          ctx.fill();

          // peak hold
          if (p.peakHold) {
            ctx.beginPath();
            for (let i = 0; i < NPTS; i++) {
              const x = (i / (NPTS - 1)) * w;
              const y = ySpec(peaks[i]);
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.strokeStyle = "rgba(250,204,21,0.5)";
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }
      }

      // horizontal grid relative to curve scale
      for (const db of [-15, -10, -5, 0, 5, 10, 15]) {
        const y = yFor(db);
        ctx.strokeStyle = db === 0 ? "rgba(154,163,178,0.28)" : "rgba(140,150,170,0.10)";
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }

      // extra curves
      for (const ec of p.extraCurves) {
        drawCurve(ctx, ec.curve, ec.color, w, yFor, ec.dashed ?? false, false);
      }

      // main EQ curve
      if (p.curveDb) {
        drawCurve(ctx, p.curveDb, p.curveColor, w, yFor, false, p.curveFill);
      }

      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, []);

  return <canvas ref={canvasRef} className={`w-full block rounded-sm ${className}`} style={{ height }} />;
}

function drawCurve(
  ctx: CanvasRenderingContext2D,
  curve: number[],
  color: string,
  w: number,
  yFor: (db: number) => number,
  dashed: boolean,
  fill: boolean
) {
  if (curve.length < 2) return;
  ctx.save();
  if (dashed) ctx.setLineDash([4, 4]);
  ctx.beginPath();
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * w;
    const y = yFor(curve[i]);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  if (fill) {
    ctx.save();
    ctx.lineTo(w, yFor(0));
    ctx.lineTo(0, yFor(0));
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, 0, 400);
    grad.addColorStop(0, "rgba(245,166,35,0.16)");
    grad.addColorStop(1, "rgba(245,166,35,0.02)");
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();
    // re-trace stroke path
    ctx.beginPath();
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * w;
      const y = yFor(curve[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.shadowColor = color;
  ctx.shadowBlur = 6;
  ctx.stroke();
  ctx.restore();
}

/** convenience: normalized meter position for shared scales */
export { meterDbToNorm };
