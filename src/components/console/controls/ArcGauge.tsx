"use client";

/**
 * ArcGauge — analog-style arc meter (SVG). Sweeps 240° from lower-left to
 * lower-right with a glowing value needle + arc fill. Used by the broadcast
 * mastering rack for LUFS-style loudness displays.
 */
export interface ArcGaugeProps {
  /** Uppercase heading above the gauge. */
  label: string;
  /** Current value (already in gauge units, e.g. 0..max). */
  value: number;
  /** Gauge full-scale. */
  max: number;
  /** Center readout (formatted value). */
  displayValue: string;
  /** Small caption under the readout. */
  sublabel: string;
  color?: "amber" | "green" | "red" | "yellow";
  size?: number;
}

const COLORS = {
  amber: { stroke: "var(--console-amber)", glow: "rgba(245,166,35,0.45)" },
  green: { stroke: "var(--console-green)", glow: "rgba(52,209,123,0.45)" },
  red: { stroke: "var(--console-red)", glow: "rgba(229,72,77,0.45)" },
  yellow: { stroke: "var(--console-yellow)", glow: "rgba(245,197,24,0.45)" },
} as const;

const START = 150; // degrees, clockwise from 12 o'clock
const SWEEP = 240;

function polar(cx: number, cy: number, r: number, angleDeg: number): { x: number; y: number } {
  const a = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
}

function arcPath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const p0 = polar(cx, cy, r, a0);
  const p1 = polar(cx, cy, r, a1);
  const large = Math.abs(a1 - a0) > 180 ? 1 : 0;
  const sweep = a1 > a0 ? 1 : 0;
  return `M ${p0.x.toFixed(2)} ${p0.y.toFixed(2)} A ${r} ${r} 0 ${large} ${sweep} ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
}

export function ArcGauge({
  label,
  value,
  max,
  displayValue,
  sublabel,
  color = "amber",
  size = 108,
}: ArcGaugeProps) {
  const c = COLORS[color];
  const clamped = Math.max(0, Math.min(max, Number.isFinite(value) ? value : 0));
  const norm = max > 0 ? clamped / max : 0;
  const angle = START + norm * SWEEP;
  const cx = size / 2;
  const cy = size / 2 + 4;
  const r = size / 2 - 12;
  const needleOuter = polar(cx, cy, r - 2, angle);
  const needleInner = polar(cx, cy, r * 0.42, angle);

  return (
    <div className="flex flex-col items-center gap-1 select-none">
      <span className="text-[9px] tracking-[0.14em] text-[var(--console-text-dim)] uppercase text-center">
        {label}
      </span>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${label}: ${displayValue}`}>
        {/* track */}
        <path
          d={arcPath(cx, cy, r, START, START + SWEEP)}
          fill="none"
          stroke="var(--console-inset)"
          strokeWidth={7}
          strokeLinecap="round"
        />
        {/* tick marks */}
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const a = START + t * SWEEP;
          const pOut = polar(cx, cy, r - 6.5, a);
          const pIn = polar(cx, cy, r - 11.5, a);
          return (
            <line
              key={t}
              x1={pOut.x}
              y1={pOut.y}
              x2={pIn.x}
              y2={pIn.y}
              stroke="var(--console-border-hi)"
              strokeWidth={1.2}
            />
          );
        })}
        {/* value arc */}
        {norm > 0.005 && (
          <path
            d={arcPath(cx, cy, r, START, angle)}
            fill="none"
            stroke={c.stroke}
            strokeWidth={7}
            strokeLinecap="round"
            style={{ filter: `drop-shadow(0 0 5px ${c.glow})` }}
          />
        )}
        {/* needle */}
        <line
          x1={needleInner.x}
          y1={needleInner.y}
          x2={needleOuter.x}
          y2={needleOuter.y}
          stroke={c.stroke}
          strokeWidth={2}
          strokeLinecap="round"
          style={{ filter: `drop-shadow(0 0 4px ${c.glow})` }}
        />
        <circle cx={cx} cy={cy} r={2.6} fill="var(--console-text-dim)" />
      </svg>
      <span className="text-[15px] console-num text-[var(--console-text)] leading-none tabular-nums">{displayValue}</span>
      <span className="text-[8.5px] tracking-[0.1em] text-[var(--console-text-faint)] uppercase text-center">
        {sublabel}
      </span>
    </div>
  );
}
