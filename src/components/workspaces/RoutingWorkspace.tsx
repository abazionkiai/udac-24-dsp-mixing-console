"use client";
/**
 * ROUTING — the digital patchbay.
 *
 * SIGNAL PATH PATCHER: the operator joins real processing modules with
 * virtual patch cables exactly like physical gear — an EQ feeds a
 * crossover, the crossover's band feeds the next module, and the chain
 * lands on a logical output mapped to a hardware endpoint. Every module
 * is genuine DSP in the live engine (never a mock).
 *
 * Below: channel→bus send matrix, the signal trace engine, and the
 * authoritative master graph — all derived from the same state model.
 */
import { Fragment, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  Cable,
  ChevronLeft,
  ChevronRight,
  Plus,
  Route,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { buildGraph, forwardTrace, reverseTrace, type GraphNode } from "@/lib/graph/graph";
import { useConsole } from "@/store/consoleStore";
import type { PatchModule } from "@/lib/consoleTypes";
import { Knob, IlluminatedButton, LevelMeter, ToggleSwitch, LED } from "@/components/console/controls";
import { getEngine } from "@/lib/engine/client";

export default function RoutingWorkspace() {
  const channels = useConsole((s) => s.channels);
  const buses = useConsole((s) => s.buses);
  const geqInstances = useConsole((s) => s.geqInstances);
  const crossover = useConsole((s) => s.crossover);
  const master = useConsole((s) => s.master);
  const outputs = useConsole((s) => s.outputs);
  const intelligence = useConsole((s) => s.intelligence);
  const broadcastDsp = useConsole((s) => s.broadcastDsp);
  const update = useConsole((s) => s.updateChannel);
  const [traceNode, setTraceNode] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  const cfg = useMemo(
    () => ({ channels, buses, geqInstances, crossover, master, outputs, intelligence, broadcastDsp }),
    [channels, buses, geqInstances, crossover, master, outputs, intelligence, broadcastDsp]
  );
  const graph = useMemo(() => buildGraph(cfg), [cfg]);
  const node = traceNode ? graph.nodes.find((n) => n.id === traceNode) : null;
  const fwd = node ? forwardTrace(cfg, node.id) : [];
  const rev = node ? reverseTrace(cfg, node.id) : [];

  const filteredChannels = channels.filter(
    (c) => !filter || c.name.toLowerCase().includes(filter.toLowerCase())
  );
  const auxBuses = buses.filter((b) => b.id !== "MAIN");

  return (
    <div className="p-3 space-y-3">
      <div className="console-panel h-11 px-3 flex items-center gap-3">
        <ArrowLeftRight size={13} className="text-[var(--console-amber)]" />
        <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-amber)]">ROUTING · PATCHBAY</span>
        <span className="console-label hidden lg:inline">
          {graph.edges.filter((e) => e.active).length} ACTIVE · {graph.edges.length} TOTAL CONNECTIONS
        </span>
        <div className="flex-1" />
        <div className="flex items-center gap-1.5">
          <Search size={11} className="text-[var(--console-text-faint)]" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="filter channels…"
            className="h-7 w-44 bg-[var(--console-inset)] border border-[var(--console-border)] rounded-sm px-2 text-[10px] console-num text-[var(--console-text)] placeholder:text-[var(--console-text-faint)] outline-none focus:border-[var(--console-amber-dim)]"
          />
        </div>
      </div>

      {/* ---- SIGNAL PATH PATCHER ------------------------------------------ */}
      <SignalPathPatcher />

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        {/* send matrix */}
        <div className="console-panel p-3">
          <div className="flex items-center justify-between mb-2">
            <span className="console-label">CHANNEL → BUS SEND MATRIX (POST-FADER)</span>
            <span className="console-label">CLICK: 0 dB / OFF · SHIFT-CLICK: -6 dB</span>
          </div>
          <div className="overflow-x-auto console-scroll">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th className="console-label text-left pb-2 pr-2 sticky left-0 bg-[var(--console-panel)]">CHANNEL</th>
                  <th className="console-label pb-2 px-1">MAIN</th>
                  {auxBuses.map((b) => (
                    <th key={b.id} className="console-label pb-2 px-1" title={b.name}>
                      {b.id}
                    </th>
                  ))}
                  <th className="console-label pb-2 px-1">31·EQ</th>
                </tr>
              </thead>
              <tbody>
                {filteredChannels.map((c) => (
                  <tr key={c.id} className="border-t border-[var(--console-border)]">
                    <td className="py-1 pr-2 sticky left-0 bg-[var(--console-panel)]">
                      <div className="flex items-center gap-1.5">
                        <span className="w-1 h-3.5 rounded-[1px]" style={{ background: c.color }} />
                        <span className="text-[9px] console-num text-[var(--console-text-dim)]">{c.name}</span>
                      </div>
                    </td>
                    {/* main = fader controlled */}
                    <td className="px-1 py-1 text-center">
                      <span
                        className={`text-[9px] console-num ${c.mute ? "text-[var(--console-red)]" : "text-[var(--console-green)]"}`}
                      >
                        {c.mute ? "MUTE" : c.fader <= -59.5 ? "-∞" : c.fader.toFixed(0)}
                      </span>
                    </td>
                    {auxBuses.map((b) => {
                      const lvl = c.sends[b.id] ?? -60;
                      const on = lvl > -59.5;
                      return (
                        <td key={b.id} className="px-1 py-1">
                          <button
                            className={`console-cell console-num text-[9px] w-12 h-6 rounded-sm ${on ? "console-cell-on" : "text-[var(--console-text-faint)]"}`}
                            onClick={(e) =>
                              update(c.id, {
                                sends: {
                                  ...c.sends,
                                  [b.id]: on ? -60 : e.shiftKey ? -6 : 0,
                                },
                              })
                            }
                            title={`${c.name} → ${b.name}: ${on ? `${lvl.toFixed(1)} dB` : "off"}`}
                          >
                            {on ? lvl.toFixed(0) : "—"}
                          </button>
                        </td>
                      );
                    })}
                    <td className="px-1 py-1 text-center">
                      <span
                        className="text-[8px] console-num"
                        style={{ color: c.geqInstanceId ? "var(--console-amber)" : "var(--console-text-faint)" }}
                        title={geqInstances.find((g) => g.id === c.geqInstanceId)?.name ?? "no 31-band EQ"}
                      >
                        {c.geqInstanceId ? "●" : "—"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* signal trace */}
        <div className="console-panel p-3">
          <div className="flex items-center gap-2 mb-2">
            <Route size={12} className="text-[var(--console-amber)]" />
            <span className="console-label">SIGNAL TRACE ENGINE</span>
            <span className="flex-1" />
            {node && (
              <span className="text-[10px] console-num text-[var(--console-amber)]">
                {node.label.toUpperCase()}
              </span>
            )}
          </div>
          {!node && (
            <p className="text-[10px] text-[var(--console-text-faint)]">
              Select any node in the graph below (or a channel strip) to trace its complete
              upstream and downstream journey through the authoritative signal graph.
            </p>
          )}
          {node && (
            <div className="grid grid-cols-2 gap-2 mt-2">
              <TraceList title="▲ UPSTREAM (REVERSE TRACE)" nodes={rev} onPick={setTraceNode} />
              <TraceList title="▼ DOWNSTREAM (FORWARD TRACE)" nodes={fwd} onPick={setTraceNode} />
            </div>
          )}
          <div className="mt-2 border-t border-[var(--console-border)] pt-2">
            <span className="console-label">QUICK TRACE</span>
            <div className="flex flex-wrap gap-1 mt-1.5">
              {channels.slice(0, 8).map((c) => (
                <button
                  key={c.id}
                  onClick={() => setTraceNode(`ch:${c.id}`)}
                  className="h-6 px-2 rounded-sm border border-[var(--console-border)] text-[8px] console-num text-[var(--console-text-dim)] hover:text-[var(--console-amber)] hover:border-[var(--console-amber-dim)]"
                >
                  {c.name}
                </button>
              ))}
              {outputs.map((o) => (
                <button
                  key={o.id}
                  onClick={() => setTraceNode(`out:${o.id}`)}
                  className="h-6 px-2 rounded-sm border border-[var(--console-border)] text-[8px] console-num text-[var(--console-text-dim)] hover:text-[var(--console-amber)] hover:border-[var(--console-amber-dim)]"
                >
                  {o.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* graph view */}
      <div className="console-panel p-3">
        <span className="console-label">MASTER SIGNAL GRAPH — DERIVED LIVE FROM AUTHORITATIVE STATE</span>
        <GraphView
          graph={graph}
          selected={traceNode}
          cfg={cfg}
          onSelect={(id) => setTraceNode(id)}
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// SIGNAL PATH PATCHER — join modules with virtual cables, module → module →
// output → hardware endpoint. Real DSP on every patch.
// ---------------------------------------------------------------------------
function SignalPathPatcher() {
  const outputs = useConsole((s) => s.outputs);
  const buses = useConsole((s) => s.buses);
  const crossover = useConsole((s) => s.crossover);
  const master = useConsole((s) => s.master);
  const geqInstances = useConsole((s) => s.geqInstances);
  const selectedOutput = useConsole((s) => s.selectedOutput);
  const selectOutput = useConsole((s) => s.selectOutput);
  const availableOutputs = useConsole((s) => s.availableOutputs);
  const outputSinkSupported = useConsole((s) => s.outputSinkSupported);
  const engineStarted = useConsole((s) => s.engineStarted);

  const out = outputs.find((o) => o.id === selectedOutput) ?? outputs[0];
  if (!out) return null;

  const usesXover = out.source.startsWith("BAND:") || out.source === "SUB";
  const masterEq = geqInstances.find((g) => g.id === master.masterGeqId);
  const xoverInEq = crossover.inputEqId
    ? geqInstances.find((g) => g.id === crossover.inputEqId)
    : null;
  const pathLive = !out.mute;

  const sourceOptions = [
    { id: "MAIN", label: "MAIN (post-limiter)" },
    ...buses.filter((b) => b.id !== "MAIN").map((b) => ({ id: b.id, label: `${b.id} · ${b.name}` })),
    ...(crossover.enabled
      ? Array.from({ length: crossover.ways }, (_, i) => ({ id: `BAND:${i}`, label: `XOVER BAND ${i + 1}` }))
      : []),
    ...(crossover.sub?.enabled ? [{ id: "SUB", label: "SUB · SUBWOOFER" }] : []),
  ];
  const sourceMissing =
    (out.source.startsWith("BAND:") && !crossover.enabled) ||
    (out.source === "SUB" && !crossover.sub?.enabled);

  const outputLevel = () => getEngine().getOutputLevel(out.id);

  return (
    <div className="console-panel p-3 space-y-2.5">
      <div className="flex items-center gap-3 flex-wrap">
        <Cable size={13} className="text-[var(--console-amber)]" />
        <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-amber)]">
          SIGNAL PATH PATCHER
        </span>
        <span className="console-label hidden xl:inline">
          JOIN MODULES WITH PATCH CABLES — EVERY MODULE IS LIVE DSP
        </span>
        <div className="flex-1" />
        {/* output selector chips */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {outputs.map((o) => (
            <button
              key={o.id}
              onClick={() => selectOutput(o.id)}
              aria-pressed={o.id === out.id}
              className={`h-7 px-3 rounded-sm border text-[9px] font-bold tracking-wider ${
                o.id === out.id
                  ? "border-[var(--console-amber)] text-[var(--console-amber)] bg-[var(--console-amber)]/10"
                  : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:text-[var(--console-text)] hover:border-[var(--console-border-hi)]"
              }`}
            >
              {o.name.toUpperCase()}
              {o.chain.length > 0 && (
                <span className="ml-1.5 text-[8px] text-[var(--console-green)]">{o.chain.length}◆</span>
              )}
            </button>
          ))}
          <button
            onClick={() => useConsole.getState().addOutput()}
            className="h-7 px-2.5 rounded-sm border border-[var(--console-border)] text-[9px] tracking-widest text-[var(--console-text-dim)] hover:text-[var(--console-amber)] hover:border-[var(--console-amber-dim)] flex items-center gap-1"
            title="Add a logical output"
          >
            <Plus size={11} /> OUTPUT
          </button>
        </div>
      </div>

      {/* fixed master path — the chain upstream of the selected source */}
      <div className="flex items-center gap-1.5 flex-wrap text-[8px] console-num">
        <span className="console-label w-[92px] shrink-0">MASTER PATH</span>
        <FixedChip label="MAIN MIX" />
        {usesXover ? (
          <>
            <MiniCable active />
            <FixedChip label={masterEq ? `EQ · ${masterEq.name}` : "EQ · DIRECT"} />
            <MiniCable active />
            <FixedChip label={master.limiterOn ? "LIMITER" : "LIMITER · OFF"} warn={!master.limiterOn} />
            <MiniCable active />
            {/* the patchable crossover-input slot */}
            {xoverInEq ? (
              <div
                className="h-6 px-2 rounded-sm border border-[var(--console-amber)] bg-[var(--console-amber)]/10 flex items-center gap-1.5"
                title={`31-band EQ patched at the crossover input: ${xoverInEq.name}`}
              >
                <span className="text-[8px] console-num text-[var(--console-amber)]">
                  EQ IN · {xoverInEq.name}
                </span>
                <button
                  onClick={() => {
                    useConsole.getState().selectGeq(xoverInEq.id);
                    useConsole.getState().setWorkspace("geq");
                  }}
                  className="text-[8px] console-num text-[var(--console-text-dim)] hover:text-[var(--console-green)]"
                  title="Open this EQ curve in the 31-BAND EQ workspace"
                >
                  EDIT
                </button>
                <button
                  onClick={() => useConsole.getState().patchCrossoverInputEq(null)}
                  className="text-[var(--console-text-faint)] hover:text-[var(--console-red)]"
                  title="Unpatch — MAIN feeds the split directly"
                >
                  <X size={9} />
                </button>
              </div>
            ) : (
              <button
                onClick={() => {
                  const id = useConsole.getState().addGeq("XOVER IN EQ");
                  useConsole.getState().patchCrossoverInputEq(id);
                }}
                className="h-6 px-2 rounded-sm border border-dashed border-[var(--console-amber-dim)] text-[8px] console-num text-[var(--console-amber)] hover:bg-[var(--console-amber)]/10 hover:border-[var(--console-amber)]"
                title="Patch a 31-band EQ directly into the crossover input (physical: EQ OUT → crossover IN)"
              >
                + PATCH EQ AT XOVER IN
              </button>
            )}
            <MiniCable active />
            <FixedChip label={`CROSSOVER ${crossover.enabled ? `· ${crossover.ways}-WAY` : "· OFF"}`} warn={!crossover.enabled} />
          </>
        ) : (
          <>
            <MiniCable active />
            <FixedChip label={masterEq ? `EQ · ${masterEq.name}` : "EQ · DIRECT"} />
            <MiniCable active />
            <FixedChip label={master.limiterOn ? "LIMITER" : "LIMITER · OFF"} warn={!master.limiterOn} />
            <MiniCable active={out.source === "MAIN"} />
            <FixedChip label="MAIN OUT" active={out.source === "MAIN"} />
          </>
        )}
      </div>

      {/* the patchable output chain */}
      <div className="flex flex-wrap items-center gap-1">
        {/* SOURCE */}
        <div className="console-panel-inset p-2 w-[168px] shrink-0">
          <div className="text-[8px] console-label mb-1.5 text-[var(--console-amber)]">SOURCE</div>
          <select
            value={out.source}
            onChange={(e) => useConsole.getState().updateOutput(out.id, { source: e.target.value })}
            className="w-full h-7 bg-[var(--console-inset)] border border-[var(--console-border)] rounded-sm px-1.5 text-[9px] console-num text-[var(--console-text)] outline-none focus:border-[var(--console-amber-dim)]"
            aria-label="Signal source for this output"
          >
            {sourceOptions.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
            {sourceMissing && <option value={out.source}>{out.source} (no signal — source off)</option>}
          </select>
          {sourceMissing && (
            <p className="text-[7.5px] text-[var(--console-red)] mt-1 leading-tight">
              SOURCE OFF — enable the crossover (and sub) to feed this tap
            </p>
          )}
        </div>
        <CableLink active={pathLive} />

        {/* chain modules */}
        {out.chain.map((m, i) => (
          <Fragment key={m.id}>
            <PatchModuleCard
              module={m}
              outputId={out.id}
              first={i === 0}
              last={i === out.chain.length - 1}
              live={pathLive}
            />
            <CableLink active={pathLive && !m.bypass} />
          </Fragment>
        ))}

        {/* insert cluster */}
        <div className="console-panel-inset p-1.5 w-[128px] shrink-0 self-center">
          <div className="text-[7.5px] console-label mb-1 text-center">INSERT MODULE</div>
          <div className="grid grid-cols-2 gap-1">
            {(["eq", "delay", "gain", "limiter"] as const).map((kind) => (
              <button
                key={kind}
                onClick={() => useConsole.getState().insertOutputModule(out.id, kind)}
                className="h-6 rounded-sm border border-[var(--console-border)] text-[8px] font-bold tracking-wider text-[var(--console-text-dim)] hover:text-[var(--console-amber)] hover:border-[var(--console-amber)] hover:bg-[var(--console-amber)]/10"
                title={`Patch a ${kind === "eq" ? "31-band EQ" : kind} module into ${out.name}'s chain`}
              >
                + {kind === "eq" ? "EQ" : kind.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
        <CableLink active={pathLive} />

        {/* OUTPUT STAGE */}
        <div className="console-panel-inset p-2 w-[200px] shrink-0">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[8px] console-label text-[var(--console-amber)]">OUTPUT STAGE</span>
            <span className="text-[9px] font-bold console-num text-[var(--console-text)]">{out.name.toUpperCase()}</span>
          </div>
          <div className="flex items-center gap-2">
            <Knob
              size="sm"
              label="GAIN"
              unit="dB"
              value={out.gain}
              min={-40}
              max={6}
              defaultValue={0}
              bipolar
              onChange={(v) => useConsole.getState().updateOutput(out.id, { gain: v })}
              fmt={(v) => v.toFixed(1)}
            />
            <Knob
              size="sm"
              label="DELAY"
              unit="ms"
              value={out.delayMs}
              min={0}
              max={200}
              defaultValue={0}
              onChange={(v) => useConsole.getState().updateOutput(out.id, { delayMs: Math.round(v) })}
              fmt={(v) => v.toFixed(0)}
            />
            <div className="flex flex-col gap-1.5 ml-auto">
              <ToggleSwitch on={out.invert} onToggle={(v) => useConsole.getState().updateOutput(out.id, { invert: v })} label="Ø" color="amber" />
              <IlluminatedButton
                label="MUTE"
                size="xs"
                color="red"
                active={out.mute}
                onClick={() => useConsole.getState().updateOutput(out.id, { mute: !out.mute })}
              />
            </div>
          </div>
          <div className="mt-1.5">
            <LevelMeter getLevel={outputLevel} orientation="horizontal" height={10} width={180} showHold={false} />
          </div>
        </div>
        <CableLink active={pathLive && !!out.hwDeviceId} />

        {/* HW ENDPOINT */}
        <div className="console-panel-inset p-2 w-[210px] shrink-0">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[8px] console-label text-[var(--console-amber)]">HW ENDPOINT</span>
            <LED on={!!out.hwDeviceId && engineStarted && outputSinkSupported} color={out.hwDeviceId ? "green" : "amber"} size={5} />
          </div>
          <select
            value={out.hwDeviceId ?? ""}
            onChange={(e) => useConsole.getState().assignOutputDevice(out.id, e.target.value || null)}
            className="w-full h-7 bg-[var(--console-inset)] border border-[var(--console-border)] rounded-sm px-1.5 text-[9px] console-num text-[var(--console-text)] outline-none focus:border-[var(--console-amber-dim)] truncate"
            title="Assign a scanned hardware output device — the physical destination of this chain"
          >
            <option value="">UNASSIGNED — OPEN (INACTIVE)</option>
            {availableOutputs.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>{d.label}</option>
            ))}
          </select>
          <p className="text-[7.5px] console-num leading-tight mt-1.5">
            {!out.hwDeviceId ? (
              <span className="text-[var(--console-text-faint)]">OPEN — no hardware feed. Assign a scanned endpoint to drive it.</span>
            ) : !outputSinkSupported ? (
              <span className="text-[var(--console-red)]">UNSUPPORTED BROWSER — endpoint routing needs desktop Chrome/Edge</span>
            ) : !engineStarted ? (
              <span className="text-[var(--console-amber)]">STAGED → {out.hwLabel ?? out.hwDeviceId} — starts with the engine</span>
            ) : (
              <span className="text-[var(--console-green)]">FEED ACTIVE → {out.hwLabel ?? out.hwDeviceId}</span>
            )}
          </p>
        </div>
      </div>

      {/* path summary — plain-language trace of the patched chain */}
      <div className="text-[8.5px] console-num text-[var(--console-text-dim)] leading-relaxed border-t border-[var(--console-border)] pt-2">
        <span className="text-[var(--console-amber)] font-bold">PATH · </span>
        {usesXover ? "MAIN MIX → MASTER EQ → LIMITER → " : ""}
        {xoverInEq && usesXover ? `EQ "${xoverInEq.name}" → ` : ""}
        {usesXover
          ? `CROSSOVER → ${out.source === "SUB" ? "SUB" : `BAND ${parseInt(out.source.slice(5), 10) + 1}`} → `
          : `${out.source === "MAIN" ? "MAIN OUT" : out.source} → `}
        {out.chain.length
          ? out.chain
              .map((m) =>
                m.kind === "eq"
                  ? `EQ "${geqInstances.find((g) => g.id === m.eqId)?.name ?? "?"}"`
                  : m.kind === "delay"
                    ? `DELAY ${m.delayMs.toFixed(0)}ms`
                    : m.kind === "gain"
                      ? `GAIN ${m.gainDb >= 0 ? "+" : ""}${m.gainDb.toFixed(1)}dB`
                      : `LIMITER ${m.thresholdDb.toFixed(0)}dB`
              )
              .join(" → ") + " → "
          : ""}
        {out.name.toUpperCase()} → {out.hwLabel ?? "OPEN (no hardware)"}
      </div>
    </div>
  );
}

/** Fixed (non-patchable) path chip used in the master-path strip */
function FixedChip({ label, warn = false, active = true }: { label: string; warn?: boolean; active?: boolean }) {
  return (
    <span
      className={`h-6 px-2 rounded-sm border inline-flex items-center whitespace-nowrap ${
        warn
          ? "border-[var(--console-red)] text-[var(--console-red)]"
          : active
            ? "border-[var(--console-border-hi)] text-[var(--console-text-dim)]"
            : "border-[var(--console-border)] text-[var(--console-text-faint)]"
      }`}
      style={{ fontSize: 8 }}
    >
      {label}
    </span>
  );
}

/** Small animated cable for the fixed master path */
function MiniCable({ active }: { active: boolean }) {
  return (
    <svg width="22" height="12" viewBox="0 0 22 12" className="shrink-0" aria-hidden="true">
      <line x1="1" y1="6" x2="17" y2="6" className={active ? "patch-cable-fixed" : "patch-cable-dead"} />
      <path d="M 17 6 L 13 3.5 M 17 6 L 13 8.5" fill="none" stroke={active ? "var(--sig-green-dim)" : "#39424e"} strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** The glowing patch cable between patchable modules */
function CableLink({ active }: { active: boolean }) {
  return (
    <svg width="38" height="24" viewBox="0 0 38 24" className="shrink-0 self-center" aria-hidden="true">
      <line x1="1" y1="12" x2="30" y2="12" className={active ? "patch-cable-live" : "patch-cable-dead"} />
      <path
        d="M 30 12 L 23 7.5 M 30 12 L 23 16.5"
        fill="none"
        stroke={active ? "var(--sig-green)" : "#39424e"}
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** One patchable series module card (real DSP) */
function PatchModuleCard({
  module: m,
  outputId,
  first,
  last,
  live,
}: {
  module: PatchModule;
  outputId: string;
  first: boolean;
  last: boolean;
  live: boolean;
}) {
  const geqInstances = useConsole((s) => s.geqInstances);
  const removeOutputModule = useConsole((s) => s.removeOutputModule);
  const moveOutputModule = useConsole((s) => s.moveOutputModule);
  const updateOutputModule = useConsole((s) => s.updateOutputModule);

  const eqName = m.kind === "eq" ? geqInstances.find((g) => g.id === m.eqId)?.name ?? "EQ" : null;
  const title =
    m.kind === "eq" ? "31-BAND EQ — a dedicated instance; edit its curve in the 31-BAND EQ workspace" : m.kind.toUpperCase();

  return (
    <div
      className={`console-panel-inset p-2 w-[158px] shrink-0 ${m.bypass ? "opacity-70" : ""}`}
      title={title}
    >
      <div className="flex items-center justify-between mb-1">
        <span className="text-[8px] font-bold tracking-widest text-[var(--console-amber)] flex items-center gap-1">
          {live && !m.bypass && (
            <span
              className="console-led w-1.5 h-1.5 shrink-0"
              style={{ background: "var(--sig-green)", boxShadow: "0 0 4px var(--sig-green-glow)" }}
              aria-hidden="true"
            />
          )}
          {m.kind === "eq" ? "31-BAND EQ" : m.kind === "limiter" ? "LIMITER" : m.kind.toUpperCase()}
        </span>
        <div className="flex items-center gap-0.5">
          <button
            onClick={() => moveOutputModule(outputId, m.id, -1)}
            disabled={first}
            className="text-[var(--console-text-faint)] hover:text-[var(--console-amber)] disabled:opacity-25 disabled:hover:text-[var(--console-text-faint)]"
            title="Move module earlier in the chain"
            aria-label="Move module left"
          >
            <ChevronLeft size={10} />
          </button>
          <button
            onClick={() => moveOutputModule(outputId, m.id, 1)}
            disabled={last}
            className="text-[var(--console-text-faint)] hover:text-[var(--console-amber)] disabled:opacity-25 disabled:hover:text-[var(--console-text-faint)]"
            title="Move module later in the chain"
            aria-label="Move module right"
          >
            <ChevronRight size={10} />
          </button>
          <button
            onClick={() => removeOutputModule(outputId, m.id)}
            className="text-[var(--console-text-faint)] hover:text-[var(--console-red)] ml-0.5"
            title="Unpatch this module (remove the cable)"
            aria-label="Remove module"
          >
            <Trash2 size={10} />
          </button>
        </div>
      </div>

      {m.kind === "eq" && (
        <>
          <div className="text-[9px] console-num text-[var(--console-text)] truncate mb-1.5" title={eqName ?? undefined}>
            {eqName}
          </div>
          <button
            onClick={() => {
              if (m.eqId) useConsole.getState().selectGeq(m.eqId);
              useConsole.getState().setWorkspace("geq");
            }}
            className="w-full h-6 rounded-sm border border-[var(--console-border)] text-[8px] font-bold tracking-wider text-[var(--console-text-dim)] hover:text-[var(--console-amber)] hover:border-[var(--console-amber)] hover:bg-[var(--console-amber)]/10 flex items-center justify-center gap-1 mb-1"
            title="Open the 31-band curve editor for this module"
          >
            <SlidersHorizontal size={9} /> EDIT CURVE
          </button>
        </>
      )}

      {m.kind === "delay" && (
        <div className="flex justify-center py-1 mb-1">
          <Knob
            size="sm"
            label="DELAY"
            unit="ms"
            value={m.delayMs}
            min={0}
            max={500}
            defaultValue={0}
            bypassed={m.bypass}
            onChange={(v) => updateOutputModule(outputId, m.id, { delayMs: Math.round(v) })}
            fmt={(v) => v.toFixed(0)}
          />
        </div>
      )}

      {m.kind === "gain" && (
        <div className="flex justify-center py-1 mb-1">
          <Knob
            size="sm"
            label="TRIM"
            unit="dB"
            value={m.gainDb}
            min={-24}
            max={12}
            defaultValue={0}
            bipolar
            bypassed={m.bypass}
            onChange={(v) => updateOutputModule(outputId, m.id, { gainDb: Math.round(v * 10) / 10 })}
            fmt={(v) => v.toFixed(1)}
          />
        </div>
      )}

      {m.kind === "limiter" && (
        <div className="flex justify-center py-1 mb-1">
          <Knob
            size="sm"
            label="THRESH"
            unit="dB"
            value={m.thresholdDb}
            min={-40}
            max={0}
            defaultValue={-6}
            bypassed={m.bypass}
            onChange={(v) => updateOutputModule(outputId, m.id, { thresholdDb: Math.round(v) })}
            fmt={(v) => v.toFixed(0)}
          />
        </div>
      )}

      <IlluminatedButton
        label={m.bypass ? "BYPASSED" : "IN CIRCUIT"}
        size="xs"
        color={m.bypass ? "neutral" : "green"}
        active={!m.bypass}
        full
        onClick={() => updateOutputModule(outputId, m.id, { bypass: !m.bypass })}
        title="True hard-bypass — the module's dry leg carries the signal"
      />
    </div>
  );
}

function TraceList({ title, nodes, onPick }: { title: string; nodes: GraphNode[]; onPick: (id: string) => void }) {
  return (
    <div className="console-panel-inset p-2 max-h-64 overflow-y-auto console-scroll">
      <div className="console-label mb-1.5" style={{ fontSize: 8 }}>{title}</div>
      {nodes.length === 0 && <div className="text-[9px] text-[var(--console-text-faint)]">— end of path —</div>}
      {nodes.map((n) => (
        <button
          key={n.id}
          onClick={() => onPick(n.id)}
          className="w-full flex items-center gap-2 py-1 px-1.5 rounded-sm hover:bg-[var(--console-panel-3)] text-left"
        >
          <span
            className="w-1 h-3.5 rounded-[1px] shrink-0"
            style={{
              background:
                n.type === "channel"
                  ? n.color ?? "var(--console-amber)"
                  : n.type === "geq"
                    ? "var(--console-amber)"
                    : n.type === "limiter"
                      ? "var(--console-red)"
                      : n.type === "patch"
                        ? "var(--console-teal)"
                        : n.type === "bus"
                          ? "var(--console-green)"
                          : "var(--console-teal)",
              opacity: n.active ? 1 : 0.35,
            }}
          />
          <span className="text-[9px] console-num text-[var(--console-text-dim)] truncate">
            {n.label} <span className="text-[var(--console-text-faint)]">· {n.sub}</span>
          </span>
          {n.muted && <span className="ml-auto text-[7px] text-[var(--console-red)]">MUTED</span>}
        </button>
      ))}
    </div>
  );
}

const COL_LABELS = ["SOURCES", "EQ RACK", "BUSES", "MASTER", "LIMITER", "XOVER", "PATCH", "OUTPUTS", "SINKS"];

function GraphView({
  graph,
  selected,
  cfg,
  onSelect,
}: {
  graph: ReturnType<typeof buildGraph>;
  selected: string | null;
  cfg: Parameters<typeof forwardTrace>[0];
  onSelect: (id: string) => void;
}) {
  const ROW_H = 34;
  const COL_W = 150;
  const cols: GraphNode[][] = [];
  for (const n of graph.nodes) {
    (cols[n.col] ??= []).push(n);
  }
  const width = cols.length * COL_W;
  // sparse columns (e.g. crossover disabled → no band column) must not yield NaN;
  // Array.from visits holes as undefined (map would preserve them as holes)
  const height = Math.max(1, ...Array.from(cols, (c) => c?.length ?? 0)) * ROW_H + 20;
  const pos = new Map<string, { x: number; y: number }>();
  cols.forEach((col, ci) =>
    col.forEach((n, ri) => {
      pos.set(n.id, { x: ci * COL_W + 8, y: ri * ROW_H + 10 });
    })
  );

  const highlight = selected
    ? new Set<string>([selected, ...forwardTrace(cfg, selected).map((n) => n.id)])
    : null;

  return (
    <div className="overflow-x-auto console-scroll mt-2">
      <svg width={width} height={height} role="img" aria-label="Signal graph">
        {/* column labels */}
        {COL_LABELS.slice(0, cols.length).map((label, i) => (
          <text key={i} x={i * COL_W + 8} y={10} fontSize={8} fill="var(--console-text-faint)" fontFamily="ui-monospace" letterSpacing={1}>
            {label}
          </text>
        ))}
        {/* edges */}
        {graph.edges.map((e, i) => {
          const a = pos.get(e.from);
          const b = pos.get(e.to);
          if (!a || !b) return null;
          const x1 = a.x + 130;
          const y1 = a.y + 12;
          const x2 = b.x;
          const y2 = b.y + 12;
          const mx = (x1 + x2) / 2;
          const hot = highlight ? highlight.has(e.from) && highlight.has(e.to) : false;
          return (
            <path
              key={i}
              d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
              fill="none"
              stroke={hot ? "var(--console-amber)" : e.active ? "rgba(154,163,178,0.28)" : "rgba(154,163,178,0.1)"}
              strokeWidth={hot ? 2 : 1}
            />
          );
        })}
        {/* nodes */}
        {graph.nodes.map((n) => {
          const p = pos.get(n.id)!;
          const hot = selected === n.id;
          const inPath = highlight?.has(n.id) ?? false;
          return (
            <g key={n.id} onClick={() => onSelect(n.id)} style={{ cursor: "pointer" }}>
              <rect
                x={p.x}
                y={p.y}
                width={130}
                height={24}
                rx={3}
                fill={hot ? "rgba(245,166,35,0.16)" : inPath ? "rgba(245,166,35,0.08)" : "var(--console-panel-2)"}
                stroke={hot ? "var(--console-amber)" : inPath ? "var(--console-amber-dim)" : "var(--console-border)"}
              />
              <circle
                cx={p.x + 8}
                cy={p.y + 12}
                r={3}
                fill={
                  n.active
                    ? n.type === "limiter"
                      ? "var(--console-red)"
                      : n.type === "geq"
                        ? "var(--console-amber)"
                        : n.type === "patch"
                          ? "var(--console-teal)"
                          : "var(--console-green)"
                    : "#3a4150"
                }
              />
              <text x={p.x + 16} y={p.y + 11} fontSize={8.5} fill={n.muted ? "var(--console-red)" : "var(--console-text)"} fontFamily="ui-monospace">
                {n.label.length > 16 ? n.label.slice(0, 15) + "…" : n.label}
              </text>
              <text x={p.x + 16} y={p.y + 20} fontSize={6.5} fill="var(--console-text-faint)" fontFamily="ui-monospace">
                {n.sub.length > 20 ? n.sub.slice(0, 19) + "…" : n.sub}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
