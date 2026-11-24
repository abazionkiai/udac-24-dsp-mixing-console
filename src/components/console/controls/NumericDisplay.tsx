'use client';

/**
 * LCD-style numeric readout. Uses the .console-lcd skin (green by default,
 * amber / red variants recolor text + glow). Mono, tabular, 11px.
 */
export interface NumericDisplayProps {
  /** Preformatted value string. */
  value: string;
  unit?: string;
  label?: string;
  align?: 'left' | 'center' | 'right';
  className?: string;
  tone?: 'green' | 'amber' | 'red';
}

const TONES = {
  green: { color: 'var(--console-green)', glow: 'rgba(52, 209, 123, 0.55)' },
  amber: { color: 'var(--console-amber)', glow: 'rgba(245, 166, 35, 0.5)' },
  red: { color: 'var(--console-red)', glow: 'rgba(239, 68, 68, 0.5)' },
} as const;

export function NumericDisplay({
  value,
  unit,
  label,
  align = 'left',
  className = '',
  tone = 'green',
}: NumericDisplayProps) {
  const t = TONES[tone];
  const justify = align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start';
  return (
    <div className={`inline-flex flex-col gap-1 ${className}`}>
      {label && <span className="console-label whitespace-nowrap">{label}</span>}
      <div
        className="console-lcd flex items-baseline gap-1 rounded-[3px] px-2 py-[3px]"
        style={{ justifyContent: justify, color: t.color, textShadow: `0 0 6px ${t.glow}` }}
      >
        <span className="whitespace-nowrap text-[11px] font-medium leading-none tracking-wide">{value}</span>
        {unit && <span className="text-[8px] leading-none opacity-70">{unit}</span>}
      </div>
    </div>
  );
}
