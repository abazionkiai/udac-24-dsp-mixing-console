'use client';

import { useEffect, useRef } from 'react';
import {
  createMeterState,
  drawMeterHorizontal,
  drawScaleHorizontal,
  prepareCanvas,
  type LevelSample,
} from './meterEngine';

/**
 * Horizontal stereo meter bridge for the master section.
 *
 * Uses the same canvas metering engine as LevelMeter, driven by its own rAF
 * loop. Width follows the parent container (ResizeObserver, no re-renders).
 * Pass only `getLevel` for a mono bridge, or both `getLevel`/`getLevelR`
 * for L/R.
 */
export interface MeterBridgeProps {
  getLevel: () => LevelSample;
  /** Optional right channel; when present the bridge renders L/R. */
  getLevelR?: () => LevelSample;
  /** Total bar-zone height in px (both rows incl. the 2px gap). */
  height?: number;
  /** 0 = continuous bars; >0 = LED segment count. */
  segments?: number;
  /** Draw the faint dB scale under the bridge. */
  showScale?: boolean;
}

const LABEL_W = 10;
const ROW_GAP = 2;
const SCALE_H = 11;

export function MeterBridge({
  getLevel,
  getLevelR,
  height = 18,
  segments = 0,
  showScale = true,
}: MeterBridgeProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lRef = useRef(getLevel);
  const rRef = useRef(getLevelR);
  const widthRef = useRef(0);
  useEffect(() => {
    lRef.current = getLevel;
    rRef.current = getLevelR;
  });

  // Track container width without triggering React renders.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      widthRef.current = el.clientWidth;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cssH = height + (showScale ? SCALE_H : 0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const stL = createMeterState();
    const stR = createMeterState();
    let raf = 0;
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      const w = widthRef.current;
      if (w < 30) return;
      const ctx = prepareCanvas(canvas, w, cssH);
      if (!ctx) return;
      ctx.clearRect(0, 0, w, cssH);

      const stereo = rRef.current != null;
      const channels = stereo ? 2 : 1;
      const rowH = (height - (channels - 1) * ROW_GAP) / channels;
      const names = ['L', 'R'];
      let bottom: { mLeft: number; mRight: number } | null = null;

      for (let i = 0; i < channels; i++) {
        const y = i * (rowH + ROW_GAP);
        const sample: LevelSample =
          i === 0 ? lRef.current() : rRef.current ? rRef.current() : { peak: 0, rms: 0 };
        const state = i === 0 ? stL : stR;
        bottom = drawMeterHorizontal(
          ctx,
          LABEL_W,
          y,
          w - LABEL_W,
          rowH,
          sample,
          state,
          { segments, showHold: true },
          t,
        );
        ctx.font = '7px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(98, 107, 122, 0.9)';
        ctx.fillText(names[i], 0, y + rowH / 2);
      }

      if (showScale && bottom) {
        drawScaleHorizontal(ctx, height + 3, bottom.mLeft, bottom.mRight);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [height, segments, showScale, cssH]);

  return (
    <div ref={wrapRef} className="w-full">
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        style={{ width: '100%', height: cssH, display: 'block' }}
      />
    </div>
  );
}
