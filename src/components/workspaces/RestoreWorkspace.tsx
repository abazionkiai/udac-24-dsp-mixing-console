"use client";
/**
 * RESTORE PRESETS — audio-law reference states for the whole output.
 *
 * When the sound turns unclear (muddy, ringing, harsh, weak or distorted)
 * the operator applies one researched preset and the entire console returns
 * to a known-professional state: master 31-band curve, channel HPF/dynamics
 * template, master limiter ceiling and intelligence posture — all at once.
 *
 * Preserved on purpose: routing, device assignments, mutes, solos, pans,
 * fader balances and sends — a restoration repairs the sound, never the mix.
 */
import { useEffect, useRef, useState } from "react";
import { RotateCcw, Scale, ShieldCheck, Undo2 } from "lucide-react";
import { useConsole } from "@/store/consoleStore";
import { AUDIO_LAWS, RESTORE_PRESETS, type RestorePreset } from "@/lib/engine/presets";
import { IlluminatedButton } from "@/components/console/controls";
import { RackModule, Pill } from "@/components/console/rack";

// ---------------------------------------------------------------------------
// PresetCurve — static SVG rendering of a preset's 31-band ISO curve
// ---------------------------------------------------------------------------
function PresetCurve({ bands, height = 56 }: { bands: number[]; height?: number }) {
  const W = 320;
  const mid = height / 2;
  const scale = (height / 2 - 5) / 12; // ±12 dB full scale
  const x = (i: number) => 6 + (i / (bands.length - 1)) * (W - 12);
  const y = (g: number) => mid - g * scale;
  const line = bands.map((g, i) => `${x(i).toFixed(1)},${y(g).toFixed(1)}`).join(" ");
  const area = `6,${mid} ${line} ${W - 6},${mid}`;
  return (
    <svg
      viewBox={`0 0 ${W} ${height}`}
      className="w-full block"
      style={{ height }}
      role="img"
      aria-label="preset 31-band EQ curve"
    >
      <line x1={6} y1={mid} x2={W - 6} y2={mid} stroke="#2a323c" strokeWidth={1} strokeDasharray="4 3" />
      <polygon points={area} fill="var(--sig-green)" opacity={0.1} />
      <polyline
        points={line}
        fill="none"
        stroke="var(--sig-green)"
        strokeWidth={1.6}
        strokeLinejoin="round"
        strokeLinecap="round"
        style={{ filter: "drop-shadow(0 0 4px var(--sig-green-glow))" }}
      />
      <text x={8} y={mid - 3} fontSize={7} fill="var(--console-text-faint)" fontFamily="ui-monospace, monospace">
        0dB
      </text>
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------
export default function RestoreWorkspace() {
  const activePresetId = useConsole((s) => s.activePresetId);
  const hasUndo = useConsole((s) => s.restoreUndo != null);
  const engineStarted = useConsole((s) => s.engineStarted);
  const channelCount = useConsole((s) => s.channels.length);
  const applyRestorePreset = useConsole((s) => s.applyRestorePreset);
  const restoreNeutral = useConsole((s) => s.restoreNeutral);
  const undoRestore = useConsole((s) => s.undoRestore);

  // two-step confirm for the full system restore
  const [armed, setArmed] = useState(false);
  const armTimer = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (armTimer.current) window.clearTimeout(armTimer.current);
    };
  }, []);

  const onFullRestore = () => {
    if (!armed) {
      setArmed(true);
      armTimer.current = window.setTimeout(() => setArmed(false), 3000);
      return;
    }
    if (armTimer.current) window.clearTimeout(armTimer.current);
    setArmed(false);
    restoreNeutral();
  };

  const activePreset = RESTORE_PRESETS.find((p) => p.id === activePresetId);

  return (
    <div className="p-3 space-y-3">
      {/* header — procedure strip merged into the header panel so the whole
          restore page fits the fixed 1600×900 frame without shrinking cards */}
      <div className="console-panel px-3 py-1.5 flex flex-col gap-1">
        <div className="flex items-center gap-3">
          <RotateCcw size={13} className="text-[var(--console-amber)]" />
          <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-amber)]">
            RESTORE PRESETS · AUDIO-LAW REFERENCE
          </span>
          <span className="console-label hidden xl:inline">
            WHEN THE SOUND TURNS UNCLEAR — APPLY ONE PRESET AND THE WHOLE OUTPUT RETURNS TO A KNOWN-PROFESSIONAL STATE
          </span>
          <div className="flex-1" />
          <Pill state={engineStarted ? "active" : "off"} label={engineStarted ? "ENGINE LIVE" : "ENGINE OFF"} />
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
          <span className="console-label text-[var(--sig-cyan)]">PROCEDURE</span>
          <span className="text-[9.5px] console-num text-[var(--console-text-dim)]">
            1 · IDENTIFY THE FAULT — muddy / ringing / harsh / weak / distorted
          </span>
          <span className="text-[9.5px] console-num text-[var(--console-text-dim)]">
            2 · APPLY THE MATCHING REFERENCE PRESET BELOW
          </span>
          <span className="text-[9.5px] console-num text-[var(--console-text-dim)]">
            3 · NOT WHAT YOU HAD? UNDO RESTORES THE PRIOR STATE EXACTLY
          </span>
        </div>
      </div>

      {/* laws + action bar share one row (uses the frame width so nothing
          needs to shrink); preset cards run as a single row below */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3 items-start">
      {/* audio laws */}
      <RackModule
        title="The Audio Laws — precepts of clean, clear, balanced sound"
        sub="RESEARCHED FROM ITU-R BS.1770-4 · EBU R128 · SMPTE RP 155 · K-SYSTEM · ANSI S3.5 · LIVE-SOUND PRACTICE"
        right={<Scale size={12} className="text-[var(--sig-cyan)]" />}
        className="xl:col-span-2"
      >
        <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-5 gap-2 max-h-[184px] overflow-y-auto console-scroll pr-1">
          {AUDIO_LAWS.map((law) => (
            <div key={law.n} className="well p-2 flex gap-2">
              <span className="lcd-big text-[15px] leading-none text-[var(--sig-cyan)] shrink-0" style={{ minWidth: 18 }}>
                {law.n}
              </span>
              <div className="min-w-0">
                <div className="text-[9.5px] font-bold tracking-wide text-[var(--console-text)] leading-tight">
                  {law.title}
                </div>
                <div className="text-[7px] console-num tracking-wider text-[var(--sig-cyan)] mt-0.5">{law.standard}</div>
                <div className="text-[8.5px] console-num text-[var(--console-text-dim)] mt-1 leading-snug">
                  {law.detail}
                </div>
              </div>
            </div>
          ))}
        </div>
      </RackModule>

      {/* action bar */}
      <RackModule
        title="System restoration actions"
        sub="RESTORED: MASTER 31-BAND CURVE · CHANNEL HPF / PEQ / DYNAMICS · TRIM STAGING · MASTER LIMITER + OUTPUT GAIN · INTELLIGENCE POSTURE"
        right={<ShieldCheck size={12} className="text-[var(--sig-green)]" />}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <IlluminatedButton
            label={hasUndo ? "UNDO LAST RESTORE" : "UNDO (NOTHING TO UNDO)"}
            size="md"
            color="amber"
            disabled={!hasUndo}
            onClick={undoRestore}
          />
          <IlluminatedButton
            label={armed ? "CONFIRM — FULL RESTORE" : "FULL SYSTEM RESTORE"}
            size="md"
            color={armed ? "red" : "neutral"}
            active={armed}
            blink={armed}
            onClick={onFullRestore}
          />
          <div className="flex-1" />
          <div className="text-[9px] console-num text-[var(--console-text-faint)]">
            {activePreset
              ? `ACTIVE: ${activePreset.name} · ${channelCount} CHANNEL(S) ON TEMPLATE`
              : "NO REFERENCE PRESET ACTIVE — OPERATOR STATE"}
          </div>
          <div className="flex items-center gap-1.5 text-[var(--console-text-faint)]">
            <Undo2 size={11} />
          </div>
        </div>
        <div className="mt-1.5 h-7 px-3 well flex items-center gap-2">
          <span className="console-label">PRESERVED</span>
          <span className="text-[9px] console-num text-[var(--console-green)]">
            ROUTING · DEVICE ASSIGNMENTS · MUTES · SOLOS · PANS · FADERS · SENDS
          </span>
        </div>
      </RackModule>
      </div>

      {/* preset cards — one row of six across the full frame width */}
      <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-6 gap-3">
        {RESTORE_PRESETS.map((p) => (
          <PresetCard
            key={p.id}
            preset={p}
            active={activePresetId === p.id}
            onApply={() => applyRestorePreset(p.id)}
          />
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Preset card
// ---------------------------------------------------------------------------
function PresetCard({ preset, active, onApply }: { preset: RestorePreset; active: boolean; onApply: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <RackModule
      title={preset.name}
      sub={preset.tagline}
      tone={active ? "cyan" : undefined}
      right={<Pill state={active ? "active" : "off"} label={active ? "ACTIVE" : preset.badge} />}
    >
      <div className="space-y-2.5">
        <PresetCurve bands={preset.geqBands} />

        {/* measured targets of this reference state */}
        <div className="grid grid-cols-2 gap-1.5">
          <Target label="LOUDNESS" value={preset.targets.loudness} />
          <Target label="TRUE PEAK" value={preset.targets.truePeak} />
          <Target label="CREST" value={preset.targets.crest} />
          <Target label="HEADROOM" value={preset.targets.headroom} />
        </div>

        {/* channel template + master section summary */}
        <div className="text-[8.5px] console-num text-[var(--console-text-dim)] leading-relaxed">
          <span className="text-[var(--sig-cyan)]">CH TEMPLATE:</span>{" "}
          HPF {preset.channel.hpfOn ? `${preset.channel.hpfFreq} Hz` : "OFF"} · COMP{" "}
          {preset.channel.compOn
            ? `${preset.channel.comp.ratio}:1 @ ${preset.channel.comp.threshold} dB`
            : "OFF"}{" "}
          <span className="text-[var(--sig-cyan)]">· MASTER:</span> LIMITER{" "}
          {preset.master.limiterCeiling} dBFS · OUT {preset.master.outGain} dB
        </div>

        {/* laws enforced */}
        <button
          onClick={() => setOpen((v) => !v)}
          className="text-[8px] console-num tracking-wider text-[var(--console-text-faint)] hover:text-[var(--sig-cyan)] transition-colors"
          aria-expanded={open}
        >
          {open ? "▾ HIDE" : "▸ SHOW"} LAWS ENFORCED ({preset.laws.length})
        </button>
        {open && (
          <div className="space-y-1">
            {preset.laws.map((n) => {
              const law = AUDIO_LAWS.find((l) => l.n === n);
              if (!law) return null;
              return (
                <div key={n} className="flex gap-1.5 items-start">
                  <span className="text-[8px] console-num text-[var(--sig-cyan)] shrink-0 w-4">L{n}</span>
                  <span className="text-[8.5px] console-num text-[var(--console-text-dim)] leading-snug">
                    {law.title}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        <div className="pt-1 border-t border-[var(--console-border)]">
          <IlluminatedButton
            label={active ? "RE-APPLY REFERENCE" : "APPLY — RESTORE OUTPUT"}
            size="md"
            color="green"
            active={active}
            full
            onClick={onApply}
            title={`Apply ${preset.name}: master curve, channel template, master section and intelligence posture`}
          />
        </div>
      </div>
    </RackModule>
  );
}

function Target({ label, value }: { label: string; value: string }) {
  return (
    <div className="well px-2 py-1.5 leading-none">
      <div className="console-label" style={{ fontSize: 6.5 }}>
        {label}
      </div>
      <div className="text-[9px] console-num text-[var(--sig-green)] mt-1 truncate" title={value}>
        {value}
      </div>
    </div>
  );
}
