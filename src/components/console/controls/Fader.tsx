'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';

/**
 * Vertical long-throw channel fader (div-based, pointer events).
 *
 * dB maps linearly to cap position. Ticks are drawn on the left, unity (0)
 * highlighted. Drag with capture (grabbing the cap keeps the value, clicking
 * the rail jumps), shift = fine relative adjust, double-click resets,
 * keyboard accessible. Values at/below min+0.5 read as -inf at the bottom.
 */
export interface FaderProps {
  /** In dB, clamped to min..max. */
  value: number;
  min?: number;
  max?: number;
  onChange: (v: number) => void;
  /** Rail height in px. */
  height?: number;
  /** Total strip width in px. */
  width?: number;
  /** Small label under the fader. */
  label?: string;
  /** dB marks on the scale. */
  ticks?: number[];
  /** Double-click reset target. */
  defaultValue?: number;
  /** Cap LED color (any CSS color). */
  color?: string;
  disabled?: boolean;
  /** false hides the numeric readout under the rail (compact racks). */
  showReadout?: boolean;
}

const CAP_H = 18;
const DEFAULT_TICKS = [-60, -40, -20, -10, -5, 0, 5, 10];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function formatDb(v: number): string {
  const s = v.toFixed(1);
  return s.endsWith('.0') ? s.slice(0, -2) : s;
}

export function Fader({
  value,
  min = -60,
  max = 10,
  onChange,
  height = 220,
  width = 44,
  label,
  ticks,
  defaultValue,
  color = 'var(--console-amber)',
  disabled = false,
  showReadout = true,
}: FaderProps) {
  const [dragging, setDragging] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  });
  const dragRef = useRef({ active: false, rectTop: 0, lastY: 0, lastV: 0 });

  const capW = width - 8;
  const railCx = width / 2;
  const y0 = CAP_H / 2 + 1;
  const y1 = height - CAP_H / 2 - 1;
  const travel = Math.max(1, y1 - y0);

  const isInf = value <= min + 0.5;
  const t = isInf ? 0 : clamp((value - min) / (max - min), 0, 1);
  const capY = y1 - t * travel;
  const readout = isInf ? '-inf' : formatDb(value);

  const commit = useCallback(
    (v: number) => {
      const next = Math.round(clamp(v, min, max) * 100) / 100;
      if (next !== valueRef.current) onChange(next);
    },
    [min, max, onChange],
  );

  const capYOf = useCallback(
    (v: number) => {
      const inf = v <= min + 0.5;
      const tt = inf ? 0 : clamp((v - min) / (max - min), 0, 1);
      return y1 - tt * travel;
    },
    [min, max, y1, travel],
  );

  const valueFromPointerY = useCallback(
    (clientY: number) => {
      const tp = clamp(1 - (clientY - dragRef.current.rectTop - y0) / travel, 0, 1);
      return min + tp * (max - min);
    },
    [min, max, y0, travel],
  );

  const commitDelta = useCallback(
    (d: number) => commit(valueRef.current + d),
    [commit],
  );

  // Wheel: non-passive native listener.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || disabled) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      commitDelta(dir * (e.shiftKey ? 0.1 : 1));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [commitDelta, disabled]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    e.preventDefault();
    rootRef.current?.focus();
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { active: true, rectTop: rect.top, lastY: e.clientY, lastV: valueRef.current };
    setDragging(true);
    // Grabbing the cap itself keeps the current value; grabbing the rail jumps.
    if (Math.abs(e.clientY - (rect.top + capYOf(valueRef.current))) > CAP_H / 2 + 2) {
      const v = valueFromPointerY(e.clientY);
      dragRef.current.lastV = v;
      commit(v);
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const dr = dragRef.current;
    if (!dr.active) return;
    if (e.shiftKey) {
      // Fine relative mode.
      const dv = ((dr.lastY - e.clientY) / (height * 6)) * (max - min);
      const v = clamp(dr.lastV + dv, min, max);
      dr.lastY = e.clientY;
      dr.lastV = v;
      commit(v);
    } else {
      const v = valueFromPointerY(e.clientY);
      dr.lastY = e.clientY;
      dr.lastV = v;
      commit(v);
    }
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
        e.preventDefault();
        commitDelta(fine);
        break;
      case 'ArrowDown':
        e.preventDefault();
        commitDelta(-fine);
        break;
      case 'PageUp':
        e.preventDefault();
        commitDelta(6);
        break;
      case 'PageDown':
        e.preventDefault();
        commitDelta(-6);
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
    commit(defaultValue !== undefined ? defaultValue : 0);
  };

  const tickList = (ticks ?? DEFAULT_TICKS).filter((v) => v >= min && v <= max);

  return (
    <div className="inline-flex select-none flex-col items-center">
      <div
        ref={rootRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label ?? 'fader'}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={readout}
        aria-orientation="vertical"
        aria-disabled={disabled || undefined}
        className="relative cursor-ns-resize focus:outline-none focus-visible:shadow-[0_0_0_1px_var(--console-amber-dim)]"
        style={{ width, height, touchAction: 'none', opacity: disabled ? 0.5 : 1 }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onKeyDown={onKeyDown}
        onDoubleClick={onDoubleClick}
      >
        {/* dB scale, left side */}
        {tickList.map((tv) => {
          const zero = tv === 0;
          const ty = y1 - ((tv - min) / (max - min)) * travel;
          return (
            <div key={tv} className="pointer-events-none absolute" style={{ left: 0, top: ty, width, height: 0 }}>
              <span
                className="console-num absolute"
                style={{
                  left: 0,
                  width: 15,
                  top: 0,
                  transform: 'translateY(-50%)',
                  textAlign: 'right',
                  fontSize: 8,
                  lineHeight: '10px',
                  fontWeight: zero ? 700 : 400,
                  color: zero ? 'var(--sig-green)' : 'var(--console-text-faint)',
                  textShadow: zero ? '0 0 6px var(--sig-green-glow)' : undefined,
                }}
              >
                {tv}
              </span>
              <span
                className="absolute"
                style={{
                  left: 16,
                  top: -0.5,
                  width: 4,
                  height: 1,
                  background: zero ? 'var(--sig-green-dim)' : 'var(--console-border)',
                }}
              />
            </div>
          );
        })}

        {/* Rail slot */}
        <div
          className="console-rail pointer-events-none absolute"
          style={{
            left: railCx - 3,
            top: Math.max(2, y0 - 8),
            width: 6,
            height: Math.min(height - 4, travel + 16),
            borderRadius: 3,
          }}
        />

        {/* Cap */}
        <div
          className="pointer-events-none absolute"
          style={{
            left: railCx - capW / 2,
            top: capY - CAP_H / 2,
            width: capW,
            height: CAP_H,
            borderRadius: 4,
            background: 'linear-gradient(180deg, #4a525f 0%, #2c313b 38%, #1f242c 72%, #15181e 100%)',
            border: '1px solid var(--console-border-hi)',
            boxShadow: '0 3px 9px rgba(0, 0, 0, 0.7), inset 0 1px 0 rgba(255, 255, 255, 0.1)',
          }}
        >
          <span className="absolute" style={{ left: 5, right: 5, top: 4, height: 1, background: 'rgba(0, 0, 0, 0.45)' }} />
          <span
            className="absolute"
            style={{
              left: 5,
              right: 5,
              top: (CAP_H - 2) / 2,
              height: 2,
              borderRadius: 1,
              background: color,
              boxShadow: `0 0 7px ${color}, 0 0 3px ${color}`,
              opacity: disabled ? 0.35 : 1,
            }}
          />
          <span className="absolute" style={{ left: 5, right: 5, top: CAP_H - 5, height: 1, background: 'rgba(0, 0, 0, 0.45)' }} />
        </div>
      </div>

      {showReadout && (
        <div
          className="console-num mt-1.5 whitespace-nowrap"
          style={{
            fontSize: 10,
            fontWeight: 600,
            color: 'var(--sig-green)',
            textShadow: '0 0 8px var(--sig-green-glow)',
            opacity: dragging ? 1 : 0.95,
          }}
        >
          {readout}
        </div>
      )}
      {label && <div className="console-label mt-0.5 whitespace-nowrap">{label}</div>}
    </div>
  );
}
