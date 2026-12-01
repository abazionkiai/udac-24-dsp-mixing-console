"use client";
/**
 * 31-BAND GRAPHIC EQUALIZER — the main EQ workspace.
 *
 * EQ RACK architecture: any number of 31-band instances (ISO 1/3-octave,
 * 20 Hz – 20 kHz), each one REAL DSP (31 cascaded peaking biquads), each one
 * reproducible across MULTIPLE signal paths — channels, AUX buses and the
 * master bus can share the same instance, so one curve corrects many paths.
 */
import { useEffect, useRef, useState } from "react";
import {
  Copy,
  CornerUpLeft,
  CopyPlus,
  Power,
  Plus,
  Save,
  Trash2,
  Waves,
  ArrowUpDown,
} from "lucide-react";
import { getEngine } from "@/lib/engine/client";
import { GEQ_BAND_FREQS, freqToX, freqLabel, clamp } from "@/lib/engine/display";
import { geqResponseDb } from "@/lib/engine/geqDisplay";
import { useConsole } from "@/store/consoleStore";
import { GEQFader, IlluminatedButton, LED } from "@/components/console/controls";
import { Pill, LcdNumber } from "@/components/console/rack";

interface EqPresetDto {
  id: string;
  name: string;
  category: string;
  range: number;
  bands: number[];
  description?: string;
}

const FMIN = 20;
const FMAX = 20000;
const CURVE_DB = 18; // display scale
/** log-spaced display axis for the response curve */
const CURVE_FREQS: number[] = Array.from({ length: 281 }, (_, i) => FMIN * Math.pow(FMAX / FMIN, i / 280));

export default function GeqWorkspace() {
  const instances = useConsole((s) => s.geqInstances);
  const allChannels = useConsole((s) => s.channels);
  const allBuses = useConsole((s) => s.buses);
  const masterState = useConsole((s) => s.master);
  const selectedId = useConsole((s) => s.selectedGeq);
  const selectGeq = useConsole((s) => s.selectGeq);
  const addGeq = useConsole((s) => s.addGeq);
  const inst = instances.find((g) => g.id === selectedId) ?? instances[0];

  const [presets, setPresets] = useState<EqPresetDto[]>([]);
  const [presetName, setPresetName] = useState("");
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/eq-presets")
      .then((r) => r.json())
      .then((d) => setPresets(d.presets ?? []))
      .catch(() => setPresets([]));
  }, []);

  const savePreset = async () => {
    if (!inst || !presetName.trim()) return;
    const res = await fetch("/api/eq-presets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: presetName.trim(), bands: inst.bands, range: inst.range }),
    });
    if (res.ok) {
      const d = await res.json();
      setPresets((p) => [...p, d.preset]);
      setPresetName("");
      // the saved preset describes the curve that is already loaded — engage it
      useConsole.getState().applyGeqPreset(inst.id, d.preset);
      useConsole.getState().pushLog("info", "eq-rack", `Preset saved & engaged: ${d.preset.name}`);
    }
  };

  return (
    <div className="p-3 space-y-3">
      {/* header */}
      <div className="console-panel px-3 h-11 flex items-center gap-3">
        <Waves size={13} className="text-[var(--console-amber)]" />
        <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-amber)]">
          MAIN EQUALIZER · 31-BAND
        </span>
        <span className="console-label hidden lg:inline">ISO 1/3-OCTAVE · 20 HZ – 20 KHZ · REPRODUCIBLE TO MULTI CHANNELS</span>
        <div className="flex-1" />
        <button
          onClick={() => addGeq()}
          className="h-7 px-2.5 rounded-sm border border-[var(--console-border)] text-[9px] tracking-widest text-[var(--console-text-dim)] hover:text-[var(--console-amber)] hover:border-[var(--console-amber-dim)] flex items-center gap-1"
        >
          <Plus size={11} /> INSTANCE
        </button>
      </div>

      {/* rack tabs */}
      <div className="flex gap-1.5 overflow-x-auto console-scroll pb-1">
        {instances.map((g) => {
          const active = g.id === inst?.id;
          const count =
            allChannels.filter((c) => c.geqInstanceId === g.id).length +
            allBuses.filter((b) => b.geqInstanceId === g.id).length +
            (masterState.masterGeqId === g.id ? 1 : 0);
          return (
            <button
              key={g.id}
              onClick={() => selectGeq(g.id)}
              className={`shrink-0 h-8 px-3 rounded-sm border flex items-center gap-2 text-[10px] font-semibold tracking-wide ${
                active
                  ? "border-[var(--console-amber-dim)] text-[var(--console-amber)] bg-[var(--console-amber)]/12"
                  : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:text-[var(--console-text)]"
              }`}
            >
              <LED on={!g.bypass} color={g.bypass ? "neutral" : "amber"} size={5} />
              {g.name.toUpperCase()}
              <span className="text-[8px] console-num text-[var(--console-text-faint)]">×{count}</span>
              {g.presetName && !g.presetModified && (
                <span
                  className="text-[8px] text-[var(--console-green)]"
                  style={{ textShadow: "0 0 6px var(--sig-green-glow)" }}
                  title={`Preset engaged: ${g.presetName}`}
                >
                  ●
                </span>
              )}
            </button>
          );
        })}
      </div>

      {inst && (
        <>
          {/* instance toolbar */}
          <InstanceToolbar instId={inst.id} copied={copied} setCopied={setCopied} />

          <div className="flex gap-3 items-stretch">
            {/* response graph */}
            <div className="flex-1 min-w-0 console-panel p-2">
              <GeqResponseCanvas instId={inst.id} />
            </div>

            {/* assignment rack (multi-channel reproduction) */}
            <AssignmentRack instId={inst.id} />
          </div>

          {/* 31 faders */}
          <div className="console-panel p-2">
            <div className="flex items-center justify-between mb-1.5 px-1">
              <span className="console-label">BAND GAINS · dB</span>
              <span
                className="console-label"
                style={{
                  color: inst.bypass
                    ? undefined
                    : inst.presetName && !inst.presetModified
                      ? "var(--console-green)"
                      : inst.presetName
                        ? "var(--console-yellow)"
                        : undefined,
                }}
              >
                {inst.bypass
                  ? "BYPASSED — SIGNAL PASSES UNPROCESSED"
                  : inst.presetName && !inst.presetModified
                    ? `IN CIRCUIT — PRESET ENGAGED: ${inst.presetName.toUpperCase()}`
                    : inst.presetName
                      ? `IN CIRCUIT — PRESET ${inst.presetName.toUpperCase()} (EDITED)`
                      : "IN CIRCUIT — MANUAL CURVE"}
              </span>
            </div>
            <div className="flex justify-between gap-0.5 overflow-x-auto console-scroll pb-1">
              {inst.bands.map((gain, i) => (
                <GEQFader
                  key={i}
                  value={gain}
                  range={inst.range}
                  height={150}
                  label={freqLabel(GEQ_BAND_FREQS[i])}
                  disabled={inst.bypass}
                  onChange={(v) => useConsole.getState().setGeqBand(inst.id, i, Math.round(v * 10) / 10)}
                />
              ))}
            </div>
          </div>

          {/* presets */}
          <div className="console-panel p-3">
            <div className="flex items-center gap-2 mb-2">
              <Save size={12} className="text-[var(--console-text-dim)]" />
              <span className="console-label">PRESET LIBRARY — APPLIES TO {inst.name.toUpperCase()}</span>
              <div className="flex-1" />
              <input
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                placeholder="preset name…"
                className="h-7 w-40 bg-[var(--console-inset)] border border-[var(--console-border)] rounded-sm px-2 text-[10px] console-num text-[var(--console-text)] placeholder:text-[var(--console-text-faint)] outline-none focus:border-[var(--console-amber-dim)]"
              />
              <button
                onClick={savePreset}
                disabled={!presetName.trim()}
                className="h-7 px-3 rounded-sm border border-[var(--console-amber-dim)] text-[9px] tracking-widest text-[var(--console-amber)] disabled:opacity-30 hover:bg-[var(--console-amber)]/10"
              >
                SAVE
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {presets.map((p) => {
                const engaged = inst.presetId === p.id && !inst.presetModified;
                const edited = inst.presetId === p.id && inst.presetModified;
                return (
                  <button
                    key={p.id}
                    onClick={() => useConsole.getState().applyGeqPreset(inst.id, p)}
                    className={`h-7 px-2.5 rounded-sm border text-[9px] tracking-wide flex items-center gap-1.5 font-semibold ${
                      engaged
                        ? "border-[var(--console-green)] text-[var(--console-green)] bg-[var(--console-green)]/12 shadow-[0_0_10px_var(--sig-green-glow)]"
                        : edited
                          ? "border-[var(--console-yellow)] text-[var(--console-yellow)] bg-[var(--console-yellow)]/10"
                          : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:text-[var(--console-amber)] hover:border-[var(--console-amber-dim)]"
                    }`}
                    title={
                      engaged
                        ? `${p.description ?? p.category + " preset"} — ENGAGED on this instance`
                        : edited
                          ? `${p.description ?? p.category + " preset"} — re-apply to restore the saved curve`
                          : p.description ?? `${p.category} preset`
                    }
                  >
                    {engaged && <LED on color="green" size={5} />}
                    {p.name.toUpperCase()}
                    {p.category === "factory" && <span className="ml-1 text-[7px] text-[var(--console-text-faint)]">FCT</span>}
                    {engaged && <span className="text-[7px] font-bold tracking-widest">ENGAGED</span>}
                    {edited && <span className="text-[7px] font-bold tracking-widest">EDITED</span>}
                  </button>
                );
              })}
              {presets.length === 0 && (
                <span className="text-[10px] text-[var(--console-text-faint)]">Loading presets…</span>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
function InstanceToolbar({
  instId,
  copied,
  setCopied,
}: {
  instId: string;
  copied: string | null;
  setCopied: (v: string | null) => void;
}) {
  const inst = useConsole((s) => s.geqInstances.find((g) => g.id === instId));
  const instances = useConsole((s) => s.geqInstances);
  const rename = useConsole((s) => s.renameGeq);
  const setBypass = useConsole((s) => s.setGeqBypass);
  const setBands = useConsole((s) => s.setGeqBands);
  const setRange = useConsole((s) => s.setGeqRange);
  const duplicate = useConsole((s) => s.duplicateGeq);
  const remove = useConsole((s) => s.removeGeq);
  const copyTo = useConsole((s) => s.copyGeqTo);
  const engineStarted = useConsole((s) => s.engineStarted);
  if (!inst) return null;

  return (
    <div className="console-panel px-3 h-11 flex items-center gap-2 flex-wrap">
      <input
        value={inst.name}
        onChange={(e) => rename(inst.id, e.target.value)}
        className="h-7 w-52 bg-[var(--console-inset)] border border-[var(--console-border)] rounded-sm px-2 text-[10px] font-semibold tracking-wider text-[var(--console-text)] outline-none focus:border-[var(--console-amber-dim)]"
        aria-label="Instance name"
      />
      <span className="text-[8px] console-num text-[var(--console-text-faint)]">{inst.id}</span>
      <div className="w-px h-6 bg-[var(--console-border)]" />
      <button onClick={() => setBypass(inst.id, !inst.bypass)} title="Toggle hard-bypass path">
        {inst.bypass ? (
          <Pill state="bypassed" label="Bypassed" />
        ) : (
          <Pill state="active" label="In Circuit" />
        )}
      </button>
      {/* preset engagement status — ENGAGED (green) / EDITED (yellow) / MANUAL */}
      <GeqPresetStatus instId={inst.id} />
      {/* peak band LCD */}
      {(() => {
        let maxI = 0;
        inst.bands.forEach((b, i) => {
          if (Math.abs(b) > Math.abs(inst.bands[maxI])) maxI = i;
        });
        const v = inst.bands[maxI];
        return (
          <LcdNumber
            value={`${v > 0 ? "+" : ""}${v.toFixed(1)}`}
            unit="dB"
            label={`PEAK @ ${freqLabel(GEQ_BAND_FREQS[maxI])} · ×${inst.range}`}
            size="sm"
            tone={Math.abs(v) > inst.range * 0.8 ? "warn" : "green"}
          />
        );
      })()}
      <IlluminatedButton label="FLAT" size="sm" color="amber" onClick={() => setBands(inst.id, new Array(31).fill(0))} />
      <IlluminatedButton
        label="INVERT"
        size="sm"
        color="amber"
        onClick={() => setBands(inst.id, inst.bands.map((b) => -b))}
      />
      <div className="flex items-center gap-1 h-7 px-2 rounded-sm border border-[var(--console-border)]">
        <span className="console-label">RANGE</span>
        {([12, 15] as const).map((r) => (
          <button
            key={r}
            onClick={() => setRange(inst.id, r)}
            className={`text-[9px] console-num px-1.5 rounded-sm ${inst.range === r ? "text-[var(--console-amber)] bg-[var(--console-amber)]/15" : "text-[var(--console-text-faint)]"}`}
          >
            ±{r}
          </button>
        ))}
      </div>
      <div className="w-px h-6 bg-[var(--console-border)]" />
      <button
        onClick={() => setCopied(inst.id)}
        className={`h-7 px-2.5 rounded-sm border text-[9px] tracking-widest flex items-center gap-1 ${copied === inst.id ? "border-[var(--console-amber-dim)] text-[var(--console-amber)] bg-[var(--console-amber)]/10" : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:text-[var(--console-amber)]"}`}
        title="Mark this curve as copy source"
      >
        <Copy size={11} /> {copied === inst.id ? "SOURCE" : "MARK"}
      </button>
      <div className="flex items-center gap-1">
        <ArrowUpDown size={11} className="text-[var(--console-text-faint)]" />
        <select
          className="h-7 bg-[var(--console-inset)] border border-[var(--console-border)] rounded-sm px-1.5 text-[9px] text-[var(--console-text-dim)] outline-none"
          defaultValue=""
          onChange={(e) => {
            if (e.target.value && copied) {
              copyTo(copied, e.target.value);
              e.target.value = "";
            }
          }}
          aria-label="Copy curve to instance"
        >
          <option value="" disabled>
            COPY TO…
          </option>
          {instances
            .filter((g) => g.id !== copied)
            .map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
        </select>
      </div>
      <button
        onClick={() => duplicate(inst.id)}
        className="h-7 px-2.5 rounded-sm border border-[var(--console-border)] text-[9px] tracking-widest text-[var(--console-text-dim)] hover:text-[var(--console-amber)] flex items-center gap-1"
      >
        <CopyPlus size={11} /> DUPLICATE
      </button>
      <button
        onClick={() => remove(inst.id)}
        disabled={instances.length <= 1}
        className="h-7 px-2.5 rounded-sm border border-[var(--console-border)] text-[9px] tracking-widest text-[var(--console-text-dim)] hover:text-[var(--console-red)] disabled:opacity-30 flex items-center gap-1"
      >
        <Trash2 size={11} /> DELETE
      </button>
      <div className="flex-1" />
      {!engineStarted && (
        <span className="text-[9px] tracking-widest text-[var(--console-text-faint)] flex items-center gap-1">
          <Power size={10} /> ENGINE OFF — CURVE STAGED, APPLIES ON START
        </span>
      )}
      <span className="text-[9px] console-num text-[var(--console-green)] flex items-center gap-1">
        <CornerUpLeft size={10} /> 31 × PEAKING BIQUAD CASCADE
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
/**
 * PRESET ENGAGEMENT READOUT — a recall light for the EQ rack.
 * ENGAGED (green): a preset is recalled and its curve is untouched — the state
 *   persists across navigation, scenes and engine restarts.
 * EDITED (yellow): the preset is still loaded but bands were hand-moved since.
 * MANUAL (dim): no preset recalled — the operator drew the curve by hand.
 * presetName with presetId null = curve recalled from the Restore workspace
 * (audio-law preset) — same ENGAGED light, different source.
 */
function GeqPresetStatus({ instId }: { instId: string }) {
  const inst = useConsole((s) => s.geqInstances.find((g) => g.id === instId));
  if (!inst) return null;
  const engaged = !!inst.presetName && !inst.presetModified;
  const edited = !!inst.presetName && inst.presetModified;
  const tone = engaged ? "var(--console-green)" : edited ? "var(--console-yellow)" : "var(--console-text-faint)";
  const glow = engaged ? "var(--sig-green-glow)" : edited ? "rgba(250,204,21,0.22)" : "transparent";
  return (
    <div
      className="h-7 px-2.5 rounded-sm border flex items-center gap-1.5"
      style={{
        borderColor: engaged ? "var(--console-green-dim)" : edited ? "var(--console-yellow)" : "var(--console-border)",
        background: engaged ? "rgba(52,209,123,0.08)" : edited ? "rgba(250,204,21,0.06)" : "transparent",
      }}
      title={
        engaged
          ? `Preset engaged: ${inst.presetName} — curve is exactly as saved`
          : edited
            ? `Preset ${inst.presetName} engaged but hand-edited — re-apply from the library to restore`
            : "No preset recalled — manual curve"
      }
    >
      <LED on={engaged || edited} color={engaged ? "green" : edited ? "yellow" : "neutral"} size={5} />
      <span className="console-label" style={{ fontSize: 7.5 }}>
        PRESET
      </span>
      <span
        className="text-[9px] font-bold tracking-wider truncate max-w-[150px]"
        style={{ color: tone, textShadow: engaged ? `0 0 8px ${glow}` : undefined }}
      >
        {inst.presetName ? inst.presetName.toUpperCase() : "— NONE —"}
      </span>
      <span
        className="text-[7px] font-bold tracking-widest"
        style={{ color: tone }}
      >
        {engaged ? "ENGAGED" : edited ? "EDITED" : "MANUAL"}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
/** Live response canvas: EQ curve + real-time spectrum + draggable band points */
function GeqResponseCanvas({ instId }: { instId: string }) {
  const inst = useConsole((s) => s.geqInstances.find((g) => g.id === instId));
  const setGeqBand = useConsole((s) => s.setGeqBand);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoverBand, setHoverBand] = useState<number | null>(null);
  const dragRef = useRef<{ band: number; startY: number; startGain: number } | null>(null);
  const specRef = useRef<Float32Array>(new Float32Array(241).fill(-100));
  const instRef = useRef(inst);
  useEffect(() => {
    instRef.current = inst;
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let raf = 0;
    let alive = true;

    const draw = () => {
      if (!alive) return;
      const cur = instRef.current;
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
      ctx.fillStyle = "#0b0d11";
      ctx.fillRect(0, 0, w, h);
      const top = 6;
      const bottom = h - 16;
      const yFor = (db: number) => top + ((-db + CURVE_DB) / (2 * CURVE_DB)) * (bottom - top);

      // grid
      ctx.font = "9px ui-monospace, monospace";
      for (const f of [20, 31.5, 50, 80, 125, 200, 315, 500, 800, 1250, 2000, 3150, 5000, 8000, 12500, 20000]) {
        const x = freqToX(f, FMIN, FMAX) * w;
        ctx.strokeStyle = "rgba(140,150,170,0.10)";
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, bottom);
        ctx.stroke();
        ctx.fillStyle = "rgba(154,163,178,0.5)";
        ctx.fillText(freqLabel(f), x + 2, h - 4);
      }
      for (const db of [-12, -6, 0, 6, 12]) {
        const y = yFor(db);
        ctx.strokeStyle = db === 0 ? "rgba(154,163,178,0.30)" : "rgba(140,150,170,0.10)";
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
        ctx.fillStyle = "rgba(154,163,178,0.5)";
        ctx.fillText(`${db > 0 ? "+" : ""}${db}`, 4, y - 3);
      }

      // live spectrum (post master, only if engine on)
      const eng = getEngine();
      if (eng.isStarted) {
        const data = eng.getSpectrum(true);
        if (data) {
          const binHz = eng.getSpectrumBinHz(true);
          ctx.beginPath();
          ctx.moveTo(0, bottom);
          for (let i = 0; i < 241; i++) {
            const f = FMIN * Math.pow(FMAX / FMIN, i / 240);
            const bin = Math.min(data.length - 1, Math.round(f / binHz));
            const db = (data[bin] / 255) * 96 - 96;
            const prev = specRef.current[i];
            const sm = prev * 0.8 + db * 0.2;
            specRef.current[i] = sm;
            const x = (i / 240) * w;
            const y = bottom - ((sm + 96) / 96) * (bottom - top) * 0.9;
            ctx.lineTo(x, y);
          }
          ctx.lineTo(w, bottom);
          ctx.closePath();
          ctx.fillStyle = "rgba(52,209,123,0.18)";
          ctx.fill();
        }
      }

      if (!cur) {
        raf = requestAnimationFrame(draw);
        return;
      }

      // EQ response curve
      const resp = geqResponseDb(cur.bands, cur.bypass, CURVE_FREQS, 48000);
      ctx.save();
      if (cur.bypass) ctx.setLineDash([5, 5]);
      ctx.beginPath();
      for (let i = 0; i < resp.length; i++) {
        const x = (i / (resp.length - 1)) * w;
        const y = yFor(resp[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = cur.bypass ? "rgba(154,163,178,0.6)" : "#35d6e0";
      ctx.lineWidth = 2;
      if (!cur.bypass) {
        ctx.shadowColor = "#35d6e0";
        ctx.shadowBlur = 8;
      }
      ctx.stroke();
      ctx.restore();

      // band points
      GEQ_BAND_FREQS.forEach((f, i) => {
        const x = freqToX(f, FMIN, FMAX) * w;
        const gain = cur.bands[i] ?? 0;
        const y = yFor(gain);
        const hovered = hoverBand === i || dragRef.current?.band === i;
        const nonzero = Math.abs(gain) > 0.05;
        ctx.beginPath();
        ctx.arc(x, y, hovered ? 6 : nonzero ? 4.5 : 3, 0, Math.PI * 2);
        ctx.fillStyle = hovered ? "#fff" : nonzero ? "#35d6e0" : "rgba(154,163,178,0.55)";
        ctx.fill();
        if (hovered) {
          // guide line + value
          ctx.strokeStyle = "rgba(53,214,224,0.4)";
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(x, top);
          ctx.lineTo(x, bottom);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = "#35d6e0";
          ctx.font = "bold 10px ui-monospace, monospace";
          ctx.fillText(`${gain > 0 ? "+" : ""}${gain.toFixed(1)} dB @ ${freqLabel(f)}`, Math.min(x + 8, w - 110), y - 8);
        }
      });

      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [hoverBand]);

  // pointer interaction — drag band points
  const bandFromEvent = (e: React.PointerEvent<HTMLCanvasElement>): number | null => {
    const canvas = canvasRef.current;
    if (!canvas || !inst) return null;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const w = rect.width;
    let best = -1;
    let bestDist = 18;
    GEQ_BAND_FREQS.forEach((f, i) => {
      const bx = freqToX(f, FMIN, FMAX) * w;
      const d = Math.abs(bx - x);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    return best >= 0 ? best : null;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!inst) return;
    const band = bandFromEvent(e);
    if (band == null) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { band, startY: e.clientY, startGain: inst.bands[band] };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current && inst) {
      const { band, startY, startGain } = dragRef.current;
      const dbPerPx = (inst.range * 2) / 150;
      const gain = clamp(startGain - (e.clientY - startY) * dbPerPx, -inst.range, inst.range);
      const snapped = Math.abs(gain) < 0.3 ? 0 : Math.round(gain * 10) / 10;
      setGeqBand(inst.id, band, snapped);
      setHoverBand(band);
    } else {
      setHoverBand(bandFromEvent(e));
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* noop */
    }
  };

  if (!inst) return null;
  return (
    <div>
      <div className="flex items-center justify-between px-1 pb-1.5">
        <span className="console-label">
          FREQUENCY RESPONSE · DRAG BAND POINTS · {inst.name.toUpperCase()}
        </span>
        <span className="console-label" style={{ color: "var(--console-green)" }}>
          SPECTRUM OVERLAY (POST)
        </span>
      </div>
      <canvas
        ref={canvasRef}
        className="w-full block rounded-sm cursor-ns-resize touch-none"
        style={{ height: 264 }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => setHoverBand(null)}
        aria-label="31-band EQ frequency response, draggable band points"
        role="img"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
/** Assignment rack — reproduce one 31-band instance across many paths */
function AssignmentRack({ instId }: { instId: string }) {
  const channels = useConsole((s) => s.channels);
  const buses = useConsole((s) => s.buses);
  const master = useConsole((s) => s.master);
  const assignCh = useConsole((s) => s.assignGeqToChannel);
  const assignBus = useConsole((s) => s.assignGeqToBus);
  const setMasterGeq = useConsole((s) => s.setMasterGeq);
  const selectChannel = useConsole((s) => s.selectChannel);
  const setWorkspace = useConsole((s) => s.setWorkspace);

  const chUsers = channels.filter((c) => c.geqInstanceId === instId);
  const busUsers = buses.filter((b) => b.geqInstanceId === instId);
  const isMaster = master.masterGeqId === instId;

  return (
    <div className="console-panel w-[270px] shrink-0 flex flex-col">
      <div className="h-8 px-3 flex items-center border-b border-[var(--console-border)]">
        <span className="console-label">REPRODUCE TO PATHS</span>
        <div className="flex-1" />
        <span className="text-[9px] console-num text-[var(--console-amber)]">
          {chUsers.length + busUsers.length + (isMaster ? 1 : 0)} PATH{chUsers.length + busUsers.length + (isMaster ? 1 : 0) === 1 ? "" : "S"}
        </span>
      </div>

      <div className="flex-1 overflow-y-auto console-scroll p-2.5 space-y-3">
        {/* master bus */}
        <div>
          <div className="console-label mb-1.5">MASTER BUS</div>
          <button
            onClick={() => setMasterGeq(isMaster ? (useConsole.getState().geqInstances.find((g) => g.id !== instId)?.id ?? instId) : instId)}
            className={`w-full h-8 px-2 rounded-sm border text-[10px] font-semibold tracking-wide flex items-center gap-2 ${
              isMaster
                ? "border-[var(--console-amber-dim)] text-[var(--console-amber)] bg-[var(--console-amber)]/12"
                : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:text-[var(--console-text)]"
            }`}
          >
            <LED on={isMaster} color="amber" size={5} /> MAIN MIX (MASTER GEQ)
          </button>
        </div>

        {/* aux buses */}
        <div>
          <div className="console-label mb-1.5">AUX BUSES</div>
          <div className="flex flex-wrap gap-1">
            {buses
              .filter((b) => b.id !== "MAIN")
              .map((b) => {
                const on = b.geqInstanceId === instId;
                return (
                  <button
                    key={b.id}
                    onClick={() => assignBus(b.id, on ? null : instId)}
                    className={`h-7 px-2 rounded-sm border text-[9px] font-semibold ${
                      on
                        ? "border-[var(--console-amber-dim)] text-[var(--console-amber)] bg-[var(--console-amber)]/12"
                        : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:text-[var(--console-text)]"
                    }`}
                  >
                    {b.id}
                  </button>
                );
              })}
          </div>
        </div>

        {/* channels */}
        <div>
          <div className="console-label mb-1.5">CHANNELS ({chUsers.length}/{channels.length})</div>
          <div className="grid grid-cols-3 gap-1">
            {channels.map((c) => {
              const on = c.geqInstanceId === instId;
              return (
                <button
                  key={c.id}
                  onClick={() => assignCh(c.id, on ? null : instId)}
                  onDoubleClick={() => {
                    selectChannel(c.id);
                    setWorkspace("channel");
                  }}
                  title={`${c.name} — ${on ? "detach" : "insert"} this 31-band EQ (double-click: open channel)`}
                  className="h-7 px-1 rounded-sm border text-[8.5px] font-semibold truncate flex items-center gap-1"
                  style={{
                    borderColor: on ? c.color : "var(--console-border)",
                    color: on ? c.color : "var(--console-text-faint)",
                    background: on ? `${c.color}14` : "transparent",
                  }}
                >
                  <span
                    className="w-1 h-3.5 rounded-[1px] shrink-0"
                    style={{ background: on ? c.color : "#2a2f3a" }}
                  />
                  <span className="truncate">{c.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="border-t border-[var(--console-border)] p-2.5">
        <p className="text-[8.5px] leading-relaxed text-[var(--console-text-faint)]">
          Assigning multiple paths to one instance REPRODUCES the same 31-band curve on
          every selected path — one edit updates them all in real time.
        </p>
      </div>
    </div>
  );
}
