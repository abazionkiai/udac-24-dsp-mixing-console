"use client";
/**
 * DEVICES — hardware abstraction surface. Enumerates REAL browser audio
 * endpoints (Web Audio HAL), patches live inputs to channels (each channel
 * named from its assigned device), reports engine capabilities honestly,
 * and maps every channel's live input status.
 */
import { useEffect, useState } from "react";
import { Cpu, HardDrive, RefreshCw, Speaker, Usb, VolumeX } from "lucide-react";
import { getEngine } from "@/lib/audio/engine";
import { useConsole } from "@/store/consoleStore";
import { useEngineStats } from "@/components/console/hooks/useEngineStats";
import { LED } from "@/components/console/controls";

interface DeviceInfo {
  deviceId: string;
  kind: string;
  label: string;
}

/** Honest status tag for a channel's current input */
function inputStatus(source: string, inputLabel: string | null, hasFile: boolean): { text: string; live: boolean } {
  if (source === "open") return { text: "OPEN — INACTIVE", live: false };
  if (source === "live") return { text: `LIVE · ${inputLabel ?? "hardware"}`, live: true };
  if (source === "file") return { text: hasFile ? "FILE PLAYER" : "FILE — EMPTY", live: false };
  return { text: `TEST · ${source.toUpperCase()}`, live: false };
}

export default function DevicesWorkspace() {
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [scanTs, setScanTs] = useState<number | null>(null);
  const channels = useConsole((s) => s.channels);
  const availableInputs = useConsole((s) => s.availableInputs);
  const engineStarted = useConsole((s) => s.engineStarted);
  const availableOutputs = useConsole((s) => s.availableOutputs);
  const monitorOutputId = useConsole((s) => s.monitorOutputId);
  const outputSinkSupported = useConsole((s) => s.outputSinkSupported);
  const monitorMuted = useConsole((s) => s.monitorMuted);
  const setMonitorMuted = useConsole((s) => s.setMonitorMuted);
  const setMonitorOutput = useConsole((s) => s.setMonitorOutput);
  const refreshOutputs = useConsole((s) => s.refreshOutputs);
  const stats = useEngineStats(true);

  const scan = async (requestPermission = false) => {
    if (requestPermission) await useConsole.getState().refreshInputs(true);
    await useConsole.getState().refreshOutputs();
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setDevices(list.filter((d) => d.kind.startsWith("audio")).map((d) => ({ deviceId: d.deviceId, kind: d.kind, label: d.label || `${d.kind} (permission required)` })));
      setScanTs(Date.now());
      useConsole.getState().pushLog("info", "devices", `Device scan complete — ${list.filter((d) => d.kind.startsWith("audio")).length} audio endpoints`);
    } catch {
      useConsole.getState().pushLog("warn", "devices", "Device enumeration not permitted in this browser context");
    }
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        const audio = list.filter((d) => d.kind.startsWith("audio"));
        if (!cancelled) {
          setDevices(audio.map((d) => ({ deviceId: d.deviceId, kind: d.kind, label: d.label || `${d.kind} (permission required)` })));
          setScanTs(Date.now());
        }
      } catch {
        if (!cancelled) {
          useConsole.getState().pushLog("warn", "devices", "Device enumeration not permitted in this browser context");
        }
      }
      if (!cancelled) void useConsole.getState().refreshOutputs();
    })();

    // live availability — rescan inputs and outputs when the OS reports
    // device plug / unplug, so the endpoint lists stay truthful
    const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    const onDeviceChange = () => {
      void (async () => {
        await useConsole.getState().refreshInputs(false);
        await useConsole.getState().refreshOutputs();
        try {
          const list = await navigator.mediaDevices.enumerateDevices();
          const audio = list.filter((d) => d.kind.startsWith("audio"));
          setDevices(audio.map((d) => ({ deviceId: d.deviceId, kind: d.kind, label: d.label || `${d.kind} (permission required)` })));
          setScanTs(Date.now());
        } catch {
          /* enumeration unavailable — keep previous lists */
        }
      })();
    };
    md?.addEventListener?.("devicechange", onDeviceChange);
    return () => {
      cancelled = true;
      md?.removeEventListener?.("devicechange", onDeviceChange);
    };
  }, []);

  const inputs = devices.filter((d) => d.kind === "audioinput");

  const monitorLabel =
    monitorOutputId === null
      ? "SYSTEM DEFAULT"
      : availableOutputs.find((d) => d.deviceId === monitorOutputId)?.label ?? monitorOutputId;

  return (
    <div className="p-3 space-y-3">
      <div className="console-panel h-11 px-3 flex items-center gap-3">
        <HardDrive size={13} className="text-[var(--console-amber)]" />
        <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-amber)]">DEVICES · HARDWARE ABSTRACTION</span>
        <span className="console-label hidden lg:inline">
          {scanTs ? `LAST SCAN ${new Date(scanTs).toLocaleTimeString()}` : "SCANNING…"}
        </span>
        <div className="flex-1" />
        <button
          onClick={() => void scan(true)}
          className="h-7 px-2.5 rounded-sm border border-[var(--console-amber-dim)] text-[9px] tracking-widest text-[var(--console-amber)] hover:bg-[var(--console-amber)]/10 flex items-center gap-1"
          title="Request microphone permission, rescan inputs and patch channels"
        >
          <RefreshCw size={11} /> SYNC INPUTS
        </button>
        <button
          onClick={() => void scan(false)}
          className="h-7 px-2.5 rounded-sm border border-[var(--console-border)] text-[9px] tracking-widest text-[var(--console-text-dim)] hover:text-[var(--console-amber)] flex items-center gap-1"
        >
          <RefreshCw size={11} /> RESCAN
        </button>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
        {/* engine capability report */}
        <div className="console-panel p-3 space-y-2">
          <div className="flex items-center gap-2 border-b border-[var(--console-border)] pb-2">
            <Cpu size={12} className="text-[var(--console-amber)]" />
            <span className="console-label">ENGINE CAPABILITY REPORT</span>
            <div className="flex-1" />
            <LED on={engineStarted} color="green" size={6} />
          </div>
          <table className="w-full text-[9px] console-num">
            <tbody>
              {[
                ["BACKEND", "Web Audio API (AudioWorklet ready)"],
                ["STATE", stats.state],
                ["SAMPLE RATE", stats.sampleRate ? `${stats.sampleRate} Hz` : "—"],
                ["BASE LATENCY", stats.baseLatencyMs != null ? `${stats.baseLatencyMs.toFixed(2)} ms` : "—"],
                ["OUTPUT LATENCY", stats.outputLatencyMs != null ? `${stats.outputLatencyMs.toFixed(2)} ms` : "—"],
                ["DSP NODES", String(stats.nodeCount)],
                ["CALLBACK STABILITY", stats.stabilityPct != null ? `${stats.stabilityPct.toFixed(2)} %` : "warming up"],
                ["LATE CALLBACKS", String(stats.xruns)],
                ["CHANNELS", `${channels.length} logical`],
              ].map(([k, v]) => (
                <tr key={k} className="border-b border-[var(--console-border)]/50">
                  <td className="py-1.5 text-[var(--console-text-faint)] tracking-wider">{k}</td>
                  <td className="py-1.5 text-right text-[var(--console-text-dim)]">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed">
            Honest HAL statement: browser engines expose ASIO/WASAPI/CoreAudio-class
            low-latency paths only through the host's Web Audio device layer. Device-level
            driver control (clocking, preamps, phantom) stays with the OS. All numbers
            above are measured from the live AudioContext — never simulated.
          </p>
        </div>

        {/* browser endpoints */}
        <div className="console-panel p-3 space-y-3">
          <div className="flex items-center gap-2 border-b border-[var(--console-border)] pb-2">
            <Usb size={12} className="text-[var(--console-amber)]" />
            <span className="console-label">DISCOVERED AUDIO ENDPOINTS</span>
          </div>
          <div>
            <div className="console-label mb-1.5">INPUTS ({inputs.length})</div>
            <div className="space-y-1 max-h-40 overflow-y-auto console-scroll pr-1">
              {inputs.map((d, i) => (
                <div key={d.deviceId + i} className="flex items-center gap-2 text-[9px] console-num text-[var(--console-text-dim)]">
                  <LED on color="green" size={4} />
                  <span className="truncate">{d.label}</span>
                </div>
              ))}
              {inputs.length === 0 && <span className="text-[9px] text-[var(--console-text-faint)]">No input devices (or permission not granted)</span>}
            </div>
          </div>
          <div>
            <div className="console-label mb-1.5 flex items-center justify-between">
              <span>OUTPUTS ({availableOutputs.length}) — MONITOR ROUTING</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setMonitorMuted(!monitorMuted)}
                  className={`text-[8px] tracking-widest flex items-center gap-1 px-1.5 py-0.5 rounded-sm border transition-colors ${
                    monitorMuted
                      ? "text-[var(--console-red)] border-[var(--console-red)]/60 bg-[var(--console-red)]/10"
                      : "text-[var(--console-text-dim)] border-[var(--console-border)] hover:text-[var(--console-amber)]"
                  }`}
                  title="Silence the local monitor leg — breaks mic loopback/feedback. Mix feeds and OBS unaffected."
                >
                  <VolumeX size={9} /> {monitorMuted ? "MONITOR MUTED" : "MONITOR MUTE"}
                </button>
                <button
                  onClick={() => void refreshOutputs()}
                  className="text-[8px] tracking-widest text-[var(--console-text-faint)] hover:text-[var(--console-amber)] flex items-center gap-1"
                  title="Rescan output endpoints"
                >
                  <RefreshCw size={9} /> RESCAN
                </button>
              </div>
            </div>
            <div className="space-y-1 max-h-40 overflow-y-auto console-scroll pr-1">
              {/* system default row */}
              <button
                onClick={() => void setMonitorOutput(null)}
                disabled={!engineStarted || !outputSinkSupported}
                className={`w-full flex items-center gap-2 text-[9px] console-num px-1.5 py-1 rounded-sm text-left transition-colors ${
                  monitorOutputId === null
                    ? "bg-[var(--console-amber)]/15 text-[var(--console-amber)]"
                    : "text-[var(--console-text-dim)] hover:bg-[var(--console-amber)]/5"
                } disabled:opacity-40 disabled:cursor-not-allowed`}
                title="Follow the OS / browser default playback device"
              >
                <LED on={monitorOutputId === null && engineStarted} color={monitorOutputId === null ? "green" : "amber"} size={4} />
                <span className="flex-1 min-w-0 truncate">SYSTEM DEFAULT (follows OS)</span>
                {monitorOutputId === null && <span className="text-[8px] tracking-widest">MONITOR</span>}
              </button>
              {availableOutputs.map((d) => {
                const active = monitorOutputId === d.deviceId;
                return (
                  <button
                    key={d.deviceId}
                    onClick={() => void setMonitorOutput(d.deviceId)}
                    disabled={!engineStarted || !outputSinkSupported}
                    className={`w-full flex items-center gap-2 text-[9px] console-num px-1.5 py-1 rounded-sm text-left transition-colors ${
                      active
                        ? "bg-[var(--console-amber)]/15 text-[var(--console-amber)]"
                        : "text-[var(--console-text-dim)] hover:bg-[var(--console-amber)]/5"
                    } disabled:opacity-40 disabled:cursor-not-allowed`}
                    title={active ? "Monitor bus is routed here" : "Route the monitor bus to this output endpoint"}
                  >
                    <LED on={active && engineStarted} color={active ? "green" : "amber"} size={4} />
                    <span className="flex-1 min-w-0 truncate">{d.label}</span>
                    {active && <span className="text-[8px] tracking-widest">MONITOR</span>}
                  </button>
                );
              })}
              {availableOutputs.length === 0 && (
                <span className="text-[9px] text-[var(--console-text-faint)]">No output endpoints discovered yet</span>
              )}
            </div>
          </div>
          <p className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed">
            {outputSinkSupported
              ? engineStarted
                ? `Monitor bus currently routed to: ${monitorLabel}. Click an endpoint to re-route the processed audio — start the engine first if rows are dimmed.`
                : "Output endpoints discovered. Start the audio engine, then click an endpoint to route the monitor bus to it."
              : "This browser cannot select an output endpoint — the monitor follows the OS default. Use desktop Chrome/Edge for explicit routing."}
            {" "}Grant microphone permission to reveal full endpoint names.
          </p>
          <p className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed">
            <span className="text-[var(--sig-warn)]">Why you hear yourself (loopback):</span> the monitor bus
            plays every assigned, unmuted channel — even with a single input — because a console's job is
            IN → PROCESS → OUT. Browsers have no zero-latency hardware bypass, so a mic monitored on open
            speakers returns as a delayed copy (echo) and rings into feedback past gain-before-ring.
            Route the monitor to <span className="text-[var(--console-amber)]">headphones</span> or engage
            <span className="text-[var(--console-amber)]"> MONITOR MUTE</span> — your mix, output feeds and OBS
            stream keep running either way.
          </p>
        </div>

        {/* live input patch map */}
        <div className="console-panel p-3 space-y-2">
          <div className="flex items-center gap-2 border-b border-[var(--console-border)] pb-2">
            <Usb size={12} className="text-[var(--console-amber)]" />
            <span className="console-label">LIVE INPUT PATCH MAP</span>
            <div className="flex-1" />
            <span className="text-[8px] console-num text-[var(--console-text-faint)]">
              {availableInputs.length} HARDWARE INPUT(S)
            </span>
          </div>
          <div className="space-y-1 max-h-[420px] overflow-y-auto console-scroll pr-1">
            {channels.map((c) => {
              const st = inputStatus(c.source, c.inputLabel, c.hasFile);
              return (
                <div key={c.id} className="flex items-center gap-2 text-[9px] console-num">
                  <span className="w-1 h-3.5 rounded-[1px]" style={{ background: c.color }} />
                  <span className="w-20 truncate text-[var(--console-text-dim)]" title={c.name}>{c.name}</span>
                  <LED on={st.live} color={st.live ? "green" : "amber"} size={4} />
                  <span
                    className={`flex-1 min-w-0 truncate uppercase ${st.live ? "text-[var(--console-green)]" : "text-[var(--console-text-faint)]"}`}
                    title={st.text}
                  >
                    {st.text}
                  </span>
                </div>
              );
            })}
            {channels.length === 0 && (
              <div className="text-[9px] text-[var(--console-text-faint)] py-2 leading-relaxed">
                No channels yet. Run SYNC INPUTS to patch every discovered hardware input to
                its own named channel — or add open channels from the Live Console.
              </div>
            )}
          </div>
          <p className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed">
            Each channel takes its name from the live input assigned to it. Unassigned
            channels remain OPEN — no source node, no signal, meters at -inf. Test
            generators and file players are operator-assigned, never active by default.
          </p>
        </div>

        {/* virtual audio cable routing guide */}
        <div className="console-panel p-3 space-y-3 xl:col-span-3">
          <div className="flex items-center gap-2 border-b border-[var(--console-border)] pb-2">
            <Speaker size={12} className="text-[var(--console-amber)]" />
            <span className="console-label">VIRTUAL AUDIO CABLE ROUTING — CABLE IN, SPEAKERS OUT</span>
            <div className="flex-1" />
            <span className="text-[8px] console-num text-[var(--console-text-faint)] hidden lg:inline">
              WINDOWS (VB-CABLE) · MACOS (BLACKHOLE) · LINUX (PULSEAUDIO NULL-SINK)
            </span>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-4 gap-3">
            {[
              {
                n: "1",
                title: "SYSTEM — FEED THE CABLE",
                body: "In the OS sound settings set the virtual cable as the default PLAYBACK device (e.g. \"CABLE Input\"). All application audio now flows into the cable instead of the speakers.",
              },
              {
                n: "2",
                title: "CONSOLE — CAPTURE THE CABLE",
                body: "The cable's recording endpoint (e.g. \"CABLE Output\") appears in DISCOVERED AUDIO ENDPOINTS. SYNC INPUTS patches it as a live channel named after the device.",
              },
              {
                n: "3",
                title: "MONITOR — RETURN TO SPEAKERS",
                body: "In OUTPUTS above, click your real PC speakers to route the monitor bus there. The EQ'd audio leaves through the speakers while the cable keeps feeding the input.",
              },
              {
                n: "4",
                title: "LOOP SAFETY",
                body: "Never route the monitor back to the same cable you capture from — that forms a feedback loop. If the OS default output IS the cable, you must pick the speakers here.",
              },
            ].map((s) => (
              <div key={s.n} className="rounded-sm border border-[var(--console-border)] p-2.5 space-y-1.5">
                <div className="flex items-center gap-2">
                  <span className="w-4 h-4 rounded-[2px] bg-[var(--console-amber)]/15 text-[var(--console-amber)] text-[9px] font-bold flex items-center justify-center console-num">
                    {s.n}
                  </span>
                  <span className="text-[9px] font-bold tracking-[0.14em] text-[var(--console-text-dim)]">{s.title}</span>
                </div>
                <p className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed">{s.body}</p>
              </div>
            ))}
          </div>
          <p className="text-[8.5px] text-[var(--console-text-faint)] leading-relaxed">
            Routing chain: OS audio → virtual cable (playback) → cable capture (recording) → console channel →
            31-band EQ + DSP chain → MAIN bus → limiter → monitor bus → PC speakers. The cable itself never
            reaches the speakers — only the processed console output does.
          </p>
        </div>
      </div>
    </div>
  );
}
