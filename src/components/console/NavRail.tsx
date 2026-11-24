"use client";
/**
 * Left navigation rail — the console workspace switch.
 * Every workspace is a synchronized view of the same engine + state model.
 */
import {
  Activity,
  BrainCircuit,
  CircuitBoard,
  Crosshair,
  Gauge,
  HardDrive,
  Layers,
  Radio,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Speaker,
  Waves,
  ArrowLeftRight,
  AudioWaveform,
} from "lucide-react";
import { WORKSPACES, type WorkspaceId } from "@/lib/consoleTypes";
import { useConsole } from "@/store/consoleStore";
import { UdacMark } from "./UdacMark";

const ICONS: Record<WorkspaceId, React.ComponentType<{ size?: number; className?: string }>> = {
  overview: Gauge,
  console: SlidersHorizontal,
  channel: Layers,
  geq: AudioWaveform,
  dynamics: Activity,
  intelligence: BrainCircuit,
  restore: RotateCcw,
  routing: ArrowLeftRight,
  crossover: Crosshair,
  analyzer: Waves,
  outputs: Speaker,
  devices: HardDrive,
  obs: Radio,
  scenes: Save,
  hardware: CircuitBoard,
};

export default function NavRail() {
  const workspace = useConsole((s) => s.workspace);
  const setWorkspace = useConsole((s) => s.setWorkspace);
  const engineStarted = useConsole((s) => s.engineStarted);

  return (
    <nav
      aria-label="Console workspaces"
      className="shrink-0 w-[64px] border-r border-[var(--console-border)] bg-[var(--console-panel)] flex flex-col"
    >
      <div className="flex-1 overflow-y-auto console-scroll py-2">
        {WORKSPACES.map((w) => {
          const Icon = ICONS[w.id];
          const active = workspace === w.id;
          return (
            <button
              key={w.id}
              onClick={() => setWorkspace(w.id)}
              title={w.hint}
              aria-current={active ? "page" : undefined}
              className={`w-full flex flex-col items-center gap-1 py-2.5 mb-0.5 border-l-2 transition-colors ${
                active
                  ? "border-[var(--console-amber)] bg-[var(--console-panel-3)] text-[var(--console-amber)] shadow-[inset_0_0_12px_rgba(82,217,53,0.14)]"
                  : "border-transparent text-[#93a0ad] hover:text-[var(--console-text)] hover:bg-[var(--console-panel-2)]"
              }`}
            >
              <Icon size={18} />
              <span
                className="text-[7.5px] tracking-[0.08em] font-bold text-center leading-tight px-1"
                style={active ? { textShadow: "0 0 8px var(--sig-green-glow)" } : undefined}
              >
                {w.label.split(" ")[0].toUpperCase()}
              </span>
            </button>
          );
        })}
      </div>
      <div className="p-2 border-t border-[var(--console-border)] flex flex-col items-center gap-1">
        <div className="w-1.5 h-1.5 rounded-full" style={{ background: engineStarted ? "var(--console-green)" : "#3a4150" }} />
        <span className="text-[7px] text-[var(--console-text-faint)] tracking-widest">ENGINE</span>
        <div className="mt-1" title="UDAC — one engine, one graph">
          <UdacMark size={22} />
        </div>
        <span className="text-[7px] text-[var(--console-text-faint)] tracking-widest mt-0.5">v1.0</span>
      </div>
    </nav>
  );
}
