"use client";
/**
 * CROSSOVER — 2/3/4-way loudspeaker management + DEEP SUBWOOFER path.
 * Real Linkwitz-Riley cascaded biquads split the post-limiter main mix into
 * bands; per-band gain / polarity / delay, live band meters and computed
 * magnitude responses. A parallel subwoofer path (L+R mono sum → infrasonic
 * rumble filter → LR low-pass → excursion limiter → gain/polarity/delay)
 * provides professional deep-bass management with optional bass redirect.
 */
import { useEffect, useRef, useState } from "react";
import { Crosshair, Waves } from "lucide-react";
import { getEngine } from "@/lib/engine/client";
import type { SubParams } from "@/lib/engine/types";
import { crossoverBandResponseDb, freqToX, freqLabel, type SlopeDb } from "@/lib/engine/display";
import { useConsole } from "@/store/consoleStore";
import { Knob, LevelMeter, IlluminatedButton, ToggleSwitch } from "@/components/console/controls";

const BAND_NAMES = ["LOW", "MID-LOW", "MID-HIGH", "HIGH"];
const BAND_COLORS = ["#f5a623", "#34d17b", "#2dd4bf", "#e879a9"];
const SUB_COLOR = "#e5484d";

export default function CrossoverWorkspace() {
  const xover = useConsole((s) => s.crossover);
  const update = useConsole((s) => s.updateCrossover);
  const outputs = useConsole((s) => s.outputs);
  const buses = useConsole((s) => s.buses);

  const setSub = (patch: Partial<SubParams>) => update({ sub: { ...xover.sub, ...patch } });
  const redirectActive = xover.sub.enabled && xover.sub.redirect;

  return (
    <div className="p-3 space-y-3">
      <div className="console-panel h-11 px-3 flex items-center gap-3">
        <Crosshair size={13} className="text-[var(--console-amber)]" />
        <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-amber)]">CROSSOVER · SPEAKER MANAGEMENT</span>
        <span className="console-label hidden lg:inline">
          LINKWITZ-RILEY · POST-LIMITER SPLIT · {xover.enabled ? `${xover.ways}-WAY${xover.sub.enabled ? " + SUB" : ""}` : xover.sub.enabled ? "BYPASSED · TOPS FULL-RANGE · SUB PATH LIVE" : "BYPASSED — MAIN FULL-RANGE"}
        </span>
        <div className="flex-1" />
        <div className="flex items-center gap-2">
          <ToggleSwitch on={xover.enabled} onToggle={(v) => update({ enabled: v })} label="ENABLE" color="amber" />
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
        {/* config + response */}
        <div className="console-panel p-3 xl:col-span-2 space-y-3">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="console-label">WAYS</span>
            {([2, 3, 4] as const).map((w) => (
              <button
                key={w}
                onClick={() => {
                  const points = xover.points.slice(0, w - 1);
                  while (points.length < w - 1) points.push(points.length === 0 ? 100 : 1200);
                  update({
                    ways: w,
                    points,
                    bandGains: Array.from({ length: w }, (_, i) => xover.bandGains[i] ?? 0),
                    bandPolarity: Array.from({ length: w }, (_, i) => xover.bandPolarity[i] ?? false),
                    bandDelays: Array.from({ length: w }, (_, i) => xover.bandDelays[i] ?? 0),
                  });
                }}
                className={`h-7 px-3 rounded-sm border text-[10px] console-num ${
                  xover.ways === w
                    ? "border-[var(--console-amber-dim)] text-[var(--console-amber)] bg-[var(--console-amber)]/12"
                    : "border-[var(--console-border)] text-[var(--console-text-dim)]"
                }`}
              >
                {w}-WAY
              </button>
            ))}
            <div className="w-px h-6 bg-[var(--console-border)]" />
            <span className="console-label">SLOPE</span>
            {([12, 24, 48] as SlopeDb[]).map((s) => (
              <button
                key={s}
                onClick={() => update({ slope: s })}
                className={`h-7 px-2.5 rounded-sm border text-[10px] console-num ${
                  xover.slope === s
                    ? "border-[var(--console-amber-dim)] text-[var(--console-amber)] bg-[var(--console-amber)]/12"
                    : "border-[var(--console-border)] text-[var(--console-text-dim)]"
                }`}
              >
                {s} dB/OCT
              </button>
            ))}
            <div className="flex-1" />
            <span className="text-[9px] console-num text-[var(--console-text-faint)]">
              LR{xover.slope === 12 ? "2" : xover.slope === 24 ? "4" : "8"} · {xover.slope === 12 ? "Q 0.5" : `Q.707 ×${xover.slope / 12 / 2}`}
            </span>
          </div>

          <div className="console-panel-inset">
            <XoverResponse
              points={xover.points}
              ways={xover.ways}
              slope={xover.slope}
              bandGains={xover.bandGains}
              enabled={xover.enabled}
              sub={xover.sub}
            />
            <div className="flex items-center gap-3 px-2 py-1.5 flex-wrap">
              {xover.enabled && Array.from({ length: xover.ways }).map((_, i) => (
                <span key={i} className="flex items-center gap-1 text-[8px] console-num text-[var(--console-text-dim)]">
                  <span className="w-3 h-[2px] rounded-full" style={{ background: BAND_COLORS[i % BAND_COLORS.length] }} />
                  {BAND_NAMES[i] ?? `B${i + 1}`}
                </span>
              ))}
              {xover.sub.enabled && (
                <span className="flex items-center gap-1 text-[8px] console-num text-[var(--console-red)]">
                  <span className="w-3 h-[2px] rounded-full" style={{ background: SUB_COLOR }} />
                  SUB (L+R)
                </span>
              )}
              {!xover.enabled && !xover.sub.enabled && (
                <span className="text-[8px] console-num text-[var(--console-text-faint)]">BYPASSED</span>
              )}
            </div>
          </div>

          {/* crossover points */}
          <div className="flex items-center gap-3 flex-wrap">
            {xover.points.slice(0, xover.ways - 1).map((p, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="console-label">XOVER {i + 1}↔{i + 2}</span>
                <Knob
                  size="sm"
                  value={p}
                  min={40}
                  max={16000}
                  taper="log"
                  defaultValue={i === 0 ? 100 : 1200}
                  disabled={!xover.enabled}
                  onChange={(v) => {
                    const points = [...xover.points];
                    points[i] = Math.round(v);
                    update({ points });
                  }}
                  unit="Hz"
                  fmt={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(0))}
                />
              </div>
            ))}
          </div>
        </div>

        {/* output assignments */}
        <div className="console-panel p-3 space-y-2">
          <span className="console-label">BAND → OUTPUT PATCH</span>
          <div className="space-y-1.5 max-h-64 overflow-y-auto console-scroll pr-1">
            {outputs.map((o) => {
              const isBand = o.source.startsWith("BAND:") || o.source === "SUB";
              return (
                <div key={o.id} className="flex items-center gap-2">
                  <span className="text-[9px] console-num text-[var(--console-text-dim)] w-24 truncate">{o.name}</span>
                  <select
                    value={o.source}
                    onChange={(e) => useConsole.getState().updateOutput(o.id, { source: e.target.value })}
                    className="flex-1 h-6 bg-[var(--console-inset)] border border-[var(--console-border)] rounded-sm px-1.5 text-[8.5px] text-[var(--console-text-dim)] outline-none"
                  >
                    <option value="MAIN">MAIN (full-range)</option>
                    {buses.filter((b) => b.id !== "MAIN").map((b) => (
                      <option key={b.id} value={b.id}>{b.id} · {b.name}</option>
                    ))}
                    {Array.from({ length: xover.ways }).map((_, i) => (
                      <option key={i} value={`BAND:${i}`}>BAND {i + 1} ({BAND_NAMES[i] ?? `B${i + 1}`})</option>
                    ))}
                    {xover.sub.enabled && <option value="SUB">SUB · SUBWOOFER (L+R mono)</option>}
                  </select>
                  {isBand && <span className={`text-[7px] ${o.source === "SUB" ? "text-[var(--console-red)]" : "text-[var(--console-amber)]"}`}>●</span>}
                </div>
              );
            })}
          </div>
          <p className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed border-t border-[var(--console-border)] pt-2">
            Bands are genuine post-limiter DSP paths — patch them to outputs for
            bi-amp/tri-amp systems. The SUB path is independent of the N-way split
            and stays live even with the crossover bypassed.
          </p>
        </div>
      </div>

      {/* ---------------- SUBWOOFER + BAND COLUMNS (one row) ---------------- */}
      <div className="flex gap-3 items-start flex-wrap xl:flex-nowrap">
        <SubwooferPanel sub={xover.sub} setSub={setSub} ways={xover.ways} points={xover.points} />
        <div className="flex-1 min-w-0 flex gap-3">
          {Array.from({ length: xover.enabled ? xover.ways : 0 }).map((_, i) => {
            const lo = i === 0 ? (redirectActive ? xover.sub.freq : 20) : xover.points[i - 1];
            const hi = i < xover.ways - 1 ? xover.points[i] : 20000;
            return (
              <div key={i} className="console-panel p-2.5 flex-1 min-w-[180px] space-y-2.5">
                <div className="flex items-center justify-between border-b border-[var(--console-border)] pb-1.5">
                  <span className="text-[11px] font-bold tracking-widest text-[var(--console-amber)]">
                    {BAND_NAMES[i] ?? `BAND ${i + 1}`}
                  </span>
                  <span className="text-[8px] console-num text-[var(--console-text-faint)]">
                    {freqLabel(lo)}–{freqLabel(hi)}
                  </span>
                </div>
                {i === 0 && redirectActive && (
                  <div className="flex items-center gap-1.5 -mt-1 text-[8px] console-num text-[var(--console-red)]">
                    <span className="w-1 h-1 rounded-full bg-[var(--console-red)]" />
                    BASS REDIRECTED → SUB @ {freqLabel(xover.sub.freq)}Hz
                  </div>
                )}
                <div className="flex gap-2.5">
                  <LevelMeter getLevel={() => getEngine().getBandLevel(i)} height={120} width={8} />
                  <div className="flex-1 grid grid-cols-2 gap-1">
                    <Knob
                      size="sm"
                      label="GAIN"
                      unit="dB"
                      value={xover.bandGains[i] ?? 0}
                      min={-24}
                      max={6}
                      defaultValue={0}
                      bipolar
                      onChange={(v) => {
                        const g = [...xover.bandGains];
                        g[i] = v;
                        update({ bandGains: g });
                      }}
                      fmt={(v) => v.toFixed(1)}
                    />
                    <Knob
                      size="sm"
                      label="DELAY"
                      unit="ms"
                      value={xover.bandDelays[i] ?? 0}
                      min={0}
                      max={100}
                      defaultValue={0}
                      onChange={(v) => {
                        const d = [...xover.bandDelays];
                        d[i] = Math.round(v * 10) / 10;
                        update({ bandDelays: d });
                      }}
                      fmt={(v) => v.toFixed(1)}
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between">
                  <span className="console-label">POL INV</span>
                  <ToggleSwitch
                    on={xover.bandPolarity[i] ?? false}
                    onToggle={(v) => {
                      const p = [...xover.bandPolarity];
                      p[i] = v;
                      update({ bandPolarity: p });
                    }}
                    color="amber"
                  />
                  <span className="text-[8px] console-num text-[var(--console-text-faint)]">
                    {(((xover.bandDelays[i] ?? 0) / 1000) * 343).toFixed(2)} m
                  </span>
                </div>
                <IlluminatedButton
                  label={`MONITOR BAND ${i + 1}`}
                  size="xs"
                  color="green"
                  active={useConsole.getState().master.monitorSource === `BAND:${i}`}
                  onClick={() => useConsole.getState().updateMaster({ monitorSource: `BAND:${i}` })}
                  full
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// SUBWOOFER panel — the deep-bass management strip
// ---------------------------------------------------------------------------
function SubwooferPanel({
  sub,
  setSub,
  ways,
  points,
}: {
  sub: SubParams;
  setSub: (patch: Partial<SubParams>) => void;
  ways: number;
  points: number[];
}) {
  const mode = !sub.enabled
    ? "STANDING BY"
    : sub.redirect
      ? `BASS REDIRECT — tops' LOW band HP'd @ ${sub.freq} Hz (satellite + sub)`
      : `PARALLEL EXTENSION — full ${ways}-way split unchanged, sub adds ${sub.freq} Hz and below`;

  return (
    <div className="console-panel p-3 space-y-3 max-w-[744px]">
      <div className="flex items-center gap-3 flex-wrap border-b border-[var(--console-border)] pb-2">
        <Waves size={13} className="text-[var(--console-red)]" />
        <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-red)]">SUBWOOFER · DEEP BASS</span>
        <span className="console-label hidden lg:inline">
          L+R MONO SUM · RUMBLE {sub.rumbleOn ? `${sub.rumbleHz} Hz HP` : "OFF"} · EXCURSION LIM {sub.limiterOn ? `${sub.limiterDb} dBFS` : "OFF"}
        </span>
        <div className="flex-1" />
        <ToggleSwitch on={sub.enabled} onToggle={(v) => setSub({ enabled: v })} label="SUB ENABLE" color="red" />
      </div>

      {!sub.enabled ? (
        <div className="flex items-center gap-3">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--console-red)]/40" />
          <span className="text-[10px] text-[var(--console-text-dim)]">
            Sub path standing by — LR{sub.slope === 12 ? "2" : sub.slope === 24 ? "4" : "8"} low-pass @ {sub.freq} Hz,{" "}
            {sub.redirect ? "bass redirect" : "parallel extension"} staged. Enable to drive a subwoofer output.
          </span>
        </div>
      ) : (
        <>
          {/* knobs row — meter + limiter GR + five knobs + slope selector */}
          <div className="flex gap-3 items-start flex-wrap xl:flex-nowrap">
            <div className="flex flex-col items-center gap-1.5 shrink-0">
              <LevelMeter getLevel={() => getEngine().getSubLevel()} height={124} width={10} label="SUB" />
              <SubGrReadout limiterOn={sub.limiterOn} />
            </div>

            <div className="flex-1 min-w-0 flex flex-wrap gap-2 items-start justify-between">
              <Knob
                size="md"
                label="SUB XOVER"
                unit="Hz"
                value={sub.freq}
                min={30}
                max={150}
                taper="log"
                defaultValue={80}
                onChange={(v) => setSub({ freq: Math.round(v) })}
                fmt={(v) => v.toFixed(0)}
              />
              <Knob
                size="md"
                label="LEVEL"
                unit="dB"
                value={sub.gain}
                min={-24}
                max={10}
                defaultValue={0}
                bipolar
                onChange={(v) => setSub({ gain: v })}
                fmt={(v) => v.toFixed(1)}
              />
              <div className="space-y-1">
                <Knob
                  size="md"
                  label="DELAY"
                  unit="ms"
                  value={sub.delayMs}
                  min={0}
                  max={40}
                  defaultValue={0}
                  onChange={(v) => setSub({ delayMs: Math.round(v * 10) / 10 })}
                  fmt={(v) => v.toFixed(1)}
                />
                <span className="block text-[8px] console-num text-[var(--console-text-faint)] text-center">
                  ≈ {((sub.delayMs / 1000) * 343).toFixed(2)} m
                </span>
              </div>
              <Knob
                size="md"
                label="RUMBLE HP"
                unit="Hz"
                value={sub.rumbleHz}
                min={15}
                max={40}
                defaultValue={25}
                disabled={!sub.rumbleOn}
                bypassed={!sub.rumbleOn}
                onChange={(v) => setSub({ rumbleHz: Math.round(v) })}
                fmt={(v) => v.toFixed(0)}
              />
              <Knob
                size="md"
                label="EXCUR LIM"
                unit="dB"
                value={sub.limiterDb}
                min={-24}
                max={0}
                defaultValue={-6}
                disabled={!sub.limiterOn}
                bypassed={!sub.limiterOn}
                onChange={(v) => setSub({ limiterDb: v })}
                fmt={(v) => v.toFixed(1)}
              />
              <div className="flex flex-col justify-center gap-1.5 shrink-0">
                <span className="console-label">SUB SLOPE</span>
                <div className="flex gap-1">
                  {([12, 24, 48] as SlopeDb[]).map((s) => (
                    <button
                      key={s}
                      onClick={() => setSub({ slope: s })}
                      className={`h-6 px-2 rounded-sm border text-[9px] console-num ${
                        sub.slope === s
                          ? "border-[var(--console-red)] text-[var(--console-red)] bg-[var(--console-red)]/10"
                          : "border-[var(--console-border)] text-[var(--console-text-dim)]"
                      }`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
                <span className="text-[8px] console-num text-[var(--console-text-faint)]">
                  LR{sub.slope === 12 ? "2" : sub.slope === 24 ? "4" : "8"} · {sub.slope} dB/OCT
                </span>
              </div>
            </div>
          </div>

          {/* function switches — one horizontal strip */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <ToggleSwitch
              on={sub.rumbleOn}
              onToggle={(v) => setSub({ rumbleOn: v })}
              label="RUMBLE FILTER"
              color="red"
            />
            <ToggleSwitch
              on={sub.polarity}
              onToggle={(v) => setSub({ polarity: v })}
              label="POLARITY 180°"
              color="red"
            />
            <ToggleSwitch
              on={sub.limiterOn}
              onToggle={(v) => setSub({ limiterOn: v })}
              label="EXCURSION LIM"
              color="red"
            />
            <ToggleSwitch
              on={sub.redirect}
              onToggle={(v) => setSub({ redirect: v })}
              label="BASS REDIRECT"
              color="red"
            />
            <IlluminatedButton
              label="MONITOR SUB"
              size="xs"
              color="red"
              active={useConsole.getState().master.monitorSource === "SUB"}
              onClick={() => useConsole.getState().updateMaster({ monitorSource: "SUB" })}
            />
          </div>

          <div className="flex items-center gap-2 border-t border-[var(--console-border)] pt-2 flex-wrap">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--console-green)]" />
            <span className="text-[9px] console-num text-[var(--console-text-dim)]">{mode}</span>
            <div className="flex-1" />
            <span className="text-[8.5px] console-num text-[var(--console-text-faint)]">
              POST-LIMITER L+R · PATCH OUTPUTS AS “SUB” · {ways}-WAY POINTS {points.slice(0, ways - 1).map((p) => `${p}Hz`).join(" / ")}
            </span>
          </div>
        </>
      )}
    </div>
  );
}

/** Live excursion-limiter gain-reduction readout (polled at ~10 Hz). */
function SubGrReadout({ limiterOn }: { limiterOn: boolean }) {
  const [gr, setGr] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setGr(getEngine().getSubGr()), 100);
    return () => clearInterval(id);
  }, []);
  const active = limiterOn && gr < -0.1;
  return (
    <div className="flex flex-col items-center gap-0.5" aria-label="Subwoofer excursion limiter gain reduction">
      <span className={`text-[9px] console-num ${active ? "text-[var(--console-red)]" : "text-[var(--console-text-faint)]"}`}>
        {limiterOn ? `${gr < -0.1 ? gr.toFixed(1) : "0.0"} dB` : "LIM OFF"}
      </span>
      <span className="text-[7px] tracking-widest text-[var(--console-text-faint)]">EXCUR GR</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Response canvas — N-way band curves + subwoofer path curve
// ---------------------------------------------------------------------------
function XoverResponse({
  points,
  ways,
  slope,
  bandGains,
  enabled,
  sub,
}: {
  points: number[];
  ways: number;
  slope: SlopeDb;
  bandGains: number[];
  enabled: boolean;
  sub: SubParams;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const propsRef = useRef({ points, ways, slope, bandGains, enabled, sub });
  useEffect(() => {
    propsRef.current = { points, ways, slope, bandGains, enabled, sub };
  });

  useEffect(() => {
    let raf = 0;
    let alive = true;
    const draw = () => {
      if (!alive) return;
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const { points, ways, slope, bandGains, enabled, sub } = propsRef.current;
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
          const dbSpan = 48;
          const yFor = (db: number) => ((-db + 6) / (dbSpan + 12)) * h;

          ctx.font = "8px ui-monospace, monospace";
          for (const f of [50, 125, 315, 800, 2000, 5000, 12500]) {
            const x = freqToX(f) * w;
            ctx.strokeStyle = "rgba(140,150,170,0.1)";
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, h);
            ctx.stroke();
            ctx.fillStyle = "rgba(154,163,178,0.5)";
            ctx.fillText(freqLabel(f), x + 2, h - 4);
          }
          for (const db of [0, -12, -24, -36, -48]) {
            ctx.strokeStyle = "rgba(140,150,170,0.1)";
            ctx.beginPath();
            ctx.moveTo(0, yFor(db));
            ctx.lineTo(w, yFor(db));
            ctx.stroke();
            ctx.fillStyle = "rgba(154,163,178,0.5)";
            ctx.fillText(`${db}`, 3, yFor(db) - 2);
          }

          if (!enabled && !sub.enabled) {
            ctx.fillStyle = "rgba(154,163,178,0.5)";
            ctx.font = "10px ui-monospace";
            ctx.fillText("BYPASSED — FULL RANGE TO MAIN", w / 2 - 90, h / 2);
          } else {
            const redirectHz = sub.enabled && sub.redirect ? sub.freq : null;

            // N-way band curves
            if (enabled) {
              for (let i = 0; i < ways; i++) {
                const lo = i === 0 ? redirectHz : i > 0 ? points[i - 1] : null;
                const hi = i < ways - 1 ? points[i] : null;
                ctx.beginPath();
                for (let k = 0; k <= 240; k++) {
                  const f = 20 * Math.pow(1000, k / 240);
                  const db =
                    crossoverBandResponseDb(lo, hi, slope, f, 48000) + (bandGains[i] ?? 0);
                  const x = (k / 240) * w;
                  const y = yFor(db);
                  if (k === 0) ctx.moveTo(x, y);
                  else ctx.lineTo(x, y);
                }
                ctx.strokeStyle = BAND_COLORS[i % BAND_COLORS.length];
                ctx.lineWidth = 2;
                ctx.stroke();
              }
              // crossover point markers
              for (const p of points.slice(0, ways - 1)) {
                const x = freqToX(p) * w;
                ctx.strokeStyle = "rgba(255,255,255,0.35)";
                ctx.setLineDash([3, 3]);
                ctx.beginPath();
                ctx.moveTo(x, 0);
                ctx.lineTo(x, h);
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.fillStyle = "rgba(255,255,255,0.6)";
                ctx.font = "bold 9px ui-monospace";
                ctx.fillText(freqLabel(p) + "Hz", x + 4, 12);
              }
            } else if (sub.enabled) {
              ctx.fillStyle = "rgba(154,163,178,0.5)";
              ctx.font = "10px ui-monospace";
              ctx.fillText("TOPS FULL-RANGE · SUB PATH ACTIVE", w / 2 - 100, h / 2 - 10);
            }

            // SUB path curve: rumble HP + sub LP + level trim
            if (sub.enabled) {
              ctx.beginPath();
              for (let k = 0; k <= 240; k++) {
                const f = 20 * Math.pow(1000, k / 240);
                let db = sub.gain;
                if (sub.rumbleOn) db += crossoverBandResponseDb(sub.rumbleHz, null, sub.slope, f, 48000);
                db += crossoverBandResponseDb(null, sub.freq, sub.slope, f, 48000);
                const x = (k / 240) * w;
                const y = yFor(db);
                if (k === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
              }
              ctx.strokeStyle = SUB_COLOR;
              ctx.lineWidth = 2.5;
              ctx.stroke();

              // sub crossover marker (red) + rumble marker (dim)
              const xs = freqToX(sub.freq) * w;
              ctx.strokeStyle = "rgba(229,72,77,0.7)";
              ctx.setLineDash([4, 3]);
              ctx.beginPath();
              ctx.moveTo(xs, 0);
              ctx.lineTo(xs, h);
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.fillStyle = "rgba(229,72,77,0.9)";
              ctx.font = "bold 9px ui-monospace";
              ctx.fillText(`SUB ${freqLabel(sub.freq)}Hz`, xs + 4, h - 16);
              if (sub.rumbleOn) {
                const xr = freqToX(sub.rumbleHz) * w;
                ctx.strokeStyle = "rgba(229,72,77,0.3)";
                ctx.setLineDash([2, 4]);
                ctx.beginPath();
                ctx.moveTo(xr, 0);
                ctx.lineTo(xr, h);
                ctx.stroke();
                ctx.setLineDash([]);
              }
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
  }, []);

  return <canvas ref={canvasRef} className="w-full block" style={{ height: 190 }} aria-label="Crossover band and subwoofer responses" />;
}
