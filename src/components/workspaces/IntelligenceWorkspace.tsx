"use client";
/**
 * SIGNAL INTELLIGENCE v2 — the broadcast leveling architecture.
 *
 * Division of labor (why the output is constant instead of pumped):
 *
 *   LEVELER (slow) — per-channel program-loudness rides. Deadband +
 *   hysteresis: inside ±agcDeadbandDb of the target the gain is perfectly
 *   still. Dwell-qualified release: a deficit must prove itself (300 ms
 *   standard) so musical dips and speech pauses are never chased.
 *   Rate-limited rides: 10 dB/s down / 4–8 dB/s up (standard) landing on
 *   smooth 80 ms exponential ramps. The silence gate HOLDS the gain — only
 *   after 2 s of true silence does it crawl back toward unity (1 dB/s).
 *
 *   LIMITER (fast) — the native engine's W3C-parity compressor (20:1, 2 ms attack)
 *   plus the harmonic soft ceiling own every peak, sample-accurate and
 *   transparent. The supervisor never races the limiter.
 *
 *   GUARD (rare) — watches the limiter's own gain reduction. Sustained
 *   stress (GR beyond the threshold for ≥ 600 ms) means structural trouble
 *   (resonance / sustained overdrive): only then are the offending ISO
 *   bands attributed and cut, recovering later. Transient limiting — the
 *   limiter simply doing its job — never triggers the guard.
 *
 * The LEVEL TRACE panel is the proof: the source drive may wander, the
 * delivered output holds the target line flat.
 *
 * AUTO — the engine acts on its own. MANUAL — detection runs, the operator
 * applies suggested strikes/trims.
 */
import { useEffect, useRef, useState } from "react";
import { BrainCircuit, ShieldAlert, Waves, RotateCcw, Zap, Activity } from "lucide-react";
import { getEngine } from "@/lib/engine/client";
import type { IntelStatus, IntelSuggestion, LevelerPhase } from "@/lib/engine/types";
import { GEQ_BAND_FREQS, freqLabel } from "@/lib/engine/display";
import { useConsole } from "@/store/consoleStore";
import { Knob, LevelMeter, LED } from "@/components/console/controls";
import { Pill } from "@/components/console/rack";

const fmtDb = (v: number) => (v <= -119.5 ? "-inf" : `${v > 0 ? "+" : ""}${v.toFixed(1)}`);

const RESPONSE_INFO: Record<
  "slow" | "standard" | "fast",
  { hint: string; desc: string }
> = {
  slow: {
    hint: "Laziest, most transparent rides",
    desc: "SLOW — 6 dB/s down · 2–4 dB/s up · 500 ms dwell. Widest program dynamics, slowest catch (a 12 dB drop recovers in ≈ 4–5 s). For music-first programs.",
  },
  standard: {
    hint: "Broadcast-standard ballistics",
    desc: "STANDARD — 10 dB/s down · 4–8 dB/s up · 300 ms dwell. A 12 dB drop is caught in ≈ 2 s on a smooth ramp; small corrections inside the deadband never move the gain at all.",
  },
  fast: {
    hint: "Quickest catch, least tolerant of dynamics",
    desc: "FAST — 16 dB/s down · 6–12 dB/s up · 150 ms dwell. Catches a 12 dB drop in ≈ 1.2 s. On very dynamic program the ride itself may become noticeable — prefer STANDARD for music.",
  },
};

const PHASE_INFO: Record<LevelerPhase, { label: string; color: string; title: string }> = {
  idle: { label: "IDLE", color: "var(--console-text-faint)", title: "Stage transparent — no source or leveler bypassed" },
  hold: { label: "HOLD", color: "var(--console-green)", title: "Inside the deadband — the gain is deliberately still (healthy resting state)" },
  boost: { label: "BOOST", color: "var(--console-green)", title: "Riding up — dwell-qualified deficit, rate-limited smooth ramp" },
  trim: { label: "TRIM", color: "var(--console-amber)", title: "Easing down — sustained hot drive or peak-ceiling protection" },
  gated: { label: "GATED", color: "var(--console-amber)", title: "Below the −55 dBFS silence gate — gain frozen (never boosts silence)" },
  manual: { label: "MNL", color: "var(--console-amber)", title: "MANUAL — the operator's fader is the gain" },
};

export default function IntelligenceWorkspace() {
  const intelligence = useConsole((s) => s.intelligence);
  const engineStarted = useConsole((s) => s.engineStarted);
  const updateIntelligence = useConsole((s) => s.updateIntelligence);
  const setChannelAgcEngaged = useConsole((s) => s.setChannelAgcEngaged);
  const setChannelManualGain = useConsole((s) => s.setChannelManualGain);
  const applyGuardSuggestion = useConsole((s) => s.applyGuardSuggestion);
  const dismissGuardSuggestion = useConsole((s) => s.dismissGuardSuggestion);
  const resetGuardCuts = useConsole((s) => s.resetGuardCuts);

  // low-frequency status poll — numeric readouts and suggestion queue
  const [status, setStatus] = useState<IntelStatus | null>(null);
  useEffect(() => {
    const t = setInterval(() => setStatus(getEngine().getIntelligenceStatus()), 250);
    return () => clearInterval(t);
  }, []);

  const cfg = intelligence;
  const armed = cfg.enabled;
  const auto = cfg.mode === "auto";
  const cutBands = status ? status.master.guardCuts.reduce((a, c) => a + (c < -0.01 ? 1 : 0), 0) : 0;
  const guardTrim = status?.master.guardTrimDb ?? 0;
  const stress = status?.master.stress ?? false;
  const limiterGr = status?.master.limiterGrDb ?? 0;
  const liveChs = (status?.channels ?? []).filter((c) => c.active);
  const riding = liveChs.filter((c) => c.engaged && (c.phase === "boost" || c.phase === "trim"));
  const state = useConsole.getState;
  const chName = (id: string) => state().channels.find((c) => c.id === id)?.name ?? id;
  const rateInfo = {
    slow: { down: 6, up: "2–4", dwell: 500 },
    standard: { down: 10, up: "4–8", dwell: 300 },
    fast: { down: 16, up: "6–12", dwell: 150 },
  }[cfg.agcResponse];

  const summary = !engineStarted
    ? "STAGE THE ENGINE — INTELLIGENCE ARMS ITSELF WITH THE AUDIO ENGINE"
    : !armed
      ? "INTELLIGENCE DISARMED — RAW CHAIN, NO AUTOMATIC CORRECTION"
      : auto
        ? cutBands > 0 || guardTrim < -0.01
          ? `GUARD ACTIVE — ${cutBands} BAND${cutBands === 1 ? "" : "S"} CUT${guardTrim < -0.01 ? " + MASTER TRIM" : ""} — RECOVERING ONCE CLEAN`
          : stress
            ? `LIMITER STRESS — GR ${fmtDb(limiterGr)} dB SUSTAINED — ATTRIBUTING / STRIKING`
            : riding.length > 0
              ? `LEVELER RIDING — ${riding.map((c) => `${chName(c.id).toUpperCase()} ${fmtDb(c.gainDb)}`).join(" · ")} — SMOOTH RATE-LIMITED RAMPS`
              : `OUTPUT STABLE — SOURCES WITHIN ±${cfg.agcDeadbandDb.toFixed(1)} dB DEADBAND — LIMITER + GUARD STANDING BY`
        : cutBands > 0
          ? `MANUAL MODE — DETECTION LIVE · ${cutBands} OPERATOR CUT(S) APPLIED`
          : "MANUAL MODE — DETECTION LIVE · SUGGESTIONS WAIT FOR THE OPERATOR";

  // one honest line: why the leveler is (or is not) moving right now
  const levelerState = (): { tone: "active" | "warn"; text: string } => {
    if (!engineStarted)
      return {
        tone: "warn",
        text: "ENGINE OFFLINE — the leveler arms itself the moment you start the audio engine.",
      };
    if (!armed)
      return { tone: "warn", text: "INTELLIGENCE DISARMED — engage the ARMED pill in the header to let it work." };
    if (!cfg.agcOn)
      return {
        tone: "warn",
        text: "CHANNEL LEVELER BYPASSED — engage the CHANNEL LEVELER pill above to enable per-channel compensation.",
      };
    const chs = status?.channels ?? [];
    if (chs.length === 0)
      return {
        tone: "warn",
        text: "NO CHANNELS IN THE RUNTIME — assign an input to a channel (CHANNEL workspace) first.",
      };
    const live = chs.filter((c) => c.active);
    if (live.length === 0)
      return {
        tone: "warn",
        text: "NO LIVE SOURCE — the channels exist but no input is delivering audio right now.",
      };
    const engagedLive = live.filter((c) => c.engaged);
    if (engagedLive.length === 0)
      return {
        tone: "warn",
        text: "ALL LIVE CHANNELS BYPASSED — press ENGAGED on a channel row below to include it.",
      };
    if (!auto) {
      const pend = engagedLive.filter((c) => {
        const manual = cfg.manualChannelGain[c.id] ?? 0;
        return Math.abs(c.suggestedDb - manual) > 0.5;
      });
      if (pend.length > 0) {
        const detail = pend.map((c) => `${chName(c.id).toUpperCase()} ${fmtDb(c.suggestedDb)} dB`).join(" · ");
        return {
          tone: "warn",
          text: `MANUAL MODE — the engine is HOLDING suggested compensation (${detail}). Nothing moves until you apply it — press APPLY SUGGESTED GAIN or switch to AUTO.`,
        };
      }
      return {
        tone: "warn",
        text: "MANUAL MODE — detection runs but nothing moves by itself. Use the SUG buttons or the faders below; switch to AUTO for automatic compensation.",
      };
    }
    const ridingNow = engagedLive.filter((c) => c.phase === "boost" || c.phase === "trim");
    if (ridingNow.length > 0) {
      const detail = ridingNow
        .map((c) => `${chName(c.id).toUpperCase()} ${fmtDb(c.gainDb)} dB (${PHASE_INFO[c.phase].label})`)
        .join(" · ");
      return {
        tone: "active",
        text: `RIDING NOW — ${detail} — rate-limited ${RESPONSE_INFO[cfg.agcResponse].hint.toLowerCase()}, every move a smooth 80 ms ramp. Watch the LEVEL TRACE below: the output holds the target while the source wanders.`,
      };
    }
    const gated = engagedLive.filter((c) => c.phase === "gated");
    if (gated.length === engagedLive.length)
      return {
        tone: "warn",
        text: "SILENCE GATED — live sources sit below −55 dBFS RMS; the leveler holds its gain frozen and never boosts silence.",
      };
    const loudest = Math.max(...engagedLive.map((c) => c.rmsDb));
    return {
      tone: "active",
      text: `HOLDING — loudest drive ${fmtDb(loudest)} dB vs target ${cfg.agcTargetDb} dB is inside the ±${cfg.agcDeadbandDb.toFixed(1)} dB deadband, so the gain is deliberately still. This stillness — not constant correction — is what keeps the output smooth and constant.`,
    };
  };

  // guard status — one honest line about the stress watch
  const guardState = (): { tone: "active" | "warn"; text: string } => {
    if (!engineStarted) return { tone: "warn", text: "ENGINE OFFLINE — the guard arms with the audio engine." };
    if (!cfg.guardOn) return { tone: "warn", text: "GUARD BYPASSED — sustained limiter stress will pass uncorrected." };
    if (cutBands > 0 || guardTrim < -0.01) {
      return {
        tone: "warn",
        text: stress
          ? `STRESS ACTIVE — limiter GR ${fmtDb(limiterGr)} dB sustained: ${cutBands} band(s) cut${guardTrim < -0.01 ? ` + master trim ${fmtDb(guardTrim)} dB` : ""}. Strikes continue while the stress persists; bands recover on a smooth fade after ${cfg.guardReleaseMs / 1000}s clean.`
          : `RECOVERING — stress cleared; ${cutBands} band(s) handing back on a continuous ~1.2 s fade after the ${cfg.guardReleaseMs / 1000}s hold.`,
      };
    }
    if (stress)
      return {
        tone: "warn",
        text: `LIMITER STRESS — GR ${fmtDb(limiterGr)} dB beyond the −${cfg.guardStressDb.toFixed(1)} dB threshold, holding… attribution strikes if it persists past 600 ms.`,
      };
    if (limiterGr < -0.5)
      return {
        tone: "active",
        text: `WATCHING — the limiter is riding transients (${fmtDb(limiterGr)} dB GR), below the stress threshold. This is normal, transparent peak control: the guard does not touch what the limiter already handles.`,
      };
    return {
      tone: "active",
      text: "IDLE — no sustained stress. The limiter owns the peaks; this guard only fixes structure (resonances, sustained overdrive).",
    };
  };

  // chain strip live values
  const traced = liveChs.filter((c) => c.engaged);
  const traceCh = traced.length ? traced.reduce((a, c) => (c.rmsDb > a.rmsDb ? c : a)) : null;

  return (
    <div className="p-3 space-y-3 h-full flex flex-col">
      {/* header — pinned */}
      <div className="console-panel min-h-11 px-3 py-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 shrink-0">
        <BrainCircuit size={13} className="text-[var(--console-amber)]" />
        <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-amber)]">
          SIGNAL INTELLIGENCE
        </span>
        <span className="console-label hidden lg:inline">{summary}</span>
        <div className="flex-1" />
        <div className="flex items-center flex-wrap gap-1.5">
          <button
            onClick={() => updateIntelligence({ mode: "auto" })}
            className={`h-7 px-3 rounded-sm border text-[9px] font-bold tracking-widest ${
              auto
                ? "border-[var(--console-amber-dim)] text-[var(--console-amber)] bg-[var(--console-amber)]/12"
                : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:text-[var(--console-text)]"
            }`}
            aria-pressed={auto}
            title="AUTO — the engine acts on its own"
          >
            <Zap size={9} className="inline mr-1 -mt-0.5" />
            AUTO
          </button>
          <button
            onClick={() => updateIntelligence({ mode: "manual" })}
            className={`h-7 px-3 rounded-sm border text-[9px] font-bold tracking-widest ${
              !auto
                ? "border-[var(--console-amber-dim)] text-[var(--console-amber)] bg-[var(--console-amber)]/12"
                : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:text-[var(--console-text)]"
            }`}
            aria-pressed={!auto}
            title="MANUAL — detect and suggest; the operator applies"
          >
            MANUAL
          </button>
          <Pill
            state={armed ? "active" : "bypassed"}
            label={armed ? "ARMED" : "DISARMED"}
            onClick={() => updateIntelligence({ enabled: !armed })}
            title="Master arm for the intelligence engine"
          />
          <button
            onClick={resetGuardCuts}
            className="h-7 px-2 rounded-sm border border-[var(--console-border)] text-[var(--console-text-dim)] hover:text-[var(--console-amber)] flex items-center gap-1"
            title="Clear all guard cuts — restore the programmed EQ curve"
          >
            <RotateCcw size={10} />
            <span className="text-[8.5px] font-bold tracking-widest">RESET</span>
          </button>
        </div>
      </div>

      {/* THE CHAIN — live stage strip (pinned under the header) */}
      <div className="console-panel px-3 py-2 shrink-0">
        <div className="console-label mb-1.5" style={{ fontSize: 7 }}>
          THE BROADCAST CHAIN — DIVISION OF LABOR · SLOW LEVELER OWNS LOUDNESS · NATIVE LIMITER OWNS PEAKS · GUARD
          FIXES STRUCTURE
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <ChainStage
            title="SOURCE DRIVE"
            value={traceCh ? `${fmtDb(traceCh.rmsDb)} dB` : "NO LIVE SRC"}
            sub={traceCh ? chName(traceCh.id).toUpperCase() : "pre-leveler, post-filters"}
            tone={traceCh ? (traceCh.rmsDb < -55 ? "amber" : "green") : "dim"}
          />
          <ChainArrow />
          <ChainStage
            title="LEVELER"
            value={traceCh ? `${fmtDb(traceCh.gainDb)} dB` : "—"}
            sub={traceCh ? PHASE_INFO[traceCh.phase].label : "slow · deadbanded"}
            tone={traceCh ? (traceCh.phase === "boost" || traceCh.phase === "hold" ? "green" : traceCh.phase === "idle" ? "dim" : "amber") : "dim"}
          />
          <ChainArrow />
          <ChainStage
            title="LIMITER"
            value={`${fmtDb(limiterGr)} dB GR`}
            sub="20:1 · 2 ms · native"
            tone={limiterGr < -cfg.guardStressDb ? "red" : limiterGr < -0.5 ? "amber" : "dim"}
          />
          <ChainArrow />
          <ChainStage
            title="GUARD"
            value={cutBands > 0 ? `${cutBands} CUT` : stress ? "STRESS" : "IDLE"}
            sub={guardTrim < -0.01 ? `trim ${fmtDb(guardTrim)} dB` : "sustained-stress watch"}
            tone={cutBands > 0 || stress ? "red" : "dim"}
          />
          <ChainArrow />
          <ChainStage
            title="SOFT CEILING"
            value={cfg.softCeilingOn ? "IN CIRCUIT" : "BYPASS"}
            sub="waveshaper · |out| < 1.0"
            tone={cfg.softCeilingOn ? "green" : "amber"}
          />
          <ChainArrow />
          <ChainStage
            title="OUTPUT"
            value={`${fmtDb(status?.master.rmsDb ?? -120)} dB`}
            sub={`PK ${fmtDb(status?.master.peakDb ?? -120)} dB`}
            tone="green"
          />
        </div>
      </div>

      {/* content zone — the deep engineering page scrolls INSIDE the pane:
          the frame, header and chain never move (fixed console screen) */}
      <div className="flex-1 min-h-0 overflow-y-auto console-scroll pr-1 -mr-1">
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3 items-start">
        {/* LEVELER */}
        <div className="console-panel p-3 xl:col-span-2 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="console-label flex items-center gap-1.5">
              <Waves size={11} className="text-[var(--console-amber)]" />
              LEVELER — SLOW PROGRAM-LOUDNESS RIDES
            </span>
            <div className="flex items-center flex-wrap gap-1.5">
              <Pill
                state={cfg.agcOn ? "active" : "bypassed"}
                label="CHANNEL LEVELER"
                onClick={() => updateIntelligence({ agcOn: !cfg.agcOn })}
                title="Per-channel leveler master switch"
              />
              <Pill
                state={cfg.masterAgcOn ? "active" : "bypassed"}
                label="BUS TRIM"
                onClick={() => updateIntelligence({ masterAgcOn: !cfg.masterAgcOn })}
                title="Optional slow bus trim (default off — per-channel levelers do the work; two leveling AGCs in series breathe against each other)"
              />
            </div>
          </div>

          {/* live state line — says exactly why the leveler is (or is not) moving */}
          {(() => {
            const ls = levelerState();
            const pending = (status?.channels ?? []).filter((c) => {
              if (!c.active || !c.engaged) return false;
              const manual = intelligence.manualChannelGain[c.id] ?? 0;
              return Math.abs(c.suggestedDb - manual) > 0.5;
            });
            const applyAll = () => {
              const st = useConsole.getState();
              for (const c of pending) st.setChannelManualGain(c.id, c.suggestedDb);
              st.pushLog(
                "info",
                "intelligence",
                `Operator applied suggested make-up gain on ${pending.length} channel(s)`
              );
            };
            return (
              <div
                className="rounded-sm border px-2.5 py-1.5 flex items-start gap-2"
                style={{
                  borderColor:
                    ls.tone === "active" ? "rgba(52,209,123,0.35)" : "rgba(245,166,35,0.35)",
                  background:
                    ls.tone === "active" ? "rgba(52,209,123,0.06)" : "rgba(245,166,35,0.06)",
                }}
              >
                <LED on size={6} color={ls.tone === "active" ? "green" : "amber"} />
                <span
                  className="text-[9px] leading-snug"
                  style={{
                    color: ls.tone === "active" ? "var(--console-green)" : "var(--console-amber)",
                  }}
                >
                  LEVELER: {ls.text}
                </span>
                {!auto && pending.length > 0 && (
                  <button
                    onClick={applyAll}
                    className="ml-auto shrink-0 h-6 px-2.5 rounded-sm border border-[var(--console-amber-dim)] text-[8.5px] font-bold tracking-wider text-[var(--console-amber)] hover:bg-[var(--console-amber)]/10"
                    title="Apply the suggested make-up gain to every waiting channel now"
                  >
                    APPLY SUGGESTED GAIN ({pending.length})
                  </button>
                )}
              </div>
            );
          })()}

          <div className="grid grid-cols-3 sm:grid-cols-5 gap-3">
            <Knob
              label="TARGET"
              unit="dB"
              value={cfg.agcTargetDb}
              min={-40}
              max={-3}
              step={0.5}
              defaultValue={-18}
              bypassed={!cfg.agcOn}
              onChange={(v) => updateIntelligence({ agcTargetDb: v })}
              fmt={(v) => v.toFixed(1)}
            />
            <Knob
              label="CEILING"
              unit="dB"
              value={cfg.agcCeilingDb}
              min={-18}
              max={-0.5}
              step={0.5}
              defaultValue={-6}
              bypassed={!cfg.agcOn}
              onChange={(v) => updateIntelligence({ agcCeilingDb: v })}
              fmt={(v) => v.toFixed(1)}
            />
            <Knob
              label="DEADBAND"
              unit="dB"
              value={cfg.agcDeadbandDb}
              min={0.5}
              max={6}
              step={0.25}
              defaultValue={2}
              bypassed={!cfg.agcOn}
              onChange={(v) => updateIntelligence({ agcDeadbandDb: v })}
              fmt={(v) => `±${v.toFixed(2)}`}
            />
            <Knob
              label="MAX BOOST"
              unit="dB"
              value={cfg.agcMaxBoostDb}
              min={0}
              max={36}
              step={1}
              defaultValue={24}
              bypassed={!cfg.agcOn}
              onChange={(v) => updateIntelligence({ agcMaxBoostDb: Math.round(v) })}
              fmt={(v) => `+${v.toFixed(0)}`}
            />
            <Knob
              label="MAX CUT"
              unit="dB"
              value={cfg.agcMaxCutDb}
              min={0}
              max={24}
              step={1}
              defaultValue={12}
              bypassed={!cfg.agcOn}
              onChange={(v) => updateIntelligence({ agcMaxCutDb: Math.round(v) })}
              fmt={(v) => `-${v.toFixed(0)}`}
            />
          </div>

          {/* response profile */}
          <div className="console-panel-inset p-2.5 space-y-1.5">
            <div className="flex items-center flex-wrap gap-1.5">
              <span className="console-label" style={{ fontSize: 7 }}>
                RESPONSE
              </span>
              {(["slow", "standard", "fast"] as const).map((r) => (
                <button
                  key={r}
                  onClick={() => updateIntelligence({ agcResponse: r })}
                  aria-pressed={cfg.agcResponse === r}
                  title={RESPONSE_INFO[r].hint}
                  className={`h-6 px-2.5 rounded-sm border text-[8.5px] font-bold tracking-widest ${
                    cfg.agcResponse === r
                      ? "border-[var(--console-amber-dim)] text-[var(--console-amber)] bg-[var(--console-amber)]/12"
                      : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:text-[var(--console-text)]"
                  }`}
                >
                  {r.toUpperCase()}
                </button>
              ))}
              <span className="flex-1" />
              <span className="console-num text-[7.5px] text-[var(--console-text-faint)]">
                RIDE RATES (dB/s): ↓ {rateInfo.down} · ↑ {rateInfo.up} · DWELL {rateInfo.dwell} ms
              </span>
            </div>
            <p className="text-[8.5px] text-[var(--console-text-faint)] leading-snug">
              {RESPONSE_INFO[cfg.agcResponse].desc}
            </p>
          </div>

          {/* channel rows */}
          <div className="space-y-1.5 max-h-72 overflow-y-auto console-scroll pr-1">
            {(status?.channels.length ?? 0) === 0 && (
              <div className="text-[9px] text-[var(--console-text-faint)] py-2">
                No channels in the runtime — channels appear here when inputs are assigned.
              </div>
            )}
            {status?.channels.map((cs) => {
              const name = chName(cs.id);
              const manualDb = cfg.manualChannelGain[cs.id] ?? 0;
              const phase = PHASE_INFO[cs.phase];
              return (
                <div
                  key={cs.id}
                  className="console-panel-inset px-2 py-1.5 flex flex-wrap items-center gap-2"
                >
                  <LED on={cs.clip} color="red" size={6} title="Channel running hot post-fader (detection only)" />
                  <button
                    className="console-num text-[7.5px] font-bold px-1.5 h-5 rounded-sm border tracking-wider"
                    style={{
                      borderColor: cs.engaged && cs.active ? phase.color : "var(--console-border)",
                      color: cs.engaged && cs.active ? phase.color : "var(--console-text-faint)",
                    }}
                    title={phase.title}
                    aria-label={`Leveler phase: ${phase.label}`}
                  >
                    {phase.label}
                  </button>
                  <span
                    className="text-[9px] console-num w-24 truncate"
                    title={name}
                    style={{ color: cs.active ? "var(--console-text)" : "var(--console-text-faint)" }}
                  >
                    {name.toUpperCase()}
                  </span>
                  <LevelMeter
                    getLevel={() => getEngine().getChannelDriveLevel(cs.id)}
                    orientation="horizontal"
                    width={90}
                    height={10}
                    showHold={false}
                  />
                  <span className="console-num text-[8.5px] text-[var(--console-text-dim)] w-14 text-right">
                    {fmtDb(cs.rmsDb)} dB
                  </span>
                  <span
                    className="console-num text-[9px] w-16 text-right"
                    style={{
                      color:
                        cs.gainDb > 0.05
                          ? "var(--console-green)"
                          : cs.gainDb < -0.05
                            ? "var(--console-amber)"
                            : "var(--console-text-faint)",
                    }}
                  >
                    {auto ? (cs.engaged ? `RIDE ${fmtDb(cs.gainDb)}` : "BYP") : `MNL ${fmtDb(manualDb)}`}
                  </span>
                  <div className="flex-1" />
                  {auto ? (
                    <button
                      onClick={() => setChannelAgcEngaged(cs.id, !cs.engaged)}
                      className={`h-5 px-1.5 rounded-sm border text-[7.5px] font-bold tracking-wider ${
                        cs.engaged
                          ? "border-[var(--console-green)]/60 text-[var(--console-green)]"
                          : "border-[var(--console-border)] text-[var(--console-text-faint)]"
                      }`}
                      title="Engage / bypass the leveler on this channel"
                    >
                      {cs.engaged ? "ENGAGED" : "BYPASS"}
                    </button>
                  ) : (
                    <div className="flex items-center gap-2">
                      {Math.abs(cs.suggestedDb - manualDb) > 0.5 && cs.active && cs.engaged && (
                        <button
                          onClick={() => setChannelManualGain(cs.id, cs.suggestedDb)}
                          className="h-5 px-1.5 rounded-sm border border-[var(--console-amber-dim)] text-[7.5px] font-bold text-[var(--console-amber)]"
                          title={`Apply the suggested make-up gain (${fmtDb(cs.suggestedDb)} dB)`}
                        >
                          SUG {fmtDb(cs.suggestedDb)}
                        </button>
                      )}
                      <input
                        type="range"
                        min={-24}
                        max={24}
                        step={0.5}
                        value={manualDb}
                        onChange={(e) => setChannelManualGain(cs.id, parseFloat(e.target.value))}
                        className="w-28 accent-[var(--console-amber)]"
                        aria-label={`Manual make-up gain for ${name}`}
                      />
                      <span className="console-num text-[8px] text-[var(--console-text-faint)] w-10">
                        {fmtDb(manualDb)} dB
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* master bus row */}
          <div className="console-panel-inset p-2.5 flex flex-wrap items-center gap-3">
            <div className="min-w-[180px] flex-1" style={{ minWidth: 220 }}>
              <div className="flex items-center justify-between mb-1">
                <span className="console-label" style={{ fontSize: 7 }}>
                  MASTER OUTPUT · POST EVERYTHING
                </span>
                <StressLed />
              </div>
              <LevelMeter
                getLevel={() => getEngine().getMasterLevel()}
                orientation="horizontal"
                width={220}
                height={14}
                showHold
              />
            </div>
            <Readout
              label="BUS TRIM"
              value={cfg.masterAgcOn ? (status?.master.agcDb ?? 0) : 0}
              fmt={cfg.masterAgcOn ? fmtDb : () => "OFF"}
            />
            <Readout label="LIMITER GR" value={limiterGr} fmt={fmtDb} red />
            <Readout label="GUARD TRIM" value={guardTrim} fmt={fmtDb} red />
            <Readout label="RMS" value={status?.master.rmsDb ?? -120} fmt={fmtDb} />
            <Readout label="PEAK" value={status?.master.peakDb ?? -120} fmt={fmtDb} red />
            <div className="text-right">
              <div className="console-num text-[13px] text-[var(--console-amber)] leading-none">
                {status?.master.clipEvents10s ?? 0}
              </div>
              <div className="console-label" style={{ fontSize: 6.5 }}>
                STRESS / 10s
              </div>
            </div>
          </div>

          <p className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed border-t border-[var(--console-border)] pt-2">
            Broadcast ballistics: sources are leveled to the professional −18 dBFS RMS drive threshold with a{" "}
            ±{cfg.agcDeadbandDb.toFixed(2)} dB deadband (inside it the gain never moves), dwell-qualified release
            (musical dips and speech pauses are never chased), rate-limited rides and a holding silence gate (below
            −55 dBFS the gain freezes — only 2 s of true silence decays it, at 1 dB/s). Peaks belong to the native
            limiter and the soft ceiling, never to the leveler. AUTO rides the gains; MANUAL exposes the same stage
            as an explicit operator fader.
          </p>
        </div>

        {/* CLIP GUARD */}
        <div className="console-panel p-3 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="console-label flex items-center gap-1.5">
              <ShieldAlert size={11} className="text-[var(--console-red)]" />
              CLIP GUARD — SUSTAINED-STRESS WATCH
            </span>
            <Pill
              state={cfg.guardOn ? "active" : "bypassed"}
              label="GUARD"
              onClick={() => updateIntelligence({ guardOn: !cfg.guardOn })}
              title="Sustained-stress detection + attributed band strikes"
            />
          </div>

          {/* guard state line */}
          {(() => {
            const gs = guardState();
            return (
              <div
                className="rounded-sm border px-2.5 py-1.5 flex items-start gap-2"
                style={{
                  borderColor: gs.tone === "active" ? "rgba(52,209,123,0.35)" : "rgba(245,166,35,0.35)",
                  background: gs.tone === "active" ? "rgba(52,209,123,0.06)" : "rgba(245,166,35,0.06)",
                }}
              >
                <LED on size={6} color={gs.tone === "active" ? "green" : "amber"} />
                <span
                  className="text-[9px] leading-snug"
                  style={{ color: gs.tone === "active" ? "var(--console-green)" : "var(--console-amber)" }}
                >
                  GUARD: {gs.text}
                </span>
              </div>
            );
          })()}

          <div className="flex items-center justify-between console-panel-inset px-2 py-1.5">
            <span className="console-label" style={{ fontSize: 7.5 }}>
              HARMONIC SOFT CEILING — FINAL ANTI-CLIP STAGE
            </span>
            <Pill
              state={cfg.softCeilingOn ? "active" : "bypassed"}
              label={cfg.softCeilingOn ? "IN CIRCUIT" : "BYPASSED"}
              onClick={() => updateIntelligence({ softCeilingOn: !cfg.softCeilingOn })}
              title="Waveshaper after the limiter — |output| < 1.0 always, hard clipping impossible"
            />
          </div>

          <div className="grid grid-cols-4 gap-2">
            <Knob
              label="STRESS"
              unit="dB"
              value={cfg.guardStressDb}
              min={2}
              max={12}
              step={0.5}
              defaultValue={5}
              bypassed={!cfg.guardOn}
              onChange={(v) => updateIntelligence({ guardStressDb: v })}
              fmt={(v) => `-${v.toFixed(1)}`}
            />
            <Knob
              label="STRIKE"
              unit="dB"
              value={cfg.guardStepDb}
              min={0.5}
              max={12}
              step={0.5}
              defaultValue={3}
              bypassed={!cfg.guardOn}
              onChange={(v) => updateIntelligence({ guardStepDb: v })}
              fmt={(v) => `-${v.toFixed(1)}`}
            />
            <Knob
              label="MAX CUT"
              unit="dB"
              value={cfg.guardMaxCutDb}
              min={0}
              max={30}
              step={1}
              defaultValue={18}
              bypassed={!cfg.guardOn}
              onChange={(v) => updateIntelligence({ guardMaxCutDb: Math.round(v) })}
              fmt={(v) => `-${v.toFixed(0)}`}
            />
            <Knob
              label="RELEASE"
              unit="s"
              value={cfg.guardReleaseMs / 1000}
              min={0.5}
              max={10}
              step={0.5}
              defaultValue={3}
              bypassed={!cfg.guardOn}
              onChange={(v) => updateIntelligence({ guardReleaseMs: Math.round(v * 1000) })}
              fmt={(v) => v.toFixed(1)}
            />
          </div>

          <GuardBars maxCut={cfg.guardMaxCutDb} />

          <div className="flex items-center justify-between console-panel-inset px-2 py-1.5">
            <span className="text-[8px] text-[var(--console-text-faint)] leading-snug">
              The guard trips only when the limiter holds more than {cfg.guardStressDb.toFixed(1)} dB GR for ≥ 600 ms
              (or the output pins at the ceiling). Strikes land on 60 ms ramps; cuts recover on a smooth ~1.2 s fade
              after {cfg.guardReleaseMs / 1000}s clean.
            </span>
          </div>
        </div>

        {/* LEVEL TRACE — the proof */}
        <div className="console-panel p-3 xl:col-span-2 space-y-2">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="console-label flex items-center gap-1.5">
              <Activity size={11} className="text-[var(--console-green)]" />
              LEVEL TRACE — THE PROOF · SOURCE DRIVE vs DELIVERED OUTPUT vs LEVELER RIDE (LAST 24 s)
            </span>
            <span className="console-num text-[7.5px] text-[var(--console-text-faint)]">
              LOWER THE INPUT SOMEWHERE — WATCH THE GREEN LINE HOLD THE TARGET
            </span>
          </div>
          <LevelTrace targetDb={cfg.agcTargetDb} />
          <div className="flex items-center flex-wrap gap-x-4 gap-y-1 text-[7.5px] text-[var(--console-text-faint)]">
            <span className="flex items-center gap-1">
              <span className="inline-block w-3" style={{ height: 2, background: "rgba(149,168,197,0.9)" }} />
              SOURCE DRIVE (PRE-LEVELER)
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block w-3" style={{ height: 2, background: "rgba(52,209,123,0.95)" }} />
              DELIVERED OUTPUT (POST EVERYTHING)
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block w-3" style={{ height: 2, background: "rgba(245,166,35,0.95)" }} />
              LEVELER RIDE (±24 dB)
            </span>
            <span className="flex items-center gap-1">
              <span
                className="inline-block w-3"
                style={{ height: 0, borderTop: "2px dashed rgba(245,166,35,0.55)" }}
              />
              TARGET
            </span>
          </div>
        </div>

        {/* OPERATOR QUEUE — decision surface of MANUAL mode (visible in both modes so it can always be found) */}
        <div className="console-panel p-3 space-y-2">
          <span className="console-label flex items-center gap-1.5">
            <Zap
              size={11}
              className={auto ? "text-[var(--console-text-faint)]" : "text-[var(--console-amber)]"}
            />
            OPERATOR QUEUE{" "}
            {auto ? "— MANUAL-MODE DECISION PANEL · STANDING BY" : "— DETECTED ISSUES WAITING FOR YOUR DECISION"}
          </span>
          <div className="max-h-[168px] overflow-y-auto console-scroll pr-1">
            {auto ? (
              <div className="text-[9px] text-[var(--console-text-faint)] py-1 leading-relaxed">
                AUTO is acting on its own — every sustained-stress strike and leveler ride is applied the moment it is
                qualified and written to the log. Switch to MANUAL above to stop automatic action: the same detections
                then land here as rows with APPLY / DISMISS buttons, and every channel in the Leveler gains an explicit
                make-up gain fader.
              </div>
            ) : (status?.master.suggestions.length ?? 0) === 0 ? (
              <div className="text-[9px] text-[var(--console-text-faint)] py-1">
                No pending suggestions. In MANUAL mode nothing is applied automatically — detection, attribution and
                level suggestions appear here the moment the guard sees sustained trouble.
              </div>
            ) : (
              <div className="space-y-1.5">
                {status!.master.suggestions.map((sug) => (
                  <SuggestionRow
                    key={sug.id}
                    sug={sug}
                    onApply={() => applyGuardSuggestion(sug.id)}
                    onDismiss={() => dismissGuardSuggestion(sug.id)}
                  />
                ))}
              </div>
            )}
          </div>
        </div>

        {/* signal graph + engineering notes */}
        <div className="console-panel p-3 xl:col-span-3 space-y-2">
          <span className="console-label">WHERE THE INTELLIGENCE SITS — SIGNAL GRAPH INSERTION POINTS</span>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="console-panel-inset p-2.5 font-mono text-[8.5px] leading-relaxed text-[var(--console-text-dim)]">
              <div className="text-[var(--console-amber)] mb-1">PER CHANNEL</div>
              src → trim → pol → delay → HPF → LPF →
              <span className="text-[var(--console-green)]"> [LEVELER ★]</span> → GEQ → PEQ → COMP → fader → buses
              <div className="text-[var(--console-amber)] mt-2 mb-1">MASTER</div>
              MAIN → master GEQ →
              <span className="text-[var(--console-green)]"> [BUS TRIM ★ optional]</span> →
              <span className="text-[var(--console-red)]"> [GUARD TRIM ★]</span> → limiter →
              <span className="text-[var(--console-red)]"> [SOFT CEILING ★]</span> → main out
              <div className="text-[var(--console-amber)] mt-2 mb-1">FREQUENCY CUTOUT TARGET</div>
              master 31-band GEQ — the only frequency-resolvable stage; cuts are composed with the
              programmed curve and recovered later.
            </div>
            <div className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed space-y-1.5">
              <p>
                <span className="text-[var(--console-text-dim)] font-bold">Slow leveler, fast limiter</span> — the
                broadcast answer to &quot;smooth and constant&quot;. Program loudness is a seconds-scale property and
                is ridden slowly (deadbanded, dwell-qualified, rate-limited); peaks are a milliseconds-scale property
                and belong to the native 20:1 limiter with the waveshaper ceiling. A fast AGC doing both jobs is the
                textbook recipe for pumping — that is what the v1 harmonizer did.
              </p>
              <p>
                <span className="text-[var(--console-text-dim)] font-bold">The deadband is the feature</span> — music
                naturally swells ±2–3 dB. Inside the deadband the ride is frozen, so the mix breathes and the output
                still sounds constant. Corrections only start past it (and must persist through the dwell), and every
                ride is rate-limited in dB/s on smooth 80 ms ramps — no step, no corner, no zipper.
              </p>
              <p>
                <span className="text-[var(--console-text-dim)] font-bold">Why BUS TRIM is off by default</span> —
                per-channel levelers already hold every source at the drive target; a second leveling AGC at the bus
                would re-level the sum, so the whole mix would breathe whenever any source pauses. The optional trim
                is deliberately glacial: ±2.5 dB deadband, 1.5 dB/s, 1.5 s dwell.
              </p>
              <p>
                <span className="text-[var(--console-text-dim)] font-bold">Guard = structure, not peaks</span> — it
                watches the limiter&apos;s own gain reduction. Transient GR is the limiter working normally and is
                ignored; sustained GR past the stress threshold means a structural problem (resonance, sustained
                overdrive) and only then are the offending ISO bands attributed and cut. Nothing clips mid-chain —
                the graph is floating-point end to end.
              </p>
              <p>
                <span className="text-[var(--console-text-dim)] font-bold">Honest limits</span> — the supervisor runs
                at 25 Hz on analyser taps; transients shorter than one window are the limiter&apos;s business, never
                the leveler&apos;s. The detector is RMS (program loudness), the staging cap uses a 600 ms quasi-peak
                estimate (stable to ±0.15 dB so it never flaps the ride), and true digital silence is never boosted
                (−55 dBFS gate). The output limiter is a hard-knee 20:1 with a 2 ms attack — zero gain reduction
                below its threshold, so the leveler&apos;s ride always passes untouched.
              </p>
            </div>
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub components
// ---------------------------------------------------------------------------

function Readout({
  label,
  value,
  fmt,
  red = false,
}: {
  label: string;
  value: number;
  fmt: (v: number) => string;
  red?: boolean;
}) {
  const v = value;
  return (
    <div className="text-right">
      <div
        className="console-num text-[13px] leading-none"
        style={{
          color:
            !red && v > 0.05
              ? "var(--console-green)"
              : v < -0.05
                ? red
                  ? "var(--console-red)"
                  : "var(--console-amber)"
                : "var(--console-text-dim)",
        }}
      >
        {fmt(v)}
      </div>
      <div className="console-label" style={{ fontSize: 6.5 }}>
        {label}
      </div>
    </div>
  );
}

function ChainStage({
  title,
  value,
  sub,
  tone = "dim",
}: {
  title: string;
  value: string;
  sub?: string;
  tone?: "dim" | "green" | "amber" | "red";
}) {
  const color = {
    dim: "var(--console-text-dim)",
    green: "var(--console-green)",
    amber: "var(--console-amber)",
    red: "var(--console-red)",
  }[tone];
  return (
    <div className="console-panel-inset px-2.5 py-1.5 flex-1 min-w-[100px]" style={{ maxWidth: 176 }}>
      <div className="console-label" style={{ fontSize: 6.5 }}>
        {title}
      </div>
      <div className="console-num text-[10px] leading-tight truncate" style={{ color }}>
        {value}
      </div>
      {sub && <div className="console-num text-[7px] leading-tight text-[var(--console-text-faint)] truncate">{sub}</div>}
    </div>
  );
}

function ChainArrow() {
  return (
    <span className="text-[var(--console-text-faint)] text-[10px] select-none" aria-hidden>
      →
    </span>
  );
}

function StressLed() {
  const [stress, setStress] = useState(false);
  useEffect(() => {
    const t = setInterval(() => {
      setStress(getEngine().getIntelligenceStatus().master.stress);
    }, 200);
    return () => clearInterval(t);
  }, []);
  return (
    <div
      className="w-2.5 h-2.5 rounded-full"
      style={{
        background: stress ? "var(--console-red)" : "#23262e",
        boxShadow: stress ? "0 0 8px var(--console-red)" : "none",
      }}
      title="Sustained limiter stress indicator"
    />
  );
}

function SuggestionRow({
  sug,
  onApply,
  onDismiss,
}: {
  sug: IntelSuggestion;
  onApply: () => void;
  onDismiss: () => void;
}) {
  const text =
    sug.kind === "band"
      ? `FREQUENCY CUT −${sug.cutDb.toFixed(1)} dB @ ${(sug.bands ?? []).map((i) => `${freqLabel(GEQ_BAND_FREQS[i])} Hz`).join(", ")}`
      : sug.kind === "broadband"
        ? `BROADBAND MASTER TRIM −${sug.cutDb.toFixed(1)} dB — energy spread across many bands`
        : `CHANNEL TRIM −${sug.cutDb.toFixed(1)} dB @ ${sug.channelName ?? ""} — channel running hot`;
  return (
    <div className="console-panel-inset px-2.5 py-2 flex flex-wrap items-center gap-2">
      <LED on color={sug.kind === "broadband" ? "amber" : "red"} size={6} />
      <span className="text-[9px] console-num text-[var(--console-text)] flex-1 min-w-[200px]">{text}</span>
      <button
        onClick={onApply}
        className="h-6 px-2.5 rounded-sm border border-[var(--console-green)]/60 text-[8.5px] font-bold tracking-wider text-[var(--console-green)] hover:bg-[var(--console-green)]/10"
      >
        APPLY
      </button>
      <button
        onClick={onDismiss}
        className="h-6 px-2.5 rounded-sm border border-[var(--console-border)] text-[8.5px] font-bold tracking-wider text-[var(--console-text-dim)] hover:text-[var(--console-text)]"
      >
        DISMISS
      </button>
    </div>
  );
}

/**
 * LEVEL TRACE — the rolling proof chart. Samples the engine's own smoothed
 * detector values 4×/s: the loudest engaged source's drive (what the leveler
 * sees), the delivered master output, and the ride. The green output line
 * holding the dashed target while the grey source line wanders is the entire
 * point of the intelligence — drawn here so the operator can verify it live.
 * The spread readout (max−min of the output over the window) quantifies the
 * constancy.
 */
function LevelTrace({ targetDb }: { targetDb: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const refs = useRef({ targetDb });
  useEffect(() => {
    refs.current.targetDb = targetDb;
  });
  useEffect(() => {
    let raf = 0;
    let alive = true;
    let lastSample = 0;
    const N = 96; // 24 s at 250 ms
    const drive: number[] = [];
    const out: number[] = [];
    const ride: number[] = [];
    const yFor = (db: number, top: number, h: number) => top + (1 - (Math.max(-60, Math.min(0, db)) + 60) / 60) * h;
    const draw = (t: number) => {
      if (!alive) return;
      if (t - lastSample > 250) {
        lastSample = t;
        const st = getEngine().getIntelligenceStatus();
        const eng = st.channels.filter((c) => c.active && c.engaged);
        let d = -120;
        let g = 0;
        if (eng.length) {
          let best = eng[0];
          for (const c of eng) if (c.rmsDb > best.rmsDb) best = c;
          d = best.rmsDb;
          g = best.gainDb;
        }
        drive.push(d);
        out.push(st.master.rmsDb);
        ride.push(g);
        if (drive.length > N) {
          drive.shift();
          out.shift();
          ride.shift();
        }
      }
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx2d = canvas.getContext("2d");
        if (ctx2d) {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const w = canvas.clientWidth;
          const h = canvas.clientHeight;
          const pw = Math.round(w * dpr);
          const ph = Math.round(h * dpr);
          if (canvas.width !== pw || canvas.height !== ph) {
            canvas.width = pw;
            canvas.height = ph;
          }
          ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx2d.fillStyle = "#0b0d11";
          ctx2d.fillRect(0, 0, w, h);

          const padL = 26;
          const padR = 6;
          const padT = 6;
          const gainH = 30;
          const chartH = h - padT - gainH - 14;
          const plotW = w - padL - padR;

          // dB grid (−60..0)
          ctx2d.font = "7px ui-monospace, monospace";
          for (const db of [0, -15, -30, -45, -60]) {
            const y = yFor(db, padT, chartH);
            ctx2d.strokeStyle = "rgba(154,163,178,0.10)";
            ctx2d.beginPath();
            ctx2d.moveTo(padL, y);
            ctx2d.lineTo(w - padR, y);
            ctx2d.stroke();
            ctx2d.fillStyle = "rgba(154,163,178,0.5)";
            ctx2d.fillText(`${db}`, 4, y + 2.5);
          }

          // target line
          const ty = yFor(refs.current.targetDb, padT, chartH);
          ctx2d.strokeStyle = "rgba(245,166,35,0.55)";
          ctx2d.setLineDash([4, 3]);
          ctx2d.beginPath();
          ctx2d.moveTo(padL, ty);
          ctx2d.lineTo(w - padR, ty);
          ctx2d.stroke();
          ctx2d.setLineDash([]);

          const xFor = (i: number) => padL + (drive.length > 1 ? (i / (drive.length - 1)) * plotW : 0);
          const line = (arr: number[], color: string, width: number, map?: (v: number) => number) => {
            if (arr.length < 2) return;
            ctx2d.strokeStyle = color;
            ctx2d.lineWidth = width;
            ctx2d.beginPath();
            let started = false;
            arr.forEach((v, i) => {
              const y = map ? map(v) : yFor(v, padT, chartH);
              if (!started) {
                ctx2d.moveTo(xFor(i), y);
                started = true;
              } else {
                ctx2d.lineTo(xFor(i), y);
              }
            });
            ctx2d.stroke();
            ctx2d.lineWidth = 1;
          };

          line(drive, "rgba(149,168,197,0.85)", 1.25);
          line(out, "rgba(52,209,123,0.95)", 1.75);

          // gain strip
          const gTop = padT + chartH + 10;
          ctx2d.strokeStyle = "rgba(154,163,178,0.18)";
          ctx2d.beginPath();
          ctx2d.moveTo(padL, gTop + gainH / 2);
          ctx2d.lineTo(w - padR, gTop + gainH / 2);
          ctx2d.stroke();
          ctx2d.fillStyle = "rgba(154,163,178,0.5)";
          ctx2d.fillText("0", 14, gTop + gainH / 2 + 2.5);
          ctx2d.fillText("+24", 4, gTop + 3);
          ctx2d.fillText("-24", 4, gTop + gainH - 1);
          line(
            ride,
            "rgba(245,166,35,0.9)",
            1.25,
            (v) => gTop + gainH / 2 - (Math.max(-24, Math.min(24, v)) / 24) * (gainH / 2 - 2)
          );

          // time ticks
          ctx2d.fillStyle = "rgba(154,163,178,0.45)";
          const secs = drive.length * 0.25;
          for (let s = 0; s <= 4; s++) {
            const frac = s / 4;
            const x = padL + frac * plotW;
            const label = s === 4 ? "now" : `-${Math.max(0, Math.round((1 - frac) * Math.max(secs, 24)))}s`;
            ctx2d.fillText(label, Math.min(x, w - padR - 18), gTop + gainH + 9);
          }

          // live proof readout — output spread over the window
          const valid = out.filter((v) => v > -100);
          if (valid.length > 4) {
            const mn = Math.min(...valid);
            const mx = Math.max(...valid);
            const col = mx - mn <= 1.5 ? "rgba(52,209,123,0.95)" : mx - mn <= 4 ? "rgba(245,166,35,0.95)" : "rgba(244,63,94,0.95)";
            ctx2d.fillStyle = col;
            ctx2d.font = "bold 8px ui-monospace, monospace";
            ctx2d.fillText(
              `OUT ${fmtDb(valid[valid.length - 1])} dB · SPREAD ${(mx - mn).toFixed(1)} dB (${fmtDb(mn)} … ${fmtDb(mx)})`,
              padL + 4,
              padT + 9
            );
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

  return (
    <canvas
      ref={canvasRef}
      className="w-full block rounded-sm"
      style={{ height: 170, background: "#0b0d11" }}
      aria-label="Level trace: source drive, delivered output and leveler ride over the last 24 seconds"
    />
  );
}

/**
 * 31-band attribution display: post-GEQ band energy above the baseline,
 * applied guard cuts below it. Drawn in a rAF loop straight from the engine.
 */
function GuardBars({ maxCut }: { maxCut: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0;
    let alive = true;
    const draw = () => {
      if (!alive) return;
      const canvas = ref.current;
      if (canvas) {
        const ctx2d = canvas.getContext("2d");
        if (ctx2d) {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const w = canvas.clientWidth;
          const h = canvas.clientHeight;
          const pw = Math.round(w * dpr);
          const ph = Math.round(h * dpr);
          if (canvas.width !== pw || canvas.height !== ph) {
            canvas.width = pw;
            canvas.height = ph;
          }
          ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx2d.fillStyle = "#0b0d11";
          ctx2d.fillRect(0, 0, w, h);

          const st = getEngine().getIntelligenceStatus();
          const n = GEQ_BAND_FREQS.length;
          const padL = 6;
          const padR = 6;
          const colW = (w - padL - padR) / n;
          const barW = Math.max(2, colW - 3);
          const upH = h * 0.55;
          const downH = h * 0.3;
          const baseY = h - downH - 8;

          // baseline
          ctx2d.strokeStyle = "rgba(154,163,178,0.3)";
          ctx2d.beginPath();
          ctx2d.moveTo(padL, baseY);
          ctx2d.lineTo(w - padR, baseY);
          ctx2d.stroke();

          for (let i = 0; i < n; i++) {
            const x = padL + i * colW + (colW - barW) / 2;
            // energy above baseline (−60..0 dB normalized)
            const e = Math.max(0, Math.min(1, (st.master.bandEnergyDb[i] + 60) / 60));
            if (e > 0.01) {
              ctx2d.fillStyle = "rgba(149,168,197,0.55)";
              ctx2d.fillRect(x, baseY - e * upH, barW, e * upH);
            }
            // guard cut below baseline
            const cut = Math.abs(st.master.guardCuts[i] ?? 0);
            if (cut > 0.01) {
              const dh = Math.min(1, cut / Math.max(1, maxCut)) * downH;
              ctx2d.fillStyle = "rgba(244,63,94,0.9)";
              ctx2d.fillRect(x, baseY + 2, barW, dh);
            }
            // strike marker
            if ((st.master.strikes[i] ?? 0) > 0) {
              ctx2d.fillStyle = "rgba(245,166,35,0.9)";
              ctx2d.fillRect(x, baseY + 2 + Math.min(1, cut / Math.max(1, maxCut)) * downH + 2, barW, 2);
            }
            // freq labels every 4th band
            if (i % 4 === 0 || i === n - 1) {
              ctx2d.fillStyle = "rgba(154,163,178,0.55)";
              ctx2d.font = "7px ui-monospace, monospace";
              ctx2d.fillText(freqLabel(GEQ_BAND_FREQS[i]), x - 2, h - 1);
            }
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
  }, [maxCut]);

  return (
    <div className="space-y-1">
      <canvas
        ref={ref}
        className="w-full block rounded-sm"
        style={{ height: 150 }}
        aria-label="Clip guard band energy and cuts"
      />
      <div className="flex items-center gap-3 text-[7.5px] text-[var(--console-text-faint)]">
        <span className="flex items-center gap-1">
          <span className="inline-block w-2 h-2" style={{ background: "rgba(149,168,197,0.55)" }} />
          POST-EQ BAND ENERGY
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block w-2 h-2" style={{ background: "rgba(244,63,94,0.9)" }} />
          GUARD CUT
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block w-2 h-2" style={{ background: "rgba(245,166,35,0.9)" }} />
          STRIKE COUNT
        </span>
      </div>
    </div>
  );
}
