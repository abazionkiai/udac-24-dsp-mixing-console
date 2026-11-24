/**
 * Shared canvas metering engine used by LevelMeter and MeterBridge.
 *
 * Everything here is drawn inside a requestAnimationFrame loop owned by the
 * component — no React state is touched while animating. Colors are read from
 * the console design-system CSS variables (with hardcoded fallbacks) so the
 * meters stay in sync with the rest of the console skin.
 */

export interface LevelSample {
  /** Peak envelope, linear 0..1 */
  peak: number;
  /** RMS envelope, linear 0..1 */
  rms: number;
}

export type RGB = readonly [number, number, number];

export const DB_MIN = -60;
const DB_SPAN = 60;
const CLIP_H = 4;
const CLIP_GAP = 2;
const CLIP_LATCH_MS = 1500;
const HOLD_DECAY_DB_S = 14;

const FALLBACK = {
  green: '#2fbf71',
  yellow: '#f5c518',
  red: '#e5484d',
  inset: '#0e1015',
  border: '#2a2f3a',
  faint: '#626b7a',
  dim: '#9aa3b2',
} as const;

interface Palette {
  green: RGB;
  yellow: RGB;
  red: RGB;
  inset: string;
  border: string;
  faint: string;
  dim: string;
}

let paletteCache: Palette | null = null;

function readVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function hexToRgb(hex: string): RGB {
  let h = hex.replace('#', '').trim();
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = Number.parseInt(h, 16);
  if (h.length !== 6 || Number.isNaN(n)) return [47, 191, 113];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function palette(): Palette {
  if (!paletteCache) {
    paletteCache = {
      green: hexToRgb(readVar('--meter-green', FALLBACK.green)),
      yellow: hexToRgb(readVar('--meter-yellow', FALLBACK.yellow)),
      red: hexToRgb(readVar('--meter-red', FALLBACK.red)),
      inset: readVar('--console-inset', FALLBACK.inset),
      border: readVar('--console-border', FALLBACK.border),
      faint: readVar('--console-text-faint', FALLBACK.faint),
      dim: readVar('--console-text-dim', FALLBACK.dim),
    };
  }
  return paletteCache;
}

function rgba(c: RGB, a: number): string {
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;
}

function mix(a: RGB, b: RGB, t: number): RGB {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

/** Zone color for a dB value on the -60..0 scale (green -> yellow -> red). */
export function zoneColor(db: number): RGB {
  const p = palette();
  if (db <= -12) return p.green;
  if (db <= -6) return mix(p.green, p.yellow, (db + 12) / 6);
  if (db <= -2) return p.yellow;
  return p.red;
}

/** Linear amplitude (0..1) to dBFS. */
export function linToDb(x: number): number {
  return 20 * Math.log10(Math.max(x, 1e-6));
}

/** dB (-60..0) to normalized position on the meter scale (0..1). */
export function dbToFrac(db: number): number {
  const f = (db - DB_MIN) / DB_SPAN;
  return f < 0 ? 0 : f > 1 ? 1 : f;
}

/** Per-channel rolling state (peak hold + clip latch), mutated in the loop. */
export interface MeterState {
  holdDb: number;
  clipUntil: number;
  lastT: number;
}

export function createMeterState(): MeterState {
  return { holdDb: DB_MIN, clipUntil: 0, lastT: 0 };
}

/** Size the canvas backing store for devicePixelRatio and return a ready ctx. */
export function prepareCanvas(
  canvas: HTMLCanvasElement,
  w: number,
  h: number,
): CanvasRenderingContext2D | null {
  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  const aw = Math.max(1, Math.round(w * dpr));
  const ah = Math.max(1, Math.round(h * dpr));
  if (canvas.width !== aw) canvas.width = aw;
  if (canvas.height !== ah) canvas.height = ah;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

interface FrameInfo {
  peakDb: number;
  rmsDb: number;
  clipped: boolean;
}

function beginFrame(st: MeterState, s: LevelSample, now: number): FrameInfo {
  const peakDb = linToDb(s.peak);
  const rmsDb = linToDb(s.rms);
  const dt = st.lastT > 0 ? Math.min(0.1, (now - st.lastT) / 1000) : 0;
  st.lastT = now;
  st.holdDb = Math.max(st.holdDb - HOLD_DECAY_DB_S * dt, peakDb, DB_MIN);
  if (peakDb >= -0.05) st.clipUntil = now + CLIP_LATCH_MS;
  return { peakDb, rmsDb, clipped: now < st.clipUntil };
}

function drawClipLed(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  clipped: boolean,
): void {
  if (clipped) {
    ctx.fillStyle = '#e5484d';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.fillRect(x, y, w, Math.max(1, h / 2));
  } else {
    ctx.fillStyle = '#331419';
    ctx.fillRect(x, y, w, h);
  }
}

function frameBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  border: string,
): void {
  ctx.strokeStyle = border;
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(w) - 1, Math.round(h) - 1);
}

/** Usable meter geometry, returned so callers can align scale marks to it. */
export interface MeterGeom {
  mTop: number;
  mBot: number;
  mLeft: number;
  mRight: number;
}

export interface MeterDrawOpts {
  /** 0 or 1 = continuous bar; >1 = LED segment count. */
  segments: number;
  showHold: boolean;
}

/** Draw one vertical channel meter (clip LED on top, 0 dB at top). */
export function drawMeterVertical(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  sample: LevelSample,
  st: MeterState,
  opts: MeterDrawOpts,
  now: number,
): MeterGeom {
  const p = palette();
  const f = beginFrame(st, sample, now);

  ctx.fillStyle = p.inset;
  ctx.fillRect(x, y, w, h);
  drawClipLed(ctx, x + 1, y + 1, w - 2, CLIP_H, f.clipped);

  const mTop = y + 1 + CLIP_H + CLIP_GAP;
  const mBot = y + h - 1;
  const barX = x + 1;
  const barW = w - 2;
  const mH = Math.max(1, mBot - mTop);
  const holdY = mBot - dbToFrac(st.holdDb) * mH;

  if (opts.segments > 1) {
    const n = Math.max(2, Math.min(200, Math.round(opts.segments)));
    const gap = 1;
    const cellH = (mH - (n - 1) * gap) / n;
    const pitch = cellH + gap;
    for (let i = 0; i < n; i++) {
      const top = mTop + i * pitch;
      const frac = 1 - (i * pitch + cellH / 2) / mH;
      const db = DB_MIN + frac * DB_SPAN;
      const c = zoneColor(db);
      const lit = db <= f.peakDb;
      ctx.fillStyle = lit ? rgba(c, db <= f.rmsDb ? 0.6 : 1) : rgba(c, 0.13);
      ctx.fillRect(barX, top, barW, Math.max(1, cellH));
    }
    if (opts.showHold && st.holdDb > DB_MIN + 1) {
      const idx = Math.floor((mBot - holdY) / pitch);
      if (idx >= 0 && idx < n) {
        ctx.fillStyle = 'rgba(232, 234, 240, 0.8)';
        ctx.fillRect(barX, mTop + idx * pitch, barW, Math.max(1, cellH));
      }
    }
  } else {
    for (let py = mBot - 1; py >= mTop; py--) {
      const frac = (mBot - py) / mH;
      const db = DB_MIN + frac * DB_SPAN;
      if (db > f.peakDb) break;
      ctx.fillStyle = rgba(zoneColor(db), db <= f.rmsDb ? 0.6 : 1);
      ctx.fillRect(barX, py, barW, 1);
    }
    if (opts.showHold && st.holdDb > DB_MIN + 1) {
      ctx.fillStyle = 'rgba(232, 234, 240, 0.8)';
      ctx.fillRect(barX, Math.round(holdY) - 1, barW, 2);
    }
  }

  frameBox(ctx, x, y, w, h, p.border);
  return { mTop, mBot, mLeft: barX, mRight: barX + barW };
}

/** Draw one horizontal channel meter (clip LED at right, 0 dB at right). */
export function drawMeterHorizontal(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  sample: LevelSample,
  st: MeterState,
  opts: MeterDrawOpts,
  now: number,
): MeterGeom {
  const p = palette();
  const f = beginFrame(st, sample, now);

  ctx.fillStyle = p.inset;
  ctx.fillRect(x, y, w, h);
  drawClipLed(ctx, x + w - 1 - CLIP_H, y + 1, CLIP_H, h - 2, f.clipped);

  const mLeft = x + 1;
  const mRight = x + w - 1 - CLIP_H - CLIP_GAP;
  const barY = y + 1;
  const barH = h - 2;
  const mW = Math.max(1, mRight - mLeft);
  const holdX = mLeft + dbToFrac(st.holdDb) * mW;

  if (opts.segments > 1) {
    const n = Math.max(2, Math.min(200, Math.round(opts.segments)));
    const gap = 1;
    const cellW = (mW - (n - 1) * gap) / n;
    const pitch = cellW + gap;
    for (let i = 0; i < n; i++) {
      const left = mLeft + i * pitch;
      const frac = (i * pitch + cellW / 2) / mW;
      const db = DB_MIN + frac * DB_SPAN;
      const c = zoneColor(db);
      const lit = db <= f.peakDb;
      ctx.fillStyle = lit ? rgba(c, db <= f.rmsDb ? 0.6 : 1) : rgba(c, 0.13);
      ctx.fillRect(left, barY, Math.max(1, cellW), barH);
    }
    if (opts.showHold && st.holdDb > DB_MIN + 1) {
      const idx = Math.floor((holdX - mLeft) / pitch);
      if (idx >= 0 && idx < n) {
        ctx.fillStyle = 'rgba(232, 234, 240, 0.8)';
        ctx.fillRect(mLeft + idx * pitch, barY, Math.max(1, cellW), barH);
      }
    }
  } else {
    for (let px = mLeft; px < mRight; px++) {
      const frac = (px - mLeft) / mW;
      const db = DB_MIN + frac * DB_SPAN;
      if (db > f.peakDb) break;
      ctx.fillStyle = rgba(zoneColor(db), db <= f.rmsDb ? 0.6 : 1);
      ctx.fillRect(px, barY, 1, barH);
    }
    if (opts.showHold && st.holdDb > DB_MIN + 1) {
      ctx.fillStyle = 'rgba(232, 234, 240, 0.8)';
      ctx.fillRect(Math.round(holdX) - 1, barY, 2, barH);
    }
  }

  frameBox(ctx, x, y, w, h, p.border);
  return { mTop: barY, mBot: barY + barH, mLeft, mRight };
}

const SCALE_MARKS = [-60, -40, -20, -12, -6, 0] as const;
const SCALE_FONT = '7px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

/** Faint dB scale marks to the right of a vertical meter (x = text left edge). */
export function drawScaleVertical(
  ctx: CanvasRenderingContext2D,
  x: number,
  mTop: number,
  mBot: number,
): void {
  const p = palette();
  ctx.font = SCALE_FONT;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const db of SCALE_MARKS) {
    const yy = mBot - dbToFrac(db) * (mBot - mTop);
    ctx.fillStyle = 'rgba(98, 107, 122, 0.7)';
    ctx.fillRect(x - 3, Math.round(yy), 2, 1);
    ctx.fillStyle = db === 0 ? p.dim : p.faint;
    ctx.fillText(db === 0 ? '0' : String(db), x, yy);
  }
}

/** Faint dB scale marks below a horizontal meter (y = text top edge). */
export function drawScaleHorizontal(
  ctx: CanvasRenderingContext2D,
  y: number,
  mLeft: number,
  mRight: number,
): void {
  const p = palette();
  ctx.font = SCALE_FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const db of SCALE_MARKS) {
    const xx = mLeft + dbToFrac(db) * (mRight - mLeft);
    ctx.fillStyle = 'rgba(98, 107, 122, 0.7)';
    ctx.fillRect(Math.round(xx), y - 3, 1, 2);
    ctx.fillStyle = db === 0 ? p.dim : p.faint;
    ctx.fillText(String(db), xx, y);
  }
}
