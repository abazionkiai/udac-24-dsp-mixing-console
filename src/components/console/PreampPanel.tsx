"use client";
/**
 * ▸ PREAMP — THE UNIVERSAL INPUT STAGE.
 *
 * ONE pro preamp for the whole console, exactly like the shared input stage of
 * a large-format digital surface (Waves eMotion LV1 "selected channel" band):
 * the surface BINDS to whichever input is selected and edits that input's own
 * stored settings. Selecting a different input re-binds the surface — nothing
 * is duplicated per channel strip.
 *
 * Control order follows the canonical preamp law (input select → 48V → pad →
 * gain → trim → saturation → polarity → HPF/LPF → time-align → meter):
 *
 *   GAIN (the one long-throw slider)   input attenuation, PAD folded in ahead
 *   TRIM                               ±24 dB line trim after the gain stage
 *   DRIVE + CHARACTER                  true tanh/tape/iron soft saturation
 *   HPF / LPF                          conditioning filters (each with FREQ)
 *   TIME · CLIP GUARD                  phase/time alignment + peak protection
 *   PAD · 48V · Ø · CLASS              the hardware-style switch row
 *
 * Metering is the GAIN-STAGING tap: post GAIN+PAD+TRIM+DRIVE+Ø, pre
 * delay/filters/EQ. Ride GAIN for ≈ −18 dBFS RMS; the coach line says where
 * you actually are. 48 V is honest: software cannot switch hardware phantom
 * power, so it is tracked state + an advisory log — the interface must supply
 * it. Live capture is raw: the native engine opens device inputs with no
 * platform DSP assists in the path (no AEC / NS / AGC) — shown as a status
 * chip, not a fake toggle.
 *
 * The signal-flow ribbon at the right traces the whole channel with live
 * values (GAIN → PAD → SAT → Ø → HPF → PEQ → DYN → PAN → FADER) — one concept
 * replacing the LV1's cluttered middle band. Stage chips open the matching
 * workspace.
 */
import { useEffect, useRef, type ReactNode } from "react";
import { Lock, Radio } from "lucide-react";
import { getEngine } from "@/lib/engine/client";
import { useConsole } from "@/store/consoleStore";
import type { ChannelCfg } from "@/lib/consoleTypes";
import { Fader, Knob, LevelMeter, IlluminatedButton, ToggleSwitch, LED } from "@/components/console/controls";

const lin2db = (v: number) => (v > 1e-6 ? 20 * Math.log10(v) : -Infinity);
const fmtDb = (v: number) => (v === -Infinity || !Number.isFinite(v) ? "-∞" : v.toFixed(1));

const GAIN_TICKS = [-60, -48, -36, -24, -18, -12, -6, 0];

function sourceTag(ch: ChannelCfg): { label: string; tone: "live" | "gen" | "file" | "open" } {
  switch (ch.source) {
    case "live":
      return { label: ch.inputLabel ? "LIVE" : "LIVE*", tone: "live" };
    case "pink":
    case "white":
    case "sine":
    case "sweep":
      return { label: "GENERATOR", tone: "gen" };
    case "file":
      return { label: ch.hasFile ? "FILE" : "FILE*", tone: "file" };
    default:
      return { label: "OPEN", tone: "open" };
  }
}

export default function PreampPanel() {
  const channels = useConsole((s) => s.channels);
  const selectedId = useConsole((s) => s.selectedChannel);
  const pinnedTo = useConsole((s) => s.preampPinnedTo);
  const togglePin = useConsole((s) => s.togglePreampPin);
  const select = useConsole((s) => s.selectChannel);
  const setWorkspace = useConsole((s) => s.setWorkspace);
  const update = useConsole((s) => s.updateChannel);
  const setPhantom = useConsole((s) => s.setChannelPhantom);

  const boundId = pinnedTo ?? selectedId;
  const ch = channels.find((c) => c.id === boundId) ?? channels[0];
  const pinned = !!pinnedTo && channels.some((c) => c.id === pinnedTo);

  if (!ch) {
    return (
      <section className="console-panel h-20 flex items-center justify-center" aria-label="Universal preamp">
        <span className="console-label">PREAMP STANDING BY — NO CHANNELS</span>
      </section>
    );
  }

  const updateBound = (patch: Partial<ChannelCfg>) => update(ch.id, patch);
  const tag = sourceTag(ch);

  return (
    <section className="console-panel console-texture shrink-0" role="region" aria-label="Universal preamp — shared input stage">
      {/* ── binding header — whose preamp is on the surface ─────────────── */}
      <div className="h-9 px-3 flex items-center gap-3 border-b border-[var(--console-border)]">
        <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-amber)] whitespace-nowrap">
          PREAMP · UNIVERSAL INPUT STAGE
        </span>

        {/* binding pill — the one control-surface identity line that matters */}
        <div
          className="flex items-center gap-2 h-6 px-2.5 rounded-sm border whitespace-nowrap"
          style={{
            borderColor: ch.color,
            background: `${ch.color}14`,
            color: ch.color,
          }}
          title={
            pinned
              ? `Pinned — the preamp stays on ${ch.name} while you select other channels`
              : `The preamp surface is bound to ${ch.name} (${ch.id.toUpperCase()}) — it follows channel selection`
          }
        >
          <span className="text-[10px] font-bold tracking-wider">
            {pinned ? "PINNED" : "PREAMP →"} {ch.id.replace("ch", "CH ").toUpperCase()} · {ch.name.toUpperCase()}
          </span>
          <span className="text-[8px] tracking-widest opacity-80">{tag.label}</span>
        </div>

        <IlluminatedButton
          label={pinned ? "PINNED" : "PIN"}
          size="xs"
          color="yellow"
          active={pinned}
          onClick={togglePin}
          title={
            pinned
              ? "UNPIN — the preamp follows channel selection again"
              : "PIN the preamp to this input — selecting other channels will not rebind it (wrong-channel-edit protection)"
          }
        />

        {/* 48 V state lamp — advisory, never a fake DSP claim */}
        <div
          className="flex items-center gap-1.5 h-6 px-2 rounded-sm border border-[var(--console-border)] whitespace-nowrap"
          title="48 V phantom state. Browsers cannot switch hardware phantom power — enable it on your audio interface for condenser microphones. The state is tracked and logged as an operating reminder."
        >
          <LED on={ch.phantom48} color="red" size={5} />
          <span className={`text-[8px] font-bold tracking-widest ${ch.phantom48 ? "text-[var(--console-red)]" : "text-[var(--console-text-faint)]"}`}>
            48V
          </span>
        </div>

        {/* capture path status — raw device input, no platform DSP assists */}
        <div
          className="hidden lg:flex items-center gap-1.5 h-6 px-2 rounded-sm border border-[var(--console-border)] whitespace-nowrap"
          title="Live captures are raw device inputs opened by the native engine with no platform DSP assists in the path (no echo cancellation, noise suppression or auto gain control) — the honest, unprocessed input reaches the preamp, like a real line/mic feed."
        >
          <LED on={ch.source === "live"} color="green" size={5} />
          <span className="text-[8px] font-bold tracking-widest text-[var(--console-text-dim)]">
            CAPTURE DSP DEFEATED · AEC/NS/AGC OFF
          </span>
        </div>

        <div className="flex-1" />

        <div className="flex items-center gap-1.5 whitespace-nowrap" title="Gain-staging law: ride GAIN for −18 dBFS RMS at the PRE OUT meter; keep peaks below −6 dBFS">
          <Radio size={10} className="text-[var(--console-green)]" />
          <span className="text-[8px] tracking-widest text-[var(--console-text-dim)]">TARGET −18 dBFS RMS</span>
        </div>
      </div>

      {/* ── the surface ────────────────────────────────────────────────── */}
      <div className="flex items-stretch gap-3 px-3 py-2" style={{ height: 232 }}>
        {/* GAIN — the one slider of the preamp */}
        <div className="flex flex-col items-center justify-center shrink-0">
          <Fader
            value={ch.sourceLevel}
            min={-60}
            max={0}
            height={150}
            width={44}
            defaultValue={-12}
            color={ch.color}
            ticks={GAIN_TICKS}
            onChange={(v) => updateBound({ sourceLevel: v })}
            label="GAIN"
          />
          <span className="text-[7px] tracking-widest text-[var(--console-text-faint)] mt-0.5">
            INPUT STAGE {ch.pad ? "· PAD −20" : ""}
          </span>
        </div>

        {/* PRE OUT meter — the gain-staging tap */}
        <div className="flex flex-col items-center justify-center shrink-0">
          <LevelMeter
            getLevel={() => getEngine().getChannelInputLevel(ch.id)}
            width={10}
            height={150}
            segments={18}
            label="PRE OUT"
          />
        </div>

        {/* numeric readouts + coach */}
        <InputReadout chId={ch.id} active={ch.source !== "open"} />

        {/* stage controls */}
        <div className="shrink-0 flex flex-col justify-center gap-2 px-3 border-x border-[var(--console-border)]">
          <div className="flex items-start gap-2">
            <Knob
              size="sm"
              label="TRIM"
              unit="dB"
              value={ch.trim}
              min={-24}
              max={24}
              defaultValue={0}
              bipolar
              onChange={(v) => updateBound({ trim: v })}
              fmt={(v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}`}
            />
            <Knob
              size="sm"
              label="DRIVE"
              unit="dB"
              value={ch.driveDb}
              min={0}
              max={12}
              defaultValue={0}
              bypassed={ch.driveDb <= 0}
              onChange={(v) => updateBound({ driveDb: Math.round(v * 10) / 10 })}
              fmt={(v) => (v <= 0 ? "OFF" : `+${v.toFixed(1)}`)}
            />
            <div className="flex flex-col items-center gap-1">
              <IlluminatedButton
                label="HPF"
                size="xs"
                color="green"
                active={ch.hpfOn}
                onClick={() => updateBound({ hpfOn: !ch.hpfOn })}
                title="HPF — preamp rumble/HP stage (same filter as the channel surface)"
              />
              <Knob
                size="sm"
                label="HPF FREQ"
                unit="Hz"
                value={ch.hpfFreq}
                min={20}
                max={8000}
                taper="log"
                defaultValue={100}
                bypassed={!ch.hpfOn}
                onChange={(v) => updateBound({ hpfFreq: Math.round(v) })}
                fmt={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(0))}
              />
            </div>
            <div className="flex flex-col items-center gap-1">
              <IlluminatedButton
                label="LPF"
                size="xs"
                color="green"
                active={ch.lpfOn}
                onClick={() => updateBound({ lpfOn: !ch.lpfOn })}
                title="LPF — hiss/RF ceiling above the program band"
              />
              <Knob
                size="sm"
                label="LPF FREQ"
                unit="Hz"
                value={ch.lpfFreq}
                min={2000}
                max={20000}
                taper="log"
                defaultValue={16000}
                bypassed={!ch.lpfOn}
                onChange={(v) => updateBound({ lpfFreq: Math.round(v) })}
                fmt={(v) => `${(v / 1000).toFixed(1)}k`}
              />
            </div>
            <Knob
              size="sm"
              label="TIME"
              unit="ms"
              value={ch.delayMs}
              min={0}
              max={200}
              defaultValue={0}
              onChange={(v) => updateBound({ delayMs: Math.round(v) })}
              fmt={(v) => (v <= 0 ? "0" : v.toFixed(0))}
            />
          </div>
          {/* character · clip guard · input class — the pro endowment row */}
          <div className="flex items-center justify-center gap-2">
            <div className="flex items-center gap-1">
              <span className="console-label" style={{ fontSize: 7 }} title="Saturation character — knee shape and harmonic balance of the DRIVE stage">
                CHAR
              </span>
              {(["tube", "tape", "trans"] as const).map((c) => (
                <IlluminatedButton
                  key={c}
                  label={c.toUpperCase()}
                  size="xs"
                  color="amber"
                  active={(ch.driveChar ?? "tube") === c}
                  onClick={() => updateBound({ driveChar: c })}
                  title={
                    c === "tube"
                      ? "TUBE — tanh soft clip, harmonics build early"
                      : c === "tape"
                        ? "TAPE — soft shoulder, gentlest transition"
                        : "TRANS — iron cubic knee, fast bend"
                  }
                />
              ))}
            </div>
            <IlluminatedButton
              label="CLIP GUARD"
              size="xs"
              color="yellow"
              active={ch.clipGuard}
              onClick={() => updateBound({ clipGuard: !ch.clipGuard })}
              title="Analog-style peak protection — 20:1 limiter at −1 dBFS on the preamp output, true hard bypass when off"
            />
            <div className="flex items-center gap-1">
              <span className="console-label" style={{ fontSize: 7 }} title="Input class — modeled source load, gain law and 48 V gating">
                CLASS
              </span>
              {(["mic", "line", "di"] as const).map((cls) => (
                <IlluminatedButton
                  key={cls}
                  label={cls.toUpperCase()}
                  size="xs"
                  color="green"
                  active={(ch.inputClass ?? "mic") === cls}
                  onClick={() => {
                    if (cls !== "mic" && ch.phantom48) {
                      updateBound({ inputClass: cls, phantom48: false });
                    } else {
                      updateBound({ inputClass: cls });
                    }
                  }}
                  title={`${cls.toUpperCase()} — ${cls === "mic" ? "balanced low-Z · 48 V capable · 1.2 kΩ" : cls === "line" ? "+4 dBu pro line · flat · 10 kΩ" : "Hi-Z instrument · cable model · 1 MΩ"}`}
                />
              ))}
            </div>
          </div>
          {/* hardware-style switch row — canonical order PAD · 48V · Ø */}
          <div className="flex items-center justify-between gap-3 px-1 pt-1 border-t border-[var(--console-border)]">
            <ToggleSwitch
              on={ch.pad}
              onToggle={(v) => updateBound({ pad: v })}
              label="PAD −20"
              color="amber"
            />
            <ToggleSwitch
              on={ch.phantom48}
              onToggle={(v) => setPhantom(ch.id, v)}
              label="48 V"
              color="red"
            />
            <ToggleSwitch
              on={ch.polarity}
              onToggle={(v) => updateBound({ polarity: v })}
              label="Ø INV"
              color="amber"
            />
          </div>
        </div>

        {/* signal-flow ribbon — live trace of the bound channel */}
        <SignalFlow ch={ch} onSelectWorkspace={setWorkspace} />
      </div>

      {/* ── input select rail — selecting an input binds the preamp to it ── */}
      <div className="h-8 px-2 flex items-center gap-1.5 border-t border-[var(--console-border)] overflow-x-auto console-scroll">
        <span className="console-label shrink-0 mr-1">INPUT SELECT</span>
        {channels.map((c) => {
          const isBound = c.id === ch.id;
          const isSelected = c.id === selectedId;
          return (
            <button
              key={c.id}
              onClick={() => {
                // an explicit pick on the preamp's own rail always rebinds —
                // unpin first so the surface follows this selection
                if (useConsole.getState().preampPinnedTo) togglePin();
                select(c.id);
              }}
              className={`shrink-0 h-6 px-2 rounded-sm border flex items-center gap-1.5 transition-colors duration-100 ${
                isBound ? "" : "hover:border-[var(--console-border-hi)]"
              }`}
              style={{
                borderColor: isBound ? c.color : "var(--console-border)",
                background: isBound ? `${c.color}18` : "transparent",
              }}
              title={
                isBound
                  ? `Bound — the preamp is on ${c.name}`
                  : `Select ${c.name} (${c.id.toUpperCase()}) — the preamp switches to this input's own settings`
              }
              aria-pressed={isBound}
              aria-label={`Bind preamp to ${c.name}`}
            >
              <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: c.color }} />
              <span className="text-[7px] console-num text-[var(--console-text-faint)] shrink-0">
                {c.id.replace("ch", "CH")}
              </span>
              <span
                className={`text-[9px] font-semibold truncate max-w-[92px] ${
                  isBound ? "" : "text-[var(--console-text-dim)]"
                }`}
                style={isBound ? { color: "var(--console-text)" } : undefined}
              >
                {c.name.toUpperCase()}
              </span>
              <LED on={c.source !== "open"} color={c.source === "live" ? "green" : "amber"} size={4} />
              {isSelected && !isBound && (
                <span className="text-[6px] tracking-widest text-[var(--console-text-faint)] shrink-0">SEL</span>
              )}
            </button>
          );
        })}
        <span className="flex-1" />
        <span className="text-[7px] tracking-wider text-[var(--console-text-faint)] whitespace-nowrap hidden xl:inline">
          ONE PREAMP · EVERY INPUT KEEPS ITS OWN SETTINGS · SELECTING AN INPUT SWITCHES THE SURFACE
        </span>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
/** Preamp output readouts — rAF-polled straight into the DOM, zero React churn. */
function InputReadout({ chId, active }: { chId: string; active: boolean }) {
  const rmsRef = useRef<HTMLSpanElement>(null);
  const peakRef = useRef<HTMLSpanElement>(null);
  const clipRef = useRef<HTMLSpanElement>(null);
  const coachRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let raf = 0;
    let alive = true;
    const clip = { until: 0, on: false };
    const loop = () => {
      if (!alive) return;
      const { peak, rms } = getEngine().getChannelInputLevel(chId);
      const rmsDb = lin2db(rms);
      const peakDb = lin2db(peak);
      if (peak >= 0.985) clip.until = performance.now() + 1500;
      clip.on = performance.now() < clip.until;

      if (rmsRef.current) rmsRef.current.textContent = fmtDb(rmsDb);
      if (peakRef.current) {
        peakRef.current.textContent = fmtDb(peakDb);
        peakRef.current.style.color = peakDb > -6 ? "var(--console-yellow)" : "var(--sig-green)";
      }
      if (clipRef.current) {
        clipRef.current.style.opacity = clip.on ? "1" : "0.15";
        clipRef.current.className = `text-[8px] font-bold tracking-widest ${clip.on ? "text-[var(--console-red)] console-blink" : "text-[var(--console-red)]"}`;
      }
      if (coachRef.current) {
        let text = "";
        let color = "var(--console-text-faint)";
        if (!active) {
          text = "NO INPUT — CHANNEL OPEN";
        } else if (rmsDb === -Infinity || rmsDb < -45) {
          text = "SILENT — CHECK SOURCE / 48 V";
        } else if (rmsDb < -24) {
          text = "LOW — RAISE GAIN";
          color = "var(--console-yellow)";
        } else if (rmsDb <= -14) {
          text = "NOMINAL — GAIN STAGED";
          color = "var(--console-green)";
        } else if (rmsDb <= -8) {
          text = "HOT — WATCH PEAKS";
          color = "var(--console-yellow)";
        } else {
          text = "TOO HOT — CUT GAIN / PAD IN";
          color = "var(--console-red)";
        }
        coachRef.current.textContent = text;
        coachRef.current.style.color = color;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [chId, active]);

  return (
    <div className="w-[168px] shrink-0 flex flex-col justify-center gap-1.5 px-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="console-label">PRE RMS</span>
        <span ref={rmsRef} className="console-num text-[13px] font-semibold text-[var(--sig-green)]" style={{ textShadow: "0 0 8px var(--sig-green-glow)" }}>
          -∞
        </span>
      </div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="console-label">PRE PEAK</span>
        <span ref={peakRef} className="console-num text-[13px] font-semibold text-[var(--sig-green)]">
          -∞
        </span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="console-label">CLIP</span>
        <span ref={clipRef} className="text-[8px] font-bold tracking-widest text-[var(--console-red)]" style={{ opacity: 0.15 }}>
          ●
        </span>
      </div>
      <div
        ref={coachRef}
        className="console-panel-inset h-6 px-2 flex items-center text-[8px] font-bold tracking-widest rounded-sm"
        title="Gain-staging coach — ride GAIN so PRE RMS sits near −18 dBFS with peaks below −6 dBFS"
      >
        NO INPUT — CHANNEL OPEN
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
/** Live gain-reduction segment for the DYN flow chip. */
function LiveGr({ chId, on }: { chId: string; on: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!on) return;
    let raf = 0;
    let alive = true;
    const loop = () => {
      if (!alive) return;
      const gr = getEngine().getChannelGr(chId);
      if (ref.current) ref.current.textContent = gr < -0.05 ? `${gr.toFixed(1)} GR` : "0.0 GR";
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [chId, on]);
  return <span ref={ref}>{on ? "0.0 GR" : "—"}</span>;
}

/** One stage of the signal-flow ribbon. */
function FlowChip({
  label,
  value,
  on,
  onClick,
  title,
}: {
  label: string;
  value: ReactNode;
  on: boolean;
  onClick?: () => void;
  title?: string;
}) {
  const clickable = !!onClick;
  return (
    <button
      onClick={onClick}
      disabled={!clickable}
      title={title}
      className={`h-8 px-2 rounded-sm border flex flex-col items-center justify-center gap-0 min-w-[52px] ${
        clickable ? "hover:border-[var(--console-amber-dim)] cursor-pointer" : "cursor-default"
      }`}
      style={{
        borderColor: on ? "var(--console-green-dim)" : "var(--console-border)",
        background: on ? "rgba(52, 209, 123, 0.07)" : "transparent",
      }}
    >
      <span className="text-[7px] tracking-widest text-[var(--console-text-faint)] leading-none">{label}</span>
      <span
        className={`console-num text-[9px] leading-tight ${on ? "text-[var(--console-green)]" : "text-[var(--console-text-dim)]"}`}
      >
        {value}
      </span>
    </button>
  );
}

/** The whole live channel trace: GAIN → PAD → SAT → Ø → HPF → PEQ → DYN → PAN → FADER → SENDS. */
function SignalFlow({ ch, onSelectWorkspace }: { ch: ChannelCfg; onSelectWorkspace: (w: "channel" | "dynamics") => void }) {
  const peqActive = ch.peqBands.filter((b) => b.on && (b.gain !== 0 || b.type.includes("pass") || b.type === "notch")).length;
  const sendsActive = Object.entries(ch.sends).filter(([id, v]) => id !== "MAIN" && v > -59).length;
  const effGain = ch.sourceLevel + (ch.pad ? -20 : 0);

  return (
    <div className="flex-1 min-w-0 flex flex-col justify-center gap-2 pl-1">
      <div className="flex items-center gap-2">
        <span className="console-label shrink-0">SIGNAL FLOW · {ch.id.toUpperCase()}</span>
        <span className="text-[7px] tracking-wider text-[var(--console-text-faint)] hidden xl:inline">
          LIVE VALUES — CLICK A STAGE TO OPEN ITS SURFACE
        </span>
      </div>
      <div className="flex items-center gap-1.5 flex-wrap">
        <FlowChip
          label="GAIN"
          value={fmtDb(effGain)}
          on={ch.source !== "open"}
          title="Preamp input stage — GAIN with PAD folded in (dB)"
        />
        <FlowChip label="PAD" value={ch.pad ? "−20" : "OFF"} on={ch.pad} title="Input pad — −20 dB ahead of the gain stage" />
        <FlowChip
          label="SAT"
          value={ch.driveDb > 0 ? `+${ch.driveDb.toFixed(1)}` : "OFF"}
          on={ch.driveDb > 0}
          title="Analog-style soft saturation — true tanh curve, unity-normalized"
        />
        <FlowChip label="Ø" value={ch.polarity ? "INV" : "0°"} on={ch.polarity} title="Polarity — 180° invert for phase alignment" />
        <FlowChip
          label="HPF"
          value={ch.hpfOn ? (ch.hpfFreq >= 1000 ? `${(ch.hpfFreq / 1000).toFixed(1)}k` : `${Math.round(ch.hpfFreq)}`) : "OFF"}
          on={ch.hpfOn}
          onClick={() => onSelectWorkspace("channel")}
          title="High-pass filter — open the channel surface"
        />
        <FlowChip
          label="PEQ"
          value={ch.peqOn ? `${peqActive}/4` : "OFF"}
          on={ch.peqOn && peqActive > 0}
          onClick={() => onSelectWorkspace("channel")}
          title="Parametric EQ — active band count; open the channel surface"
        />
        <FlowChip
          label="DYN"
          value={ch.compOn ? <LiveGr chId={ch.id} on={ch.compOn} /> : "OFF"}
          on={ch.compOn}
          onClick={() => onSelectWorkspace("dynamics")}
          title="Compressor — live gain reduction; open the dynamics surface"
        />
        <FlowChip
          label="PAN"
          value={Math.abs(ch.pan) < 0.02 ? "C" : `${ch.pan < 0 ? "L" : "R"}${Math.round(Math.abs(ch.pan) * 100)}`}
          on={Math.abs(ch.pan) >= 0.02}
          title="Pan position"
        />
        <FlowChip
          label="FADER"
          value={ch.fader <= -59.5 ? "-∞" : fmtDb(ch.fader)}
          on={ch.fader > -59.5}
          title="Channel fader — the mix level (on the strips below)"
        />
        <FlowChip
          label="SENDS"
          value={`${sendsActive}/${Math.max(0, Object.keys(ch.sends).filter((id) => id !== "MAIN").length)}`}
          on={sendsActive > 0}
          onClick={() => onSelectWorkspace("channel")}
          title="Active AUX sends; open the channel surface"
        />
      </div>
    </div>
  );
}

/** Unpinned-bound visual hint for the strips (exported for reuse). */
export function PreampPinHint() {
  const pinned = useConsole((s) => s.preampPinnedTo);
  if (!pinned) return null;
  return (
    <span className="flex items-center gap-1 text-[8px] font-bold tracking-widest text-[var(--console-yellow)]">
      <Lock size={9} /> PREAMP PINNED
    </span>
  );
}
