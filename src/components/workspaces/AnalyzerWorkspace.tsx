"use client";
/**
 * ANALYZER — RTA spectrum, spectrogram waterfall, master metering, and the
 * master-bus recorder. All measurement taps come from the native engine's
 * analysis thread (protocol v1 spectrum pushes).
 */
import { useEffect, useRef, useState } from "react";
import { Circle, Mic2, Waves } from "lucide-react";
import { getEngine } from "@/lib/engine/client";
import { freqToX, freqLabel } from "@/lib/engine/display";
import { useConsole } from "@/store/consoleStore";
import { MeterBridge, IlluminatedButton, Knob, LevelMeter } from "@/components/console/controls";

export default function AnalyzerWorkspace() {
  const engineStarted = useConsole((s) => s.engineStarted);
  const master = useConsole((s) => s.master);
  const updateMaster = useConsole((s) => s.updateMaster);
  const [recording, setRecording] = useState(false);
  const [recUrl, setRecUrl] = useState<string | null>(null);

  const toggleRec = async () => {
    const eng = getEngine();
    if (!eng.isStarted) return;
    if (!recording) {
      if (await eng.startRecording()) setRecording(true);
    } else {
      const blob = await eng.stopRecording();
      setRecording(false);
      if (blob) {
        if (recUrl) URL.revokeObjectURL(recUrl);
        setRecUrl(URL.createObjectURL(blob));
        useConsole.getState().pushLog("info", "analyzer", "Recording ready for download");
      }
    }
  };

  return (
    <div className="p-3 space-y-3">
      <div className="console-panel h-11 px-3 flex items-center gap-3">
        <Waves size={13} className="text-[var(--console-amber)]" />
        <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-amber)]">ANALYZER</span>
        <span className="console-label hidden lg:inline">
          FFT 8192 · POST-MASTER TAP {engineStarted ? "· LIVE" : "· ENGINE OFF"}
        </span>
        <div className="flex-1" />
        <button
          onClick={() => void toggleRec()}
          disabled={!engineStarted}
          className={`h-7 px-3 rounded-sm border text-[9px] tracking-widest flex items-center gap-1.5 disabled:opacity-30 ${
            recording
              ? "border-[var(--console-red)] text-[var(--console-red)] bg-[var(--console-red)]/10 console-blink"
              : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:text-[var(--console-red)] hover:border-[var(--console-red)]"
          }`}
        >
          <Circle size={9} fill={recording ? "currentColor" : "none"} />
          {recording ? "REC STOP" : "REC MAIN"}
        </button>
        {recUrl && (
          <a
            href={recUrl}
            download="udac-master.wav"
            className="h-7 px-3 rounded-sm border border-[var(--console-green-dim)] text-[9px] tracking-widest text-[var(--console-green)] hover:bg-[var(--console-green)]/10 flex items-center"
          >
            DOWNLOAD
          </a>
        )}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
        {/* RTA */}
        <div className="console-panel p-3 xl:col-span-2">
          <div className="flex items-center justify-between mb-2">
            <span className="console-label">REAL-TIME ANALYZER — MASTER OUTPUT</span>
            <span className="console-label">PEAK HOLD · YELLOW</span>
          </div>
          <RtaCanvas />
        </div>

        {/* master meters */}
        <div className="console-panel p-3 space-y-3">
          <span className="console-label">MASTER METERS</span>
          <div className="flex items-start gap-3">
            <LevelMeter getLevel={() => getEngine().getMasterLevel()} height={220} width={10} />
            <MeterBridge getLevel={() => getEngine().getMasterLevel()} height={14} />
          </div>
          <div className="border-t border-[var(--console-border)] pt-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="console-label">MONITOR SOURCE (SPEAKERS)</span>
            </div>
            <select
              value={master.monitorSource}
              onChange={(e) => updateMaster({ monitorSource: e.target.value })}
              className="w-full h-8 bg-[var(--console-inset)] border border-[var(--console-border)] rounded-sm px-2 text-[10px] text-[var(--console-text)] outline-none focus:border-[var(--console-amber-dim)]"
            >
              {getEngine().getMonitorSources().map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
            <p className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed">
              The monitor selector routes the chosen bus/band through the engine&apos;s monitor path —
              what you hear is exactly the post-chain signal of that path.
            </p>
          </div>
        </div>

        {/* spectrogram */}
        <div className="console-panel p-3 xl:col-span-2">
          <div className="flex items-center justify-between mb-2">
            <span className="console-label">SPECTROGRAM — 20 HZ → 20 KHZ · 60 S WINDOW</span>
            <Mic2 size={11} className="text-[var(--console-text-faint)]" />
          </div>
          <SpectrogramCanvas />
        </div>

        {/* engine analysis stats */}
        <div className="console-panel p-3 space-y-2">
          <span className="console-label">MEASUREMENT CONTEXT</span>
          <ul className="text-[9px] console-num text-[var(--console-text-dim)] space-y-1.5 leading-relaxed">
            <li>· TAP: MAIN OUT (post master GEQ + limiter)</li>
            <li>· FFT SIZE: 8192 (@48 kHz → 5.9 Hz/bin)</li>
            <li>· WINDOW: BLACKMAN (analyser default)</li>
            <li>· METER BALLISTICS: PEAK + RMS (300 ms window)</li>
          </ul>
          <div className="border-t border-[var(--console-border)] pt-2">
            <p className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed">
              Internal digital measurements only. Acoustic (SPL / transfer function)
              measurement requires an external calibrated microphone — the native
              engine exposes input devices in DEVICES.
            </p>
          </div>
          <div className="pt-2 flex gap-2">
            <Knob
              size="sm"
              label="OUT GAIN"
              unit="dB"
              value={master.outGain}
              min={-40}
              max={6}
              defaultValue={-6}
              bipolar
              onChange={(v) => updateMaster({ outGain: v })}
              fmt={(v) => v.toFixed(1)}
            />
            <IlluminatedButton
              label={master.limiterOn ? "LIMITER ON" : "LIMITER BYP"}
              size="sm"
              color="green"
              active={master.limiterOn}
              onClick={() => updateMaster({ limiterOn: !master.limiterOn })}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function RtaCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const peaksRef = useRef<Float32Array>(new Float32Array(241).fill(-100));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let raf = 0;
    let alive = true;
    const draw = () => {
      if (!alive) return;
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
      const bottom = h - 14;
      const yFor = (db: number) => ((-db) / 100) * bottom;

      // grid
      ctx.font = "8px ui-monospace, monospace";
      for (const f of [20, 31.5, 50, 80, 125, 200, 315, 500, 800, 1250, 2000, 3150, 5000, 8000, 12500, 20000]) {
        const x = freqToX(f) * w;
        ctx.strokeStyle = "rgba(140,150,170,0.1)";
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, bottom);
        ctx.stroke();
        ctx.fillStyle = "rgba(154,163,178,0.5)";
        ctx.fillText(freqLabel(f), x + 2, h - 3);
      }
      for (const db of [-80, -60, -40, -24, -12, -6, 0]) {
        ctx.strokeStyle = "rgba(140,150,170,0.1)";
        ctx.beginPath();
        ctx.moveTo(0, yFor(db));
        ctx.lineTo(w, yFor(db));
        ctx.stroke();
        ctx.fillStyle = "rgba(154,163,178,0.5)";
        ctx.fillText(`${db}`, 3, yFor(db) - 2);
      }

      const eng = getEngine();
      const data = eng.getSpectrum(true);
      if (data && eng.isStarted) {
        const binHz = eng.getSpectrumBinHz(true);
        const peaks = peaksRef.current;

        // bars
        for (let i = 0; i < 241; i++) {
          const f = 20 * Math.pow(1000, i / 240);
          const bin = Math.min(data.length - 1, Math.round(f / binHz));
          let v = 0;
          let n = 0;
          for (let k = Math.max(0, bin - 1); k <= Math.min(data.length - 1, bin + 1); k++) {
            v += data[k];
            n++;
          }
          const db = (v / n / 255) * 100 - 100;
          if (db > peaks[i]) peaks[i] = db;
          else peaks[i] = peaks[i] - 0.35;
          const x = (i / 240) * w;
          const barW = w / 240 + 0.5;
          const y = yFor(db);
          const grad = db > -6 ? "#e5484d" : db > -18 ? "#f5c518" : "#2fbf71";
          ctx.fillStyle = grad;
          ctx.globalAlpha = 0.85;
          ctx.fillRect(x, bottom - (bottom - y), barW, bottom - y);
          ctx.globalAlpha = 1;
        }
        // peak line
        ctx.beginPath();
        for (let i = 0; i < 241; i++) {
          const x = (i / 240) * w;
          const y = yFor(peaks[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = "rgba(250,204,21,0.6)";
        ctx.lineWidth = 1;
        ctx.stroke();
      } else {
        ctx.fillStyle = "rgba(154,163,178,0.4)";
        ctx.font = "10px ui-monospace";
        ctx.fillText("ENGINE OFFLINE — START ENGINE FOR LIVE MEASUREMENT", w / 2 - 160, h / 2);
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, []);

  return <canvas ref={canvasRef} className="w-full block rounded-sm" style={{ height: 260 }} aria-label="Real-time analyzer" />;
}

function SpectrogramCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let raf = 0;
    let alive = true;
    let frame = 0;

    const draw = () => {
      if (!alive) return;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pw = Math.round(w * dpr);
      const ph = Math.round(h * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const eng = getEngine();
      const data = eng.getSpectrum(true);
      if (data && eng.isStarted && frame % 2 === 0) {
        // scroll left by 1 CSS px (device pixels)
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalCompositeOperation = "copy";
        ctx.drawImage(canvas, -dpr, 0, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
        ctx.globalCompositeOperation = "source-over";
        ctx.restore();
        // draw newest column at right
        const binHz = eng.getSpectrumBinHz(true);
        for (let y = 0; y < h; y++) {
          // y: top=20kHz, bottom=20Hz (log)
          const t = 1 - y / h;
          const f = 20 * Math.pow(1000, t);
          const bin = Math.min(data.length - 1, Math.round(f / binHz));
          const v = data[bin] / 255;
          const hot = v > 0.75 ? 2 : v > 0.45 ? 1 : 0;
          const r = hot === 2 ? Math.floor(120 + v * 135) : Math.floor(v * 180);
          const g = hot === 2 ? Math.floor(v * 60) : Math.floor(90 + v * 120);
          const b = hot === 2 ? Math.floor(v * 40) : Math.floor(60 + v * 60);
          ctx.fillStyle = `rgb(${r},${g},${b})`;
          ctx.fillRect(w - 1, y, 1, 1);
        }
      }
      if (!eng.isStarted) {
        ctx.fillStyle = "#0b0d11";
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = "rgba(154,163,178,0.4)";
        ctx.font = "10px ui-monospace";
        ctx.fillText("ENGINE OFFLINE", w / 2 - 50, h / 2);
      }
      frame++;
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, []);

  return <canvas ref={canvasRef} className="w-full block rounded-sm" style={{ height: 200 }} aria-label="Spectrogram" />;
}
