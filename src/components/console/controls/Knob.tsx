'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';

/**
 * Professional rotary encoder / potentiometer.
 *
 * SVG rendering: 270 degree sweep (135 deg to 405 deg, i.e. 7 o'clock to
 * 5 o'clock), amber indicator line, glowing value arc. Vertical pointer drag
 * (up = increase), shift = fine (0.1x), wheel steps, double-click resets,
 * full keyboard support.
 */
export interface KnobProps {
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  /** Uppercase label rendered below the knob. */
  label?: string;
  /** Unit suffix for the default readout: 'dB', 'Hz', 'ms', '%', ':1', 's'. */
  unit?: string;
  /** 36 / 48 / 64 px. */
  size?: 'sm' | 'md' | 'lg';
  /** true = arc starts at 12 o'clock (gain style); false = from min position. */
  bipolar?: boolean;
  /** log applies exponential value mapping (useful for frequency). */
  taper?: 'linear' | 'log';
  step?: number;
  /** Double-click resets to this value. */
  defaultValue?: number;
  disabled?: boolean;
  /** Renders dimmed with the amber indicator off. */
  bypassed?: boolean;
  /** Custom value formatting for the readout. */
  fmt?: (v: number) => string;
  /** Tooltip describing the control's law (pro-surface labeling). */
  title?: string;
}

const KNOB_PX = { sm: 36, md: 48, lg: 64 } as const;
/** Vertical pixels of pointer travel for the full sweep (fine mode = 0.1x). */
const DRAG_PX = 150;
const START_ANGLE = -135;
const SWEEP = 270;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function toNorm(v: number, min: number, max: number, taper: 'linear' | 'log'): number {
  if (taper === 'log' && min > 0 && max > min) {
    return clamp(Math.log(Math.max(v, 1e-9) / min) / Math.log(max / min), 0, 1);
  }
  return clamp((v - min) / (max - min || 1), 0, 1);
}

function fromNorm(t: number, min: number, max: number, taper: 'linear' | 'log'): number {
  const c = clamp(t, 0, 1);
  if (taper === 'log' && min > 0 && max > min) {
    return min * Math.pow(max / min, c);
  }
  return min + c * (max - min);
}

/** Angle in degrees, clockwise from 12 o'clock. */
function polar(cx: number, cy: number, r: number, angleDeg: number): { x: number; y: number } {
  const a = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
}

function arcPath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const delta = a1 - a0;
  if (Math.abs(delta) < 0.5) return '';
  const large = Math.abs(delta) > 180 ? 1 : 0;
  const sweep = delta > 0 ? 1 : 0;
  const p0 = polar(cx, cy, r, a0);
  const p1 = polar(cx, cy, r, a1);
  return `M ${p0.x.toFixed(2)} ${p0.y.toFixed(2)} A ${r} ${r} 0 ${large} ${sweep} ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
}

function formatNum(v: number): string {
  const a = Math.abs(v);
  let s: string;
  if (a >= 100) s = v.toFixed(0);
  else if (a >= 10) s = v.toFixed(1);
  else s = v.toFixed(2);
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

export function Knob({
  value,
  min,
  max,
  onChange,
  label,
  unit,
  size = 'md',
  bipolar = false,
  taper = 'linear',
  step,
  defaultValue,
  disabled = false,
  bypassed = false,
  fmt,
  title,
}: KnobProps) {
  const px = KNOB_PX[size];
  const dim = disabled || bypassed;
  const [dragging, setDragging] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  });
  const dragRef = useRef({ startY: 0, startNorm: 0, active: false });

  const effectiveStep = step !== undefined && step > 0 ? step : Math.abs(max - min) / 100 || 1;
  const readout = fmt ? fmt(value) : `${formatNum(value)}${unit ?? ''}`;

  const commit = useCallback(
    (v: number) => {
      let next = clamp(v, min, max);
      if (step !== undefined && step > 0) next = clamp(Math.round(next / step) * step, min, max);
      next = Math.round(next * 1e6) / 1e6;
      if (next !== valueRef.current) onChange(next);
    },
    [min, max, step, onChange],
  );

  const commitDelta = useCallback((d: number) => commit(valueRef.current + d), [commit]);

  // Wheel: non-passive native listener so we can preventDefault page scroll.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || disabled) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      commitDelta(dir * effectiveStep * (e.shiftKey ? 0.1 : 1));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [commitDelta, effectiveStep, disabled]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    e.preventDefault();
    rootRef.current?.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      startY: e.clientY,
      startNorm: toNorm(valueRef.current, min, max, taper),
      active: true,
    };
    setDragging(true);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const fine = e.shiftKey ? 0.1 : 1;
    const t = dragRef.current.startNorm + ((dragRef.current.startY - e.clientY) / DRAG_PX) * fine;
    commit(fromNorm(t, min, max, taper));
  };

  const endDrag = () => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    setDragging(false);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const fine = e.shiftKey ? 0.1 : 1;
    switch (e.key) {
      case 'ArrowUp':
      case 'ArrowRight':
        e.preventDefault();
        commitDelta(effectiveStep * fine);
        break;
      case 'ArrowDown':
      case 'ArrowLeft':
        e.preventDefault();
        commitDelta(-effectiveStep * fine);
        break;
      case 'Home':
        e.preventDefault();
        commit(min);
        break;
      case 'End':
        e.preventDefault();
        commit(max);
        break;
      default:
        break;
    }
  };

  const onDoubleClick = () => {
    if (disabled) return;
    commit(
      defaultValue !== undefined
        ? defaultValue
        : bipolar
          ? fromNorm(0.5, min, max, taper)
          : min,
    );
  };

  // Geometry (SVG units).
  const c = px / 2;
  const arcR = c - 2;
  const skirtR = c - 4.5;
  const capR = c - 7;
  const arcSw = px >= 48 ? 3 : 2.5;
  const glowSw = px >= 48 ? 7 : 5.5;
  const indSw = px >= 48 ? 2.5 : 2;

  const norm = toNorm(value, min, max, taper);
  const angle = START_ANGLE + norm * SWEEP;
  const arcStart = bipolar ? 0 : START_ANGLE;
  const valueArc = arcPath(c, c, arcR, arcStart, angle);
  const gid = `knobgrad-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;

  return (
    <div
      className="inline-flex select-none flex-col items-center"
      style={{ opacity: disabled ? 0.45 : 1 }}
      title={title}
    >
      <div
        ref={rootRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label ?? 'knob'}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={readout}
        aria-disabled={disabled || undefined}
        className="cursor-ns-resize rounded-full focus:outline-none focus-visible:shadow-[0_0_0_1px_var(--console-amber-dim)]"
        style={{ width: px, height: px, touchAction: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onKeyDown={onKeyDown}
        onDoubleClick={onDoubleClick}
      >
        <svg width={px} height={px} viewBox={`0 0 ${px} ${px}`} style={{ display: 'block' }}>
          <defs>
            <radialGradient id={gid} cx="35%" cy="30%" r="80%">
              <stop offset="0%" stopColor="#3d4450" />
              <stop offset="55%" stopColor="#262b34" />
              <stop offset="100%" stopColor="#1a1e25" />
            </radialGradient>
          </defs>

          {/* Track: 270 degree sweep — dark slot, maximum arc contrast */}
          <path
            d={arcPath(c, c, arcR, START_ANGLE, START_ANGLE + SWEEP)}
            fill="none"
            stroke="#1d222b"
            strokeWidth={arcSw}
            strokeLinecap="round"
          />

          {/* Value arc with glow — the knob's position reads from across the room */}
          {valueArc && !dim && (
            <>
              <path
                d={valueArc}
                fill="none"
                stroke="var(--console-amber)"
                strokeWidth={glowSw}
                strokeLinecap="round"
                opacity={0.32}
              />
              <path
                d={valueArc}
                fill="none"
                stroke="var(--sig-green-hi)"
                strokeWidth={arcSw}
                strokeLinecap="round"
              />
            </>
          )}
          {valueArc && dim && (
            <path
              d={valueArc}
              fill="none"
              stroke="#4a5264"
              strokeWidth={arcSw}
              strokeLinecap="round"
              opacity={0.55}
            />
          )}

          {/* Skirt + machined cap */}
          <circle cx={c} cy={c} r={skirtR} fill="#0d1016" stroke="#39424e" strokeWidth={1} />
          <circle cx={c} cy={c} r={capR} fill={`url(#${gid})`} stroke="var(--console-border-hi)" strokeWidth={1} />
          <circle cx={c} cy={c} r={1.5} fill="#11141a" />

          {/* Indicator line: center to cap edge — near-white for far readability */}
          <line
            x1={c}
            y1={c}
            x2={c}
            y2={c - capR + 1}
            stroke={dim ? '#4a5264' : '#f2f6fa'}
            strokeWidth={indSw + 0.5}
            strokeLinecap="round"
            transform={`rotate(${angle} ${c} ${c})`}
          />
        </svg>
      </div>

      {label !== undefined && <span className="console-label mt-1 whitespace-nowrap">{label}</span>}
      <span
        className="console-num mt-0.5 whitespace-nowrap"
        style={{
          fontSize: 11,
          fontWeight: 600,
          color: 'var(--sig-green)',
          textShadow: '0 0 8px var(--sig-green-glow)',
          opacity: disabled ? 0.55 : dragging ? 1 : 0.95,
        }}
      >
        {readout}
      </span>
    </div>
  );
}
