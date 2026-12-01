"use client";
/**
 * Rack primitives — the design-language atoms of the console:
 * Pill (ACTIVE/BYPASSED/WARNING status), ArcGauge, Sparkline, SignalFlow,
 * LcdNumber, RackModule (dual-header hardware unit) and SegBar.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";

// ---------------------------------------------------------------------------
// Pill — status semaphore capsule
// ---------------------------------------------------------------------------
export type PillState = "active" | "bypassed" | "warning" | "off";

export function Pill({
  state,
  label,
  onClick,
  blink = false,
  className = "",
  title,
}: {
  state: PillState;
  label: string;
  onClick?: () => void;
  blink?: boolean;
  className?: string;
  title?: string;
}) {
  const cls = `pill pill-${state} ${blink ? "console-blink" : ""} ${className}`;
  const dot =
    state === "active" ? "#0a1f08" :
    state === "bypassed" ? "var(--sig-cyan)" :
    state === "warning" ? "var(--sig-warn)" :
    "var(--console-text-faint)";
  if (onClick) {
    return (
      <button className={cls} onClick={onClick} title={title} aria-label={label}>
        <span className="inline-block w-1.5 h-1.5 rounded-full" style={{ background: dot }} />
        {label}
      </button>
    );
  }
  return (
    <span className={cls} title={title} aria-label={label}>
      <span className="inline-block w-1.5 h-1.5 rounded-full" style={{ background: dot }} />
      {label}
    </span>
  );
}

// ---------------------------------------------------------------------------
// ArcGauge — 240° sweep gauge with color zones and big value
// ---------------------------------------------------------------------------
export interface ArcGaugeProps {
  value: number;
  min: number;
  max: number;
  unit?: string;
  label?: string;
  size?: number; // px, default 92
  /** fraction of range above which the arc turns warning color */
  warnAbove?: number;
  /** fraction of range below which the arc turns warning color (overrides warnAbove) */
  warnBelow?: number;
  fmt?: (v: number) => string;
  tone?: "green" | "cyan";
}

export function ArcGauge({
  value,
  min,
  max,
  unit,
  label,
  size = 92,
  warnAbove = 0.85,
  warnBelow,
  fmt,
  tone = "green",
}: ArcGaugeProps) {
  const frac = Math.max(0, Math.min(1, (value - min) / (max - min || 1)));
  const startA = 150; // degrees
  const sweepA = 240;
  const endA = startA + sweepA * frac;
  const r = size / 2 - 8;
  const cx = size / 2;
  const cy = size / 2 + 2;
  const pol = (a: number, rr: number) => {
    const rad = (a * Math.PI) / 180;
    return [cx + rr * Math.cos(rad), cy + rr * Math.sin(rad)];
  };
  const arcPath = (a0: number, a1: number, rr: number) => {
    const [x0, y0] = pol(a0, rr);
    const [x1, y1] = pol(a1, rr);
    const large = a1 - a0 > 180 ? 1 : 0;
    return `M ${x0} ${y0} A ${rr} ${rr} 0 ${large} 1 ${x1} ${y1}`;
  };
  const warn = warnBelow != null ? frac < warnBelow : frac > warnAbove;
  const main = tone === "cyan" ? "var(--sig-cyan)" : "var(--sig-green)";
  const mainGlow = tone === "cyan" ? "var(--sig-cyan-glow)" : "var(--sig-green-glow)";
  const [nx, ny] = pol(endA, r - 3);
  const text = fmt ? fmt(value) : value.toFixed(1);

  return (
    <div className="flex flex-col items-center" style={{ width: size }}>
      <svg width={size} height={size * 0.78} role="img" aria-label={label ?? "gauge"}>
        {/* track */}
        <path d={arcPath(startA, startA + sweepA, r)} fill="none" stroke="#1d2530" strokeWidth={7} strokeLinecap="round" />
        {/* zone ticks */}
        {Array.from({ length: 13 }).map((_, i) => {
          const a = startA + (sweepA * i) / 12;
          const [x0, y0] = pol(a, r - 8);
          const [x1, y1] = pol(a, r - 11);
          return <line key={i} x1={x0} y1={y0} x2={x1} y2={y1} stroke="#2a323c" strokeWidth={1} />;
        })}
        {/* value arc */}
        {frac > 0.005 && (
          <path
            d={arcPath(startA, endA, r)}
            fill="none"
            stroke={warn ? "var(--sig-warn)" : main}
            strokeWidth={7}
            strokeLinecap="round"
            style={{ filter: `drop-shadow(0 0 5px ${warn ? "var(--sig-warn-glow)" : mainGlow})` }}
          />
        )}
        {/* needle dot */}
        <circle cx={nx} cy={ny} r={3.5} fill="#fff" stroke={warn ? "var(--sig-warn)" : main} strokeWidth={1.5} />
      </svg>
      <div className="lcd-big leading-none -mt-1" style={{ fontSize: size * 0.21 }}>
        {text}
        {unit && <span className="lcd-unit ml-0.5">{unit}</span>}
      </div>
      {label && <div className="console-label mt-1" style={{ fontSize: 7.5 }}>{label}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sparkline — scrolling mini graph of a polled scalar (real telemetry)
// ---------------------------------------------------------------------------
export function Sparkline({
  getValue,
  height = 34,
  samples = 120,
  color = "var(--sig-green)",
  min,
  max,
  label,
  className = "",
}: {
  getValue: () => number;
  height?: number;
  samples?: number;
  color?: string;
  min?: number;
  max?: number;
  label?: string;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dataRef = useRef<number[]>([]);
  const getRef = useRef(getValue);
  const rangeRef = useRef({ min, max });
  useEffect(() => {
    getRef.current = getValue;
    rangeRef.current = { min, max };
  });
  useEffect(() => {
    let raf = 0;
    let alive = true;
    let lastSample = 0;
    const draw = (t: number) => {
      if (!alive) return;
      if (t - lastSample > 250) {
        lastSample = t;
        const d = dataRef.current;
        d.push(getRef.current());
        if (d.length > samples) d.shift();
      }
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const w = canvas.clientWidth;
          const h = canvas.clientHeight;
          if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
            canvas.width = w * dpr;
            canvas.height = h * dpr;
          }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);
          const d = dataRef.current;
          if (d.length > 1) {
            const lo = rangeRef.current.min ?? Math.min(...d);
            const hi = rangeRef.current.max ?? Math.max(...d);
            const span = hi - lo < 1e-9 ? 1 : hi - lo;
            ctx.beginPath();
            d.forEach((v, i) => {
              const x = (i / (samples - 1)) * w;
              const y = h - 2 - ((v - lo) / span) * (h - 4);
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            });
            const resolvedColor = color.startsWith("var(")
              ? getComputedStyle(canvas).getPropertyValue(color.slice(4, -1).trim()).trim() || "#3dd68c"
              : color;
            ctx.strokeStyle = resolvedColor;
            ctx.lineWidth = 1.2;
            ctx.shadowColor = resolvedColor;
            ctx.shadowBlur = 4;
            ctx.stroke();
            ctx.shadowBlur = 0;
          }
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [samples, color]);
  return (
    <div className={`well relative ${className}`} style={{ height }}>
      <canvas ref={canvasRef} className="w-full h-full block" />
      {label && (
        <span className="absolute top-1 left-1.5 console-label" style={{ fontSize: 6.5 }}>
          {label}
        </span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// SignalFlow — glowing green connector rail with diamond patch nodes
// ---------------------------------------------------------------------------
export function SignalFlow({
  nodes = 5,
  height = 30,
  active = true,
  className = "",
  labels,
}: {
  nodes?: number;
  height?: number;
  active?: boolean;
  className?: string;
  labels?: string[];
}) {
  const W = 1000; // viewBox width (scales)
  const y = height / 2;
  // nodes sit at the CENTERS of N equal columns so each diamond marks its module
  const xs = Array.from({ length: nodes }, (_, i) => ((i + 0.5) / nodes) * W);
  return (
    <svg
      viewBox={`0 0 ${W} ${height}`}
      preserveAspectRatio="none"
      className={`w-full block ${className}`}
      style={{ height }}
      role="img"
      aria-label="signal flow"
    >
      <defs>
        <filter id="sigGlow" x="-20%" y="-200%" width="140%" height="500%">
          <feGaussianBlur stdDeviation="2.6" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <g filter={active ? "url(#sigGlow)" : undefined}>
        <line
          x1={xs[0]} y1={y} x2={W - 8} y2={y}
          stroke={active ? "var(--sig-green)" : "#2a323c"}
          strokeWidth={3}
          strokeLinecap="round"
          opacity={active ? 1 : 0.5}
        />
        {/* arrowhead */}
        <polygon
          points={`${W - 4},${y} ${W - 14},${y - 5} ${W - 14},${y + 5}`}
          fill={active ? "var(--sig-green)" : "#2a323c"}
        />
        {xs.map((x, i) => (
          <g key={i} opacity={active ? 1 : 0.4}>
            {/* outer diamond */}
            <rect
              x={x - 5.5} y={y - 5.5} width={11} height={11}
              transform={`rotate(45 ${x} ${y})`}
              fill="var(--sig-cyan)"
              stroke="#0a0f15"
              strokeWidth={1.4}
            />
            {/* white core */}
            <circle cx={x} cy={y} r={2.2} fill="#fff" />
          </g>
        ))}
      </g>
      {labels?.map((l, i) => (
        <text
          key={i}
          x={xs[i]}
          y={height - 0.5}
          textAnchor="middle"
          fontSize={9}
          fill={active ? "var(--sig-green)" : "var(--console-text-faint)"}
          fontFamily="ui-monospace, monospace"
          letterSpacing={1.5}
          fontWeight={600}
        >
          {l}
        </text>
      ))}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// LcdNumber — big luminous numeric readout (value + unit + label)
// ---------------------------------------------------------------------------
export function LcdNumber({
  value,
  unit,
  label,
  tone = "green",
  size = "md",
  align = "left",
  className = "",
}: {
  value: string;
  unit?: string;
  label?: string;
  tone?: "green" | "cyan" | "warn";
  size?: "sm" | "md" | "lg" | "xl";
  align?: "left" | "center" | "right";
  className?: string;
}) {
  const px = { sm: 14, md: 20, lg: 28, xl: 38 }[size];
  const color =
    tone === "cyan" ? "var(--sig-cyan)" : tone === "warn" ? "var(--sig-warn)" : "var(--sig-green)";
  const glow =
    tone === "cyan" ? "var(--sig-cyan-glow)" : tone === "warn" ? "var(--sig-warn-glow)" : "var(--sig-green-glow)";
  return (
    <div className={`flex flex-col ${align === "right" ? "items-end" : align === "center" ? "items-center" : "items-start"} ${className}`}>
      <div
        className="lcd-big leading-none"
        style={{ fontSize: px, color, textShadow: `0 0 14px ${glow}, 0 0 3px ${glow}` }}
      >
        {value}
        {unit && <span className="lcd-unit ml-1">{unit}</span>}
      </div>
      {label && <div className="console-label mt-1" style={{ fontSize: 7.5 }}>{label}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// RackModule — recessed hardware unit with dual header (category + sub-mode)
// ---------------------------------------------------------------------------
export function RackModule({
  title,
  sub,
  right,
  children,
  className = "",
  onClick,
  tone,
}: {
  title: string;
  sub?: string;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  onClick?: () => void;
  tone?: "cyan" | "warn";
}) {
  const [hover, setHover] = useState(false);
  return (
    <div
      className={`module flex flex-col ${onClick ? "cursor-pointer" : ""} ${className}`}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={
        tone === "warn"
          ? { outline: "1px solid var(--sig-warn)", boxShadow: "0 0 14px var(--sig-warn-glow)" }
          : tone === "cyan"
            ? { outline: "1px solid var(--sig-cyan)", boxShadow: "0 0 14px var(--sig-cyan-glow)" }
            : hover && onClick
              ? { outline: "1px solid var(--sig-cyan-dim)" }
              : undefined
      }
    >
      <div className="module-head px-2.5 py-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 min-h-[30px] overflow-hidden">
        <span className="min-w-0 flex-1 basis-16 text-[9.5px] font-bold tracking-[0.14em] text-[var(--console-text)] leading-tight">
          {title.toUpperCase()}
        </span>
        {right && <div className="shrink-0 max-w-full">{right}</div>}
      </div>
      {sub && (
        <div className="module-sub px-2.5 py-1 text-[8px] console-num text-[var(--console-text-dim)] tracking-wider">
          {sub}
        </div>
      )}
      <div className="p-2.5 flex-1 min-h-0">{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// SegBar — discrete LED segment bar (CPU / DSP utilization style)
// ---------------------------------------------------------------------------
export function SegBar({
  frac,
  segments = 16,
  tone = "green",
  className = "",
}: {
  frac: number;
  segments?: number;
  tone?: "green" | "cyan";
  className?: string;
}) {
  const lit = Math.round(Math.max(0, Math.min(1, frac)) * segments);
  return (
    <div className={`flex gap-[2px] ${className}`}>
      {Array.from({ length: segments }).map((_, i) => (
        <div
          key={i}
          className="flex-1 rounded-[1px]"
          style={{
            height: 12,
            background:
              i < lit
                ? i > segments * 0.85
                  ? "var(--sig-warn)"
                  : tone === "cyan"
                    ? "var(--sig-cyan)"
                    : "var(--sig-green)"
                : "#1a212b",
            boxShadow: i < lit ? "0 0 4px rgba(82,217,53,0.35)" : undefined,
          }}
        />
      ))}
    </div>
  );
}
