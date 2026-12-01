"use client";
/**
 * DYNAMICS — compressor transfer curves + live gain-reduction across all
 * channels, plus the master limiter section. Real DSP: channel compressors
 * run in the native engine (W3C-parity dynamics, ADR-0005); GR meters poll
 * the engine's per-channel gain-reduction telemetry.
 */
import { useEffect, useRef } from "react";
import { Activity } from "lucide-react";
import { getEngine } from "@/lib/engine/client";
import { dbToGain } from "@/lib/engine/display";
import { useConsole } from "@/store/consoleStore";
import { Knob, LevelMeter, LED } from "@/components/console/controls";
import { Pill } from "@/components/console/rack";

export default function DynamicsWorkspace() {
  const channels = useConsole((s) => s.channels);
  const selectedId = useConsole((s) => s.selectedChannel);
  const master = useConsole((s) => s.master);
  const updateMaster = useConsole((s) => s.updateMaster);
  const select = useConsole((s) => s.selectChannel);
  const ch = channels.find((c) => c.id === selectedId) ?? channels[0];
  const compChannels = channels.filter((c) => c.compOn);

  return (
    <div className="p-3 space-y-3">
      <div className="console-panel h-11 px-3 flex items-center gap-3">
        <Activity size={13} className="text-[var(--console-amber)]" />
        <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-amber)]">DYNAMICS</span>
        <span className="console-label hidden lg:inline">
          {compChannels.length} COMPRESSOR{compChannels.length === 1 ? "" : "S"} ACTIVE · MASTER LIMITER {master.limiterOn ? "ON" : "BYPASSED"}
        </span>
        <div className="flex-1" />
        <div className="flex items-center gap-1 overflow-x-auto console-scroll">
          {channels.slice(0, 16).map((c) => (
            <button
              key={c.id}
              onClick={() => select(c.id)}
              className={`shrink-0 h-7 px-2 rounded-sm border text-[8.5px] font-bold ${
                c.id === ch?.id
                  ? "border-[var(--console-amber-dim)] text-[var(--console-amber)] bg-[var(--console-amber)]/12"
                  : "border-[var(--console-border)] text-[var(--console-text-dim)]"
              }`}
              style={{ borderColor: c.compOn ? (c.id === ch?.id ? undefined : c.color) : undefined }}
            >
              {c.name.toUpperCase()}
              {c.compOn && <span className="ml-1" style={{ color: c.color }}>●</span>}
            </button>
          ))}
        </div>
      </div>

      {ch && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
          {/* transfer curve */}
          <div className="console-panel p-3 xl:col-span-2">
            <div className="flex items-center justify-between mb-2">
              <span className="console-label">
                TRANSFER CURVE · {ch.name.toUpperCase()} COMPRESSOR
              </span>
              <div className="flex items-center gap-2">
                <GRReadout chId={ch.id} />
                <button
                  onClick={() => useConsole.getState().updateChannel(ch.id, { compOn: !ch.compOn })}
                  title="Toggle compressor"
                >
                  {ch.compOn ? <Pill state="active" label="In Circuit" /> : <Pill state="bypassed" label="Bypassed" />}
                </button>
              </div>
            </div>
            <TransferCurve chId={ch.id} />
          </div>

          {/* compressor controls */}
          <div className="console-panel p-3 space-y-4">
            <span className="console-label">COMPRESSOR PARAMETERS</span>
            <div className="grid grid-cols-3 gap-3">
              <Knob label="THRESH" unit="dB" value={ch.comp.threshold} min={-60} max={0} defaultValue={-18} bipolar bypassed={!ch.compOn} onChange={(v) => useConsole.getState().updateChannelComp(ch.id, { threshold: v })} fmt={(v) => v.toFixed(0)} />
              <Knob label="RATIO" unit=":1" value={ch.comp.ratio} min={1} max={20} defaultValue={3} bypassed={!ch.compOn} onChange={(v) => useConsole.getState().updateChannelComp(ch.id, { ratio: Math.round(v) })} fmt={(v) => v.toFixed(1)} />
              <Knob label="KNEE" unit="dB" value={ch.comp.knee} min={0} max={40} defaultValue={6} bypassed={!ch.compOn} onChange={(v) => useConsole.getState().updateChannelComp(ch.id, { knee: v })} fmt={(v) => v.toFixed(0)} />
              <Knob label="ATTACK" unit="ms" value={ch.comp.attack * 1000} min={0.5} max={200} taper="log" defaultValue={10} bypassed={!ch.compOn} onChange={(v) => useConsole.getState().updateChannelComp(ch.id, { attack: v / 1000 })} fmt={(v) => v.toFixed(1)} />
              <Knob label="RELEASE" unit="ms" value={ch.comp.release * 1000} min={10} max={2000} taper="log" defaultValue={180} bypassed={!ch.compOn} onChange={(v) => useConsole.getState().updateChannelComp(ch.id, { release: v / 1000 })} fmt={(v) => v.toFixed(0)} />
              <Knob label="MAKEUP" unit="dB" value={ch.comp.makeup} min={0} max={24} defaultValue={0} bypassed={!ch.compOn} onChange={(v) => useConsole.getState().updateChannelComp(ch.id, { makeup: v })} fmt={(v) => `+${v.toFixed(1)}`} />
            </div>
            <p className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed border-t border-[var(--console-border)] pt-3">
              Detection follows the native engine&apos;s compressor (peak detector, RMS-ish ballistics).
              The transfer curve is computed from the exact threshold / ratio / knee settings.
            </p>
          </div>

          {/* master limiter */}
          <div className="console-panel p-3 space-y-3">
            <div className="flex items-center justify-between">
              <span className="console-label">MASTER LIMITER (BRICKWALL-STYLE)</span>
              <button onClick={() => updateMaster({ limiterOn: !master.limiterOn })}>
                {master.limiterOn ? <Pill state="active" label="Armed" /> : <Pill state="bypassed" label="Bypassed" />}
              </button>
            </div>
            <div className="flex items-center gap-3">
              <Knob label="CEILING" unit="dB" value={master.limiterCeiling} min={-12} max={0} defaultValue={-2} bypassed={!master.limiterOn} onChange={(v) => updateMaster({ limiterCeiling: v })} fmt={(v) => v.toFixed(1)} />
              <div className="flex-1 console-panel-inset p-2 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="console-label" style={{ fontSize: 7 }}>POST-LIMITER LEVEL</span>
                  <MasterClipLed />
                </div>
                <LevelMeter getLevel={() => getEngine().getMasterLevel()} orientation="horizontal" height={16} showHold />
                <span className="text-[8px] text-[var(--console-text-faint)]">
                  Ratio 20:1 · attack 2 ms · release 120 ms — true protection final stage of the master chain.
                </span>
              </div>
            </div>
          </div>

          {/* GR overview */}
          <div className="console-panel p-3 xl:col-span-2">
            <span className="console-label">GAIN REDUCTION — ALL COMPRESSORS</span>
            <div className="mt-2 space-y-1.5 max-h-72 overflow-y-auto console-scroll pr-1">
              {channels.map((c) => (
                <GrRow key={c.id} chId={c.id} name={c.name} color={c.color} on={c.compOn} />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function TransferCurve({ chId }: { chId: string }) {
  const ch = useConsole((s) => s.channels.find((c) => c.id === chId));
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chRef = useRef(ch);
  useEffect(() => {
    chRef.current = ch;
  });
  const lvlRef = useRef({ peak: 0 });

  useEffect(() => {
    let raf = 0;
    let alive = true;
    const draw = () => {
      if (!alive) return;
      const canvas = canvasRef.current;
      const c = chRef.current;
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
          ctx.fillStyle = "#0b0d11";
          ctx.fillRect(0, 0, w, h);
          const dbMin = -60;
          const dbMax = 0;
          const xFor = (db: number) => ((db - dbMin) / (dbMax - dbMin)) * w;
          const yFor = (db: number) => h - ((db - dbMin) / (dbMax - dbMin)) * h;

          // grid
          ctx.font = "8px ui-monospace, monospace";
          for (const db of [-60, -48, -36, -24, -18, -12, -6, 0]) {
            ctx.strokeStyle = "rgba(140,150,170,0.1)";
            ctx.beginPath();
            ctx.moveTo(xFor(db), 0);
            ctx.lineTo(xFor(db), h);
            ctx.moveTo(0, yFor(db));
            ctx.lineTo(w, yFor(db));
            ctx.stroke();
            ctx.fillStyle = "rgba(154,163,178,0.5)";
            ctx.fillText(`${db}`, xFor(db) + 2, h - 3);
            ctx.fillText(`${db}`, 3, yFor(db) - 2);
          }

          // unity line
          ctx.strokeStyle = "rgba(154,163,178,0.3)";
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(xFor(dbMin), yFor(dbMin));
          ctx.lineTo(xFor(dbMax), yFor(dbMax));
          ctx.stroke();
          ctx.setLineDash([]);

          // threshold line (sample semaphore: orange)
          const tx = xFor(c.comp.threshold);
          ctx.strokeStyle = "rgba(240,145,45,0.75)";
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(tx, 0);
          ctx.lineTo(tx, h);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = "rgba(240,145,45,0.9)";
          ctx.font = "8px ui-monospace, monospace";
          ctx.fillText(`THR ${c.comp.threshold.toFixed(0)}`, Math.min(tx + 4, w - 46), 10);

          // transfer curve
          const { threshold, ratio, knee, makeup } = c.comp;
          ctx.beginPath();
          for (let i = 0; i <= 200; i++) {
            const inDb = dbMin + ((dbMax - dbMin) * i) / 200;
            // soft-knee gain computer (mirrors the engine's W3C-parity compressor)
            let outDb: number;
            const over = inDb - threshold;
            if (over <= 0) {
              outDb = inDb;
            } else if (knee > 0 && over < knee) {
              const x = over / knee;
              outDb = inDb + (1 / ratio - 1) * (knee / 4) * x * x; // smoothed knee approx
            } else {
              const eff = knee > 0 ? over - knee / 4 : over;
              outDb = threshold + eff / ratio + (inDb - threshold - eff);
            }
            outDb += c.compOn ? makeup : 0;
            const x = xFor(inDb);
            const y = yFor(Math.max(dbMin, outDb));
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = c.compOn ? c.color : "rgba(154,163,178,0.35)";
          ctx.lineWidth = 2;
          ctx.shadowColor = c.compOn ? c.color : "transparent";
          ctx.shadowBlur = 6;
          ctx.stroke();
          ctx.shadowBlur = 0;

          // live level dot
          const eng = getEngine();
          const lvl = eng.getChannelLevel(chId);
          lvlRef.current.peak = lvlRef.current.peak * 0.85 + lvl.peak * 0.15;
          const inDb = 20 * Math.log10(Math.max(lvlRef.current.peak, 1e-6));
          if (inDb > dbMin && inDb < 6) {
            ctx.beginPath();
            ctx.arc(xFor(Math.min(inDb, dbMax)), yFor(Math.max(dbMin, Math.min(0, inDb))), 4, 0, Math.PI * 2);
            ctx.fillStyle = "#fff";
            ctx.fill();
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
  }, [chId]);

  return <canvas ref={canvasRef} className="w-full block rounded-sm" style={{ height: 240 }} aria-label="Compressor transfer curve" />;
}

function GRReadout({ chId }: { chId: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let raf = 0;
    let alive = true;
    const loop = () => {
      if (!alive) return;
      const gr = getEngine().getChannelGr(chId);
      if (ref.current) ref.current.textContent = `${gr < -0.1 ? gr.toFixed(1) : "0.0"} dB`;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [chId]);
  return (
    <span className="text-[10px] console-num text-[var(--console-green)]">
      GR <span ref={ref}>0.0 dB</span>
    </span>
  );
}

function GrRow({ chId, name, color, on }: { chId: string; name: string; color: string; on: boolean }) {
  const barRef = useRef<HTMLDivElement>(null);
  const valRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let raf = 0;
    let alive = true;
    const loop = () => {
      if (!alive) return;
      const gr = Math.abs(getEngine().getChannelGr(chId));
      if (barRef.current) barRef.current.style.width = `${Math.min(100, (gr / 24) * 100)}%`;
      if (valRef.current) valRef.current.textContent = gr < 0.05 ? "" : `-${gr.toFixed(1)}`;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [chId]);
  return (
    <div className="flex items-center gap-2">
      <LED on={on} color="green" size={5} />
      <span className="text-[9px] console-num w-16 truncate" style={{ color: on ? color : "var(--console-text-faint)" }}>
        {name.toUpperCase()}
      </span>
      <div className="flex-1 h-3.5 console-panel-inset relative overflow-hidden rounded-sm">
        <div ref={barRef} className="absolute inset-y-0 left-0" style={{ width: "0%", background: color, opacity: on ? 0.9 : 0.2 }} />
      </div>
      <span ref={valRef} className="text-[9px] console-num w-8 text-right text-[var(--console-text-dim)]" />
    </div>
  );
}

function MasterClipLed() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    let alive = true;
    let clipUntil = 0;
    const loop = () => {
      if (!alive) return;
      const p = getEngine().getMasterLevel().peak;
      if (p >= 0.99) clipUntil = performance.now() + 1200;
      if (ref.current) {
        const clipping = performance.now() < clipUntil;
        ref.current.style.background = clipping ? "var(--console-red)" : p > 0.01 ? "var(--console-green)" : "#23262e";
        ref.current.style.boxShadow = clipping ? "0 0 8px var(--console-red)" : "none";
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, []);
  return <div ref={ref} className="w-2.5 h-2.5 rounded-full" title="Clip indicator" />;
}

export { dbToGain };
