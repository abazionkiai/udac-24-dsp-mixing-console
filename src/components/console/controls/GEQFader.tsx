'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';

/**
 * Slim vertical fader for 31-band graphic EQ columns (~22px wide).
 *
 * DIRECTION INDICATORS — a column never hides which way it is moved:
 *  · the rail fill from the 0 dB detent to the cap glows GREEN (boost) or
 *    RED (cut) — the position is readable from across the room
 *  · a ▲ / ▼ badge above the rail shows the direction; hovering or dragging
 *    swaps it for the live dB readout (+4.5 / -3.0)
 *  · the cap's LED stripe takes the boost/cut color as well
 *
 * Center detent (0 dB) always visible; other ticks (+range, +6, -6, -range)
 * only appear on hover to keep a dense EQ readable. Values within 0.4 dB of
 * zero snap to zero. Shift = fine adjustment. Double-click resets to 0.
 */
export interface GEQFaderProps {
  /** dB, -range..+range. */
  value: number;
  /** 12 or 15 typical. */
  range?: number;
  onChange: (v: number) => void;
  /** Rail height in px. */
  height?: number;
  /** Frequency label, e.g. "1k". */
  label?: string;
  onLabelClick?: () => void;
  /** Band selected - highlights the column. */
  active?: boolean;
  disabled?: boolean;
}

const W = 22;
const RAIL_CX = 14;
const RAIL_W = 4;
const CAP_W = 14;
const CAP_H = 8;
const SNAP = 0.4;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function GEQFader({
  value,
  range = 12,
  onChange,
  height = 160,
  label,
  onLabelClick,
  active = false,
  disabled = false,
}: GEQFaderProps) {
  const [dragging, setDragging] = useState(false);
  const [hovering, setHovering] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  });
  const dragRef = useRef({ active: false, rectTop: 0, lastY: 0, lastV: 0 });

  const y0 = 6;
  const y1 = height - 6;
  const travel = Math.max(1, y1 - y0);

  const t = (clamp(value, -range, range) + range) / (2 * range);
  const capY = y1 - t * travel;
  const detentY = y1 - travel / 2;
  const minDb = -range;
  const maxDb = range;

  // direction state — which way this band is moved
  const boosting = value > SNAP;
  const cutting = value < -SNAP;
  const dirColor = boosting ? 'var(--sig-green)' : cutting ? 'var(--console-red)' : 'var(--console-text-faint)';
  // rail fill between the 0 dB detent and the cap — the up/down indicator
  const fillTop = Math.min(capY, detentY);
  const fillH = Math.max(0, Math.abs(capY - detentY) - 1);

  const commit = useCallback(
    (v: number) => {
      let next = clamp(v, -range, range);
      if (Math.abs(next) <= SNAP) next = 0;
      next = Math.round(next * 100) / 100;
      if (next !== valueRef.current) onChange(next);
    },
    [range, onChange],
  );

  const valueFromPointerY = useCallback(
    (clientY: number) => {
      const tp = clamp(1 - (clientY - dragRef.current.rectTop - y0) / travel, 0, 1);
      return (tp * 2 - 1) * range;
    },
    [range, y0, travel],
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
      commitDelta(dir * 0.5 * (e.shiftKey ? 0.1 : 1));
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
    const v = valueFromPointerY(e.clientY);
    dragRef.current.lastV = v;
    commit(v);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const dr = dragRef.current;
    if (!dr.active) return;
    if (e.shiftKey) {
      const dv = ((dr.lastY - e.clientY) / (height * 8)) * (2 * range);
      const v = clamp(dr.lastV + dv, -range, range);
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

  const readout =
    Math.abs(value) < 0.05 ? '0' : `${value > 0 ? '+' : ''}${value.toFixed(1)}`;

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const fine = e.shiftKey ? 0.1 : 1;
    switch (e.key) {
      case 'ArrowUp':
        e.preventDefault();
        commitDelta(0.5 * fine);
        break;
      case 'ArrowDown':
        e.preventDefault();
        commitDelta(-0.5 * fine);
        break;
      case 'Home':
        e.preventDefault();
        commit(minDb);
        break;
      case 'End':
        e.preventDefault();
        commit(maxDb);
        break;
      default:
        break;
    }
  };

  const onDoubleClick = () => {
    if (disabled) return;
    commit(0);
  };

  const hoverTicks = [range, 6, 0, -6, -range].filter((v) => Math.abs(v) <= range);

  return (
    <div className="inline-flex select-none flex-col items-center" style={{ width: W }}>
      {/* direction badge — ▲ boost / ▼ cut / · flat; live dB readout on hover/drag */}
      <div
        className="console-num select-none whitespace-nowrap mb-0.5"
        style={{
          height: 11,
          fontSize: 8.5,
          lineHeight: '11px',
          fontWeight: 600,
          color: dirColor,
          textShadow: boosting
            ? '0 0 6px var(--sig-green-glow)'
            : cutting
              ? '0 0 6px rgba(229,72,77,0.45)'
              : undefined,
          opacity: disabled ? 0.4 : 1,
          cursor: disabled ? 'default' : 'ns-resize',
        }}
        aria-hidden="true"
        onMouseEnter={() => setHovering(true)}
        onMouseLeave={() => setHovering(false)}
      >
        {hovering || dragging ? readout : boosting ? '▲' : cutting ? '▼' : '·'}
      </div>
      <div
        ref={rootRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label ? `EQ ${label}` : 'EQ fader'}
        aria-valuemin={minDb}
        aria-valuemax={maxDb}
        aria-valuenow={value}
        aria-valuetext={`${readout} dB ${boosting ? 'boost' : cutting ? 'cut' : 'flat'}`}
        aria-orientation="vertical"
        aria-disabled={disabled || undefined}
        className="group relative cursor-ns-resize focus:outline-none focus-visible:shadow-[0_0_0_1px_var(--console-amber-dim)]"
        style={{ width: W, height, touchAction: 'none', opacity: disabled ? 0.5 : 1 }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onKeyDown={onKeyDown}
        onDoubleClick={onDoubleClick}
        onMouseEnter={() => setHovering(true)}
        onMouseLeave={() => setHovering(false)}
      >
        {/* Selected-band tint */}
        {active && (
          <div
            className="pointer-events-none absolute inset-0 rounded-sm"
            style={{ background: 'rgba(245, 166, 35, 0.06)', boxShadow: 'inset 0 0 8px rgba(245, 166, 35, 0.12)' }}
          />
        )}

        {/* Hover-only scale ticks (0 is handled by the detent line) */}
        {hoverTicks.map((tv) => (
          <span
            key={tv}
            className="pointer-events-none absolute opacity-0 transition-opacity duration-100 group-hover:opacity-100"
            style={{
              left: 1,
              top: y1 - ((tv + range) / (2 * range)) * travel,
              width: 5,
              height: 1,
              background: 'var(--console-border-hi)',
            }}
          />
        ))}

        {/* Center detent (always visible) */}
        <span
          className="pointer-events-none absolute"
          style={{
            left: 2,
            top: Math.round(detentY),
            width: W - 4,
            height: 1,
            background: active ? 'var(--console-amber-dim)' : 'var(--console-border-hi)',
          }}
        />

        {/* Rail */}
        <div
          className="console-rail pointer-events-none absolute"
          style={{ left: RAIL_CX - RAIL_W / 2, top: y0 - 4, width: RAIL_W, height: travel + 8, borderRadius: 2 }}
        />

        {/* Direction fill — 0 dB detent → cap. GREEN = boosted, RED = cut.
            This is the at-a-glance up/down indicator. */}
        <div
          className={`pointer-events-none absolute ${boosting ? 'eq-fill-boost' : cutting ? 'eq-fill-cut' : ''}`}
          style={{
            left: RAIL_CX - RAIL_W / 2,
            top: fillTop,
            width: RAIL_W,
            height: fillH,
            borderRadius: 1.5,
            opacity: disabled ? 0.45 : 0.95,
          }}
        />

        {/* Cap */}
        <div
          className="pointer-events-none absolute"
          style={{
            left: RAIL_CX - CAP_W / 2,
            top: capY - CAP_H / 2,
            width: CAP_W,
            height: CAP_H,
            borderRadius: 2,
            background: 'linear-gradient(180deg, #4a525f 0%, #2c313b 40%, #1a1e25 100%)',
            border: '1px solid var(--console-border-hi)',
            boxShadow: '0 2px 6px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.1)',
          }}
        >
          <span
            className="absolute"
            style={{
              left: 3,
              right: 3,
              top: (CAP_H - 1.5) / 2,
              height: 1.5,
              borderRadius: 1,
              background: dirColor === 'var(--console-text-faint)' ? 'var(--console-amber)' : dirColor,
              boxShadow:
                boosting
                  ? '0 0 5px var(--sig-green-glow)'
                  : cutting
                    ? '0 0 5px rgba(229,72,77,0.5)'
                    : '0 0 4px var(--sig-green-glow)',
              opacity: disabled ? 0.5 : dragging ? 1 : 0.95,
            }}
          />
        </div>
      </div>

      {label &&
        (onLabelClick ? (
          <button
            type="button"
            onClick={onLabelClick}
            disabled={disabled}
            className="console-label mt-1 cursor-pointer whitespace-nowrap hover:text-[var(--console-text)]"
            style={{
              fontSize: 8,
              letterSpacing: '0.08em',
              color: active
                ? 'var(--console-amber)'
                : boosting || cutting
                  ? 'var(--console-text)'
                  : undefined,
            }}
          >
            {label}
          </button>
        ) : (
          <span
            className="console-label mt-1 whitespace-nowrap"
            style={{
              fontSize: 8,
              letterSpacing: '0.08em',
              color: active
                ? 'var(--console-amber)'
                : boosting || cutting
                  ? 'var(--console-text)'
                  : undefined,
            }}
          >
            {label}
          </span>
        ))}
    </div>
  );
}
