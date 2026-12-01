"use client";
/**
 * ▸ REMOTE SURFACE — the phone's live control view of the PC console.
 *
 * A professional remote-control app in the classic sense (X32-Mix / Mixing
 * Station lineage), built on the secure host-authoritative link:
 *
 *   · PAIRING  — enter the 6-digit code shown on the PC console's
 *                PHONE REMOTE panel; nothing is shared before that;
 *   · LIVE     — input chips (grows with the console's inputs), one big
 *                fader + meter, MUTE / SOLO / CUE / MAIN, PAN, the PREAMP
 *                quick controls (GAIN, class, PAD, 48 V, HPF, the DI BOX
 *                with its transformer isolation controls), AUX sends and
 *                the MASTER strip — every control 44 px+ touch-sized;
 *   · HONESTY  — read-only policy locks every control visibly; the phone
 *                always shows the console's truth (snapshots + 12 Hz
 *                meters), never a diverged local fantasy.
 *
 * Layout: portrait-first, sticky status header, sticky safe-area footer,
 * natural page scroll in between.
 */
import { useEffect, useRef, useState, useCallback } from "react";
import Link from "next/link";
import { Smartphone, Power, LogOut, Lock, Radio, RefreshCw, Zap } from "lucide-react";
import { useRemoteClient, type RemoteClientState } from "./useRemoteClient";
import type { RemoteChSnapshot, RemoteCommand, RemoteMeters, RemoteSnapshot } from "@/lib/remote/protocol";
import { UdacMark } from "@/components/console/UdacMark";

// ---------------------------------------------------------------------------
// shared bits
// ---------------------------------------------------------------------------

/** dB value → fader-style label */
const dbLabel = (v: number) => (v <= -59.5 ? "−∞" : `${v > 0 ? "+" : ""}${v.toFixed(1)}`);

/** LIVE dot + latency pill */
function LinkDot({ ok }: { ok: boolean }) {
  return (
    <span
      className="w-2.5 h-2.5 rounded-full shrink-0"
      style={{
        background: ok ? "var(--sig-green)" : "var(--console-red)",
        boxShadow: ok ? "0 0 8px var(--sig-green-glow)" : "0 0 8px rgba(248,113,113,0.4)",
      }}
      aria-hidden
    />
  );
}

/** touch button — every control ≥ 44 px */
function TBtn({
  label, active, color = "green", onClick, disabled, title, grow,
}: {
  label: string;
  active?: boolean;
  color?: "green" | "red" | "yellow" | "amber" | "cyan";
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  grow?: boolean;
}) {
  const palette: Record<string, { on: string; glow: string }> = {
    green: { on: "var(--sig-green)", glow: "rgba(52,209,123,0.35)" },
    red: { on: "var(--console-red)", glow: "rgba(248,113,113,0.35)" },
    yellow: { on: "var(--console-yellow)", glow: "rgba(250,204,21,0.30)" },
    amber: { on: "var(--console-amber)", glow: "rgba(245,166,35,0.35)" },
    cyan: { on: "var(--sig-cyan)", glow: "rgba(53,214,224,0.35)" },
  };
  const c = palette[color];
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-pressed={active}
      className={`rounded-md border text-[12px] font-bold tracking-[0.08em] transition-all active:scale-[0.97] ${grow ? "flex-1 min-w-0" : ""}`}
      style={{
        minHeight: 48,
        padding: "0 14px",
        borderColor: active ? c.on : "var(--console-border-hi)",
        color: active ? c.on : "var(--console-text-dim)",
        background: active ? `color-mix(in srgb, ${c.on} 12%, transparent)` : "var(--console-panel)",
        boxShadow: active ? `0 0 12px ${c.glow}` : "none",
        opacity: disabled ? 0.45 : 1,
      }}
    >
      {label}
    </button>
  );
}

/** live meter — vertical (channel/master) or horizontal (chips) */
function Meter({
  metersRef, index, vertical, length,
}: {
  metersRef: React.MutableRefObject<RemoteMeters | null>;
  /** channel index, −1 = master L, −2 = master R */
  index: number;
  vertical: boolean;
  length: number;
}) {
  const fillRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    let alive = true;
    let clipUntil = 0;
    const loop = () => {
      if (!alive) return;
      const m = metersRef.current;
      const db10 = m ? (index >= 0 ? m.ch[index] ?? -900 : index === -1 ? m.m[0] : m.m[1]) : -900;
      const db = db10 / 10;
      if (db >= -0.2) clipUntil = performance.now() + 1500;
      const clipped = performance.now() < clipUntil;
      const frac = Math.max(0, Math.min(1, (db + 60) / 66));
      const el = fillRef.current;
      if (el) {
        if (vertical) el.style.height = `${frac * 100}%`;
        else el.style.width = `${frac * 100}%`;
        el.style.background = clipped ? "var(--console-red)" : db > -6 ? "var(--sig-warn)" : "var(--sig-green)";
        el.style.opacity = frac < 0.02 ? "0.25" : "1";
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [metersRef, index, vertical]);

  const trackStyle = vertical
    ? { width: 14, height: length, background: "#10161f" }
    : { width: length, height: 4, background: "#10161f" };

  return (
    <div className="rounded-full overflow-hidden shrink-0 relative" style={trackStyle} aria-hidden>
      <div
        ref={fillRef}
        className={vertical ? "absolute bottom-0 left-0 right-0 rounded-full" : "absolute left-0 top-0 bottom-0 rounded-full"}
        style={{ background: "var(--sig-green)", transition: "none" }}
      />
    </div>
  );
}

/** horizontal touch slider — label + live value + track (≥ 48 px row) */
function TouchSlider({
  label, value, min, max, onChange, fmt = dbLabel, color = "var(--sig-cyan)", disabled, unitLabel,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  fmt?: (v: number) => string;
  color?: string;
  disabled?: boolean;
  unitLabel?: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const lastSent = useRef(0);
  const [liveVal, setLiveVal] = useState<number | null>(null);
  const shown = liveVal ?? value;
  const frac = Math.max(0, Math.min(1, (shown - min) / (max - min)));

  const emit = (v: number, force = false) => {
    setLiveVal(v);
    const now = performance.now();
    if (force || now - lastSent.current > 60) {
      lastSent.current = now;
      onChange(v);
    }
  };

  const valueFrom = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return shown;
    const rect = el.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return min + f * (max - min);
  };

  return (
    <div className={`flex flex-col gap-1 ${disabled ? "opacity-50" : ""}`} style={{ touchAction: "none" }}>
      <div className="flex items-center gap-2">
        <span className="console-label" style={{ fontSize: 9 }}>{label}</span>
        <div className="flex-1" />
        <span className="console-num text-[11px]" style={{ color }}>
          {unitLabel ? `${unitLabel} ` : ""}{fmt(shown)}
        </span>
      </div>
      <div
        ref={trackRef}
        role="slider"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Math.round(shown * 10) / 10}
        tabIndex={disabled ? -1 : 0}
        onPointerDown={(e) => {
          if (disabled) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          draggingRef.current = true;
          emit(valueFrom(e.clientX), true);
        }}
        onPointerMove={(e) => {
          if (disabled || !draggingRef.current) return;
          emit(valueFrom(e.clientX));
        }}
        onPointerUp={(e) => {
          if (disabled || !draggingRef.current) return;
          draggingRef.current = false;
          emit(valueFrom(e.clientX), true);
          setLiveVal(null);
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
          setLiveVal(null);
        }}
        onKeyDown={(e) => {
          if (disabled) return;
          const step = (max - min) / 50;
          if (e.key === "ArrowRight" || e.key === "ArrowUp") {
            e.preventDefault();
            emit(Math.min(max, shown + step), true);
            setLiveVal(null);
          } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
            e.preventDefault();
            emit(Math.max(min, shown - step), true);
            setLiveVal(null);
          }
        }}
        className="relative h-12 flex items-center cursor-pointer"
      >
        <div className="absolute left-0 right-0 h-1.5 rounded-full" style={{ background: "#10161f" }} />
        <div
          className="absolute left-0 h-1.5 rounded-full"
          style={{ width: `${frac * 100}%`, background: color, boxShadow: `0 0 8px ${color}55` }}
        />
        <div
          className="absolute w-7 h-7 rounded-full border-2 flex items-center justify-center"
          style={{
            left: `calc(${frac * 100}% - 14px)`,
            borderColor: color,
            background: "var(--console-panel-2)",
            boxShadow: `0 0 10px ${color}44`,
          }}
        />
      </div>
    </div>
  );
}

/** the big vertical channel fader (300 px throw) */
function BigFader({
  value, min, max, color, onChange, disabled, label,
}: {
  value: number;
  min: number;
  max: number;
  color: string;
  onChange: (v: number) => void;
  disabled?: boolean;
  label: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const lastSent = useRef(0);
  const [liveVal, setLiveVal] = useState<number | null>(null);
  const shown = liveVal ?? value;
  const frac = Math.max(0, Math.min(1, (shown - min) / (max - min)));
  const H = 300;

  const emit = (v: number, force = false) => {
    setLiveVal(v);
    const now = performance.now();
    if (force || now - lastSent.current > 60) {
      lastSent.current = now;
      onChange(v);
    }
  };

  const valueFrom = (clientY: number) => {
    const el = trackRef.current;
    if (!el) return shown;
    const rect = el.getBoundingClientRect();
    const f = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return min + f * (max - min);
  };

  const ticks = [-60, -40, -20, -10, -5, 0, 5, 10];

  return (
    <div className="flex flex-col items-center gap-1.5 select-none" style={{ touchAction: "none" }}>
      <span className="console-num text-[13px] font-bold" style={{ color }}>
        {dbLabel(shown)}
      </span>
      <div
        ref={trackRef}
        role="slider"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Math.round(shown * 10) / 10}
        tabIndex={disabled ? -1 : 0}
        onPointerDown={(e) => {
          if (disabled) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          draggingRef.current = true;
          emit(valueFrom(e.clientY), true);
        }}
        onPointerMove={(e) => {
          if (disabled || !draggingRef.current) return;
          emit(valueFrom(e.clientY));
        }}
        onPointerUp={(e) => {
          if (disabled || !draggingRef.current) return;
          draggingRef.current = false;
          emit(valueFrom(e.clientY), true);
          setLiveVal(null);
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
          setLiveVal(null);
        }}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === "ArrowUp") {
            e.preventDefault();
            emit(Math.min(max, shown + 0.5), true);
            setLiveVal(null);
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            emit(Math.max(min, shown - 0.5), true);
            setLiveVal(null);
          }
        }}
        className="relative w-14 rounded-lg border cursor-pointer"
        style={{ height: H, borderColor: "var(--console-border)", background: "linear-gradient(180deg, #131a24 0%, #0e131b 100%)", opacity: disabled ? 0.5 : 1 }}
      >
        {/* tick marks */}
        {ticks.map((t) => {
          const f = (t - min) / (max - min);
          return (
            <div
              key={t}
              className="absolute left-1.5 right-1.5 h-px"
              style={{ bottom: `calc(${f * 100}% - 0.5px)`, background: t === 0 ? "var(--console-text-dim)" : "var(--console-border)" }}
            />
          );
        })}
        {/* fill */}
        <div
          className="absolute bottom-2 left-1/2 -translate-x-1/2 w-2.5 rounded-full"
          style={{ height: `calc(${frac * 100}% - 4px)`, background: color, boxShadow: `0 0 12px ${color}66` }}
        />
        {/* cap */}
        <div
          className="absolute left-1/2 -translate-x-1/2 w-12 h-9 rounded-md border-2 flex items-center justify-center"
          style={{
            bottom: `calc(${frac * 100}% - 18px)`,
            borderColor: color,
            background: "var(--console-panel-2)",
            boxShadow: `0 0 14px ${color}55, inset 0 0 6px ${color}22`,
          }}
        >
          <div className="w-7 h-1 rounded-full" style={{ background: color }} />
        </div>
      </div>
      <span className="console-label" style={{ fontSize: 8 }}>{label}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// root — pairs, then goes live
// ---------------------------------------------------------------------------

export default function RemoteSurface() {
  const rc = useRemoteClient();
  if (rc.link !== "live" || !rc.snapshot) return <PairPhase rc={rc} />;
  return <LivePhase rc={rc} />;
}

// ---------------------------------------------------------------------------
// PAIRING / CONNECTION PHASE
// ---------------------------------------------------------------------------

function PairPhase({ rc }: { rc: RemoteClientState }) {
  const [code, setCode] = useState("");
  const [nameOpen, setNameOpen] = useState(false);
  const link = rc.link;

  const headline =
    link === "connecting" ? "CONNECTING" :
    link === "no-host" ? "NO CONSOLE HOSTING" :
    link === "pairing" ? "PAIRING" :
    link === "lost" ? "LINK CLOSED" :
    link === "kicked" ? "DISCONNECTED" :
    "ENTER PAIRING CODE";

  const hint =
    link === "connecting" ? "Reaching the console network…" :
    link === "no-host" ? "Start (or open) the console on the PC first — this page re-checks every few seconds." :
    link === "pairing" ? "Checking the code with the console…" :
    link === "lost" ? "The console went offline. When it returns, enter its pairing code." :
    link === "kicked" ? "The operator disconnected this phone. Re-pairing needs the code again." :
    "On the PC console: tap PHONE REMOTE in the top bar — the 6-digit code is there.";

  return (
    <div className="console-root h-[100dvh] flex flex-col overflow-hidden" style={{ background: "#0b0d11" }}>
      <main className="flex-1 overflow-y-auto console-scroll flex flex-col items-center justify-center px-6 py-10 gap-7">
        {/* brand */}
        <div className="flex flex-col items-center gap-3">
          <UdacMark size={52} />
          <h1 className="text-white font-bold text-center" style={{ fontSize: 18, letterSpacing: "0.3em", textIndent: "0.3em" }}>
            UDAC REMOTE
          </h1>
          <div className="flex items-center gap-2">
            <Smartphone size={12} className="text-[var(--sig-cyan)]" />
            <span className="text-[9px] tracking-[0.22em] text-[var(--console-text-faint)]">
              LIVE CONTROL SURFACE · SECURE PAIRING
            </span>
          </div>
        </div>

        {/* state */}
        <div className="well w-full max-w-sm px-5 py-4 flex flex-col gap-3">
          <div className="flex items-center gap-2.5">
            {(link === "connecting" || link === "pairing") && (
              <div
                className="rounded-full shrink-0"
                style={{
                  width: 26, height: 26, borderWidth: 2, borderStyle: "solid",
                  borderColor: "rgba(255,255,255,0.08)", borderTopColor: "var(--sig-cyan)",
                  animation: "udac-remote-spin 0.9s linear infinite",
                }}
              />
            )}
            {link === "kicked" && <LogOut size={16} className="text-[var(--console-red)] shrink-0" />}
            {link === "lost" && <Radio size={16} className="text-[var(--console-amber)] shrink-0" />}
            {(link === "need-code" || link === "no-host") && <Lock size={15} className="text-[var(--sig-cyan)] shrink-0" />}
            <span className="text-[12px] font-bold tracking-[0.14em] text-[var(--console-text)]">{headline}</span>
          </div>
          <p className="text-[10px] leading-relaxed text-[var(--console-text-faint)]">{hint}</p>

          {rc.message && (
            <div
              className="px-3 py-2 rounded-md border text-[10px] leading-relaxed"
              style={{ borderColor: "var(--console-red)", color: "var(--console-red)", background: "rgba(248,113,113,0.08)" }}
            >
              {rc.message}
            </div>
          )}

          {/* code pad — only when a room is actually open (kept mounted during
              the pairing handshake so the button can disable while in flight) */}
          {(link === "need-code" || link === "kicked" || link === "lost" || link === "pairing") && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (code.length === 6) rc.pair(code);
              }}
              className="flex flex-col gap-3"
            >
              <input
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="••••••"
                aria-label="Pairing code"
                className="lcd-big w-full text-center rounded-md border outline-none"
                style={{
                  fontSize: 30, letterSpacing: "0.5em", textIndent: "0.5em",
                  minHeight: 64,
                  borderColor: "var(--console-border-hi)",
                  background: "#0e131b",
                  color: "var(--console-text)",
                }}
              />
              <button
                type="submit"
                disabled={code.length !== 6 || link === "pairing"}
                className="rounded-md border text-[13px] font-bold tracking-[0.14em] transition-all active:scale-[0.98] flex items-center justify-center gap-2"
                style={{
                  minHeight: 52,
                  borderColor: code.length === 6 ? "var(--sig-cyan-dim)" : "var(--console-border)",
                  color: code.length === 6 ? "var(--sig-cyan)" : "var(--console-text-faint)",
                  background: code.length === 6 ? "rgba(53,214,224,0.10)" : "transparent",
                }}
              >
                <Zap size={14} /> PAIR WITH CONSOLE
              </button>
            </form>
          )}

          {/* device name */}
          <button
            onClick={() => setNameOpen((v) => !v)}
            className="text-[9px] tracking-widest text-[var(--console-text-faint)] flex items-center gap-1.5 self-start"
          >
            <Smartphone size={10} /> DEVICE NAME: {rc.deviceName} {nameOpen ? "▲" : "▼"}
          </button>
          {nameOpen && (
            <input
              value={rc.deviceName}
              onChange={(e) => rc.setDeviceName(e.target.value)}
              aria-label="Device name"
              maxLength={24}
              className="rounded-md border px-3 text-[12px] outline-none"
              style={{ minHeight: 44, borderColor: "var(--console-border-hi)", background: "#0e131b", color: "var(--console-text)" }}
            />
          )}
        </div>

        <Link
          href="/?desktop=1"
          className="text-[9px] tracking-[0.18em] text-[var(--console-text-faint)] underline underline-offset-4"
        >
          VIEW THE FULL DESKTOP CONSOLE INSTEAD
        </Link>
      </main>

      <footer className="shrink-0 border-t border-[var(--console-border)] px-5 py-3 pb-[max(12px,env(safe-area-inset-bottom))] flex items-center justify-between" style={{ background: "#0b0d11" }}>
        <span className="text-[8px] tracking-[0.2em] text-[var(--console-text-faint)]">
          UDAC · UNIVERSAL DIGITAL AUDIO CONSOLE
        </span>
        <span className="text-[8px] tracking-[0.2em] text-[var(--console-text-faint)]">SECURE LINK</span>
      </footer>

      <style>{`@keyframes udac-remote-spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

// ---------------------------------------------------------------------------
// LIVE PHASE — the control surface
// ---------------------------------------------------------------------------

function LivePhase({ rc }: { rc: RemoteClientState }) {
  const snap: RemoteSnapshot = rc.snapshot!;
  const [selId, setSelId] = useState<string | null>(null);
  const ch = snap.channels.find((c) => c.id === selId) ?? snap.channels[0];
  const chIdx = snap.channels.findIndex((c) => c.id === ch?.id);
  const main = snap.buses.find((b) => b.id === "MAIN");
  const auxes = snap.buses.filter((b) => b.id !== "MAIN");
  const ro = rc.readOnly;
  const o = rc.overlayRef.current;
  const cued = ch ? snap.cue === ch.id : false;

  const send = rc.send;

  // ---------------------------------------------------------------------------
  const chCmd = useCallback(
    (id: string, patch: (c: RemoteChSnapshot) => RemoteCommand, key: string, val: number | boolean) =>
      send(patch(ch!), key, val),
    [send, ch]
  );

  if (!ch) {
    return (
      <div className="console-root h-[100dvh] flex flex-col items-center justify-center gap-4 px-8" style={{ background: "#0b0d11" }}>
        <UdacMark size={44} />
        <p className="text-[11px] text-[var(--console-text-dim)] text-center leading-relaxed">
          The console has no inputs yet.<br />Add inputs on the PC surface — they appear here instantly.
        </p>
        <button className="bezel-btn" onClick={rc.disconnect}>
          <LogOut size={10} /> DISCONNECT
        </button>
      </div>
    );
  }

  return (
    <div className="console-root h-[100dvh] flex flex-col overflow-hidden" style={{ background: "#05070a" }}>
      {/* ── status header (sticky) ─────────────────────────────────────────── */}
      <header className="shrink-0 border-b border-[var(--console-border)]" style={{ background: "rgba(11,13,17,0.94)", backdropFilter: "blur(8px)" }}>
        <div className="px-3.5 pt-3 pb-2 flex items-center gap-2.5">
          <UdacMark size={20} />
          <div className="leading-none min-w-0">
            <div className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-text)]">UDAC REMOTE</div>
            <div className="text-[8px] tracking-[0.14em] text-[var(--console-text-faint)] mt-1 truncate">
              {rc.hostName ?? "CONSOLE"} · SCENE {snap.scene.toUpperCase()}
            </div>
          </div>
          <div className="flex-1" />
          <LinkDot ok />
          <span className="console-num text-[9px] text-[var(--console-text-dim)]">
            {rc.latencyMs != null ? `${rc.latencyMs}MS` : "—"}
          </span>
          {ro && (
            <span
              className="text-[8px] font-bold tracking-widest px-1.5 py-1 rounded-sm border flex items-center gap-1"
              style={{ borderColor: "var(--console-red)", color: "var(--console-red)", background: "rgba(248,113,113,0.10)" }}
              title="The console operator set this phone to READ-ONLY — every control is locked"
            >
              <Lock size={9} /> READ-ONLY
            </span>
          )}
          <button
            onClick={rc.disconnect}
            className="text-[var(--console-text-faint)] active:scale-95 transition-transform p-1.5"
            aria-label="Disconnect from the console"
            title="Disconnect this phone (code needed to re-pair)"
          >
            <LogOut size={15} />
          </button>
        </div>
        <div className="px-3.5 pb-2.5 flex items-center gap-2">
          {snap.engine ? (
            <span className="text-[8px] font-bold tracking-[0.18em] text-[var(--sig-green)] flex items-center gap-1.5">
              <Power size={10} /> ENGINE RUNNING
            </span>
          ) : (
            <TBtn
              label="START ENGINE"
              color="green"
              onClick={() => send({ type: "engine.start" })}
              disabled={ro}
              title="Ask the console to start its audio engine"
            />
          )}
          <div className="flex-1" />
          <span className="text-[8px] tracking-[0.16em] text-[var(--console-text-faint)]">
            {snap.channels.length} INPUT{snap.channels.length === 1 ? "" : "S"}
          </span>
        </div>
      </header>

      {/* ── content ────────────────────────────────────────────────────────── */}
      <main className="flex-1 overflow-y-auto console-scroll">
        <div className="flex flex-col gap-2.5 px-2.5 py-2.5">

        {/* input selector — the only part that grows with the console */}
        <section className="module rounded-lg p-2" aria-label="Input selector">
          <div className="flex items-center gap-2 px-1 pb-2">
            <span className="text-[9px] font-bold tracking-[0.16em] text-[var(--console-amber)]">INPUTS</span>
            <span className="text-[7.5px] tracking-widest text-[var(--console-text-faint)]">SELECT TO CONTROL</span>
          </div>
          <div className="flex gap-2 overflow-x-auto console-scroll pb-1" role="tablist" aria-label="Input channels">
            {snap.channels.map((c, i) => {
              const selected = c.id === ch.id;
              return (
                <button
                  key={c.id}
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setSelId(c.id)}
                  className="shrink-0 w-[108px] rounded-md border p-2 flex flex-col gap-1.5 text-left transition-all active:scale-[0.97]"
                  style={{
                    minHeight: 60,
                    borderColor: selected ? c.color : "var(--console-border)",
                    background: selected ? `color-mix(in srgb, ${c.color} 14%, var(--console-panel))` : "var(--console-panel)",
                    boxShadow: selected ? `0 0 12px ${c.color}33` : "none",
                  }}
                >
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: c.color, boxShadow: selected ? `0 0 6px ${c.color}` : "none" }} />
                    <span className="text-[8px] console-num font-bold shrink-0" style={{ color: selected ? c.color : "var(--console-text-dim)" }}>
                      {c.id.replace("ch", "CH ")}
                    </span>
                    <div className="flex-1" />
                    {snap.cue === c.id && (
                      <span className="text-[6px] font-bold tracking-widest px-1 rounded-sm text-[var(--console-amber)] border border-[var(--console-amber)]/40">CUE</span>
                    )}
                  </div>
                  <span className="text-[9px] font-semibold truncate" style={{ color: selected ? "var(--console-text)" : "var(--console-text-dim)" }}>
                    {c.name.toUpperCase()}
                  </span>
                  <div className="flex items-center gap-1">
                    {o.get(`ch:${c.id}:mute`, c.mute) && (
                      <span className="text-[6px] font-bold tracking-wider px-1 rounded-sm text-[var(--console-red)] border border-[var(--console-red)]/30">MUTE</span>
                    )}
                    {o.get(`ch:${c.id}:solo`, c.solo) && (
                      <span className="text-[6px] font-bold tracking-wider px-1 rounded-sm text-[var(--console-yellow)] border border-[var(--console-yellow)]/30">SOLO</span>
                    )}
                    <div className="flex-1" />
                    <Meter metersRef={rc.metersRef} index={i} vertical={false} length={26} />
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* the channel strip — one fader, the mix law */}
        <section className="module rounded-lg" aria-label="Channel strip">
          <div className="px-3 h-9 flex items-center gap-2 border-b border-[var(--console-border)]">
            <span className="text-[10px] font-bold tracking-[0.14em]" style={{ color: ch.color }}>
              CH {ch.id.replace("ch", "")} · {ch.name.toUpperCase()}
            </span>
            <div className="flex-1" />
            <span className="text-[7.5px] tracking-widest text-[var(--console-text-faint)]">MIX STRIP</span>
          </div>
          <div className="p-3 flex gap-4">
            {/* fader + meter */}
            <div className="flex gap-2.5 shrink-0">
              <BigFader
                label="FADER"
                value={o.get(`ch:${ch.id}:fader`, ch.fader)}
                min={-60}
                max={10}
                color={ch.color}
                disabled={ro}
                onChange={(v) => chCmd(ch.id, () => ({ type: "ch.fader", ch: ch.id, v }), `ch:${ch.id}:fader`, v)}
              />
              <div className="flex flex-col items-center justify-end gap-1">
                <span className="console-label" style={{ fontSize: 7 }}>POST</span>
                <Meter metersRef={rc.metersRef} index={chIdx} vertical length={300} />
              </div>
            </div>
            {/* mix law */}
            <div className="flex-1 min-w-0 flex flex-col gap-2.5">
              <div className="grid grid-cols-2 gap-2">
                <TBtn label="MUTE" color="red" active={o.get(`ch:${ch.id}:mute`, ch.mute)} disabled={ro}
                  onClick={() => chCmd(ch.id, (c) => ({ type: "ch.mute", ch: c.id, on: !c.mute }), `ch:${ch.id}:mute`, !ch.mute)}
                  title="Mute — removes the input from every bus" />
                <TBtn label="SOLO" color="yellow" active={o.get(`ch:${ch.id}:solo`, ch.solo)} disabled={ro}
                  onClick={() => chCmd(ch.id, (c) => ({ type: "ch.solo", ch: c.id, on: !c.solo }), `ch:${ch.id}:solo`, !ch.solo)}
                  title="Solo-in-place" />
                <TBtn label={cued ? "CUE ON" : "CUE PFL"} color="amber" active={cued} disabled={ro}
                  onClick={() => send({ type: "ch.cue", ch: cued ? null : ch.id })}
                  title="Pre-fader listen on the console's monitor leg" />
                <TBtn label="MAIN MIX" color="green" active={o.get(`ch:${ch.id}:main`, ch.mainOn)} disabled={ro}
                  onClick={() => chCmd(ch.id, (c) => ({ type: "ch.main", ch: c.id, on: !c.mainOn }), `ch:${ch.id}:main`, !ch.mainOn)}
                  title="MAIN mix assign (post-fader)" />
              </div>
              <TouchSlider
                label="PAN"
                value={o.get(`ch:${ch.id}:pan`, ch.pan)}
                min={-1}
                max={1}
                disabled={ro}
                color={ch.color}
                fmt={(v) => (Math.abs(v) < 0.03 ? "C" : `${v < 0 ? "L" : "R"}${Math.round(Math.abs(v) * 100)}`)}
                onChange={(v) => send({ type: "ch.pan", ch: ch.id, v }, `ch:${ch.id}:pan`, v)}
              />
            </div>
          </div>
        </section>

        {/* preamp quick controls */}
        <section className="module rounded-lg" aria-label="Preamp quick controls">
          <div className="px-3 h-9 flex items-center gap-2 border-b border-[var(--console-border)]">
            <span className="text-[10px] font-bold tracking-[0.14em] text-[var(--sig-cyan)]">PREAMP</span>
            <div className="flex-1" />
            <span className="text-[7.5px] tracking-widest text-[var(--console-text-faint)]">
              GAIN · CLASS · CONDITIONING · DI BOX
            </span>
          </div>
          <div className="p-3 flex flex-col gap-3">
            <TouchSlider
              label="GAIN"
              value={o.get(`ch:${ch.id}:gain`, ch.gain)}
              min={-60}
              max={0}
              disabled={ro}
              color="var(--sig-green)"
              onChange={(v) => send({ type: "ch.gain", ch: ch.id, db: v }, `ch:${ch.id}:gain`, v)}
            />
            {/* input class */}
            <div className="flex items-center gap-2">
              <span className="console-label" style={{ fontSize: 8 }}>CLASS</span>
              <div className="flex-1 grid grid-cols-3 gap-2">
                {(["mic", "line", "di"] as const).map((cls) => (
                  <TBtn key={cls} label={cls === "di" ? "DI / INST" : cls.toUpperCase()} grow
                    color="cyan" active={o.get(`ch:${ch.id}:cls`, ch.cls) === cls} disabled={ro}
                    title={cls === "mic" ? "Microphone input — balanced low-Z, 48 V available" : cls === "line" ? "+4 dBu pro line input" : "Hi-Z instrument input — the DI experience"}
                    onClick={() => send({ type: "ch.class", ch: ch.id, cls }, `ch:${ch.id}:cls`, cls)} />
                ))}
              </div>
            </div>
            {/* conditioning */}
            <div className="grid grid-cols-3 gap-2">
              <TBtn label={o.get(`ch:${ch.id}:pad`, ch.pad) ? "PAD IN" : "PAD"} color="amber"
                active={o.get(`ch:${ch.id}:pad`, ch.pad)} disabled={ro}
                title="Preamp pad — fixed −20 dB ahead of the gain stage"
                onClick={() => chCmd(ch.id, (c) => ({ type: "ch.pad", ch: c.id, on: !c.pad }), `ch:${ch.id}:pad`, !ch.pad)} />
              <TBtn label="48V" color="red"
                active={o.get(`ch:${ch.id}:phantom`, ch.phantom)} disabled={ro || ch.cls !== "mic"}
                title={ch.cls === "mic" ? "Phantom power (advisory — the interface must supply hardware 48 V)" : "48 V is legal on MIC inputs only"}
                onClick={() => chCmd(ch.id, (c) => ({ type: "ch.phantom", ch: c.id, on: !c.phantom }), `ch:${ch.id}:phantom`, !ch.phantom)} />
              <TBtn label="HPF" color="green"
                active={o.get(`ch:${ch.id}:hpf`, ch.hpfOn)} disabled={ro}
                title="High-pass filter engage (frequency lives on the console preamp)"
                onClick={() => chCmd(ch.id, (c) => ({ type: "ch.hpf", ch: c.id, on: !c.hpfOn }), `ch:${ch.id}:hpf`, !ch.hpfOn)} />
            </div>
            {/* DI BOX — the real transformer isolation stage */}
            {ch.cls === "di" && (
              <div className="rounded-md border border-[var(--console-border)] p-2.5 flex flex-col gap-2.5" style={{ background: "rgba(245,166,35,0.04)" }}>
                <div className="flex items-center gap-2">
                  <span className="text-[9px] font-bold tracking-[0.14em] text-[var(--console-amber)]">DI BOX</span>
                  <span className="text-[7px] tracking-widest text-[var(--console-text-faint)] truncate">
                    {o.get(`ch:${ch.id}:di`, ch.diOn)
                      ? o.get(`ch:${ch.id}:diType`, ch.diType) === "passive"
                        ? "PASSIVE · REAL TRANSFORMER ISOLATION"
                        : "ACTIVE · JFET BUFFER"
                      : "BYPASSED — CONSOLE INST JACK"}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <TBtn label="DI IN" color="amber" active={o.get(`ch:${ch.id}:di`, ch.diOn)} disabled={ro}
                    title="Put the DI box between the instrument network and the preamp"
                    onClick={() => chCmd(ch.id, (c) => ({ type: "ch.di", ch: c.id, on: !c.diOn }), `ch:${ch.id}:di`, !ch.diOn)} />
                  <TBtn label={o.get(`ch:${ch.id}:diType`, ch.diType) === "passive" ? "PASSIVE" : "ACTIVE"}
                    color="cyan" disabled={ro}
                    active={o.get(`ch:${ch.id}:diType`, ch.diType) === "passive"}
                    title="Passive = transformer: galvanic isolation, iron saturation · Active = JFET buffer: flat, clean"
                    onClick={() => send({ type: "ch.diType", ch: ch.id, kind: o.get(`ch:${ch.id}:diType`, ch.diType) === "passive" ? "active" : "passive" }, `ch:${ch.id}:diType`, o.get(`ch:${ch.id}:diType`, ch.diType) === "passive" ? "active" : "passive")} />
                  <TBtn label={o.get(`ch:${ch.id}:diLift`, ch.diLift) ? "LIFT" : "GND"} color="red"
                    active={o.get(`ch:${ch.id}:diLift`, ch.diLift)} disabled={ro}
                    title="Ground lift — breaks the ground loop exactly like the real switch"
                    onClick={() => chCmd(ch.id, (c) => ({ type: "ch.diLift", ch: c.id, on: !c.diLift }), `ch:${ch.id}:diLift`, !ch.diLift)} />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {([0, 15, 30] as const).map((db) => (
                    <TBtn key={db} label={db === 0 ? "PAD 0" : `PAD −${db}`} color="yellow"
                      active={o.get(`ch:${ch.id}:diPad`, ch.diPad) === db} disabled={ro}
                      title="DI input pad — keeps hot instruments from saturating the transformer"
                      onClick={() => send({ type: "ch.diPad", ch: ch.id, db }, `ch:${ch.id}:diPad`, db)} />
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* AUX sends */}
        {auxes.length > 0 && (
          <section className="module rounded-lg" aria-label="AUX sends">
            <div className="px-3 h-9 flex items-center gap-2 border-b border-[var(--console-border)]">
              <span className="text-[10px] font-bold tracking-[0.14em] text-[var(--console-yellow)]">SENDS</span>
              <div className="flex-1" />
              <span className="text-[7.5px] tracking-widest text-[var(--console-text-faint)]">POST-FADER</span>
            </div>
            <div className="p-3 flex flex-col gap-3.5">
              {auxes.map((b) => {
                const s = ch.sends.find((x) => x.bus === b.id) ?? { bus: b.id, v: -60, on: false };
                const on = o.get(`ch:${ch.id}:sendOn:${b.id}`, s.on);
                const lvl = o.get(`ch:${ch.id}:send:${b.id}`, s.v);
                return (
                  <div key={b.id} className="flex items-center gap-2.5">
                    <button
                      onClick={() => send({ type: "ch.sendOn", ch: ch.id, bus: b.id, on: !on }, `ch:${ch.id}:sendOn:${b.id}`, !on)}
                      disabled={ro}
                      className="rounded-md border text-[10px] font-bold tracking-wider shrink-0 transition-all active:scale-95"
                      style={{
                        minHeight: 44, minWidth: 74,
                        borderColor: on ? "var(--console-yellow)" : "var(--console-border-hi)",
                        color: on ? "var(--console-yellow)" : "var(--console-text-faint)",
                        background: on ? "rgba(250,204,21,0.10)" : "var(--console-panel)",
                        opacity: ro ? 0.5 : 1,
                      }}
                      aria-pressed={on}
                      title={`${b.name} send assign — the level is kept, only the assign moves`}
                    >
                      {b.id.replace(/^AUX/i, "AUX ").trim()}
                    </button>
                    <div className="flex-1 min-w-0">
                      <TouchSlider
                        label={`${b.name.toUpperCase()} SEND`}
                        value={lvl}
                        min={-60}
                        max={6}
                        disabled={ro || !on}
                        color="var(--console-yellow)"
                        onChange={(v) => send({ type: "ch.send", ch: ch.id, bus: b.id, v }, `ch:${ch.id}:send:${b.id}`, v)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* master strip */}
        {main && (
          <section className="module rounded-lg" aria-label="Master strip">
            <div className="px-3 h-9 flex items-center gap-2 border-b border-[var(--console-border)]">
              <span className="text-[10px] font-bold tracking-[0.14em] text-[var(--sig-green)]">MASTER</span>
              <div className="flex-1" />
              <span className="text-[7.5px] tracking-widest text-[var(--console-text-faint)]">MAIN MIX BUS</span>
            </div>
            <div className="p-3 flex flex-col gap-3">
              <div className="flex items-end gap-3">
                <div className="flex gap-2.5 shrink-0">
                  <div className="flex flex-col items-center gap-1">
                    <span className="console-num text-[12px] font-bold text-[var(--sig-green)]">{dbLabel(o.get(`bus:MAIN:fader`, main.fader))}</span>
                    <div className="flex gap-1.5">
                      <div className="flex flex-col items-center gap-1">
                        <span className="console-label" style={{ fontSize: 6.5 }}>L</span>
                        <Meter metersRef={rc.metersRef} index={-1} vertical length={120} />
                      </div>
                      <div className="flex flex-col items-center gap-1">
                        <span className="console-label" style={{ fontSize: 6.5 }}>R</span>
                        <Meter metersRef={rc.metersRef} index={-2} vertical length={120} />
                      </div>
                      <div className="flex flex-col items-center justify-end gap-1">
                        <span className="console-label" style={{ fontSize: 7 }}>MAIN</span>
                        <div className="w-3.5 h-[120px] rounded-md border" style={{ borderColor: "var(--console-border)" }} />
                      </div>
                    </div>
                  </div>
                </div>
                <div className="flex-1 flex flex-col gap-2.5 min-w-0">
                  <TBtn
                    label={o.get(`bus:MAIN:mute`, main.mute) ? "MAIN MUTED" : "MAIN MIX ON"}
                    color="red"
                    active={o.get(`bus:MAIN:mute`, main.mute)}
                    disabled={ro}
                    title="Main bus mute"
                    onClick={() => send({ type: "bus.mute", bus: "MAIN", on: !main.mute }, `bus:MAIN:mute`, !main.mute)}
                  />
                  <TouchSlider
                    label="MAIN FADER"
                    value={o.get(`bus:MAIN:fader`, main.fader)}
                    min={-60}
                    max={10}
                    disabled={ro}
                    color="var(--sig-green)"
                    onChange={(v) => send({ type: "bus.fader", bus: "MAIN", v }, `bus:MAIN:fader`, v)}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <TBtn label="MUTE ALL" color="red" disabled={ro}
                  title="Emergency — mute every channel on the console"
                  onClick={() => send({ type: "muteAll", on: true })} />
                <TBtn label="CLEAR SOLO" color="yellow" disabled={ro}
                  title="Release every solo on the console"
                  onClick={() => send({ type: "clearSolo" })} />
              </div>
            </div>
          </section>
        )}
        </div>
      </main>

      {/* ── always-visible safe-area footer ────────────────────────────────────────── */}
      <footer className="shrink-0 border-t border-[var(--console-border)] px-3.5 py-2.5 pb-[max(10px,env(safe-area-inset-bottom))] flex items-center gap-2" style={{ background: "rgba(11,13,17,0.94)", backdropFilter: "blur(8px)" }}>
        <LinkDot ok />
        <span className="text-[8px] tracking-[0.14em] text-[var(--console-text-dim)] truncate flex-1">
          {ro ? "READ-ONLY — the console locked this phone" : "LIVE CONTROL — every move is validated & audited on the console"}
        </span>
        <span className="console-num text-[8px] text-[var(--console-text-faint)]">
          {rc.latencyMs != null ? `${rc.latencyMs}MS` : ""}
        </span>
        <button
          onClick={() => { if (confirm("Disconnect from the console?")) rc.disconnect(); }}
          className="text-[var(--console-text-faint)] active:scale-95 transition-transform p-1.5"
          aria-label="Disconnect"
          title="Disconnect this phone"
        >
          <RefreshCw size={13} />
        </button>
      </footer>
    </div>
  );
}
