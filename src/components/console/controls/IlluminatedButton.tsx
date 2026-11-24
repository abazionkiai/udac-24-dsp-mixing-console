'use client';

/**
 * Illuminated console button. Dark rounded-sm cap; when active the border,
 * label and LED dot light up in the chosen color with a subtle glow.
 */
export interface IlluminatedButtonProps {
  label?: string;
  /** Illuminated state. */
  active?: boolean;
  onClick?: () => void;
  color?: 'amber' | 'green' | 'red' | 'yellow' | 'neutral';
  /** xs: h-5 px-1.5 text-[9px] / sm: h-6 px-2 text-[10px] / md: h-8 px-3 text-[11px]. */
  size?: 'xs' | 'sm' | 'md';
  disabled?: boolean;
  /** Blink animation while active (uses .console-blink). */
  blink?: boolean;
  full?: boolean;
  title?: string;
  /** Compact mode for very narrow buttons: drop the state-lamp dot so the
   *  full label fits (the border/color still communicates the state). */
  hideLamp?: boolean;
}

const LED_COLORS = {
  amber: { led: 'var(--console-amber)', glow: 'rgba(245, 166, 35, 0.25)' },
  green: { led: 'var(--console-green)', glow: 'rgba(52, 209, 123, 0.25)' },
  red: { led: 'var(--console-red)', glow: 'rgba(239, 68, 68, 0.25)' },
  yellow: { led: 'var(--console-yellow)', glow: 'rgba(250, 204, 21, 0.25)' },
  neutral: { led: 'var(--console-text)', glow: 'rgba(232, 234, 240, 0.15)' },
} as const;

const SIZES = {
  xs: 'h-5 px-1.5 text-[9px]',
  sm: 'h-6 px-2 text-[10px]',
  md: 'h-8 px-3 text-[11px]',
} as const;

export function IlluminatedButton({
  label,
  active = false,
  onClick,
  color = 'amber',
  size = 'sm',
  disabled = false,
  blink = false,
  full = false,
  title,
  hideLamp = false,
}: IlluminatedButtonProps) {
  const c = LED_COLORS[color];

  const activeStyle = active
    ? {
        borderColor: c.led,
        color: c.led,
        boxShadow: `inset 0 0 8px ${c.glow}, 0 0 14px ${c.glow}`,
      }
    : undefined;

  const cls = [
    'inline-flex select-none items-center justify-center gap-1.5 rounded-sm border bg-[var(--console-panel-3)] font-bold uppercase tracking-wider',
    'transition-[border-color,box-shadow,color] duration-100 focus:outline-none focus-visible:shadow-[0_0_0_1px_var(--console-border-hi)]',
    SIZES[size],
    full ? 'w-full' : '',
    active && blink ? 'console-blink' : '',
    disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer',
    !active
      ? 'border-[var(--console-border-hi)] text-[#aab6c2]'
      : '',
    !active && !disabled
      ? 'hover:border-[var(--sig-cyan-dim)] hover:text-[var(--console-text)]'
      : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type="button"
      title={title}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cls}
      style={activeStyle}
    >
      {label !== undefined && (
        <>
          {!hideLamp && (
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{
                background: active ? c.led : '#2a2f3a',
                boxShadow: active ? `0 0 6px ${c.glow}, 0 0 2px ${c.glow}` : undefined,
              }}
            />
          )}
          <span className="truncate">{label}</span>
        </>
      )}
    </button>
  );
}
