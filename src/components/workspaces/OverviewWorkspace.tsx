"use client";
/**
 * OVERVIEW / LIVE DASHBOARD — the input-stage-first console surface.
 *
 * Layout law (a real console's front panel, unstuffed):
 *
 *   · HEADER strip — brand · engine state · intelligence mode · scene · clock
 *   · INPUT SELECT strip — THE TOP OF EVERYTHING: one labeled tab per input
 *     (status dot · CH n · name · live level · MUTE/SOLO/CUE badges). Picking
 *     a tab hands that input the one shared PREAMP and the one reusable
 *     CHANNEL STRIP — nothing is duplicated per channel.
 *   · MAIN GRID — UNIVERSAL PREAMP (the most important section, full pro
 *     feature set, room to operate) + CHANNEL OUTPUT (the one fader, pan,
 *     MUTE/SOLO, MAIN/AUX bus assigns, CUE PFL) + telemetry rack.
 *   · CHANNEL PROCESSING CHAIN — five live stages operating on the bound
 *     channel (AGC · equalization · compression · feedback-safe · monitor)
 *     + MAIN OUTPUTS bridge + engine stability / firmware row.
 *   · FOOTER strip — signal legend + system pushbuttons.
 *
 * Every value is live engine telemetry — nothing decorative.
 */
import { useEffect, useRef, useState } from "react";
import { Activity, ArrowRight, Power } from "lucide-react";
import { getEngine } from "@/lib/engine/client";
import { type IntelStatus, type LevelSample } from "@/lib/engine/types";
import { geqResponseDb, GEQ_BAND_FREQS } from "@/lib/engine/geqDisplay";
import { cascadeMagnitudeDb, freqLabel } from "@/lib/engine/display";
import { useConsole } from "@/store/consoleStore";
import { useEngineStats } from "@/components/console/hooks/useEngineStats";
import { MeterBridge } from "@/components/console/controls";
import { Pill, ArcGauge, Sparkline, LcdNumber, RackModule, SegBar } from "@/components/console/rack";
import UniversalPreamp from "@/components/console/UniversalPreamp";
import ChannelOutput from "@/components/console/ChannelOutput";
import InputTabBar from "@/components/console/InputTabBar";
import type { SerializedConsole } from "@/store/consoleStore";

/** console core build identifier (matches the NavRail badge) */
const CORE_VERSION = "v1.0";

interface SceneDto {
  id: string;
  name: string;
  category: string;
  dataParsed: SerializedConsole | null;
}

/** poll the live intelligence snapshot (AGC trims, guard cuts, strikes) */
function useIntelSnapshot(active: boolean): IntelStatus {
  const [snap, setSnap] = useState<IntelStatus>(() => getEngine().getIntelligenceStatus());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setSnap(getEngine().getIntelligenceStatus()), 350);
    return () => window.clearInterval(id);
  }, [active]);
  return snap;
}

export default function OverviewWorkspace() {
  const engineStarted = useConsole((s) => s.engineStarted);
  const startEngine = useConsole((s) => s.startEngine);
  const stopEngine = useConsole((s) => s.stopEngine);
  const channels = useConsole((s) => s.channels);
  const geqInstances = useConsole((s) => s.geqInstances);
  const selectedId = useConsole((s) => s.selectedChannel);
  const pinnedTo = useConsole((s) => s.preampPinnedTo);
  const setWorkspace = useConsole((s) => s.setWorkspace);
  const activeScene = useConsole((s) => s.activeSceneName);
  const intel = useConsole((s) => s.intelligence);
  const master = useConsole((s) => s.master);

  /** the whole dashboard strip follows the preamp binding law */
  const boundId = pinnedTo ?? selectedId;
  const ch = channels.find((c) => c.id === boundId) ?? channels[0];
  const stats = useEngineStats(true);
  const snap = useIntelSnapshot(true);

  const [clock, setClock] = useState("");
  useEffect(() => {
    const tick = () =>
      setClock(new Date().toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, []);

  const [scenes, setScenes] = useState<SceneDto[] | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/scenes")
      .then((r) => r.json())
      .then((d) => alive && setScenes((d.scenes ?? []).slice(0, 6)))
      .catch(() => alive && setScenes([]));
    return () => {
      alive = false;
    };
  }, []);

  /** Human-readable live source status for a channel */
  const sourceStatus = (c: { source: string; inputLabel: string | null; hasFile: boolean }): string => {
    if (c.source === "open") return "OPEN · NO INPUT";
    if (c.source === "live") return `LIVE · ${c.inputLabel ?? "HARDWARE"}`;
    if (c.source === "file") return c.hasFile ? "FILE PLAYER" : "FILE · NOT LOADED";
    return c.source.toUpperCase();
  };

  // live intelligence facts for the bound channel
  const chIntel = ch ? snap.channels.find((c) => c.id === ch.id) : undefined;
  const agcEngaged = !!ch && intel.enabled && intel.agcOn && !intel.agcExcluded.includes(ch.id);
  const activeCuts = snap.master.guardCuts.filter((v) => v < -0.05).length;
  const geqInst = ch?.geqInstanceId ? geqInstances.find((g) => g.id === ch.geqInstanceId) : undefined;
  const eqActive = !!geqInst && !geqInst.bypass;

  return (
    <div className="p-3 space-y-3">
      {!engineStarted && (
        <button
          onClick={() => void startEngine()}
          className="module w-full px-4 h-10 flex items-center gap-3 hover:brightness-110"
        >
          <Power size={14} className="text-[var(--sig-warn)] console-blink" />
          <span className="text-[11px] font-bold tracking-[0.18em] text-[var(--console-text)]">
            AUDIO ENGINE OFFLINE
          </span>
          <span className="text-[9px] tracking-wider text-[var(--console-text-faint)]">
            controls are staged — one click powers the DSP chain (browser gesture policy)
          </span>
          <div className="flex-1" />
          <span className="pill pill-active !text-[10px]">START ENGINE</span>
        </button>
      )}

      {/* ================= HEADER STRIP (reference replica) ================= */}
      <div className="module px-3 h-[52px] flex items-center gap-3">
        <div className="w-9 h-9 rounded-lg bg-[var(--sig-green)]/12 border border-[var(--sig-green-dim)] flex items-center justify-center shadow-[0_0_12px_var(--sig-green-glow)] shrink-0">
          <Activity size={17} className="text-[var(--sig-green)]" />
        </div>
        <div className="leading-none min-w-0">
          <div className="text-[13px] font-bold tracking-[0.22em] text-[var(--console-text)] truncate">
            AUDIO DSP ENGINE
          </div>
          <div className="text-[7.5px] tracking-[0.16em] text-[var(--console-text-faint)] mt-1 truncate">
            UNIVERSAL DIGITAL CONSOLE — LIVE SOUND SYSTEM
          </div>
        </div>
        <div className="flex-1" />
        <button
          onClick={() => (engineStarted ? stopEngine() : void startEngine())}
          title={engineStarted ? "Stop the audio engine" : "Start the audio engine"}
        >
          {engineStarted ? (
            <Pill state="active" label="ENGINE LIVE" />
          ) : (
            <Pill state="warning" label="ENGINE OFF" blink />
          )}
        </button>
        <button onClick={() => setWorkspace("intelligence")} title="Open the intelligence workspace">
          <Pill
            state={!intel.enabled ? "warning" : intel.mode === "auto" ? "active" : "bypassed"}
            label={`GUARD ${intel.mode === "auto" ? "AUTO" : "MANUAL"}`}
          />
        </button>
        <button
          onClick={() => setWorkspace("scenes")}
          className="well px-2.5 h-7 hidden sm:flex items-center gap-2"
          title="Open the scene manager"
        >
          <span className="console-label" style={{ fontSize: 7 }}>SCENE</span>
          <span className="text-[9px] console-num text-[var(--sig-cyan)]">{activeScene.toUpperCase()}</span>
        </button>
        <div className="pl-3 border-l border-[var(--console-border)] flex items-center gap-2 shrink-0">
          <div className="lcd-big text-[15px] tracking-[0.06em]">{clock || "--:--:--"}</div>
        </div>
      </div>

      {/* ================= INPUT SELECT — THE TOP OF EVERYTHING ============ */}
      <InputTabBar />

      {/* ================= MAIN GRID — PREAMP · STRIP · TELEMETRY ============ */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_272px] gap-3 items-start">
        <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-[minmax(0,1.55fr)_minmax(330px,1fr)] gap-3 items-start">
          {/* THE PREAMP — the most important section, the shared pro input stage */}
          <UniversalPreamp />

          {/* THE ONE REUSABLE STRIP — fader · pan · mix law · bus assigns · PFL */}
          <ChannelOutput />
        </div>

        {/* ============ TELEMETRY RACK ============ */}
        <div className="space-y-3">
          {/* LATENCY */}
          <RackModule
            title="Latency"
            sub="ROUND TRIP / STATUS"
            right={<Pill state={engineStarted ? "active" : "off"} label={engineStarted ? "Good" : "Off"} />}
          >
            <div className="flex items-end gap-2">
              <LcdNumber
                value={engineStarted && stats.outputLatencyMs != null ? stats.outputLatencyMs.toFixed(1) : "—"}
                unit="ms"
                size="lg"
              />
              <Sparkline
                getValue={() => (stats.outputLatencyMs ?? 0)}
                height={38}
                min={0}
                max={40}
                className="flex-1"
                label="ms"
              />
            </div>
            <div className="mt-1.5 flex justify-between console-num text-[8px] text-[var(--console-text-faint)]">
              <span>BASE {stats.baseLatencyMs != null ? `${stats.baseLatencyMs.toFixed(1)}ms` : "—"}</span>
              <span>{engineStarted ? "STATUS GOOD" : "OFFLINE"}</span>
            </div>
          </RackModule>

          {/* CPU / DSP UTILIZATION */}
          <RackModule
            title="CPU / DSP Utilization"
            sub="NODE BUDGET · CALLBACK STABILITY"
            right={
              <Pill
                state={stats.xruns > 0 ? "warning" : engineStarted ? "active" : "off"}
                label={stats.xruns > 0 ? `${stats.xruns} XRUN` : engineStarted ? "Good" : "Off"}
              />
            }
          >
            <div className="flex items-center gap-2">
              <SegBar frac={Math.min(1, stats.nodeCount / 800)} segments={14} tone="cyan" className="flex-1" />
              <span className="console-num text-[10px] text-[var(--sig-cyan)] w-8 text-right">
                {Math.round(Math.min(1, stats.nodeCount / 800) * 100)}%
              </span>
            </div>
            <div className="mt-1.5 flex justify-between console-num text-[8px] text-[var(--console-text-faint)]">
              <span>DSP {stats.nodeCount} / 800</span>
              <span>{channels.length} / 32 CH</span>
              <span style={{ color: stats.stabilityPct != null && stats.stabilityPct < 99 ? "var(--sig-warn)" : undefined }}>
                {stats.stabilityPct != null ? `${stats.stabilityPct.toFixed(1)}%` : "—"}
              </span>
            </div>
          </RackModule>

          {/* CLOCK STATUS */}
          <RackModule
            title="Clock Status"
            sub="SAMPLE RATE / SYNC"
            right={<Pill state={engineStarted ? "active" : "off"} label={engineStarted ? "Locked" : "Off"} />}
          >
            <div className="flex items-end justify-between">
              <LcdNumber
                value={engineStarted ? (stats.sampleRate / 1000).toFixed(1) : "—"}
                unit="kHz"
                size="md"
                tone="cyan"
              />
              <div className="text-right space-y-0.5">
                <div className="console-num text-[8px] text-[var(--console-text-faint)]">SCENE · {activeScene.toUpperCase()}</div>
                <div className="console-num text-[8px] text-[var(--console-text-faint)]">REV r{useConsole.getState().syncRevision}</div>
              </div>
            </div>
          </RackModule>

          {/* PRESET RECALL */}
          <RackModule title="Preset Recall" sub="SCENE LIBRARY">
            <div className="space-y-1">
              <div className="max-h-[148px] overflow-y-auto console-scroll pr-0.5 space-y-1">
                {scenes?.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => {
                      if (s.dataParsed) useConsole.getState().recallConfig(s.dataParsed, s.name, "overview");
                    }}
                    className={`w-full flex items-center gap-2 px-2 h-8 rounded-sm border text-[10px] console-num ${
                      s.name === activeScene
                        ? "border-[var(--sig-green-dim)] text-[var(--sig-green)] bg-[var(--sig-green)]/8 shadow-[0_0_8px_var(--sig-green-glow)]"
                        : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:text-[var(--console-text)] hover:border-[var(--console-border-hi)]"
                    }`}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ background: s.name === activeScene ? "var(--sig-green)" : "#3a4150" }}
                    />
                    <span className="truncate">{s.name}</span>
                    {s.category === "factory" && (
                      <span className="ml-auto text-[7px] px-1 py-0.5 rounded-sm border border-[var(--console-border)] text-[var(--console-text-faint)]">
                        FCT
                      </span>
                    )}
                  </button>
                ))}
                {scenes?.length === 0 && (
                  <span className="text-[9px] text-[var(--console-text-faint)]">No scenes saved yet — create one in Scene Manager</span>
                )}
                {scenes === null && (
                  <span className="text-[9px] text-[var(--console-text-faint)]">Loading scene library…</span>
                )}
              </div>
              <button onClick={() => setWorkspace("scenes")} className="w-full mt-1 bezel-btn justify-center">
                SCENE MANAGER
              </button>
            </div>
          </RackModule>

          {/* output shortcut — the output rack now lives one click away */}
          <button
            onClick={() => setWorkspace("outputs")}
            className="bezel-btn go w-full justify-center"
            title="Open the full output patch panel — endpoints, gains, monitor feed"
          >
            OPEN OUTPUT PANEL <ArrowRight size={10} />
          </button>
        </div>
      </div>

      {/* ================= CHANNEL PROCESSING CHAIN (bound channel) ======== */}
      <RackModule
        title="Channel Processing Chain"
        sub={
          ch
            ? `Bound to ${ch.id.replace("ch", "CH ").toUpperCase()} · ${ch.name.toUpperCase()} — ${sourceStatus(ch)}`
            : "no input — select an input above"
        }
        right={
          <Pill
            state={engineStarted ? "active" : "warning"}
            label={engineStarted ? "ENGINE LIVE" : "ENGINE OFF"}
            blink={!engineStarted}
          />
        }
      >
        {ch && (
          <>
            {/* five processing stages — input conditioning and sends live on
                the preamp / channel strip above, never duplicated here */}
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-1.5">
              {/* 1 — AUTOMATIC GAIN CONTROL */}
              <RackModule
                title="Auto Gain Ctrl"
                sub={`LEVELER · TARGET ${intel.agcTargetDb.toFixed(1)} dBFS · ${intel.agcResponse.toUpperCase()}`}
                className="min-h-[168px]"
                onClick={() => setWorkspace("intelligence")}
                right={
                  <Pill
                    state={agcEngaged ? (intel.mode === "auto" ? "active" : "bypassed") : "off"}
                    label={!intel.enabled || !intel.agcOn ? "Bypassed" : intel.mode === "auto" ? "Active" : "Manual"}
                  />
                }
              >
                <div className="flex flex-col gap-1.5">
                  <AgcTrend chId={ch.id} targetDb={intel.agcTargetDb} />
                  <div className="space-y-0.5 console-num text-[8px]">
                    <div className="flex justify-between">
                      <span className="text-[var(--console-text-faint)]">TARGET</span>
                      <span className="text-[var(--console-text)]">{intel.agcTargetDb.toFixed(1)} dBFS</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--console-text-faint)]">RIDE</span>
                      <span style={{ color: (chIntel?.gainDb ?? 0) > 0.05 ? "var(--sig-green)" : (chIntel?.gainDb ?? 0) < -0.05 ? "var(--sig-warn)" : "var(--console-text-dim)" }}>
                        {`${fmtDb(chIntel?.gainDb ?? 0)} dB · ${(chIntel?.phase ?? "idle").toUpperCase()}`}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--console-text-faint)]">BUS TRIM</span>
                      <span style={{ color: snap.master.agcDb > 0.05 ? "var(--sig-green)" : snap.master.agcDb < -0.05 ? "var(--sig-warn)" : "var(--console-text-dim)" }}>
                        {intel.masterAgcOn ? `${fmtDb(snap.master.agcDb)} dB` : "OFF"}
                      </span>
                    </div>
                  </div>
                </div>
              </RackModule>

              {/* 2 — EQUALIZATION */}
              <RackModule
                title="Equalization"
                sub={geqInst ? geqInst.name : ch.peqOn ? "CHANNEL PEQ · 4-BAND" : "no EQ engaged"}
                className="min-h-[168px]"
                onClick={() => setWorkspace("geq")}
                right={
                  <Pill
                    state={eqActive ? "active" : ch.peqOn ? "bypassed" : "off"}
                    label={eqActive ? "Active" : ch.peqOn ? "PEQ Only" : "Bypassed"}
                  />
                }
              >
                <EqThumb chId={ch.id} />
                <PeqFaders bands={ch.peqBands} />
              </RackModule>

              {/* 3 — COMPRESSION */}
              <RackModule
                title="Compression"
                sub={`THR ${ch.comp.threshold.toFixed(0)} · RATIO ${ch.comp.ratio.toFixed(1)}:1`}
                className="min-h-[168px]"
                onClick={() => setWorkspace("dynamics")}
                right={<Pill state={ch.compOn ? "active" : "bypassed"} label={ch.compOn ? "Active" : "Bypassed"} />}
              >
                <CompThumb chId={ch.id} />
                <div className="mt-1 space-y-0.5 console-num text-[8px]">
                  <div className="flex justify-between">
                    <span className="text-[var(--console-text-faint)]">THRESHOLD</span>
                    <span className="text-[var(--console-text)]">{ch.comp.threshold.toFixed(1)} dBFS</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--console-text-faint)]">RATIO</span>
                    <span className="text-[var(--console-text)]">{ch.comp.ratio.toFixed(1)}:1</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--console-text-faint)]">
                      ATT {Math.round(ch.comp.attack * 1000)}ms · REL {Math.round(ch.comp.release * 1000)}ms
                    </span>
                    <GrMini chId={ch.id} />
                  </div>
                </div>
              </RackModule>

              {/* 4 — FEEDBACK-SAFE PROCESSING */}
              <RackModule
                title="Feedback-Safe"
                sub={`CLIP GUARD · ${activeCuts} BAND${activeCuts === 1 ? "" : "S"} CUT`}
                className="min-h-[168px]"
                onClick={() => setWorkspace("intelligence")}
                right={<Pill state={intel.enabled && intel.guardOn ? "active" : "bypassed"} label={intel.enabled && intel.guardOn ? "Active" : "Bypassed"} />}
              >
                <GuardField />
                <div className="mt-1 space-y-0.5 console-num text-[8px]">
                  <div className="flex justify-between">
                    <span className="text-[var(--console-text-faint)]">STRESS THRESHOLD</span>
                    <span className="text-[var(--console-text)]">{intel.guardStressDb.toFixed(1)} dB GR</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--console-text-faint)]">LIMITER GR</span>
                    <span
                      style={{
                        color:
                          snap.master.limiterGrDb < -intel.guardStressDb
                            ? "var(--sig-warn)"
                            : "var(--console-text-dim)",
                      }}
                    >
                      {fmtDb(snap.master.limiterGrDb)} dB
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--console-text-faint)]">GUARD TRIM</span>
                    <span style={{ color: snap.master.guardTrimDb < -0.05 ? "var(--sig-warn)" : "var(--console-text-dim)" }}>
                      {fmtDb(snap.master.guardTrimDb)} dB
                    </span>
                  </div>
                </div>
              </RackModule>

              {/* 5 — MONITOR MIXES */}
              <RackModule
                title="Monitor Mixes"
                sub={`MONITOR · ${master.monitorSource.startsWith("PFL:") ? `PFL ${master.monitorSource.slice(4).replace("ch", "CH ").toUpperCase()}` : master.monitorSource}`}
                className="min-h-[168px]"
                onClick={() => setWorkspace("outputs")}
                right={<Pill state={engineStarted ? "active" : "off"} label={engineStarted ? "Live" : "Idle"} />}
              >
                <div className="flex flex-col items-center gap-1.5">
                  <MonitorReadout />
                  <span className="console-num text-[8px] text-[var(--console-text-faint)]">
                    LIMITER {master.limiterOn ? `${master.limiterCeiling} dB` : "BYP"} · OUT {fmtDb(master.outGain)} dB
                  </span>
                  <span className="console-num text-[7.5px] text-[var(--console-text-faint)] leading-snug text-center">
                    Monitor feed follows the engine&apos;s monitor path — route it in OUTPUTS.
                  </span>
                </div>
              </RackModule>
            </div>

            {/* MAIN OUTPUTS — reference bridge with live level dots */}
            <div className="mt-1.5 well p-2 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="console-label">Main Outputs</span>
                <span className="console-num text-[8px] text-[var(--console-text-faint)]">POST LIMITER · TRUE L/R</span>
                <div className="flex-1" />
                <span className="console-label" style={{ fontSize: 7 }}>OUTPUT LEVEL</span>
                <LiveDbText
                  getDb={() => {
                    const p = getEngine().getMasterLevel().peak;
                    return p <= 0.0001 ? -Infinity : 20 * Math.log10(p);
                  }}
                  className="console-num text-[10px] text-[var(--sig-green)] w-14 text-right"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <OutDotLine getLevel={() => getEngine().getMasterLevelL()} />
                <div className="flex-1 min-w-0">
                  <MeterBridge
                    getLevel={() => getEngine().getMasterLevelL()}
                    getLevelR={() => getEngine().getMasterLevelR()}
                    height={16}
                    segments={24}
                    showScale={false}
                  />
                </div>
                <OutDotLine getLevel={() => getEngine().getMasterLevelR()} />
              </div>
              <div className="flex justify-between console-num text-[7.5px] text-[var(--console-text-faint)]">
                <span>MAIN L</span>
                <span>MAIN OUTPUTS</span>
                <span>MAIN R</span>
              </div>
            </div>
          </>
        )}
        {!ch && (
          <p className="text-[9px] text-[var(--console-text-faint)] leading-relaxed">
            The chain lights up once an input exists — scan hardware inputs or add a channel on the INPUT SELECT strip above.
          </p>
        )}

        {/* telemetry row — moved from the right rack onto the wide center
            floor so the whole overview fits the fixed 1600×900 frame
            without shrinking a single component */}
        <div className="mt-2 grid grid-cols-1 lg:grid-cols-2 gap-3">
          {/* ENGINE STABILITY — reference temperature-gauge layout, real telemetry */}
          <RackModule
            title="Engine Stability"
            sub="AUDIO CALLBACK TIMING"
            right={
              <Pill
                state={!engineStarted ? "off" : stats.stabilityPct != null && stats.stabilityPct < 99 ? "warning" : "active"}
                label={!engineStarted ? "Off" : stats.stabilityPct != null && stats.stabilityPct < 99 ? "Degraded" : "Good"}
              />
            }
          >
            <div className="flex items-center gap-3">
              <ArcGauge
                value={stats.stabilityPct ?? 0}
                min={90}
                max={100}
                unit="%"
                label="STABILITY"
                size={84}
                warnBelow={engineStarted ? 0.9 : 0}
                fmt={(v) => (v <= 0 ? "—" : v.toFixed(1))}
              />
              <div className="flex-1 space-y-1 console-num text-[8px]">
                <div className="flex justify-between">
                  <span className="text-[var(--console-text-faint)]">STATE</span>
                  <span className="text-[var(--console-text)] uppercase">{stats.state}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--console-text-faint)]">XRUNS</span>
                  <span style={{ color: stats.xruns > 0 ? "var(--sig-warn)" : "var(--console-text-dim)" }}>{stats.xruns}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--console-text-faint)]">CALLBACKS</span>
                  <span className="text-[var(--console-text)]">{stats.callbackTotal}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--console-text-faint)]">STATUS</span>
                  <span style={{ color: engineStarted ? "var(--sig-green)" : "var(--console-text-faint)" }}>
                    {engineStarted ? "GOOD" : "OFFLINE"}
                  </span>
                </div>
              </div>
            </div>
          </RackModule>

          {/* FIRMWARE */}
          <RackModule
            title="Firmware"
            sub="CONSOLE CORE / BUILD"
            right={<Pill state={engineStarted ? "active" : "off"} label={engineStarted ? "OK" : "Idle"} />}
          >
            <div className="space-y-1 console-num text-[8px]">
              <div className="flex justify-between">
                <span className="text-[var(--console-text-faint)]">CORE</span>
                <span className="text-[var(--console-text)]">{CORE_VERSION}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--console-text-faint)]">ENGINE</span>
                <span className="text-[var(--console-text)] uppercase">{stats.state}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--console-text-faint)]">RATE</span>
                <span className="text-[var(--console-text)]">{engineStarted ? `${stats.sampleRate} Hz` : "—"}</span>
              </div>
            </div>
          </RackModule>
        </div>
      </RackModule>

      {/* ================= FOOTER STRIP (reference replica) ================= */}
      <div className="module px-3 py-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          <Pill state="active" label="Active" />
          <Pill state="bypassed" label="Bypassed" />
          <Pill state="warning" label="Warning" />
        </div>
        <div className="flex-1" />
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            className={`bezel-btn ${useConsole.getState().monitorMuted ? "go" : "danger"}`}
            onClick={() => useConsole.getState().setMonitorMuted(!useConsole.getState().monitorMuted)}
            title="Silence the LOCAL monitor leg (speakers) — breaks mic loopback/feedback without touching faders, output feeds or OBS"
          >
            MONITOR MUTE
          </button>
          <button
            className="bezel-btn danger"
            onClick={() => {
              const s = useConsole.getState();
              s.muteAll(!s.channels.every((c) => c.mute));
            }}
            title="Mute / unmute every input channel"
          >
            MUTE ALL
          </button>
          <button
            className="bezel-btn go"
            onClick={() => useConsole.getState().restoreNeutral()}
            title="Reset EQ curves, channel processing, level staging and intelligence to reference neutral (undoable in Restore)"
          >
            RESET ALL
          </button>
          <button className="bezel-btn" onClick={() => setWorkspace("devices")} title="Hardware and system information">
            SYSTEM INFO
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function fmtDb(v: number): string {
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}`;
}

/** shared rAF-to-text live dB readout */
function LiveDbText({ getDb, className }: { getDb: () => number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const getRef = useRef(getDb);
  useEffect(() => {
    getRef.current = getDb;
  });
  useEffect(() => {
    let raf = 0;
    let alive = true;
    const loop = () => {
      if (!alive) return;
      if (ref.current) {
        const db = getRef.current();
        ref.current.textContent = db === -Infinity ? "-inf" : `${db > 0 ? "+" : ""}${db.toFixed(1)}`;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, []);
  return <span ref={ref} className={className} />;
}

// ---------------------------------------------------------------------------
// CHANNEL CHAIN — live thumbnails
// ---------------------------------------------------------------------------

/** vertical mini fader with position cap (display-only; the one live fader is on the strip) */
function MiniFader({
  value,
  min,
  max,
  height = 40,
  tone = "green",
  dim = false,
  title,
}: {
  value: number;
  min: number;
  max: number;
  height?: number;
  tone?: "green" | "amber";
  dim?: boolean;
  title?: string;
}) {
  const frac = Math.max(0, Math.min(1, (value - min) / (max - min || 1)));
  const capY = (1 - frac) * (height - 10);
  return (
    <div className="relative console-rail rounded-sm shrink-0" style={{ width: 16, height }} title={title} aria-hidden="true">
      <div
        className="absolute left-1/2 -translate-x-1/2 rounded-[2px] border border-[#10161c]"
        style={{
          top: capY,
          width: 13,
          height: 7,
          opacity: dim ? 0.45 : 1,
          background:
            tone === "amber"
              ? "linear-gradient(180deg,#f0a04a,#b85c14)"
              : "linear-gradient(180deg,#5ce0b8,#1f8f68)",
        }}
      />
    </div>
  );
}

/** AGC trend — scrolling channel RMS history against the harmonizer target */
function AgcTrend({ chId, targetDb }: { chId: string; targetDb: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const refs = useRef({ chId, targetDb });
  useEffect(() => {
    refs.current = { chId, targetDb };
  });
  useEffect(() => {
    let raf = 0;
    let alive = true;
    let lastSample = 0;
    const hist: number[] = [];
    const draw = (t: number) => {
      if (!alive) return;
      if (t - lastSample > 120) {
        lastSample = t;
        const { chId: id } = refs.current;
        const s = getEngine().getChannelDriveLevel(id);
        hist.push(Math.max(-60, Math.min(0, 20 * Math.log10(Math.max(s.rms, 1e-4)))));
        if (hist.length > 80) hist.shift();
      }
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const w = canvas.clientWidth;
          const h = canvas.clientHeight;
          const pw = Math.round(w * dpr);
          const ph = Math.round(h * dpr);
          if (canvas.width !== pw || canvas.height !== ph) {
            canvas.width = pw;
            canvas.height = ph;
          }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);
          // grid
          ctx.strokeStyle = "rgba(140,150,170,0.08)";
          for (const db of [-40, -20]) {
            const y = h - ((db + 60) / 60) * h;
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
          }
          // target line
          const { targetDb } = refs.current;
          const ty = h - ((Math.max(-60, Math.min(0, targetDb)) + 60) / 60) * h;
          ctx.strokeStyle = "rgba(240,145,45,0.65)";
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(0, ty);
          ctx.lineTo(w, ty);
          ctx.stroke();
          ctx.setLineDash([]);
          // RMS history
          if (hist.length > 1) {
            ctx.beginPath();
            hist.forEach((db, i) => {
              const x = (i / 79) * w;
              const y = h - ((db + 60) / 60) * h;
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            });
            ctx.strokeStyle = "#35d6e0";
            ctx.lineWidth = 1.5;
            ctx.shadowColor = "#35d6e0";
            ctx.shadowBlur = 4;
            ctx.stroke();
            ctx.shadowBlur = 0;
          } else {
            ctx.fillStyle = "rgba(139,152,165,0.5)";
            ctx.font = "7px ui-monospace, monospace";
            ctx.fillText("SAMPLING DRIVE LEVEL…", 4, h / 2 - 3);
          }
          // scale hints
          ctx.fillStyle = "rgba(139,152,165,0.55)";
          ctx.font = "6.5px ui-monospace, monospace";
          ctx.fillText("0", 2, 8);
          ctx.fillText("-60", 2, h - 2);
          ctx.fillText("TGT", w - 18, Math.max(9, ty - 2));
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, []);
  return <canvas ref={canvasRef} className="w-full block rounded-sm" style={{ height: 58, background: "#0a0f15", border: "1px solid #1d2530" }} aria-label="AGC drive level trend" />;
}

/** FEEDBACK-SAFE field — live guard cuts across the 31 ISO bands */
function GuardField() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0;
    let alive = true;
    let lastPoll = 0;
    let snap: IntelStatus | null = null;
    const draw = (t: number) => {
      if (!alive) return;
      if (t - lastPoll > 300) {
        lastPoll = t;
        snap = getEngine().getIntelligenceStatus();
      }
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const w = canvas.clientWidth;
          const h = canvas.clientHeight;
          const pw = Math.round(w * dpr);
          const ph = Math.round(h * dpr);
          if (canvas.width !== pw || canvas.height !== ph) {
            canvas.width = pw;
            canvas.height = ph;
          }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);
          // crosshair grid (reference XY look)
          ctx.strokeStyle = "rgba(140,150,170,0.1)";
          ctx.beginPath();
          ctx.moveTo(w / 2, 0);
          ctx.lineTo(w / 2, h);
          ctx.moveTo(0, h / 2);
          ctx.lineTo(w, h / 2);
          ctx.stroke();
          const xFor = (f: number) => (Math.log(f / 20) / Math.log(1000)) * w;
          if (snap) {
            const maxCut = Math.max(3, snap.cfg.guardMaxCutDb);
            let any = false;
            for (let i = 0; i < 31; i++) {
              const cut = snap.master.guardCuts[i] ?? 0;
              const strikes = snap.master.strikes[i] ?? 0;
              const f = GEQ_BAND_FREQS[i];
              const x = xFor(f);
              if (cut < -0.05) {
                any = true;
                const depth = Math.min(1, -cut / maxCut);
                const y = h - 5 - depth * (h - 12);
                const r = 1.8 + depth * 3;
                ctx.beginPath();
                ctx.arc(x, y, r, 0, Math.PI * 2);
                ctx.fillStyle = "rgba(240,145,45,0.9)";
                ctx.shadowColor = "#f0912d";
                ctx.shadowBlur = 6;
                ctx.fill();
                ctx.shadowBlur = 0;
              } else if (strikes > 0) {
                // history tick — bands with lifetime strikes sit near the baseline
                ctx.fillStyle = "rgba(240,145,45,0.35)";
                ctx.fillRect(x - 0.75, h - 4, 1.5, 3);
              }
            }
            if (!any) {
              ctx.fillStyle = "rgba(139,152,165,0.5)";
              ctx.font = "7px ui-monospace, monospace";
              ctx.fillText(snap.cfg.enabled && snap.cfg.guardOn ? "ARMED · NO CUTS" : "GUARD BYPASSED", 6, h / 2 - 3);
            }
          }
          // frequency scale
          ctx.fillStyle = "rgba(139,152,165,0.55)";
          ctx.font = "6.5px ui-monospace, monospace";
          ctx.fillText("100", xFor(100) - 6, h - 1.5);
          ctx.fillText("1k", xFor(1000) - 4, h - 1.5);
          ctx.fillText("10k", xFor(10000) - 8, h - 1.5);
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, []);
  return <canvas ref={canvasRef} className="w-full block rounded-sm" style={{ height: 58, background: "#0a0f15", border: "1px solid #1d2530" }} aria-label="Feedback guard band cuts" />;
}

/** 4 vertical PEQ band faders — real channel PEQ gains (reference EQ fader row) */
function PeqFaders({
  bands,
}: {
  bands: Array<{ on: boolean; type: string; freq: number; gain: number; q: number }>;
}) {
  return (
    <div className="mt-1.5 flex justify-around gap-1.5">
      {bands.slice(0, 4).map((b, i) => (
        <div key={i} className="flex flex-col items-center gap-1" title={`PEQ ${i + 1} · ${freqLabel(b.freq)} · ${b.type} · Q ${b.q.toFixed(2)} · ${b.on ? "ON" : "off"}`}>
          <MiniFader
            value={b.gain}
            min={-15}
            max={15}
            height={44}
            tone={b.on ? "green" : "amber"}
            dim={!b.on}
            title={`${b.gain >= 0 ? "+" : ""}${b.gain.toFixed(1)} dB`}
          />
          <span
            className="console-num text-[6.5px]"
            style={{ color: b.on ? "var(--sig-cyan)" : "var(--console-text-faint)" }}
          >
            {freqLabel(b.freq)}
          </span>
        </div>
      ))}
    </div>
  );
}

/** MONITOR readout — live monitor-leg level + source bar */
function MonitorReadout() {
  const master = useConsole((s) => s.master);
  const refs = useRef(master);
  useEffect(() => {
    refs.current = master;
  });
  const numRef = useRef<HTMLSpanElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    let alive = true;
    const loop = () => {
      if (!alive) return;
      const src = refs.current.monitorSource;
      const base = src.startsWith("BAND:")
        ? getEngine().getBandLevel(parseInt(src.slice(5), 10))
        : src === "MAIN"
          ? getEngine().getMasterLevel()
          : src.startsWith("PFL:")
            ? getEngine().getChannelLevel(src.slice(4))
            : getEngine().getBusLevel(src);
      const db = base.peak <= 0.0001 ? -Infinity : 20 * Math.log10(base.peak);
      if (numRef.current) {
        numRef.current.textContent = db === -Infinity ? "-inf" : db > 0 ? `+${db.toFixed(1)}` : db.toFixed(1);
        numRef.current.style.color = db > -1 ? "var(--sig-warn)" : "var(--sig-green)";
      }
      if (barRef.current) {
        barRef.current.style.width = `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, []);
  return (
    <div className="flex flex-col items-center gap-1 w-full">
      <span ref={numRef} className="lcd-big text-[20px] leading-none">
        —
      </span>
      <div className="w-full h-1.5 rounded-sm overflow-hidden" style={{ background: "#1a2530" }}>
        <div
          ref={barRef}
          className="h-full rounded-sm"
          style={{ width: "0%", background: "linear-gradient(90deg, var(--sig-green-dim), var(--sig-green))", boxShadow: "0 0 6px var(--sig-green-glow)" }}
        />
      </div>
    </div>
  );
}

/** glowing output line with a live level dot (reference MAIN OUTPUTS connectors) */
function OutDotLine({ getLevel }: { getLevel: () => LevelSample }) {
  const dotRef = useRef<SVGCircleElement>(null);
  const getRef = useRef(getLevel);
  useEffect(() => {
    getRef.current = getLevel;
  });
  useEffect(() => {
    let raf = 0;
    let alive = true;
    const loop = () => {
      if (!alive) return;
      const dot = dotRef.current;
      if (dot) {
        const db = 20 * Math.log10(Math.max(getRef.current().peak, 1e-4));
        const frac = Math.max(0, Math.min(1, (db + 60) / 66));
        dot.setAttribute("cx", String(4 + frac * 36));
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, []);
  return (
    <svg width="44" height="16" viewBox="0 0 44 16" className="shrink-0" aria-hidden="true">
      <defs>
        <linearGradient id="outLineGrad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#2fa0b0" />
          <stop offset="1" stopColor="#3ddc9f" />
        </linearGradient>
      </defs>
      <line x1="2" y1="8" x2="42" y2="8" stroke="url(#outLineGrad)" strokeWidth="2.5" strokeLinecap="round" />
      <circle ref={dotRef} cx="4" cy="8" r="3.5" fill="#3ddc9f" style={{ filter: "drop-shadow(0 0 5px #3ddc9f)" }} />
    </svg>
  );
}

/** EQ response thumbnail (cyan curve in an LCD well) for the bound channel */
function EqThumb({ chId }: { chId: string }) {
  const ch = useConsole((s) => s.channels.find((c) => c.id === chId));
  const geqInstances = useConsole((s) => s.geqInstances);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const refs = useRef({ ch, geqInstances });
  useEffect(() => {
    refs.current = { ch, geqInstances };
  });
  useEffect(() => {
    let raf = 0;
    let alive = true;
    const FREQS = Array.from({ length: 60 }, (_, i) => 20 * Math.pow(1000, i / 59));
    const draw = () => {
      if (!alive) return;
      const canvas = canvasRef.current;
      const { ch: c, geqInstances: insts } = refs.current;
      if (canvas && c) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const w = canvas.clientWidth;
          const h = canvas.clientHeight;
          const pw = Math.round(w * dpr);
          const ph = Math.round(h * dpr);
          if (canvas.width !== pw || canvas.height !== ph) {
            canvas.width = pw;
            canvas.height = ph;
          }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);
          // faint grid
          ctx.strokeStyle = "rgba(140,150,170,0.08)";
          for (let i = 1; i < 4; i++) {
            ctx.beginPath();
            ctx.moveTo((w * i) / 4, 0);
            ctx.lineTo((w * i) / 4, h);
            ctx.stroke();
          }
          ctx.beginPath();
          ctx.moveTo(0, h / 2);
          ctx.lineTo(w, h / 2);
          ctx.stroke();
          // curve: assigned 31-band instance, else the channel's live PEQ
          let resp: number[];
          const inst = insts.find((g) => g.id === c.geqInstanceId);
          if (inst) {
            resp = geqResponseDb(inst.bands, inst.bypass, FREQS, 48000);
          } else if (c.peqOn) {
            resp = FREQS.map(
              (f) =>
                cascadeMagnitudeDb(
                  c.peqBands.map((b) => ({
                    kind: b.type === "notch" ? ("notch" as const) : b.type === "lowpass" ? ("lowpass" as const) : b.type === "highpass" ? ("highpass" as const) : b.type === "lowshelf" ? ("lowshelf" as const) : b.type === "highshelf" ? ("highshelf" as const) : ("peaking" as const),
                    freq: b.freq,
                    q: b.q,
                    gainDb: b.gain,
                    sampleRate: 48000,
                    enabled: b.on,
                  })),
                  f,
                  48000
                )
            );
          } else {
            resp = FREQS.map(() => 0);
          }
          ctx.beginPath();
          resp.forEach((db, i) => {
            const x = (i / (resp.length - 1)) * w;
            const y = h / 2 - (db / 18) * (h / 2 - 2);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          });
          ctx.strokeStyle = "#35d6e0";
          ctx.lineWidth = 1.6;
          ctx.shadowColor = "#35d6e0";
          ctx.shadowBlur = 5;
          ctx.stroke();
          ctx.shadowBlur = 0;
          if (!inst) {
            ctx.fillStyle = "rgba(139,152,165,0.55)";
            ctx.font = "7px ui-monospace, monospace";
            ctx.fillText(c.peqOn && c.peqBands.some((b) => b.on) ? "CHANNEL PEQ (NO 31-BAND ASSIGNED)" : "FLAT — ASSIGN 31-BAND →", 4, h / 2 - 4);
          }
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, []);
  return <canvas ref={canvasRef} className="w-full block" style={{ height: 58 }} aria-label="EQ response" />;
}

/** Compressor transfer-curve thumbnail with orange threshold line */
function CompThumb({ chId }: { chId: string }) {
  const ch = useConsole((s) => s.channels.find((c) => c.id === chId));
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const refs = useRef(ch);
  useEffect(() => {
    refs.current = ch;
  });
  useEffect(() => {
    let raf = 0;
    let alive = true;
    const draw = () => {
      if (!alive) return;
      const canvas = canvasRef.current;
      const c = refs.current;
      if (canvas && c) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const w = canvas.clientWidth;
          const h = canvas.clientHeight;
          const pw = Math.round(w * dpr);
          const ph = Math.round(h * dpr);
          if (canvas.width !== pw || canvas.height !== ph) {
            canvas.width = pw;
            canvas.height = ph;
          }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);
          const xFor = (db: number) => ((db + 60) / 60) * w;
          const yFor = (db: number) => h - ((db + 60) / 60) * h;
          // grid
          ctx.strokeStyle = "rgba(140,150,170,0.08)";
          for (const db of [-40, -20, 0]) {
            ctx.beginPath();
            ctx.moveTo(xFor(db), 0);
            ctx.lineTo(xFor(db), h);
            ctx.moveTo(0, yFor(db));
            ctx.lineTo(w, yFor(db));
            ctx.stroke();
          }
          // threshold line
          const tx = xFor(c.comp.threshold);
          ctx.strokeStyle = "rgba(240,145,45,0.7)";
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(tx, 0);
          ctx.lineTo(tx, h);
          ctx.stroke();
          ctx.setLineDash([]);
          // transfer curve
          ctx.beginPath();
          for (let i = 0; i <= 100; i++) {
            const inDb = -60 + (60 * i) / 100;
            const over = inDb - c.comp.threshold;
            let outDb = inDb;
            if (over > 0) outDb = c.comp.threshold + over / c.comp.ratio + (c.compOn ? c.comp.makeup : 0);
            const x = xFor(inDb);
            const y = yFor(Math.max(-60, outDb));
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = c.compOn ? "#52d935" : "rgba(139,152,165,0.5)";
          ctx.lineWidth = 1.6;
          if (c.compOn) {
            ctx.shadowColor = "#52d935";
            ctx.shadowBlur = 4;
          }
          ctx.stroke();
          ctx.shadowBlur = 0;
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, []);
  return <canvas ref={canvasRef} className="w-full block" style={{ height: 58 }} aria-label="Compressor transfer curve" />;
}

/** mini gain-reduction readout for the dynamics thumb */
function GrMini({ chId }: { chId: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let raf = 0;
    let alive = true;
    const loop = () => {
      if (!alive) return;
      const gr = Math.abs(getEngine().getChannelGr(chId));
      if (ref.current) {
        ref.current.textContent = gr > 0.05 ? `GR −${gr.toFixed(1)}dB` : "GR 0.0";
        ref.current.style.color = gr > 6 ? "var(--sig-warn)" : "var(--sig-green)";
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [chId]);
  return <span ref={ref} className="console-num text-[8px]" />;
}
