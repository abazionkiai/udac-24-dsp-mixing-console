"use client";
/**
 * Top system bar — console front panel: brand block, engine state pill,
 * compact telemetry, live digital clock, sync pills.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { MonitorCheck, Power, RadioTower, Users } from "lucide-react";
import { useConsole } from "@/store/consoleStore";
import { useEngineStats } from "./hooks/useEngineStats";
import { LED } from "./controls";
import { Pill } from "./rack";
import { UdacMark } from "./UdacMark";
import type { PresenceEntry } from "./hooks/useConsoleSync";
import type { RemoteHostState } from "./hooks/useRemoteHost";
import RemoteControlPanel from "./RemoteControlPanel";

export default function TopBar({
  syncConnected,
  presence,
  latencyMs,
  remote,
}: {
  syncConnected: boolean;
  presence: PresenceEntry[];
  latencyMs: number | null;
  remote: RemoteHostState;
}) {
  const engineStarted = useConsole((s) => s.engineStarted);
  const startEngine = useConsole((s) => s.startEngine);
  const stopEngine = useConsole((s) => s.stopEngine);
  const activeScene = useConsole((s) => s.activeSceneName);
  const stats = useEngineStats(true);
  const [clock, setClock] = useState("");
  /** true when running inside the UDAC desktop shell (Electron preload flag) */
  const desktop = useSyncExternalStore(
    () => () => {},
    () => !!(window as unknown as { udacDesktop?: { isDesktop?: boolean } }).udacDesktop?.isDesktop,
    () => false
  );

  useEffect(() => {
    const tick = () =>
      setClock(
        new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
      );
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <header className="console-header shrink-0 border-b border-[var(--console-border)]">
      <div className="h-12 px-3 flex items-center gap-3">
        {/* brand block — the SAME mark used as the app icon everywhere */}
        <div className="flex items-center gap-2.5 pr-3 border-r border-[var(--console-border)]">
          <div className="w-7 h-7 flex items-center justify-center" title="UDAC — Universal Digital Audio Console">
            <UdacMark size={26} />
          </div>
          <div className="leading-none">
            <div className="text-[12px] font-bold tracking-[0.2em] text-[var(--console-text)]">
              UDAC <span className="text-[var(--sig-green)]">·</span> AUDIO DSP ENGINE
            </div>
            <div className="text-[7.5px] tracking-[0.16em] text-[var(--console-text-faint)] mt-1">
              UNIVERSAL DIGITAL CONSOLE — LIVE SOUND SYSTEM
            </div>
          </div>
          {desktop && (
            <div
              className="flex items-center gap-1 h-6 px-2 rounded-sm border border-[var(--console-green-dim)] text-[8px] font-bold tracking-widest text-[var(--console-green)] bg-[var(--console-green)]/10"
              title="Running as the UDAC Windows desktop application — bundled engine, no browser required"
            >
              <MonitorCheck size={10} /> DESKTOP APP
            </div>
          )}
        </div>

        {/* engine pill */}
        <button
          onClick={() => (engineStarted ? stopEngine() : void startEngine())}
          title={engineStarted ? "Stop audio engine" : "Start audio engine (requires user gesture)"}
          aria-label="Toggle audio engine"
        >
          {engineStarted ? (
            <Pill state="active" label="ENGINE RUNNING" />
          ) : (
            <Pill state="warning" label="START ENGINE" blink />
          )}
        </button>

        {/* telemetry cluster */}
        <div className="hidden md:flex items-center gap-2 ml-1">
          <Stat label="RATE" value={engineStarted ? `${(stats.sampleRate / 1000).toFixed(1)}k` : "—"} />
          <Stat
            label="LATENCY"
            value={engineStarted && stats.baseLatencyMs != null ? `${stats.baseLatencyMs.toFixed(1)}ms` : "—"}
          />
          <Stat
            label="STABILITY"
            value={engineStarted && stats.stabilityPct != null ? `${stats.stabilityPct.toFixed(1)}%` : "—"}
            tone={stats.stabilityPct != null && stats.stabilityPct < 99 ? "warn" : "ok"}
          />
          <Stat
            label="XRUNS"
            value={engineStarted ? String(stats.xruns) : "—"}
            tone={stats.xruns > 0 ? "warn" : "ok"}
          />
          <Stat label="DSP NODES" value={engineStarted ? String(stats.nodeCount) : "—"} />
        </div>

        {/* scene + context */}
        <div className="hidden lg:flex items-center gap-2">
          <div className="px-2.5 h-8 well flex items-center gap-2">
            <span className="console-label">SCENE</span>
            <span className="text-[10px] console-num text-[var(--sig-cyan)]">{activeScene.toUpperCase()}</span>
          </div>
        </div>

        <div className="flex-1" />

        {/* sync + presence */}
        <div className="flex items-center gap-2.5 text-[var(--console-text-dim)]">
          {syncConnected ? (
            <Pill state="active" label={`SYNCED${latencyMs != null ? ` ${latencyMs}MS` : ""}`} />
          ) : (
            <Pill state="off" label="LOCAL" />
          )}
          <div className="flex items-center gap-1.5" title={`${presence.length} synchronized console workspace(s)`}>
            <Users size={12} />
            <span className="console-num text-[9px]">{presence.length}</span>
          </div>
          <RadioTower size={12} className={syncConnected ? "text-[var(--sig-green)]" : "text-[var(--console-text-faint)]"} />
          {/* phone remote — pairing code + connected phones + read-only policy */}
          <RemoteControlPanel remote={remote} />
        </div>

        {/* digital clock */}
        <div className="pl-3 border-l border-[var(--console-border)] flex items-center gap-2">
          <Power size={12} className={engineStarted ? "text-[var(--sig-green)]" : "text-[var(--console-text-faint)]"} />
          <div className="lcd-big text-[17px] tracking-[0.08em]">{clock || "--:--:--"}</div>
          <div className="flex items-center gap-1">
            <LED on={engineStarted} color="green" size={6} />
          </div>
        </div>
      </div>
    </header>
  );
}

function Stat({ label, value, tone = "neutral" }: { label: string; value: string; tone?: "neutral" | "ok" | "warn" }) {
  const toneColor =
    tone === "ok"
      ? "var(--sig-green)"
      : tone === "warn"
        ? "var(--sig-warn)"
        : "var(--console-text)";
  return (
    <div className="well px-2 h-8 flex flex-col justify-center leading-none" style={{ boxShadow: "none" }}>
      <span className="console-label" style={{ fontSize: 7 }}>{label}</span>
      <span className="console-num text-[10px] mt-0.5" style={{ color: toneColor }}>{value}</span>
    </div>
  );
}
