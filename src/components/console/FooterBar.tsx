"use client";
/**
 * Sticky footer — system pushbuttons (MUTE ALL / CLEAR SOLO / FLAT MAIN EQ),
 * log ticker and engine counters. Physical bezel-button styling.
 */
import { AlertTriangle, Info, ScrollText } from "lucide-react";
import { useConsole } from "@/store/consoleStore";
import { useEngineStats } from "./hooks/useEngineStats";

export default function FooterBar() {
  const logs = useConsole((s) => s.logs);
  const engineStarted = useConsole((s) => s.engineStarted);
  const syncRevision = useConsole((s) => s.syncRevision);
  const allMuted = useConsole((s) => s.channels.length > 0 && s.channels.every((c) => c.mute));
  const anySolo = useConsole((s) => s.channels.some((c) => c.solo));
  const monitorMuted = useConsole((s) => s.monitorMuted);
  const last = logs[logs.length - 1];
  const stats = useEngineStats(true);
  const errCount = logs.filter((l) => l.level === "error").length;
  const warnCount = logs.filter((l) => l.level === "warn").length;

  const levelColor =
    last?.level === "error"
      ? "var(--console-red)"
      : last?.level === "warn"
        ? "var(--sig-warn)"
        : "var(--console-text-dim)";

  const flatMainEq = () => {
    const s = useConsole.getState();
    const inst = s.geqInstances.find((g) => g.id === s.master.masterGeqId);
    if (inst) {
      s.setGeqBands(inst.id, new Array(31).fill(0));
      s.pushLog("warn", "system", `MAIN 31-BAND EQ flattened (${inst.name})`);
    }
  };

  return (
    <footer className="mt-auto shrink-0 h-9 border-t border-[var(--console-border)] bg-[var(--console-panel)] flex items-center gap-3 px-3">
      {/* system buttons */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          className={`bezel-btn danger ${allMuted ? "!text-[var(--console-red)]" : ""}`}
          onClick={() => useConsole.getState().muteAll(!allMuted)}
          title="Mute / unmute every input channel"
        >
          {allMuted ? "RELEASE ALL" : "MUTE ALL"}
        </button>
        <button
          className={`bezel-btn ${monitorMuted ? "go" : "danger"} ${monitorMuted ? "!text-[var(--console-red)]" : ""}`}
          onClick={() => useConsole.getState().setMonitorMuted(!monitorMuted)}
          title="Silence the LOCAL monitor leg (speakers) — breaks mic loopback/feedback without touching faders, output feeds or OBS"
        >
          {monitorMuted ? "MONITOR MUTED" : "MONITOR MUTE"}
        </button>
        <button
          className="bezel-btn"
          onClick={() => useConsole.getState().clearSolo()}
          disabled={!anySolo}
          style={{ opacity: anySolo ? 1 : 0.4, cursor: anySolo ? "pointer" : "default" }}
          title="Clear all solo states"
        >
          CLEAR SOLO
        </button>
        <button className="bezel-btn go" onClick={flatMainEq} title="Flatten the master 31-band EQ">
          FLAT MAIN EQ
        </button>
      </div>

      <div className="w-px h-5 bg-[var(--console-border)] shrink-0" />

      {/* log ticker */}
      <div className="flex items-center gap-1.5 text-[var(--console-text-faint)] shrink-0">
        <ScrollText size={11} />
        <span className="console-label hidden sm:inline">LOG</span>
      </div>
      <div className="flex-1 min-w-0 flex items-center gap-2 text-[10px] console-num truncate" style={{ color: levelColor }}>
        {last ? (
          <>
            <span className="text-[var(--console-text-faint)] shrink-0">{new Date(last.ts).toLocaleTimeString()}</span>
            <span className="shrink-0 uppercase" style={{ color: levelColor }}>[{last.source}]</span>
            <span className="truncate">{last.message}</span>
          </>
        ) : (
          <span className="text-[var(--console-text-faint)]">No events</span>
        )}
      </div>

      {/* counters */}
      <div className="hidden md:flex items-center gap-3 text-[9px] console-num text-[var(--console-text-faint)] shrink-0">
        {warnCount > 0 && (
          <span className="flex items-center gap-1 text-[var(--sig-warn)]">
            <AlertTriangle size={10} /> {warnCount}
          </span>
        )}
        {errCount > 0 && <span className="text-[var(--console-red)]">{errCount} ERR</span>}
        <span className="flex items-center gap-1">
          <Info size={10} /> r{syncRevision}
        </span>
        <span>{engineStarted ? `${stats.nodeCount} NODES` : "ENGINE OFF"}</span>
        <span className="text-[var(--console-text-faint)]">ONE ENGINE · ONE GRAPH</span>
      </div>
    </footer>
  );
}
