"use client";
/**
 * OUTPUTS — logical output patch panel, hardware endpoint assignment,
 * monitor selection, master trim.
 */
import { Plus, RefreshCw, Speaker, Trash2, Cable } from "lucide-react";
import { getEngine } from "@/lib/engine/client";
import { useConsole } from "@/store/consoleStore";
import { Knob, LevelMeter, IlluminatedButton, LED, ToggleSwitch } from "@/components/console/controls";

export default function OutputsWorkspace() {
  const outputs = useConsole((s) => s.outputs);
  const master = useConsole((s) => s.master);
  const buses = useConsole((s) => s.buses);
  const crossover = useConsole((s) => s.crossover);
  const channels = useConsole((s) => s.channels);
  const availableOutputs = useConsole((s) => s.availableOutputs);
  const outputSinkSupported = useConsole((s) => s.outputSinkSupported);
  const engineStarted = useConsole((s) => s.engineStarted);

  // monitor patch points derived from live console state (bus list + crossover bands + sub path)
  const monitorOptions = [
    { id: "MAIN", label: "MAIN (full-range)" },
    ...buses.filter((b) => b.id !== "MAIN").map((b) => ({ id: b.id, label: `${b.id} · ${b.name}` })),
    ...(crossover.enabled
      ? Array.from({ length: crossover.ways }, (_, i) => ({ id: `BAND:${i}`, label: `CROSSOVER BAND ${i + 1}` }))
      : []),
    ...(crossover.sub?.enabled ? [{ id: "SUB", label: "SUBWOOFER (L+R mono)" }] : []),
  ];

  return (
    <div className="p-3 space-y-3 h-full flex flex-col">
      <div className="console-panel h-11 px-3 flex items-center gap-3 shrink-0">
        <Speaker size={13} className="text-[var(--console-amber)]" />
        <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-amber)]">OUTPUTS · PATCH & GAIN</span>
        <span className="console-label hidden lg:inline">{outputs.length} LOGICAL OUTPUTS · MONITOR: {master.monitorSource}</span>
        <div className="flex-1" />
        <button
          onClick={() => void useConsole.getState().refreshOutputs()}
          className="h-7 px-2.5 rounded-sm border border-[var(--console-amber-dim)] text-[9px] tracking-widest text-[var(--console-amber)] hover:bg-[var(--console-amber)]/10 flex items-center gap-1"
          title="Scan the system for audio output devices"
        >
          <RefreshCw size={11} /> SCAN OUTPUTS
        </button>
        <button
          onClick={() => useConsole.getState().addOutput()}
          className="h-7 px-2.5 rounded-sm border border-[var(--console-border)] text-[9px] tracking-widest text-[var(--console-text-dim)] hover:text-[var(--console-amber)] flex items-center gap-1"
        >
          <Plus size={11} /> OUTPUT
        </button>
      </div>

      {/* output cards — capped scroll zone: the screen never grows, cards
          scroll inside their pane (standard console list behavior) */}
      <div className="flex-1 min-h-0 overflow-y-auto console-scroll pr-1">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {outputs.map((o) => (
          <div key={o.id} className="console-panel p-3 space-y-2">
            <div className="flex items-center justify-between border-b border-[var(--console-border)] pb-2">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold tracking-widest text-[var(--console-amber)]">{o.name.toUpperCase()}</span>
                {/* chain summary — the patched module lineup */}
                <span className="text-[8px] console-num text-[var(--console-text-faint)] truncate" title={
                  o.chain.length
                    ? o.chain
                        .map((m) =>
                          m.kind === "eq"
                            ? "EQ"
                            : m.kind === "delay"
                              ? `DELAY ${m.delayMs.toFixed(0)}ms`
                              : m.kind === "gain"
                                ? `GAIN ${m.gainDb >= 0 ? "+" : ""}${m.gainDb.toFixed(1)}dB`
                                : `LIMITER ${m.thresholdDb.toFixed(0)}dB`
                        )
                        .join(" → ")
                    : "direct — no modules patched"
                }>
                  {o.chain.length ? `◇ ${o.chain.length} MODULE${o.chain.length > 1 ? "S" : ""}` : "◇ DIRECT"}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    useConsole.getState().selectOutput(o.id);
                    useConsole.getState().setWorkspace("routing");
                  }}
                  className="h-6 px-2 rounded-sm border border-[var(--console-amber-dim)] text-[8px] font-bold tracking-wider text-[var(--console-amber)] hover:bg-[var(--console-amber)]/10 flex items-center gap-1"
                  title="Open this output in the SIGNAL PATH PATCHER (ROUTING)"
                >
                  <Cable size={10} /> PATCH
                </button>
                <button
                  onClick={() => useConsole.getState().removeOutput(o.id)}
                  className="text-[var(--console-text-faint)] hover:text-[var(--console-red)]"
                  aria-label={`Remove ${o.name}`}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={o.source}
                onChange={(e) => useConsole.getState().updateOutput(o.id, { source: e.target.value })}
                className="flex-1 h-7 bg-[var(--console-inset)] border border-[var(--console-border)] rounded-sm px-2 text-[9px] text-[var(--console-text-dim)] outline-none focus:border-[var(--console-amber-dim)]"
              >
                <option value="MAIN">MAIN (full-range)</option>
                {buses.filter((b) => b.id !== "MAIN").map((b) => (
                  <option key={b.id} value={b.id}>{b.id} · {b.name}</option>
                ))}
                {channels.filter((c) => c.inputClass === "di" && c.diThruOn).map((c) => (
                  <option key={`THRU:${c.id}`} value={`THRU:${c.id}`}>
                    DI THRU · {c.name} ({c.id.toUpperCase()}) — pre-DI instrument feed
                  </option>
                ))}
                {Array.from({ length: crossover.enabled ? crossover.ways : 0 }).map((_, i) => (
                  <option key={i} value={`BAND:${i}`}>BAND {i + 1} (crossover)</option>
                ))}
                {crossover.sub?.enabled && (
                  <option value="SUB">SUB · SUBWOOFER (L+R mono)</option>
                )}
              </select>
              <LevelMeter getLevel={() => getEngine().getOutputLevel(o.id)} orientation="horizontal" height={12} width={90} showHold={false} />
            </div>
            <div className="flex items-center gap-2">
              <span className="console-label w-[86px] shrink-0">HW ENDPOINT</span>
              <select
                value={o.hwDeviceId ?? ""}
                onChange={(e) => useConsole.getState().assignOutputDevice(o.id, e.target.value || null)}
                className="flex-1 h-7 bg-[var(--console-inset)] border border-[var(--console-border)] rounded-sm px-2 text-[9px] text-[var(--console-text-dim)] outline-none focus:border-[var(--console-amber-dim)] truncate"
                title="Assign a scanned hardware output device to this logical output"
              >
                <option value="">UNASSIGNED — OPEN (INACTIVE)</option>
                {availableOutputs.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>{d.label}</option>
                ))}
              </select>
              <LED
                on={!!o.hwDeviceId && engineStarted && outputSinkSupported}
                color={o.hwDeviceId ? "green" : "amber"}
                size={5}
              />
            </div>
            <p className="text-[8px] console-num leading-relaxed">
              {!o.hwDeviceId ? (
                <span className="text-[var(--console-text-faint)]">OPEN — no hardware feed. Assign a scanned endpoint to drive it.</span>
              ) : !outputSinkSupported ? (
                <span className="text-[var(--console-red)]">UNSUPPORTED BROWSER — endpoint routing needs desktop Chrome/Edge</span>
              ) : !engineStarted ? (
                <span className="text-[var(--console-amber)]">STAGED → {o.hwLabel ?? o.hwDeviceId} — starts with the engine</span>
              ) : (
                <span className="text-[var(--console-green)]">FEED ACTIVE → {o.hwLabel ?? o.hwDeviceId}</span>
              )}
            </p>
            <div className="flex items-center gap-3">
              <Knob
                size="sm"
                label="GAIN"
                unit="dB"
                value={o.gain}
                min={-40}
                max={6}
                defaultValue={0}
                bipolar
                onChange={(v) => useConsole.getState().updateOutput(o.id, { gain: v })}
                fmt={(v) => v.toFixed(1)}
              />
              <Knob
                size="sm"
                label="DELAY"
                unit="ms"
                value={o.delayMs}
                min={0}
                max={200}
                defaultValue={0}
                onChange={(v) => useConsole.getState().updateOutput(o.id, { delayMs: Math.round(v) })}
                fmt={(v) => v.toFixed(0)}
              />
              <div className="flex flex-col gap-2 ml-auto">
                <ToggleSwitch on={o.invert} onToggle={(v) => useConsole.getState().updateOutput(o.id, { invert: v })} label="Ø" color="amber" />
                <IlluminatedButton
                  label="MUTE"
                  size="xs"
                  color="red"
                  active={o.mute}
                  onClick={() => useConsole.getState().updateOutput(o.id, { mute: !o.mute })}
                />
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="console-panel p-3">
        <span className="console-label">MONITOR / SPEAKER FEED</span>
        <div className="flex items-center gap-3 mt-2 flex-wrap">
          {monitorOptions.map((s) => (
            <button
              key={s.id}
              onClick={() => useConsole.getState().updateMaster({ monitorSource: s.id })}
              className={`h-7 px-3 rounded-sm border text-[9px] tracking-wider ${
                master.monitorSource === s.id
                  ? "border-[var(--console-green-dim)] text-[var(--console-green)] bg-[var(--console-green)]/10"
                  : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:text-[var(--console-text)]"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
        <p className="text-[8.5px] text-[var(--console-text-faint)] mt-2 leading-relaxed">
          The MONITOR source follows the engine&apos;s monitor path (routed in DEVICES).
          Each logical output above drives its own assigned hardware endpoint
          simultaneously — unassigned outputs stay open and silent. Output devices
          are discovered by the SCAN OUTPUTS / device scan, never assumed.
        </p>
      </div>
      </div>
    </div>
  );
}
