"use client";
/**
 * ▸ INPUT TAB BAR — THE TOP OF EVERYTHING.
 *
 * The console's input selector, exactly like the top row of a real surface:
 * ONE well-labeled tab per input (status LED · CH n · name · MUTE/SOLO/CUE
 * badges · live micro-meter). Picking a tab hands that input the one shared
 * PREAMP and the one reusable CHANNEL STRIP — nothing is duplicated per
 * channel.
 *
 * Shared by the LIVE console and the Overview dashboard so both surfaces
 * select inputs with the identical, well-labeled tabs.
 */
import { useEffect, useRef, type ReactNode } from "react";
import { Plus, RefreshCw } from "lucide-react";
import { getEngine } from "@/lib/engine/client";
import { useConsole } from "@/store/consoleStore";
import type { ChannelCfg } from "@/lib/consoleTypes";
import { LED } from "@/components/console/controls";

interface InputTabBarProps {
  /** module header title — defaults to the overview wording */
  title?: string;
  /** short law line next to the title */
  hint?: string;
  /** extra status chips (scene, solo, engine…) injected into the header */
  status?: ReactNode;
}

export default function InputTabBar({ title, hint, status }: InputTabBarProps) {
  const channels = useConsole((s) => s.channels);
  const selectedId = useConsole((s) => s.selectedChannel);
  const pinnedTo = useConsole((s) => s.preampPinnedTo);
  const monitorSource = useConsole((s) => s.master.monitorSource);
  const addChannel = useConsole((s) => s.addChannel);
  const refreshInputs = useConsole((s) => s.refreshInputs);

  const boundId = pinnedTo ?? selectedId;

  /** an explicit pick on a tab always rebinds — unpin first, then select */
  const pick = (c: ChannelCfg) => {
    const st = useConsole.getState();
    if (st.preampPinnedTo) st.togglePreampPin();
    st.selectChannel(c.id);
  };

  return (
    <section className="module console-texture" role="region" aria-label="Input selector">
      <div className="h-8 px-3 flex items-center gap-3 border-b border-[var(--console-border)]">
        <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-amber)] whitespace-nowrap">
          {title ?? "INPUT STAGE · SELECT"}
        </span>
        <span className="text-[8px] tracking-widest text-[var(--console-text-faint)] hidden lg:inline whitespace-nowrap">
          {hint ?? "ONE PREAMP · ONE STRIP — SELECTING AN INPUT TAKES OVER BOTH"}
        </span>
        {status}
        <div className="flex-1" />
        <span className="console-num text-[8px] text-[var(--console-text-faint)] whitespace-nowrap">
          {channels.length} / 32 CH
        </span>
        <button
          className="bezel-btn go"
          onClick={addChannel}
          title="Add a new open input channel — patch a live source, generator or file on it in DEVICES or the channel surface"
        >
          <Plus size={10} /> ADD INPUT
        </button>
        <button
          className="bezel-btn"
          onClick={() => void refreshInputs(true)}
          title="Re-scan hardware input devices (requests capture permission if needed)"
        >
          <RefreshCw size={10} /> SYNC
        </button>
      </div>
      <div className="p-1.5 flex items-stretch gap-1.5 overflow-x-auto console-scroll" role="tablist" aria-label="Input channels">
        {channels.map((c) => (
          <InputTab
            key={c.id}
            ch={c}
            selected={c.id === boundId}
            cued={monitorSource === `PFL:${c.id}`}
            onPick={() => pick(c)}
          />
        ))}
        {channels.length === 0 && (
          <div className="flex-1 flex items-center justify-center gap-3 py-2">
            <span className="text-[9px] text-[var(--console-text-faint)]">
              No inputs yet — scan the hardware or add an open channel
            </span>
            <button className="bezel-btn go" onClick={() => void refreshInputs(true)}>
              SCAN INPUTS
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
/** One well-labeled input tab — the console's top-row channel selector. */
function InputTab({
  ch,
  selected,
  cued,
  onPick,
}: {
  ch: ChannelCfg;
  selected: boolean;
  cued: boolean;
  onPick: () => void;
}) {
  return (
    <button
      role="tab"
      aria-selected={selected}
      aria-label={`Select input ${ch.name}`}
      onClick={onPick}
      className={`shrink-0 w-[132px] rounded-md border p-1.5 flex flex-col gap-1 text-left transition-all duration-100 ${
        selected ? "" : "hover:border-[var(--console-border-hi)]"
      }`}
      style={{
        borderColor: selected ? ch.color : "var(--console-border)",
        background: selected ? `${ch.color}16` : "var(--console-panel)",
        boxShadow: selected ? `0 0 12px ${ch.color}30, inset 0 0 12px ${ch.color}10` : undefined,
      }}
      title={`Select ${ch.name} (${ch.id.toUpperCase()}) — the preamp and channel strip switch to this input's own settings`}
    >
      <div className="flex items-center gap-1.5">
        <span
          className="w-2 h-2 rounded-full shrink-0"
          style={{
            background: selected ? ch.color : "#3a4150",
            boxShadow: selected ? `0 0 7px ${ch.color}` : undefined,
          }}
        />
        <span
          className="text-[8px] console-num font-bold tracking-wider shrink-0"
          style={{ color: selected ? ch.color : "var(--console-text-dim)" }}
        >
          {ch.id.replace("ch", "CH ")}
        </span>
        <div className="flex-1" />
        {cued && (
          <span className="text-[6px] font-bold tracking-widest px-1 rounded-sm text-[var(--console-amber)] border border-[var(--console-amber)]/40 bg-[var(--console-amber)]/10 shrink-0">
            CUE
          </span>
        )}
        <LED
          on={ch.source !== "open"}
          color={ch.source === "live" ? "green" : "amber"}
          size={4}
          title={ch.source === "live" ? "Live hardware capture" : ch.source === "open" ? "Open — no source" : "Generator or file source"}
        />
      </div>
      <span
        className="text-[9px] font-semibold truncate"
        style={{ color: selected ? "var(--console-text)" : "var(--console-text-dim)" }}
      >
        {ch.name.toUpperCase()}
      </span>
      <div className="flex items-center gap-1">
        {ch.mute && (
          <span className="text-[6px] font-bold tracking-wider px-1 rounded-sm text-[var(--console-red)] border border-[var(--console-red)]/30 bg-[var(--console-red)]/10">
            MUTE
          </span>
        )}
        {ch.solo && (
          <span className="text-[6px] font-bold tracking-wider px-1 rounded-sm text-[var(--console-yellow)] border border-[var(--console-yellow)]/30 bg-[var(--console-yellow)]/10">
            SOLO
          </span>
        )}
        {ch.mainOn === false && (
          <span className="text-[6px] font-bold tracking-wider px-1 rounded-sm text-[var(--console-text-faint)] border border-[var(--console-border)]">
            NO MAIN
          </span>
        )}
        <div className="flex-1" />
        <MicroLevel chId={ch.id} />
      </div>
    </button>
  );
}

/** micro live-level bar with clip latch for the input tabs (rAF → DOM) */
export function MicroLevel({ chId }: { chId: string }) {
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    let alive = true;
    const clip = { until: 0 };
    const loop = () => {
      if (!alive) return;
      const bar = barRef.current;
      if (bar) {
        const p = getEngine().getChannelLevel(chId).peak;
        if (p >= 0.985) clip.until = performance.now() + 1500;
        const clipped = performance.now() < clip.until;
        const db = 20 * Math.log10(Math.max(p, 1e-4));
        const frac = Math.max(0, Math.min(1, (db + 60) / 66));
        bar.style.width = `${frac * 100}%`;
        bar.style.background = clipped ? "var(--console-red)" : frac > 0.86 ? "var(--sig-warn)" : "var(--sig-green)";
        bar.style.boxShadow =
          frac > 0.03 ? `0 0 5px ${clipped ? "var(--console-red)" : "var(--sig-green-glow)"}` : "none";
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [chId]);
  return (
    <div className="w-8 h-[3px] rounded-full overflow-hidden shrink-0" style={{ background: "#1a2530" }} aria-hidden="true">
      <div ref={barRef} className="h-full rounded-full" style={{ width: "0%", background: "var(--sig-green)" }} />
    </div>
  );
}
