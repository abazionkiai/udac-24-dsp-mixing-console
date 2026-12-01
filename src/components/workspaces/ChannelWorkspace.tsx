"use client";
/**
 * CHANNEL — selected channel processing surface.
 * Preamp/source → filters → PEQ → dynamics → sends → routing.
 * Selecting a channel here selects it in every other workspace.
 */
import { useEffect, useRef } from "react";
import { AudioLines, FileAudio, Mic, RefreshCw, Waves } from "lucide-react";
import { getEngine } from "@/lib/engine/client";
import { type SourceType } from "@/lib/engine/types";
import { cascadeMagnitudeDb, freqLabel, freqToX, peqBandSpecs } from "@/lib/engine/display";
import { useConsole } from "@/store/consoleStore";
import type { ChannelCfg } from "@/lib/consoleTypes";
import { Knob, LevelMeter, IlluminatedButton, ToggleSwitch, LED } from "@/components/console/controls";

/** User-assignable virtual/test sources — never active by default */
const GENERATORS: Array<{ id: SourceType; label: string }> = [
  { id: "pink", label: "PINK" },
  { id: "white", label: "WHITE" },
  { id: "sine", label: "SINE" },
  { id: "sweep", label: "SWEEP" },
  { id: "file", label: "FILE" },
];

export default function ChannelWorkspace() {
  const channels = useConsole((s) => s.channels);
  const selectedId = useConsole((s) => s.selectedChannel);
  const select = useConsole((s) => s.selectChannel);
  const availableInputs = useConsole((s) => s.availableInputs);
  const inputPermission = useConsole((s) => s.inputPermission);
  const busesAll = useConsole((s) => s.buses);
  const ch = channels.find((c) => c.id === selectedId) ?? channels[0];
  const fileRef = useRef<HTMLInputElement>(null);

  if (!ch) return <div className="p-6 text-[var(--console-text-dim)]">No channels.</div>;
  const update = useConsole.getState().updateChannel;
  const updateComp = useConsole.getState().updateChannelComp;
  const updateBand = useConsole.getState().updateChannelPeqBand;
  const loadFile = useConsole.getState().loadChannelFile;

  return (
    <div className="p-3 space-y-3">
      {/* channel selector strip */}
      <div className="console-panel h-11 flex items-center gap-1 px-2 overflow-x-auto console-scroll">
        <AudioLines size={13} className="text-[var(--console-amber)] shrink-0 mr-1" />
        <span className="console-label shrink-0 mr-2">CHANNEL</span>
        {channels.map((c) => (
          <button
            key={c.id}
            onClick={() => select(c.id)}
            className={`shrink-0 h-7 px-2.5 rounded-sm border text-[9px] font-bold tracking-wide ${
              c.id === ch.id
                ? "border-[var(--console-amber-dim)] text-[var(--console-amber)] bg-[var(--console-amber)]/12"
                : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:text-[var(--console-text)]"
            }`}
          >
            {c.name.toUpperCase()}
          </button>
        ))}
      </div>

      {/* identity + meter */}
      <div className="console-panel p-3 flex items-center gap-4 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-2 h-10 rounded-sm" style={{ background: ch.color }} />
          <div>
            <div className="text-[15px] font-bold tracking-wider" style={{ color: ch.color }}>
              {ch.name.toUpperCase()}
            </div>
            <div className="console-label">{ch.id.toUpperCase()} · {sourceLine(ch)}</div>
          </div>
        </div>
        <LevelMeter getLevel={() => getEngine().getChannelLevel(ch.id)} height={64} width={120} orientation="horizontal" />
        <div className="flex-1" />
        <div className="flex items-center gap-2">
          <IlluminatedButton
            label="MUTE"
            color="red"
            active={ch.mute}
            onClick={() => update(ch.id, { mute: !ch.mute })}
            title="MUTE — silence this channel in the mix (fader and meter stay live)"
          />
          <IlluminatedButton
            label="SOLO"
            color="yellow"
            active={ch.solo}
            onClick={() => update(ch.id, { solo: !ch.solo })}
            title="SOLO — isolate this channel in the monitor path (PFL-style listen)"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
        {/* INPUT / PREAMP */}
        <div className="console-panel p-3 space-y-3">
          <PanelTitle>INPUT · SOURCE ASSIGNMENT</PanelTitle>

          {/* open state — unassigned, inactive */}
          <button
            onClick={() => void useConsole.getState().assignChannelInput(ch.id, null)}
            className={`w-full h-9 rounded-sm border text-[10px] font-bold tracking-wider flex items-center justify-center gap-2 ${
              ch.source === "open"
                ? "border-[var(--console-text-dim)] text-[var(--console-text)] bg-[var(--console-text)]/10"
                : "border-[var(--console-border)] text-[var(--console-text-faint)] hover:text-[var(--console-text)]"
            }`}
            title="Unassign this channel — input open, no signal flows"
          >
            OPEN — UNASSIGNED / INACTIVE
          </button>

          {/* live hardware inputs — named from the real device list */}
          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <Mic size={10} className="text-[var(--console-green)]" />
              <span className="console-label">LIVE INPUTS ({availableInputs.length})</span>
              <div className="flex-1" />
              <button
                onClick={() => void useConsole.getState().refreshInputs(true)}
                className="h-6 px-2 rounded-sm border border-[var(--console-border)] text-[8px] tracking-widest text-[var(--console-text-dim)] hover:text-[var(--console-green)] flex items-center gap-1"
                title="Rescan hardware inputs (requests microphone permission)"
              >
                <RefreshCw size={9} /> SYNC
              </button>
            </div>
            <div className="space-y-1 max-h-40 overflow-y-auto console-scroll pr-1">
              {availableInputs.map((d) => {
                const mine = ch.source === "live" && ch.inputDeviceId === d.deviceId;
                const usedBy = channels.find((c) => c.inputDeviceId === d.deviceId);
                return (
                  <button
                    key={d.deviceId}
                    onClick={() => void useConsole.getState().assignChannelInput(ch.id, d.deviceId)}
                    className={`w-full flex items-center gap-2 px-2 h-8 rounded-sm border text-left ${
                      mine
                        ? "border-[var(--console-green-dim)] bg-[var(--console-green)]/10"
                        : "border-[var(--console-border)] hover:border-[var(--console-border-hi)]"
                    }`}
                    title={mine ? "Assigned to this channel" : `Assign "${d.label}" to ${ch.name}`}
                  >
                    <LED on={mine} color="green" size={5} />
                    <span className={`flex-1 min-w-0 truncate text-[10px] ${mine ? "text-[var(--console-green)]" : "text-[var(--console-text-dim)]"}`}>
                      {d.label}
                    </span>
                    {usedBy && !mine && (
                      <span className="text-[7px] console-num text-[var(--console-text-faint)] shrink-0">{usedBy.name}</span>
                    )}
                    <span className={`text-[7px] tracking-widest shrink-0 ${mine ? "text-[var(--console-green)]" : "text-[var(--console-text-faint)]"}`}>
                      {mine ? "ACTIVE" : "ASSIGN"}
                    </span>
                  </button>
                );
              })}
              {availableInputs.length === 0 && (
                <div className="text-[9px] text-[var(--console-text-faint)] py-2 leading-relaxed">
                  No live inputs enumerated yet — run SYNC (microphone permission is requested
                  on engine start, or click SYNC above). Unassigned channels stay open.
                </div>
              )}
              {inputPermission === "denied" && (
                <div className="text-[8.5px] text-[var(--console-yellow)]">
                  Permission denied — device labels hidden by the browser until granted.
                </div>
              )}
            </div>
          </div>

          {/* virtual / test sources — operator-assigned only */}
          <div>
            <span className="console-label">VIRTUAL · TEST SOURCES</span>
            <div className="grid grid-cols-5 gap-1 mt-1.5">
              {GENERATORS.map((s) => (
                <button
                  key={s.id}
                  onClick={() => {
                    if (s.id === "file") {
                      fileRef.current?.click();
                    } else {
                      useConsole.getState().setChannelSource(ch.id, s.id);
                    }
                  }}
                  className={`h-8 rounded-sm border text-[9px] font-bold tracking-wider ${
                    ch.source === s.id
                      ? "border-[var(--console-green-dim)] text-[var(--console-green)] bg-[var(--console-green)]/10"
                      : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:text-[var(--console-text)]"
                  }`}
                >
                  {s.label}
                  {s.id === "file" && ch.hasFile && <span className="ml-1 text-[7px] text-[var(--console-green)]">●</span>}
                </button>
              ))}
            </div>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void loadFile(ch.id, f);
              e.target.value = "";
            }}
          />
          <div className="flex items-center gap-2">
            <button
              onClick={() => fileRef.current?.click()}
              className="h-7 px-2 rounded-sm border border-[var(--console-border)] text-[9px] text-[var(--console-text-dim)] hover:text-[var(--console-amber)] flex items-center gap-1"
            >
              <FileAudio size={11} /> {ch.hasFile ? "REPLACE FILE" : "LOAD AUDIO FILE"}
            </button>
            {ch.source === "file" && !ch.hasFile && (
              <span className="text-[8px] text-[var(--console-yellow)]">load a file to enable</span>
            )}
          </div>
          <div className="flex flex-wrap gap-3 pt-1">
            <Knob
              label="SRC LEVEL" unit="dB" value={ch.sourceLevel} min={-60} max={0} defaultValue={-12}
              onChange={(v) => update(ch.id, { sourceLevel: v })} bipolar
              fmt={(v) => v.toFixed(1)}
            />
            {ch.source === "sine" && (
              <Knob
                label="SINE FREQ" unit="Hz" value={ch.sineFreq} min={20} max={20000} taper="log" defaultValue={1000}
                onChange={(v) => update(ch.id, { sineFreq: Math.round(v) })}
                fmt={(v) => (v >= 1000 ? `${(v / 1000).toFixed(2)}k` : v.toFixed(0))}
              />
            )}
            <Knob
              label="TRIM" unit="dB" value={ch.trim} min={-24} max={24} defaultValue={0} bipolar
              onChange={(v) => update(ch.id, { trim: v })} fmt={(v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}`}
            />
            <div className="flex flex-col items-center gap-1.5 justify-end">
              <ToggleSwitch on={ch.polarity} onToggle={(v) => update(ch.id, { polarity: v })} label="Ø INV" color="amber" />
              <Knob
                label="DELAY" unit="ms" value={ch.delayMs} min={0} max={200} defaultValue={0}
                onChange={(v) => update(ch.id, { delayMs: Math.round(v) })} fmt={(v) => v.toFixed(0)}
              />
            </div>
          </div>
        </div>

        {/* FILTERS + PEQ */}
        <div className="console-panel p-3 space-y-3">
          <PanelTitle> FILTERS · PARAMETRIC EQ</PanelTitle>
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <IlluminatedButton label="HPF" size="sm" color="green" active={ch.hpfOn} onClick={() => update(ch.id, { hpfOn: !ch.hpfOn })} title="HPF — high-pass filter in circuit (cut low rumble below the set frequency)" />
              <Knob
                size="sm" label="HPF FREQ" unit="Hz" value={ch.hpfFreq} min={20} max={8000} taper="log" defaultValue={100}
                bypassed={!ch.hpfOn} onChange={(v) => update(ch.id, { hpfFreq: Math.round(v) })}
                fmt={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(0))}
              />
            </div>
            <div className="flex items-center gap-2">
              <IlluminatedButton label="LPF" size="sm" color="green" active={ch.lpfOn} onClick={() => update(ch.id, { lpfOn: !ch.lpfOn })} title="LPF — low-pass filter in circuit (cut hiss/air above the set frequency)" />
              <Knob
                size="sm" label="LPF FREQ" unit="Hz" value={ch.lpfFreq} min={1000} max={20000} taper="log" defaultValue={16000}
                bypassed={!ch.lpfOn} onChange={(v) => update(ch.id, { lpfFreq: Math.round(v) })}
                fmt={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(0))}
              />
            </div>
            <div className="flex-1" />
            <IlluminatedButton label="PEQ ON" size="sm" color="amber" active={ch.peqOn} onClick={() => update(ch.id, { peqOn: !ch.peqOn })} title="PEQ — parametric EQ in circuit (8 fully parametric bands)" />
          </div>

          {/* PEQ response */}
          <div className="console-panel-inset" style={{ height: 120 }}>
            <PeqCanvas chId={ch.id} />
          </div>

          {/* PEQ bands (8-band parametric baseline) */}
          <div className="grid grid-cols-4 gap-2">
            {ch.peqBands.map((b, i) => (
              <div key={i} className="console-panel-inset p-2 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="console-label">BAND {i + 1}</span>
                  <button
                    onClick={() => updateBand(ch.id, i, { on: !b.on })}
                    className="w-3 h-3 rounded-full border"
                    style={{
                      borderColor: b.on ? "var(--console-amber)" : "var(--console-border)",
                      background: b.on ? "var(--console-amber)" : "transparent",
                    }}
                    aria-label={`Band ${i + 1} ${b.on ? "off" : "on"}`}
                  />
                </div>
                <select
                  value={b.type}
                  onChange={(e) => updateBand(ch.id, i, { type: e.target.value as typeof b.type })}
                  className="w-full h-6 bg-[var(--console-bg)] border border-[var(--console-border)] rounded-sm text-[8px] text-[var(--console-text-dim)] outline-none"
                >
                  <option value="peaking">BELL</option>
                  <option value="lowshelf">L-SHELF</option>
                  <option value="highshelf">H-SHELF</option>
                  <option value="notch">NOTCH</option>
                  <option value="lowpass">LPF</option>
                  <option value="highpass">HPF</option>
                  <option value="bandpass">BAND-PASS</option>
                  <option value="allpass">ALL-PASS</option>
                  <option value="tilt">TILT</option>
                </select>
                <Knob
                  size="sm" label="FREQ" unit="Hz" value={b.freq} min={20} max={20000} taper="log" defaultValue={[100, 400, 1600, 6300, 200, 800, 3150, 12500][i] ?? 1000}
                  bypassed={!b.on} onChange={(v) => updateBand(ch.id, i, { freq: Math.round(v) })}
                  fmt={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(0))}
                />
                <Knob
                  size="sm" label="GAIN" unit="dB" value={b.gain} min={-18} max={18} defaultValue={0} bipolar
                  bypassed={!b.on || b.type.includes("pass") || b.type === "notch"}
                  onChange={(v) => updateBand(ch.id, i, { gain: v })} fmt={(v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}`}
                />
                <Knob
                  size="sm" label="Q" value={b.q} min={0.3} max={12} defaultValue={1}
                  bypassed={!b.on} onChange={(v) => updateBand(ch.id, i, { q: Math.round(v * 10) / 10 })}
                  fmt={(v) => v.toFixed(1)}
                />
              </div>
            ))}
          </div>
        </div>

        {/* DYNAMICS + SENDS + 31-BAND */}
        <div className="space-y-3">
          <div className="console-panel p-3 space-y-3">
            <PanelTitle>DYNAMICS · COMPRESSOR</PanelTitle>
            <div className="flex items-center justify-between">
              <IlluminatedButton label={ch.compOn ? "IN CIRCUIT" : "BYPASSED"} size="sm" color="green" active={ch.compOn} onClick={() => update(ch.id, { compOn: !ch.compOn })} title="DYNAMICS — compressor in circuit (level control on this channel)" />
              <GRMeter chId={ch.id} />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <Knob size="sm" label="THRESH" unit="dB" value={ch.comp.threshold} min={-60} max={0} defaultValue={-18} bipolar bypassed={!ch.compOn} onChange={(v) => updateComp(ch.id, { threshold: v })} fmt={(v) => v.toFixed(0)} />
              <Knob size="sm" label="RATIO" unit=":1" value={ch.comp.ratio} min={1} max={20} defaultValue={3} bypassed={!ch.compOn} onChange={(v) => updateComp(ch.id, { ratio: Math.round(v) })} fmt={(v) => `${v.toFixed(1)}`} />
              <Knob size="sm" label="KNEE" unit="dB" value={ch.comp.knee} min={0} max={40} defaultValue={6} bypassed={!ch.compOn} onChange={(v) => updateComp(ch.id, { knee: v })} fmt={(v) => v.toFixed(0)} />
              <Knob size="sm" label="ATTACK" unit="ms" value={ch.comp.attack * 1000} min={0.5} max={200} taper="log" defaultValue={10} bypassed={!ch.compOn} onChange={(v) => updateComp(ch.id, { attack: v / 1000 })} fmt={(v) => v.toFixed(1)} />
              <Knob size="sm" label="RELEASE" unit="ms" value={ch.comp.release * 1000} min={10} max={2000} taper="log" defaultValue={180} bypassed={!ch.compOn} onChange={(v) => updateComp(ch.id, { release: v / 1000 })} fmt={(v) => v.toFixed(0)} />
              <Knob size="sm" label="MAKEUP" unit="dB" value={ch.comp.makeup} min={0} max={24} defaultValue={0} bipolar bypassed={!ch.compOn} onChange={(v) => updateComp(ch.id, { makeup: v })} fmt={(v) => `+${v.toFixed(1)}`} />
            </div>
          </div>

          <div className="console-panel p-3 space-y-3">
            <PanelTitle>MIX SENDS (POST-FADER)</PanelTitle>
            <div className="flex flex-wrap gap-2">
              {busesAll.filter((b) => b.id !== "MAIN").map((b) => (
                <Knob
                  key={b.id}
                  size="sm"
                  label={b.id}
                  unit="dB"
                  value={ch.sends[b.id] ?? -60}
                  min={-60}
                  max={6}
                  defaultValue={-60}
                  onChange={(v) => update(ch.id, { sends: { ...ch.sends, [b.id]: v <= -59.5 ? -60 : v } })}
                  fmt={(v) => (v <= -59.5 ? "OFF" : v.toFixed(0))}
                />
              ))}
              <Knob
                size="sm" label="PAN" value={ch.pan} min={-1} max={1} defaultValue={0} bipolar
                onChange={(v) => update(ch.id, { pan: v })}
                fmt={(v) => (Math.abs(v) < 0.02 ? "C" : `${v < 0 ? "L" : "R"}${Math.round(Math.abs(v) * 100)}`)}
              />
              <div className="flex-1" />
              <Knob
                size="sm" label="FADER" unit="dB" value={ch.fader} min={-60} max={10} defaultValue={0}
                onChange={(v) => update(ch.id, { fader: v })} fmt={(v) => (v <= -59.5 ? "-∞" : v.toFixed(1))}
              />
            </div>
          </div>

          <div className="console-panel p-3 space-y-2">
            <PanelTitle>31-BAND EQ ASSIGNMENT</PanelTitle>
            <div className="flex items-center gap-2">
              <select
                value={ch.geqInstanceId ?? ""}
                onChange={(e) => useConsole.getState().assignGeqToChannel(ch.id, e.target.value || null)}
                className="flex-1 h-8 bg-[var(--console-inset)] border border-[var(--console-border)] rounded-sm px-2 text-[10px] text-[var(--console-text)] outline-none focus:border-[var(--console-amber-dim)]"
              >
                <option value="">— none (bypass rack) —</option>
                {useConsole.getState().geqInstances.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} {g.bypass ? "(bypassed)" : ""}
                  </option>
                ))}
              </select>
              <button
                onClick={() => useConsole.getState().setWorkspace("geq")}
                className="h-8 px-3 rounded-sm border border-[var(--console-amber-dim)] text-[9px] tracking-widest text-[var(--console-amber)] hover:bg-[var(--console-amber)]/10 flex items-center gap-1"
              >
                <Waves size={11} /> OPEN 31-BAND
              </button>
            </div>
            <p className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed">
              Insert any rack instance here — the same curve is reproduced on every other
              path assigned to it.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

function PanelTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[10px] font-bold tracking-[0.16em] text-[var(--console-text-dim)] border-b border-[var(--console-border)] pb-2">
      {children}
    </div>
  );
}

/** Human readable source line for the identity block */
function sourceLine(ch: ChannelCfg): string {
  if (ch.source === "open") return "OPEN — NO INPUT ASSIGNED";
  if (ch.source === "live") return `LIVE · ${(ch.inputLabel ?? "HARDWARE").toUpperCase()}`;
  if (ch.source === "file") return ch.hasFile ? "FILE PLAYER" : "FILE — NOT LOADED";
  return `TEST · ${ch.source.toUpperCase()}`;
}

/** Static PEQ response (redraws on parameter change) */
function PeqCanvas({ chId }: { chId: string }) {
  const ch = useConsole((s) => s.channels.find((c) => c.id === chId));
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const draw = (canvas: HTMLCanvasElement, ch: ChannelCfg | undefined) => {
    if (!ch) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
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
    ctx.fillStyle = "#0b0d11";
    ctx.fillRect(0, 0, w, h);
    const yFor = (db: number) => ((-db + 20) / 40) * h;
    // grid
    ctx.font = "8px ui-monospace, monospace";
    for (const f of [50, 125, 315, 800, 2000, 5000, 12500]) {
      const x = freqToX(f) * w;
      ctx.strokeStyle = "rgba(140,150,170,0.1)";
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
      ctx.fillStyle = "rgba(154,163,178,0.5)";
      ctx.fillText(freqLabel(f), x + 2, h - 3);
    }
    for (const db of [-12, -6, 0, 6, 12]) {
      ctx.strokeStyle = db === 0 ? "rgba(154,163,178,0.25)" : "rgba(140,150,170,0.08)";
      ctx.beginPath();
      ctx.moveTo(0, yFor(db));
      ctx.lineTo(w, yFor(db));
      ctx.stroke();
    }
    if (!ch.peqOn) {
      ctx.fillStyle = "rgba(154,163,178,0.5)";
      ctx.font = "bold 10px ui-monospace";
      ctx.fillText("PEQ BYPASSED", w / 2 - 40, h / 2);
      return;
    }
    // Band specs through the shared designer (tilt expands to a shelf pair —
    // identical math to the native engine's section designer).
    const specs = ch.peqBands.flatMap((b) =>
      peqBandSpecs({ kind: b.type, freq: b.freq, q: b.q, gainDb: b.gain, sampleRate: 48000 })
        .map((s) => ({ ...s, enabled: b.on }))
    );
    ctx.beginPath();
    for (let i = 0; i <= 200; i++) {
      const f = 20 * Math.pow(1000, i / 200);
      const db = cascadeMagnitudeDb(specs, f, 48000);
      const x = freqToX(f) * w;
      const y = yFor(db);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = ch.color;
    ctx.lineWidth = 2;
    ctx.shadowColor = ch.color;
    ctx.shadowBlur = 5;
    ctx.stroke();
    ctx.shadowBlur = 0;
    // band markers
    ch.peqBands.forEach((b, i) => {
      if (!b.on) return;
      const x = freqToX(b.freq) * w;
      const gainless = b.type.includes("pass") || b.type === "notch";
      const y = yFor(gainless ? 0 : b.type === "tilt" ? b.gain / 2 : b.gain);
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fillStyle = ch.color;
      ctx.fill();
      ctx.fillStyle = "rgba(154,163,178,0.8)";
      ctx.font = "8px ui-monospace";
      ctx.fillText(`${i + 1}`, x + 6, y - 4);
    });
  };

  const chRef = useRef(ch);
  useEffect(() => {
    chRef.current = ch;
  });
  useEffect(() => {
    let raf = 0;
    const render = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      draw(canvas, chRef.current);
      raf = requestAnimationFrame(render);
    };
    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, []);

  return <canvas ref={canvasRef} className="w-full block" style={{ height: 118 }} aria-label="Parametric EQ response" />;
}

/** Gain reduction meter (compressor.reduction is negative dB) */
function GRMeter({ chId }: { chId: string }) {
  const ch = useConsole((s) => s.channels.find((c) => c.id === chId));
  const chOn = ch?.compOn ?? false;
  if (!chOn) {
    return (
      <div className="h-8 px-3 console-panel-inset flex items-center">
        <span className="console-label">GR — BYPASS</span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <span className="console-label">GR</span>
      <div className="w-32 h-4 console-panel-inset relative overflow-hidden rounded-sm">
        <GrBar chId={chId} />
      </div>
    </div>
  );
}

function GrBar({ chId }: { chId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    let alive = true;
    const loop = () => {
      if (!alive) return;
      const gr = Math.abs(getEngine().getChannelGr(chId));
      if (ref.current) {
        ref.current.style.width = `${Math.min(100, (gr / 24) * 100)}%`;
        ref.current.style.background =
          gr > 12 ? "var(--console-red)" : gr > 6 ? "var(--console-yellow)" : "var(--console-green)";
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
    <div
      ref={ref}
      className="absolute inset-y-0 left-0"
      style={{ width: "0%", background: "var(--console-green)" }}
    />
  );
}
