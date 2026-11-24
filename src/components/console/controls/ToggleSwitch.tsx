'use client';

/**
 * Hardware-style flip switch: 28x16 track, 12px thumb with a glowing LED dot.
 * On state tints the track and slides the thumb right.
 */
export interface ToggleSwitchProps {
  on: boolean;
  onToggle?: (v: boolean) => void;
  label?: string;
  disabled?: boolean;
  color?: 'amber' | 'green' | 'red';
}

const COLORS = {
  amber: {
    led: 'var(--console-amber)',
    tint: 'rgba(245, 166, 35, 0.42)',
    border: 'var(--console-amber)',
    glow: 'rgba(245, 166, 35, 0.75)',
  },
  green: {
    led: 'var(--console-green)',
    tint: 'rgba(52, 209, 123, 0.42)',
    border: 'var(--console-green)',
    glow: 'rgba(52, 209, 123, 0.75)',
  },
  red: {
    led: 'var(--console-red)',
    tint: 'rgba(229, 72, 77, 0.42)',
    border: 'var(--console-red)',
    glow: 'rgba(229, 72, 77, 0.75)',
  },
} as const;

export function ToggleSwitch({ on, onToggle, label, disabled = false, color = 'amber' }: ToggleSwitchProps) {
  const c = COLORS[color];
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onToggle?.(!on)}
      className={`inline-flex select-none items-center gap-2 rounded-full focus:outline-none focus-visible:shadow-[0_0_0_1px_var(--console-border-hi)] ${
        disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'
      }`}
    >
      <span
        className="relative h-4 w-7 shrink-0 rounded-full border transition-colors duration-150"
        style={{
          background: on ? c.tint : 'var(--console-inset)',
          borderColor: on ? c.border : 'var(--console-border-hi)',
          boxShadow: on ? `0 0 8px ${c.glow}` : undefined,
        }}
      >
        <span
          className="absolute left-[2px] top-[2px] h-3 w-3 rounded-full transition-transform duration-100"
          style={{
            transform: on ? 'translateX(12px)' : 'translateX(0)',
            background: 'linear-gradient(180deg, #3d4450, #22262e)',
            border: '1px solid var(--console-border-hi)',
          }}
        >
          <span
            className="console-led absolute left-1/2 top-1/2 block"
            style={{
              width: 5,
              height: 5,
              marginLeft: -2.5,
              marginTop: -2.5,
              background: on ? c.led : '#23262e',
              boxShadow: on ? `0 0 7px ${c.glow}` : undefined,
            }}
          />
        </span>
      </span>
      {label && <span className="console-label whitespace-nowrap">{label}</span>}
    </button>
  );
}
