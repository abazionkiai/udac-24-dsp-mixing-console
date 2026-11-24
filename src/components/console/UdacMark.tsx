'use client';

/**
 * UDAC brand mark — the EXACT same geometry as the generated icon set
 * (scripts/make-icons.mjs → favicon.ico, PWA icons, desktop/build/icon.ico).
 * One identity: browser tab, PWA install, Windows taskbar, installer and the
 * in-app console surfaces all show this mark. Keep the constants in sync with
 * the script when the design changes, then re-run it.
 */
import { useId } from 'react';

export interface UdacMarkProps {
  /** pixel size (square) */
  size?: number;
  className?: string;
  /** subtle outer glow for dark panels */
  glow?: boolean;
}

const HEIGHTS = [96, 168, 240, 168, 96];

export function UdacMark({ size = 28, className, glow = true }: UdacMarkProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const plateId = `plate${uid}`;
  const barId = `bar${uid}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      className={className}
      aria-hidden="true"
      focusable="false"
      style={glow ? { filter: 'drop-shadow(0 0 6px rgba(245, 166, 35, 0.18))' } : undefined}
    >
      <defs>
        <linearGradient id={plateId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1c2230" />
          <stop offset="1" stopColor="#0c0f15" />
        </linearGradient>
        <linearGradient id={barId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffc95e" />
          <stop offset="1" stopColor="#d97f16" />
        </linearGradient>
      </defs>
      <rect x="24" y="24" width="464" height="464" rx="104" fill={`url(#${plateId})`} stroke="#39435a" strokeWidth="10" />
      <rect x="50" y="48" width="412" height="120" rx="40" fill="#ffffff" opacity="0.035" />
      <g transform="translate(256 250)">
        {HEIGHTS.map((h, i) => {
          const x = -153 + i * 68;
          const y = 96 - h;
          const capY = y - 7;
          return (
            <g key={i}>
              <rect x={x} y={y} width="34" height={h} rx="8" fill={`url(#${barId})`} />
              <rect x={x - 6} y={capY - 7} width="46" height="14" rx="3" fill="#394252" stroke="#525d73" strokeWidth="2" />
              <rect x={x + 4} y={capY - 2} width="26" height="4" rx="2" fill="#ffc95e" />
            </g>
          );
        })}
        <rect x="-160" y="104" width="320" height="10" rx="5" fill="#35d6e0" opacity="0.92" />
      </g>
    </svg>
  );
}
