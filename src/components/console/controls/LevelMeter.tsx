'use client';

import { useEffect, useRef } from 'react';
import {
  createMeterState,
  drawMeterHorizontal,
  drawMeterVertical,
  drawScaleHorizontal,
  drawScaleVertical,
  prepareCanvas,
  type LevelSample,
} from './meterEngine';

/**
 * Vertical (or horizontal) LED-segment audio level meter.
 *
 * PERFORMANCE: the component polls `getLevel` itself inside a
 * requestAnimationFrame loop and draws straight into a canvas — no React
 * state updates while running, no props for live levels. Scale is -60..0 dB
 * (20*log10 of the linear input). Clip LED on top latches for 1.5 s.
 */
export interface LevelMeterProps {
  /** Polled every frame by the internal rAF loop. Linear 0..1. */
  getLevel: () => LevelSample;
  /** Meter bar width in px (vertical) or length in px (horizontal). */
  width?: number;
  /** Meter height in px (vertical) or bar thickness in px (horizontal). */
  height?: number;
  orientation?: 'vertical' | 'horizontal';
  /** Peak hold indicator. */
  showHold?: boolean;
  /** 0 = continuous bar; >0 = LED segment count. */
  segments?: number;
  label?: string;
}

export function LevelMeter({
  getLevel,
  width = 8,
  height = 200,
  orientation = 'vertical',
  showHold = true,
  segments = 0,
  label,
}: LevelMeterProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const srcRef = useRef(getLevel);
  useEffect(() => {
    srcRef.current = getLevel;
  });

  const vertical = orientation === 'vertical';
  // Box = inset meter background incl. 1px border. Horizontal meters reserve
  // a little left padding so the "-60" scale mark is not clipped.
  const boxX = vertical ? 0 : 8;
  const boxW = vertical ? width + 2 : Math.max(12, width - 8);
  const boxH = vertical ? height : height + 2;
  const cssW = vertical ? boxW + 17 : width;
  const cssH = vertical ? height + 5 : boxH + 13;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const state = createMeterState();
    let raf = 0;
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      const ctx = prepareCanvas(canvas, cssW, cssH);
      if (!ctx) return;
      ctx.clearRect(0, 0, cssW, cssH);
      const sample = srcRef.current();
      if (vertical) {
        const g = drawMeterVertical(ctx, 0, 0, boxW, boxH, sample, state, { segments, showHold }, t);
        drawScaleVertical(ctx, boxW + 4, g.mTop, g.mBot);
      } else {
        const g = drawMeterHorizontal(ctx, boxX, 0, boxW, boxH, sample, state, { segments, showHold }, t);
        drawScaleHorizontal(ctx, boxH + 4, g.mLeft, g.mRight);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [vertical, boxX, boxW, boxH, cssW, cssH, segments, showHold]);

  return (
    <div className="inline-flex flex-col items-center gap-1">
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        style={{ width: cssW, height: cssH, display: 'block' }}
      />
      {label && <span className="console-label whitespace-nowrap">{label}</span>}
    </div>
  );
}
