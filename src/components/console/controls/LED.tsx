'use client';

/**
 * Single LED indicator dot using the .console-led skin.
 * On: filled with the LED color and a 60% glow; off: #23262e.
 */
export interface LEDProps {
  on: boolean;
  color?: 'amber' | 'green' | 'red' | 'yellow' | 'neutral' | 'cyan';
  /** Diameter in px (default 6). */
  size?: number;
  blink?: boolean;
  title?: string;
}

const LED_COLORS = {
  amber: { on: 'var(--console-amber)', glow: 'rgba(245, 166, 35, 0.6)' },
  green: { on: 'var(--console-green)', glow: 'rgba(52, 209, 123, 0.6)' },
  red: { on: 'var(--console-red)', glow: 'rgba(239, 68, 68, 0.6)' },
  yellow: { on: 'var(--console-yellow)', glow: 'rgba(250, 204, 21, 0.6)' },
  neutral: { on: 'var(--console-text)', glow: 'rgba(232, 234, 240, 0.5)' },
  cyan: { on: 'var(--sig-cyan)', glow: 'rgba(53, 214, 224, 0.6)' },
} as const;

export function LED({ on, color = 'amber', size = 6, blink = false, title }: LEDProps) {
  const c = LED_COLORS[color];
  return (
    <span
      title={title}
      className={`console-led inline-block shrink-0 ${on && blink ? 'console-blink' : ''}`}
      style={{
        width: size,
        height: size,
        background: on ? c.on : '#23262e',
        boxShadow: on ? `0 0 6px ${c.glow}` : undefined,
      }}
    />
  );
}
