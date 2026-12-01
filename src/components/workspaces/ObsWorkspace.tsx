"use client";
/**
 * OBS INTEGRATION — every professional broadcast control the console offers.
 *
 * TWO COOPERATING LAYERS:
 *  1. BROADCAST MASTERING RACK — a real native DSP leg dedicated to the
 *     stream (low-cut → presence → speech comp → limiter → mono/A-V stage),
 *     measured with K-weighted LUFS meters and a live waveform scope.
 *  2. OBS STUDIO CONTROL (obs-websocket v5) — scene switching, stream and
 *     record transport, studio mode transitions, the OBS audio input mixer,
 *     the exclusive app-audio lock, A/V sync push and stream telemetry.
 *
 * DELIVERY PATHS (console audio → OBS, all real, bridge-relayed):
 *  PATH A  OBS BROWSER SOURCE  (?obs-source=1 page, bridge-relayed mix)
 *  PATH B  VIRTUAL CABLE HANDOFF (console drives the cable, OBS captures it)
 *  PATH C  OBS MEDIA SOURCE    (bridge HTTP MP3 stream, played by OBS)
 *
 * Nothing here is simulated: rack DSP and meters run on the live engine,
 * OBS state comes from the operator's OBS Studio over WebSocket.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ArrowRightLeft,
  Copy,
  Eye,
  EyeOff,
  Key,
  Lock,
  Radio,
  RefreshCw,
  TowerControl,
  Tv,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useConsole } from "@/store/consoleStore";
import { getEngine } from "@/lib/engine/client";
import { obsSourceUrl, obsStreamUrl } from "@/lib/obs/bridgeClient";
import { obsWsService, type ObsConnectionState } from "@/lib/obs/obsWebSocket";
import { ArcGauge, IlluminatedButton, Knob, LED, LevelMeter } from "@/components/console/controls";

const BRIDGE_PORT = 3031;

interface BridgeHttp {
  ok: boolean;
  producer: boolean;
  consumers: number;
  mp3Listeners: number;
  ringMs?: number;
  uptimeSec: number;
  encodedBytes: number;
}

const noopSubscribe = () => () => {};

function useClientUrl(build: () => string | null): string | null {
  // client-only constant per page load — uSES keeps SSR output identical
  return useSyncExternalStore(noopSubscribe, build, () => null);
}

function CopyButton({ text, what }: { text: string | null; what: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      onClick={async () => {
        if (!text) return;
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          useConsole.getState().pushLog("info", "obs", `${what} copied to clipboard`);
          setTimeout(() => setDone(false), 1500);
        } catch {
          useConsole.getState().pushLog("warn", "obs", "Clipboard unavailable — copy the URL manually");
        }
      }}
      className="h-7 px-2.5 rounded-sm border border-[var(--console-border)] text-[9px] tracking-widest text-[var(--console-text-dim)] hover:text-[var(--console-amber)] hover:border-[var(--console-amber-dim)] flex items-center gap-1 shrink-0"
      title={`Copy ${what}`}
    >
      <Copy size={11} /> {done ? "COPIED" : "COPY"}
    </button>
  );
}

/** Live broadcast waveform scope — rAF canvas, no React state churn. */
function BroadcastScope({ armed }: { armed: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const histRef = useRef<number[]>(new Array(96).fill(0.02));

  useEffect(() => {
    if (!armed) return;
    let timer: number | null = null;
    let cancelled = false;
    const render = () => {
      timer = null;
      if (document.hidden) return;
      const eng = getEngine();
      const lvl = eng.getStreamLevel();
      const rmsDb = lvl.rms > 0 ? 20 * Math.log10(lvl.rms) : -96;
      const amp = rmsDb > -90 ? Math.max(0.03, Math.min(1, (rmsDb + 54) / 54)) : 0.02;
      const hist = histRef.current;
      hist.push(amp);
      if (hist.length > 96) hist.shift();

      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (canvas && ctx) {
        const w = canvas.width;
        const h = canvas.height;
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = "#05080e";
        ctx.fillRect(0, 0, w, h);
        // broadcast target guide (≈ −14 LUFS visual anchor)
        const guideY = h * 0.28;
        ctx.strokeStyle = "rgba(52,209,123,0.35)";
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(0, guideY);
        ctx.lineTo(w, guideY);
        ctx.stroke();
        ctx.setLineDash([]);
        const barW = w / hist.length;
        for (let i = 0; i < hist.length; i++) {
          const v = hist[i];
          const barH = Math.max(2, v * (h - 10));
          const x = i * barW;
          const y = (h - barH) / 2;
          ctx.fillStyle = v > 0.88 ? "#f5c518" : "#34d17b";
          ctx.fillRect(x, y, Math.max(1.5, barW - 1.5), barH);
        }
      }
      if (!cancelled) timer = window.setTimeout(render, 33);
    };
    const onVis = () => {
      if (!document.hidden && timer === null) render();
    };
    if (!document.hidden) render();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [armed]);

  return (
    <canvas
      ref={canvasRef}
      width={520}
      height={54}
      className="w-full h-14 rounded-sm border border-[var(--console-border)] block"
      aria-label="Live broadcast stream waveform scope"
    />
  );
}

export default function ObsWorkspace() {
  // ---- console store ---------------------------------------------------
  const obsTapOn = useConsole((s) => s.obsTapOn);
  const obsLink = useConsole((s) => s.obsLink);
  const engineStarted = useConsole((s) => s.engineStarted);
  const availableOutputs = useConsole((s) => s.availableOutputs);
  const outputs = useConsole((s) => s.outputs);
  const broadcastDsp = useConsole((s) => s.broadcastDsp);
  const obsMonitorMode = useConsole((s) => s.obsMonitorMode);
  const obsDesignatedInput = useConsole((s) => s.obsDesignatedInput);

  // ---- OBS WebSocket service state -------------------------------------
  const [obs, setObs] = useState<ObsConnectionState>(() => obsWsService.getState());
  useEffect(() => obsWsService.subscribe(setObs), []);

  // ---- WS config drawer -------------------------------------------------
  const [showConfig, setShowConfig] = useState(false);
  const [wsUrl, setWsUrl] = useState(() => obsWsService.getConfig().url);
  const [wsPassword, setWsPassword] = useState(() => obsWsService.getConfig().password);
  const [showPassword, setShowPassword] = useState(false);
  const [dismissedOffline, setDismissedOffline] = useState(false);

  // ---- exclusive audio lock ----------------------------------------------
  const [exclusiveLock, setExclusiveLock] = useState(false);
  const lastAutoMutedRef = useRef<Map<string, boolean>>(new Map());

  // ---- K-weighted LUFS gauges (engine-cached momentary values) ----------
  const [lufs, setLufs] = useState({ room: -120, stream: -120 });
  useEffect(() => {
    if (!engineStarted) return;
    const id = window.setInterval(() => {
      const eng = getEngine();
      setLufs({ room: eng.getRoomLufs(), stream: eng.getStreamLufs() });
    }, 250);
    return () => window.clearInterval(id);
  }, [engineStarted]);

  // ---- bridge status poll (delivery paths) ------------------------------
  const [bridge, setBridge] = useState<BridgeHttp | null>(null);
  const sourceUrl = useClientUrl(obsSourceUrl);
  const streamUrl = useClientUrl(obsStreamUrl);

  const pollBridge = useCallback(async () => {
    try {
      const res = await fetch(`/status?XTransformPort=${BRIDGE_PORT}`, { cache: "no-store" });
      const data = (await res.json()) as BridgeHttp;
      setBridge(data.ok ? data : null);
    } catch {
      setBridge(null);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void pollBridge(), 0);
    const t = setInterval(() => void pollBridge(), 5000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [pollBridge]);

  // ---- auto-designate the OBS broadcast input ---------------------------
  useEffect(() => {
    if (!obs.connected || obs.audioInputs.length === 0) {
      lastAutoMutedRef.current.clear();
      return;
    }
    if (obsDesignatedInput && obs.audioInputs.some((i) => i.inputName === obsDesignatedInput)) return;
    const preferred =
      obs.audioInputs.find((i) => /udac|console|cable|desktop|loopback|browser/i.test(i.inputName)) ??
      obs.audioInputs[0];
    if (preferred) useConsole.getState().setObsDesignatedInput(preferred.inputName);
  }, [obs.connected, obs.audioInputs, obsDesignatedInput]);

  // ---- exclusive lock enforcement ----------------------------------------
  useEffect(() => {
    if (!obs.connected || !exclusiveLock || !obsDesignatedInput) {
      lastAutoMutedRef.current.clear();
      return;
    }
    for (const inp of obs.audioInputs) {
      const shouldMute = inp.inputName !== obsDesignatedInput;
      if (inp.muted !== shouldMute && lastAutoMutedRef.current.get(inp.inputName) !== shouldMute) {
        lastAutoMutedRef.current.set(inp.inputName, shouldMute);
        void obsWsService.setInputMute(inp.inputName, shouldMute);
      }
    }
  }, [obs.connected, obs.audioInputs, exclusiveLock, obsDesignatedInput]);

  // ---- derived ----------------------------------------------------------
  const roomLufs = engineStarted && lufs.room > -100 ? lufs.room : null;
  const streamLufs = engineStarted && lufs.stream > -100 ? lufs.stream : null;
  const drift = streamLufs !== null ? Number((streamLufs - broadcastDsp.targetLufs).toFixed(1)) : null;

  const cableOutputs = availableOutputs.filter((d) =>
    /CABLE|VB-AUDIO|VOICEMEETER|BLACKHOLE|LOOPBACK/i.test(d.label)
  );
  const primaryOutId = outputs[0]?.id ?? "OUT1";

  const bd = broadcastDsp;
  const updBd = useConsole.getState().updateBroadcastDsp;

  // ---- handlers ----------------------------------------------------------
  const handleConnect = () => {
    setDismissedOffline(false);
    obsWsService.connect(wsUrl, wsPassword);
    useConsole.getState().pushLog("info", "obs", `Connecting to OBS Studio WebSocket at ${wsUrl}`);
  };
  const handleDisconnect = () => {
    obsWsService.disconnect();
    setExclusiveLock(false);
    useConsole.getState().pushLog("info", "obs", "OBS WebSocket control link closed");
  };
  const handleGoLive = async () => {
    const ok = await obsWsService.toggleStream();
    useConsole.getState().pushLog(ok ? "info" : "warn", "obs", obsWsService.getState().telemetry.streaming ? "OBS stream started — ON AIR" : "OBS stream stopped");
  };
  const handleEnforceExclusive = async () => {
    const target = obsDesignatedInput || obs.audioInputs[0]?.inputName;
    if (!target) return;
    useConsole.getState().setObsDesignatedInput(target);
    setExclusiveLock(true);
    for (const inp of obs.audioInputs) {
      await obsWsService.setInputMute(inp.inputName, inp.inputName !== target);
    }
    useConsole.getState().pushLog("info", "obs", `Exclusive OBS audio lock — only "${target}" stays live`);
  };
  const handleSyncAv = async () => {
    const target = obsDesignatedInput || obs.audioInputs[0]?.inputName;
    if (!target) return;
    const ok = await obsWsService.setInputAudioSyncOffset(target, bd.avSyncOffsetMs);
    useConsole.getState().pushLog(ok ? "info" : "warn", "obs", `A/V sync offset ${bd.avSyncOffsetMs} ms ${ok ? "pushed" : "NOT pushed"} to "${target}"`);
  };
  const routeToCable = (deviceId: string, label: string) => {
    const store = useConsole.getState();
    store.assignOutputDevice(primaryOutId, deviceId);
    store.updateOutput(primaryOutId, { mute: false });
    store.pushLog("info", "obs", `OBS handoff: ${primaryOutId} → "${label}" (unmuted). In OBS add Audio Input Capture on the cable's recording endpoint.`);
  };

  const linkColor = obsLink.link === "open" ? "green" : obsLink.link === "error" ? "red" : "amber";
  const onAir = obs.telemetry.streaming;
  const connPill = obs.connected
    ? { text: "CONNECTED", color: "green" as const }
    : obs.connecting
      ? { text: "CONNECTING", color: "yellow" as const }
      : { text: "STANDBY", color: "neutral" as const };

  return (
    <div className="p-3 space-y-3">
      {/* ============================ HEADER ============================ */}
      <div className="console-panel px-3 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span
            className={`w-2.5 h-9 rounded-sm shrink-0 ${onAir ? "console-blink" : ""}`}
            style={{
              background: onAir ? "var(--console-red)" : obs.connected ? "var(--console-green)" : "var(--console-text-faint)",
              boxShadow: onAir
                ? "0 0 12px rgba(229,72,77,0.8)"
                : obs.connected
                  ? "0 0 10px rgba(52,209,123,0.7)"
                  : undefined,
            }}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <Radio size={14} className="text-[var(--console-amber)]" />
              <h1 className="text-[13px] font-bold tracking-[0.12em] text-[var(--console-text)]">
                LIVESTREAM BROADCAST &amp; OBS STUDIO CONSOLE
              </h1>
              <span
                className="px-2 py-0.5 rounded-full border text-[9px] console-num tracking-widest"
                style={{
                  borderColor:
                    connPill.color === "green"
                      ? "var(--console-green-dim)"
                      : connPill.color === "yellow"
                        ? "var(--console-yellow)"
                        : "var(--console-border)",
                  color:
                    connPill.color === "green"
                      ? "var(--console-green)"
                      : connPill.color === "yellow"
                        ? "var(--console-yellow)"
                        : "var(--console-text-dim)",
                }}
              >
                {connPill.text}
              </span>
            </div>
            <p className="text-[9px] console-num text-[var(--console-text-faint)] truncate">
              {engineStarted
                ? `DEDICATED STREAM BUS · TARGET ${bd.targetLufs} LUFS · A/V SYNC ${bd.avSyncOffsetMs} MS · LOOP GUARD ${obsMonitorMode === "Monitor Off" ? "SAFE" : "RISK"}`
                : "STREAM BUS STANDBY — START THE AUDIO ENGINE"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <IlluminatedButton
            label="WS CONFIG"
            active={showConfig}
            onClick={() => setShowConfig((p) => !p)}
            color="neutral"
            title="Configure OBS WebSocket host, port and password"
          />
          {obs.connected ? (
            <IlluminatedButton label="DISCONNECT WS" active color="green" onClick={handleDisconnect} />
          ) : (
            <IlluminatedButton
              label={obs.connecting ? "CONNECTING…" : "CONNECT OBS WS"}
              active={false}
              color="green"
              onClick={handleConnect}
              title="Open the obs-websocket v5 control link to OBS Studio"
            />
          )}
          <IlluminatedButton
            label={onAir ? "ON AIR · STOP STREAM" : "GO LIVE (OBS)"}
            active={onAir}
            blink={onAir}
            color="red"
            disabled={!obs.connected}
            onClick={() => void handleGoLive()}
            title="Start / stop the OBS live stream"
          />
        </div>
      </div>

      {/* ==================== WS CONFIG DRAWER ==================== */}
      {showConfig && (
        <div className="console-panel p-3 space-y-3">
          <div className="flex items-center justify-between border-b border-[var(--console-border)] pb-2">
            <span className="console-label">OBS STUDIO WEBSOCKET V5 CONNECTION SETTINGS</span>
            <button onClick={() => setShowConfig(false)} className="text-[var(--console-text-faint)] hover:text-[var(--console-text)]" title="Close">
              <X size={14} />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-[9px] tracking-widest text-[var(--console-text-faint)] mb-1">
                WEBSOCKET SERVER URL
              </label>
              <input
                type="text"
                value={wsUrl}
                onChange={(e) => {
                  setWsUrl(e.target.value);
                  obsWsService.setConfig(e.target.value, wsPassword);
                }}
                placeholder="ws://127.0.0.1:4455"
                className="w-full h-8 px-2.5 rounded-sm border border-[var(--console-border)] bg-[var(--console-inset)] text-[10px] console-num text-[var(--console-text)] focus:border-[var(--console-amber-dim)] focus:outline-none"
              />
            </div>
            <div>
              <label className="flex items-center justify-between text-[9px] tracking-widest text-[var(--console-text-faint)] mb-1">
                <span>SERVER PASSWORD (SHA-256 CHALLENGE)</span>
                <span className="text-[8px]">SET IN OBS TOOLS → WEBSOCKET SETTINGS</span>
              </label>
              <div className="relative">
                <Key size={12} className="absolute left-2.5 top-2.5 text-[var(--console-text-faint)]" />
                <input
                  type={showPassword ? "text" : "password"}
                  value={wsPassword}
                  onChange={(e) => {
                    setWsPassword(e.target.value);
                    obsWsService.setConfig(wsUrl, e.target.value);
                  }}
                  placeholder="OBS WebSocket password"
                  className="w-full h-8 pl-7 pr-8 rounded-sm border border-[var(--console-border)] bg-[var(--console-inset)] text-[10px] console-num text-[var(--console-text)] focus:border-[var(--console-amber-dim)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((p) => !p)}
                  className="absolute right-2.5 top-2 text-[var(--console-text-faint)] hover:text-[var(--console-text)]"
                  title={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff size={13} /> : <Eye size={13} />}
                </button>
              </div>
            </div>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[9px] console-num text-[var(--console-text-faint)]">
              PROTOCOL obs-websocket v5 · ENABLE IN OBS: TOOLS → WEBSOCKET SERVER SETTINGS · PORT 4455
            </span>
            <IlluminatedButton label="TEST & CONNECT NOW" color="green" onClick={handleConnect} />
          </div>
        </div>
      )}

      {/* ==================== OFFLINE GUIDANCE ==================== */}
      {!obs.connected && !dismissedOffline && (
        <div className="console-panel px-3 py-2.5 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <Tv size={16} className="text-[var(--console-amber)] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-[10px] font-bold tracking-widest text-[var(--console-text)]">
                OBS STUDIO STANDBY <span className="text-[var(--console-text-faint)] font-normal">({wsUrl})</span>
              </div>
              <p className="text-[9px] console-num text-[var(--console-text-faint)] leading-relaxed mt-0.5">
                Launch OBS Studio on this machine with the WebSocket server enabled, then click{" "}
                <button onClick={handleConnect} className="text-[var(--console-amber)] underline hover:text-[var(--console-text)]">
                  CONNECT OBS WS
                </button>{" "}
                to sync live program scenes, stream transport, the OBS audio mixer and dropped-frame telemetry.
                {obs.error ? <span className="text-[var(--console-red)]"> LAST ERROR: {obs.error}</span> : null}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <IlluminatedButton label="RETRY" color="amber" onClick={handleConnect} />
            <button onClick={() => setDismissedOffline(true)} className="text-[var(--console-text-faint)] hover:text-[var(--console-text)]" title="Dismiss note">
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* ==================== MAIN RACK GRID ==================== */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-3 items-stretch">
        {/* ---------- BROADCAST MASTERING & SYNC RACK ---------- */}
        <div className="xl:col-span-7 console-panel p-3 flex flex-col gap-3">
          <div className="flex items-center justify-between border-b border-[var(--console-border)] pb-2">
            <span className="console-label">BROADCAST MASTERING &amp; SYNC RACK</span>
            <div className="flex items-center gap-1.5">
              <IlluminatedButton
                label={bd.monoSum ? "MONO SUM" : "STEREO"}
                active={bd.monoSum}
                color="yellow"
                onClick={() => updBd({ monoSum: !bd.monoSum })}
                title="Sum the broadcast leg to mono (single-channel stream safety)"
              />
              <IlluminatedButton
                label={bd.enabled ? "DSP ACTIVE" : "BYPASS"}
                active={bd.enabled}
                color="green"
                onClick={() => updBd({ enabled: !bd.enabled })}
                title="Arm / hard-bypass the broadcast DSP leg (room feed is never affected)"
              />
            </div>
          </div>

          {/* twin LUFS gauges + room vs stream meters */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
            <div className="sm:col-span-4 flex justify-center">
              <ArcGauge
                label="Sanctuary PA"
                value={roomLufs !== null ? Math.max(0, 36 + roomLufs) : 0}
                max={36}
                displayValue={roomLufs !== null ? roomLufs.toFixed(1) : "--"}
                sublabel="LUFS · Room"
                color="yellow"
              />
            </div>
            <div className="sm:col-span-4 flex items-center justify-around py-2 rounded-sm border border-[var(--console-border)] bg-[var(--console-inset)]">
              <div className="flex flex-col items-center gap-1">
                <LevelMeter
                  getLevel={() => getEngine().getMasterLevel()}
                  width={9}
                  height={100}
                  segments={14}
                  showHold={false}
                />
                <span className="text-[8px] tracking-widest text-[var(--console-text-dim)]">ROOM</span>
              </div>
              <div className="flex flex-col items-center gap-1">
                <LevelMeter
                  getLevel={() => getEngine().getStreamLevel()}
                  width={9}
                  height={100}
                  segments={14}
                  showHold={false}
                />
                <span className="text-[8px] tracking-widest text-[var(--console-green)]">STREAM</span>
              </div>
            </div>
            <div className="sm:col-span-4 flex justify-center">
              <ArcGauge
                label="Broadcast Bus"
                value={streamLufs !== null ? Math.max(0, 36 + streamLufs) : 0}
                max={36}
                displayValue={streamLufs !== null ? streamLufs.toFixed(1) : "--"}
                sublabel={`TARGET ${bd.targetLufs} LUFS`}
                color="green"
              />
            </div>
          </div>

          {/* mastering knobs */}
          <div className="grid grid-cols-3 md:grid-cols-6 gap-2 py-2.5 rounded-sm border border-[var(--console-border)] bg-[var(--console-inset)] place-items-center">
            <Knob
              label="COMP THR"
              value={bd.speechCompThresholdDb}
              min={-32}
              max={-8}
              step={1}
              unit="dB"
              defaultValue={-20}
              disabled={!engineStarted}
              bypassed={!bd.enabled}
              onChange={(v) => updBd({ speechCompThresholdDb: v })}
            />
            <Knob
              label="RATIO"
              value={bd.speechCompRatio}
              min={1}
              max={8}
              step={0.5}
              unit=":1"
              defaultValue={2.5}
              disabled={!engineStarted}
              bypassed={!bd.enabled}
              onChange={(v) => updBd({ speechCompRatio: v })}
            />
            <Knob
              label="LOW-CUT"
              value={bd.lowCutHz}
              min={40}
              max={160}
              step={5}
              unit="Hz"
              taper="log"
              defaultValue={90}
              disabled={!engineStarted}
              bypassed={!bd.enabled}
              onChange={(v) => updBd({ lowCutHz: v })}
            />
            <Knob
              label="PRESENCE"
              value={bd.presenceBoostDb}
              min={-3}
              max={6}
              step={0.5}
              unit="dB"
              bipolar
              defaultValue={1.5}
              disabled={!engineStarted}
              bypassed={!bd.enabled}
              onChange={(v) => updBd({ presenceBoostDb: v })}
            />
            <Knob
              label="CEILING"
              value={bd.limiterCeilingDb}
              min={-6}
              max={0}
              step={0.1}
              unit="dB"
              defaultValue={-1}
              disabled={!engineStarted}
              bypassed={!bd.enabled}
              onChange={(v) => updBd({ limiterCeilingDb: v })}
            />
            <Knob
              label="A/V SYNC"
              value={bd.avSyncOffsetMs}
              min={0}
              max={250}
              step={2}
              unit="ms"
              defaultValue={0}
              disabled={!engineStarted}
              onChange={(v) => updBd({ avSyncOffsetMs: v })}
            />
          </div>

          {/* LUFS target + drift */}
          <div className="p-3 rounded-sm border border-[var(--console-border)] bg-[var(--console-inset)] grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
            <div className="sm:col-span-4 flex justify-center">
              <Knob
                label="LUFS TARGET"
                value={bd.targetLufs}
                min={-30}
                max={-9}
                step={1}
                unit=""
                defaultValue={-14}
                fmt={(v) => `${v.toFixed(0)} L`}
                onChange={(v) => updBd({ targetLufs: v })}
              />
            </div>
            <div className="sm:col-span-8 console-num text-[10px] space-y-1.5">
              <div className="flex justify-between text-[var(--console-text-dim)]">
                <span className="tracking-widest">LUFS TARGET DRIFT</span>
                <span className={drift !== null && Math.abs(drift) <= 1.5 ? "text-[var(--console-green)]" : "text-[var(--console-yellow)]"}>
                  {drift !== null ? `${drift > 0 ? "+" : ""}${drift} LU` : "--"}
                </span>
              </div>
              <div className="h-2 rounded-sm bg-[var(--console-panel-3)] border border-[var(--console-border)] relative overflow-hidden">
                <div className="absolute left-1/2 top-0 bottom-0 w-px bg-[var(--console-border-hi)]" />
                <div
                  className={`absolute top-0.5 bottom-0.5 w-2 rounded-sm ${drift !== null && Math.abs(drift) <= 1.5 ? "bg-[var(--console-green)]" : "bg-[var(--console-yellow)]"}`}
                  style={{ left: `${drift !== null ? Math.max(6, Math.min(88, 50 + drift * 6)) : 47}%` }}
                />
              </div>
              <div className="text-[8.5px] text-[var(--console-text-faint)]">
                YOUTUBE / FACEBOOK TARGET {bd.targetLufs} LUFS — {bd.enabled ? "RACK PROCESSING THE STREAM LEG" : "RACK BYPASSED (RAW MASTER TO OBS)"}
              </div>
            </div>
          </div>

          {/* live broadcast waveform scope */}
          <div className="p-2.5 rounded-sm border border-[var(--console-green-dim)] bg-[#05080e] space-y-1.5">
            <div className="flex items-center justify-between console-num text-[9px]">
              <span className="text-[var(--console-green)] font-bold tracking-widest flex items-center gap-1.5">
                <LED on={engineStarted && obsTapOn} color="green" size={6} blink={obsTapOn} />
                LIVE BROADCAST STREAM WAVEFORM SCOPE
              </span>
              <span className="text-[var(--console-text-faint)]">
                POST-RACK DELIVERY {engineStarted ? "· LIVE" : "· ENGINE OFFLINE"}
              </span>
            </div>
            <BroadcastScope armed={engineStarted} />
          </div>
        </div>

        {/* ---------- OBS STUDIO SWITCHER & TELEMETRY ---------- */}
        <div className="xl:col-span-5 console-panel p-3 flex flex-col gap-3">
          <div className="flex items-center justify-between border-b border-[var(--console-border)] pb-2">
            <span className="console-label flex items-center gap-2">
              <Radio size={12} className="text-[var(--console-amber)]" />
              OBS STUDIO v5 SWITCHER
            </span>
            <span className="text-[9px] console-num text-[var(--console-text-dim)] flex items-center gap-1.5">
              <LED on={obs.connected} color={obs.connected ? "green" : "red"} size={5} />
              {wsUrl}
            </span>
          </div>

          {/* program scene pads */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[9px] console-num tracking-widest text-[var(--console-text-faint)]">
                PROGRAM SCENE PADS {obs.connected ? "(LIVE OBS SYNCED)" : "(LOCAL MODE — CONNECT TO CONTROL)"}
              </span>
              {obs.connected && (
                <span className="text-[9px] console-num text-[var(--console-amber)]">ACTIVE: {obs.activeScene}</span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {obs.scenes.map((scene) => {
                const active = obs.activeScene === scene;
                const preview = obs.studioModeEnabled && obs.previewScene === scene;
                return (
                  <button
                    key={scene}
                    type="button"
                    onClick={() => void obsWsService.setProgramScene(scene)}
                    disabled={!obs.connected}
                    className={`px-2.5 py-2 rounded-sm border text-[10px] console-num text-left flex items-center justify-between gap-1.5 transition-colors disabled:opacity-40 ${
                      active
                        ? "border-[var(--console-amber)] text-[var(--console-amber)] bg-[var(--console-amber)]/10"
                        : preview
                          ? "border-dashed border-[var(--console-green-dim)] text-[var(--console-green)]"
                          : "border-[var(--console-border)] text-[var(--console-text-dim)] hover:border-[var(--console-border-hi)] hover:text-[var(--console-text)]"
                    }`}
                    title={active ? "Current program scene" : "Switch the OBS program to this scene"}
                  >
                    <span className="truncate">{scene}</span>
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${active ? "bg-[var(--console-amber)]" : preview ? "bg-[var(--console-green)]" : "bg-[#2a323c]"}`}
                    />
                  </button>
                );
              })}
            </div>
          </div>

          {/* transport: record / studio mode / transition */}
          <div className="grid grid-cols-3 gap-2">
            <IlluminatedButton
              label={obs.telemetry.recording ? "STOP REC" : "REC SERMON"}
              active={obs.telemetry.recording}
              blink={obs.telemetry.recording}
              color="red"
              disabled={!obs.connected}
              onClick={() => void obsWsService.toggleRecord()}
              title="Toggle OBS recording"
              full
            />
            <IlluminatedButton
              label={`STUDIO: ${obs.studioModeEnabled ? "ON" : "OFF"}`}
              active={obs.studioModeEnabled}
              color="yellow"
              disabled={!obs.connected}
              onClick={() => void obsWsService.toggleStudioMode()}
              title="Toggle OBS studio (preview/program) mode"
              full
            />
            <IlluminatedButton
              label="CUT / TRANSITION"
              color="amber"
              disabled={!obs.connected}
              onClick={() => void obsWsService.triggerTransition()}
              title="Take the preview scene to program"
              full
            />
          </div>

          {/* exclusive app-audio lock + OBS audio mixer */}
          <div className="p-2.5 rounded-sm border border-[var(--console-green-dim)] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[9px] font-bold tracking-widest text-[var(--console-green)] flex items-center gap-1.5">
                <Lock size={11} />
                OBS EXCLUSIVE APP-AUDIO LOCK
              </span>
              <div className="flex items-center gap-1.5">
                <IlluminatedButton
                  label={`SYNC ${bd.avSyncOffsetMs}MS A/V`}
                  color="amber"
                  disabled={!obs.connected}
                  onClick={() => void handleSyncAv()}
                  title="Push the console A/V sync offset to the designated OBS input"
                />
                <IlluminatedButton
                  label={exclusiveLock ? "EXCLUSIVE LOCK ON" : "MUTE ALL OTHER OBS MICS"}
                  active={exclusiveLock}
                  color="green"
                  disabled={!obs.connected || obs.audioInputs.length === 0}
                  onClick={() => (exclusiveLock ? setExclusiveLock(false) : void handleEnforceExclusive())}
                  title="Mute every OBS input except the designated broadcast feed"
                />
              </div>
            </div>

            {obs.connected && obs.audioInputs.length > 0 ? (
              <div className="space-y-1.5 max-h-40 overflow-y-auto console-scroll pr-1">
                {obs.audioInputs.map((inp) => {
                  const isFeed = obsDesignatedInput === inp.inputName;
                  return (
                    <div
                      key={inp.inputName}
                      className={`px-2 py-1.5 rounded-sm border flex items-center justify-between gap-2 console-num text-[9.5px] ${
                        isFeed ? "border-[var(--console-green-dim)] bg-[var(--console-green)]/5" : "border-[var(--console-border)] bg-[var(--console-inset)]"
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="radio"
                          name="obs-designated-feed"
                          checked={isFeed}
                          onChange={() => useConsole.getState().setObsDesignatedInput(inp.inputName)}
                          title="Designate as the console broadcast feed"
                          className="accent-[var(--console-green)] cursor-pointer"
                        />
                        <span className="text-[var(--console-text)] truncate" title={`${inp.inputName} (${inp.inputKind})`}>
                          {inp.inputName}
                        </span>
                        {isFeed && (
                          <span className="px-1 rounded bg-[var(--console-green)]/20 text-[var(--console-green)] text-[7.5px] font-bold shrink-0">
                            APP FEED
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <input
                          type="range"
                          min={-48}
                          max={6}
                          step={0.5}
                          value={inp.volumeDb}
                          onChange={(e) => void obsWsService.setInputVolumeDb(inp.inputName, parseFloat(e.target.value))}
                          title={`OBS input volume (sync offset ${inp.syncOffsetMs} ms)`}
                          className="w-16 accent-[var(--console-amber)] cursor-pointer"
                        />
                        <span className="w-10 text-right text-[var(--console-text-dim)] tabular-nums">
                          {inp.volumeDb.toFixed(1)}dB
                        </span>
                        <button
                          type="button"
                          onClick={() => void obsWsService.setInputMute(inp.inputName, !inp.muted)}
                          className={`px-1.5 py-0.5 rounded-sm border font-bold flex items-center gap-1 ${
                            inp.muted
                              ? "border-[var(--console-red)] text-[var(--console-red)] bg-[var(--console-red)]/10"
                              : "border-[var(--console-green-dim)] text-[var(--console-green)]"
                          }`}
                          title={inp.muted ? "Unmute this OBS input" : "Mute this OBS input"}
                        >
                          {inp.muted ? <VolumeX size={10} /> : <Volume2 size={10} />}
                          {inp.muted ? "MUTED" : "LIVE"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="console-num text-[9px] text-[var(--console-text-faint)]">
                Connect OBS WebSocket above to view, level and mute every OBS microphone / input, and lock the stream
                exclusively to the console feed.
              </p>
            )}
          </div>

          {/* feedback loop guard */}
          <div className="p-2.5 rounded-sm border border-[var(--console-border)] space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="console-label">OBS AUDIO MONITORING · FEEDBACK GUARD</span>
              {obsMonitorMode === "Monitor Off" ? (
                <span className="flex items-center gap-1 text-[9px] console-num text-[var(--console-green)]">
                  <ArrowRightLeft size={11} /> LOOP SAFE
                </span>
              ) : (
                <span className="flex items-center gap-1 text-[9px] console-num text-[var(--console-yellow)]">
                  <ArrowRightLeft size={11} /> LOOP RISK
                </span>
              )}
            </div>
            <select
              value={obsMonitorMode}
              onChange={(e) => useConsole.getState().setObsMonitorMode(e.target.value as typeof obsMonitorMode)}
              className="w-full h-7 px-2 rounded-sm border border-[var(--console-border)] bg-[var(--console-inset)] text-[9.5px] console-num text-[var(--console-text)]"
            >
              <option value="Monitor Off">Monitor Off (Recommended — prevents PA feedback loop)</option>
              <option value="Monitor Only">Monitor Only (Mute Output)</option>
              <option value="Monitor and Output">Monitor and Output (Caution — loop risk)</option>
            </select>
          </div>

          {/* stream telemetry */}
          <div className="grid grid-cols-4 gap-2 p-2.5 rounded-sm border border-[var(--console-border)] bg-[var(--console-inset)] console-num text-[10px]">
            <div>
              <div className="text-[8px] tracking-widest text-[var(--console-text-faint)]">BITRATE</div>
              <div className="text-[var(--console-text)] tabular-nums">{onAir ? `${obs.telemetry.bitrateKbps} k` : "IDLE"}</div>
            </div>
            <div>
              <div className="text-[8px] tracking-widest text-[var(--console-text-faint)]">DROPPED</div>
              <div className="text-[var(--console-green)] tabular-nums">{obs.telemetry.droppedFrames}</div>
            </div>
            <div>
              <div className="text-[8px] tracking-widest text-[var(--console-text-faint)]">CPU / FPS</div>
              <div className="text-[var(--console-text)] tabular-nums">
                {obs.connected ? `${obs.telemetry.cpuUsagePct}% / ${obs.telemetry.fps}` : "--"}
              </div>
            </div>
            <div className="flex items-center justify-end">
              <IlluminatedButton
                label="SYNC CHECK"
                color="neutral"
                disabled={!obs.connected}
                onClick={() => void obsWsService.syncAll()}
                title="Re-sync scenes, stream, record, studio mode and audio inputs from OBS"
              />
            </div>
          </div>
        </div>
      </div>

      {/* ==================== CONSOLE → OBS DELIVERY ==================== */}
      <div className="console-panel p-3 space-y-3">
        <div className="flex items-center gap-2 border-b border-[var(--console-border)] pb-2">
          <TowerControl size={12} className="text-[var(--console-amber)]" />
          <span className="console-label">CONSOLE AUDIO → OBS · DELIVERY PATHS</span>
          <div className="flex-1" />
          <button
            onClick={() => void pollBridge()}
            className="h-7 px-2.5 rounded-sm border border-[var(--console-border)] text-[9px] tracking-widest text-[var(--console-text-dim)] hover:text-[var(--console-amber)] flex items-center gap-1"
            title="Poll the OBS bridge status endpoint"
          >
            <RefreshCw size={11} /> BRIDGE PING
          </button>
          {obsTapOn ? (
            <button
              onClick={() => useConsole.getState().obsStopFeed()}
              className="h-7 px-3 rounded-sm border border-[var(--console-red)] text-[9px] tracking-widest text-[var(--console-red)] hover:bg-[var(--console-red)]/10 flex items-center gap-1"
            >
              <TowerControl size={11} /> STOP FEED
            </button>
          ) : (
            <button
              onClick={() => useConsole.getState().obsStartFeed()}
              className="h-7 px-3 rounded-sm border border-[var(--console-green-dim)] text-[9px] tracking-widest text-[var(--console-green)] hover:bg-[var(--console-green)]/10 flex items-center gap-1"
              title="Arm the OBS bridge tap and open the producer link"
            >
              <TowerControl size={11} /> ARM OBS FEED
            </button>
          )}
        </div>

        {/* bridge live state strip */}
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2">
          {(() => {
            const consumers = obsLink.link === "open" ? obsLink.consumers : (bridge?.consumers ?? 0);
            const mp3Listeners = obsLink.link === "open" ? obsLink.mp3Listeners : (bridge?.mp3Listeners ?? 0);
            const ringMsVal = obsLink.link === "open" ? obsLink.ringMs : (bridge?.ringMs ?? 0);
            const linkLabel =
              obsLink.link === "open"
                ? "OPEN"
                : bridge?.ok
                  ? "READY"
                  : obsLink.link.toUpperCase();
            return [
              ["FEED TAP", obsTapOn ? "ARMED" : "RELEASED", obsTapOn],
              ["WS LINK", linkLabel, obsLink.link === "open" || !!bridge?.ok],
              ["PRODUCER", obsLink.producer || bridge?.producer ? "ACCEPTED" : "NOT REGISTERED", obsLink.producer || !!bridge?.producer],
              ["BROWSER SOURCES", String(consumers), consumers > 0],
              ["MEDIA LISTENERS", String(mp3Listeners), mp3Listeners > 0],
              ["RING DEPTH", `${ringMsVal} ms`, ringMsVal < 800],
              ["FORMAT", obsLink.sampleRate ? `${obsLink.sampleRate} Hz · ${obsLink.channels}ch` : "—", !!obsLink.sampleRate],
              ["ENGINE", engineStarted ? "RUNNING" : "OFFLINE", engineStarted],
            ];
          })().map(([k, v, on]) => (
            <div key={k as string} className="rounded-sm border border-[var(--console-border)] px-2 py-1.5">
              <div className="flex items-center gap-1.5">
                <LED on={!!on} color={on ? "green" : "amber"} size={4} />
                <span className="text-[8px] tracking-widest text-[var(--console-text-faint)]">{k}</span>
              </div>
              <div className="text-[10px] console-num text-[var(--console-text-dim)] mt-0.5">{v}</div>
            </div>
          ))}
        </div>

        {/* three delivery paths */}
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
          {/* PATH A */}
          <div className="p-3 space-y-2 rounded-sm border border-[var(--console-border)]">
            <div className="flex items-center gap-2 border-b border-[var(--console-border)] pb-2">
              <LED on={obsTapOn && obsLink.consumers > 0} color={linkColor === "red" ? "red" : "green"} size={5} />
              <span className="console-label">PATH A · OBS BROWSER SOURCE (RECOMMENDED)</span>
            </div>
            <div className="flex items-center gap-1.5">
              <code className="flex-1 min-w-0 truncate text-[9px] console-num bg-[var(--console-inset)] border border-[var(--console-border)] rounded-sm px-2 py-1.5 text-[var(--console-green)]">
                {sourceUrl ?? "…"}
              </code>
              <CopyButton text={sourceUrl} what="Browser Source URL" />
            </div>
            <ol className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed space-y-1 list-decimal list-inside">
              <li>ARM OBS FEED above (engine must be running).</li>
              <li>OBS → Sources → + → <span className="text-[var(--console-text-dim)]">Browser</span>.</li>
              <li>Paste the URL, tick <span className="text-[var(--console-text-dim)]">Control audio via OBS</span>.</li>
              <li>Route the browser-source channel in Advanced Audio Properties.</li>
            </ol>
          </div>

          {/* PATH B */}
          <div className="p-3 space-y-2 rounded-sm border border-[var(--console-border)]">
            <div className="flex items-center gap-2 border-b border-[var(--console-border)] pb-2">
              <LED on={cableOutputs.length > 0} color="amber" size={5} />
              <span className="console-label">PATH B · VIRTUAL CABLE HANDOFF (ZERO NET LATENCY)</span>
            </div>
            {cableOutputs.length === 0 ? (
              <p className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed">
                No virtual cable endpoint discovered yet. Install VB-CABLE (Windows) or BlackHole (macOS), then RESCAN in
                DEVICES — the cable appears here for one-click handoff.
              </p>
            ) : (
              <div className="space-y-1 max-h-28 overflow-y-auto console-scroll pr-1">
                {cableOutputs.map((d) => (
                  <button
                    key={d.deviceId}
                    onClick={() => routeToCable(d.deviceId, d.label)}
                    className="w-full h-7 px-2 rounded-sm border border-[var(--console-amber-dim)] text-[9px] console-num text-[var(--console-amber)] hover:bg-[var(--console-amber)]/10 text-left truncate"
                    title={`Route ${primaryOutId} (unmuted) to this cable playback endpoint`}
                  >
                    {primaryOutId} → {d.label}
                  </button>
                ))}
              </div>
            )}
            <ol className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed space-y-1 list-decimal list-inside">
              <li>Click a cable endpoint — {primaryOutId} is routed there and unmuted.</li>
              <li>OBS → Sources → + → <span className="text-[var(--console-text-dim)]">Audio Input Capture</span>.</li>
              <li>Select the cable&apos;s recording endpoint (e.g. &quot;CABLE Output&quot;).</li>
            </ol>
          </div>

          {/* PATH C */}
          <div className="p-3 space-y-2 rounded-sm border border-[var(--console-border)]">
            <div className="flex items-center gap-2 border-b border-[var(--console-border)] pb-2">
              <LED on={obsTapOn && obsLink.mp3Listeners > 0} color="green" size={5} />
              <span className="console-label">PATH C · OBS MEDIA SOURCE (NETWORK MP3)</span>
            </div>
            <div className="flex items-center gap-1.5">
              <code className="flex-1 min-w-0 truncate text-[9px] console-num bg-[var(--console-inset)] border border-[var(--console-border)] rounded-sm px-2 py-1.5 text-[var(--console-green)]">
                {streamUrl ?? "…"}
              </code>
              <CopyButton text={streamUrl} what="Media Source stream URL" />
            </div>
            <ol className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed space-y-1 list-decimal list-inside">
              <li>ARM OBS FEED above — the bridge encodes 192 kbps MP3 continuously.</li>
              <li>OBS → Sources → + → <span className="text-[var(--console-text-dim)]">Media Source</span>.</li>
              <li>Untick <span className="text-[var(--console-text-dim)]">Local File</span>, paste the URL, input buffering ≈ 1 s.</li>
            </ol>
          </div>
        </div>

        {/* routing chain */}
        <p className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed">
          SIGNAL CHAIN — live inputs → channel DSP (trim / EQ / dynamics) → buses → 31-band master GEQ → limiter →
          MAIN OUT → BROADCAST MASTERING RACK (low-cut · presence · comp · ceiling · mono/A-V) → OBS TAP → obs-bridge →
          [A] browser-source replay · [B] cable endpoint via output assignment · [C] 192 kbps MP3 stream. Every path
          carries the identical fully processed mix — one authoritative producer, honest telemetry, no synthetic audio.
        </p>
      </div>
    </div>
  );
}
