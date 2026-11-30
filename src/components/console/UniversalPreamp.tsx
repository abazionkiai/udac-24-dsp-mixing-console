"use client";
/**
 * ▸ UNIVERSAL PREAMP — THE ONE COMPLETE PRO INPUT STAGE.
 *
 * One preamp for the whole console, full-feature, shared by every input the
 * way a large-format digital surface works (the "selected channel takes over
 * the strip" law): the surface binds to the selected input and edits that
 * input's own stored settings — selecting a different input re-binds the
 * surface, nothing is duplicated per channel. PIN keeps the surface on one
 * input while selection moves elsewhere (wrong-channel-edit protection).
 *
 * Control law follows the canonical preamp signal path:
 *
 *   connector → CLASS (MIC/LINE/DI load model) → GAIN (PAD folded ahead)
 *   → TRIM → SATURATION (TUBE/TAPE/TRANS character) → Ø → CLIP GUARD
 *   → TIME ALIGN → HPF → LPF → [EQ/DYN/pan/fader/assigns downstream]
 *
 * Research-grounded feature set (Neve 1073 / API 512 / SSL SuperAnalogue /
 * Midas-X32 channel strip / Waves eMotion LV1 selected-channel band):
 *   · GAIN with −20 dB PAD ahead of the gain law (hardware switch behavior)
 *   · ±24 dB line TRIM after the gain stage
 *   · 48 V phantom (advisory in-browser — tracked + logged, gated to MIC)
 *   · Ø polarity invert
 *   · MIC / LINE / DI input class — modeled source load + gain law + 48 V gate
 *   · INSTRUMENT INPUT (DI) — the full Hi-Z experience, physics-exact: pickup
 *     model (series R+L of real single/humbucker/bass/active pickups), cable
 *     capacitance (~100 pF/m), variable Z-in (1M/470k/220k/47k "Z trick") and
 *     the loaded divider's exact RLC response — see the InstrumentPanel
 *   · DRIVE soft saturation with three character curves (odd, unity-slope)
 *   · CLIP GUARD — 20:1 analog-style safety limiter, true hard bypass
 *   · HPF + LPF sweepable conditioning filters
 *   · TIME ALIGN delay (0–200 ms)
 *   · PRE OUT gain-staging meter (post gain+pad+class+trim+sat+Ø+guard)
 *   · live signal-flow ribbon with real values, stages open their surfaces
 */
import { useEffect, useRef, type ReactNode } from "react";
import { Lock, Radio } from "lucide-react";
import { getEngine } from "@/lib/engine/client";
import { INST_Z_OPTIONS, INST_PICKUP_MODELS, computeInstLoad, DI_INPUT_Z, DI_NOTCH_DB_MATRIX, DI_PRIMARY_L_H } from "@/lib/engine/types";
import { useConsole } from "@/store/consoleStore";
import type { ChannelCfg } from "@/lib/consoleTypes";
import { Fader, Knob, LevelMeter, IlluminatedButton, ToggleSwitch, LED } from "@/components/console/controls";

const lin2db = (v: number) => (v > 1e-6 ? 20 * Math.log10(v) : -Infinity);
const fmtDb = (v: number) => (v === -Infinity || !Number.isFinite(v) ? "-∞" : v.toFixed(1));

const GAIN_TICKS = [-60, -48, -36, -24, -18, -12, -6, 0];

/** modeled input impedance per class (display) */
const CLASS_Z: Record<ChannelCfg["inputClass"], string> = { mic: "1.2 kΩ", line: "10 kΩ", di: "1 MΩ" };
/** gain-staging target per class (dBFS RMS at the PRE OUT tap) */
const CLASS_TARGET: Record<ChannelCfg["inputClass"], number> = { mic: -18, line: -18, di: -20 };
const CLASS_NOTE: Record<ChannelCfg["inputClass"], string> = {
  mic: "BALANCED LOW-Z · 48 V CAPABLE",
  line: "+4 dBu PRO LINE · FLAT",
  di: "Hi-Z INSTRUMENT · PICKUP + CABLE + Z-IN MODEL",
};

const CHARS: { id: ChannelCfg["driveChar"]; label: string; note: string }[] = [
  { id: "tube", label: "TUBE", note: "tanh soft clip — harmonics build early" },
  { id: "tape", label: "TAPE", note: "soft shoulder — gentlest transition" },
  { id: "trans", label: "TRANS", note: "iron cubic knee — fast bend" },
];

const PICKUP_LABELS: Record<ChannelCfg["instPickup"], string> = {
  single: "SINGLE COIL",
  humbucker: "HUMBUCKER",
  bass: "P-BASS",
  active: "ACTIVE",
  flat: "FLAT",
};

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

export default function UniversalPreamp() {
  const channels = useConsole((s) => s.channels);
  const selectedId = useConsole((s) => s.selectedChannel);
  const pinnedTo = useConsole((s) => s.preampPinnedTo);
  const togglePin = useConsole((s) => s.togglePreampPin);
  const update = useConsole((s) => s.updateChannel);
  const setPhantom = useConsole((s) => s.setChannelPhantom);
  const setWorkspace = useConsole((s) => s.setWorkspace);
  const pushLog = useConsole((s) => s.pushLog);

  const boundId = pinnedTo ?? selectedId;
  const ch = channels.find((c) => c.id === boundId) ?? channels[0];
  const pinned = !!pinnedTo && channels.some((c) => c.id === pinnedTo);

  if (!ch) {
    return (
      <section className="module h-24 flex items-center justify-center" aria-label="Universal preamp">
        <span className="console-label">PREAMP STANDING BY — ADD OR SCAN AN INPUT ABOVE</span>
      </section>
    );
  }

  const updateBound = (patch: Partial<ChannelCfg>) => update(ch.id, patch);
  const tag = sourceTag(ch);
  const isMic = ch.inputClass === "mic";
  const diActive = ch.inputClass === "di" && ch.diOn === true;
  // 48 V law — MIC inputs carry phantom. A DI-fed instrument input is a MIC
  // input downstream of the box: the console jack sees the DI's balanced
  // output, so phantom is legal there too — it POWERS active DIs and is
  // blocked by the passive transformer (real-world law). A raw INST jack
  // (DI out) never carries phantom.
  const phantomUsable = ch.source === "live" && (isMic || diActive);

  /** input class switch — gates 48 V off when leaving a phantom-legal input */
  const setClass = (cls: ChannelCfg["inputClass"]) => {
    if (cls === ch.inputClass) return;
    const diProtected = cls === "di" && ch.diOn === true;
    if (cls !== "mic" && !diProtected && ch.phantom48) {
      updateBound({ inputClass: cls, phantom48: false });
      pushLog(
        "warn",
        "preamp",
        `${ch.id.toUpperCase()} — 48 V released automatically: ${
          cls === "di" ? "a raw INST jack never carries phantom (engage the DI BOX to make it a DI-fed MIC input)" : `${cls.toUpperCase()} inputs never carry phantom power`
        }`
      );
    } else {
      updateBound({ inputClass: cls });
      pushLog(
        "info",
        "preamp",
        `${ch.id.toUpperCase()} input class ${cls.toUpperCase()} — load ${CLASS_Z[cls]} · ${CLASS_NOTE[cls]}`
      );
    }
  };

  return (
    <section
      className="module console-texture flex flex-col"
      role="region"
      aria-label="Universal preamp — the shared pro input stage"
    >
      {/* ── binding header — whose preamp is on the surface ─────────────── */}
      <div className="h-8 px-3 flex items-center gap-3 border-b border-[var(--console-border)] shrink-0">
        <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-amber)] whitespace-nowrap">
          PREAMP · UNIVERSAL INPUT STAGE
        </span>

        <div
          className="flex items-center gap-2 h-6 px-2.5 rounded-sm border whitespace-nowrap"
          style={{ borderColor: ch.color, background: `${ch.color}14`, color: ch.color }}
          title={
            pinned
              ? `Pinned — the preamp stays on ${ch.name} while you select other channels`
              : `The preamp surface is bound to ${ch.name} (${ch.id.toUpperCase()}) — it follows input selection`
          }
        >
          <span className="text-[10px] font-bold tracking-wider">
            {pinned ? "PINNED" : "PREAMP →"} {ch.id.replace("ch", "CH ").toUpperCase()} · {ch.name.toUpperCase()}
          </span>
          {ch.source !== "open" && (
            <span className="text-[8px] tracking-widest opacity-80">{tag.label}</span>
          )}
        </div>

        <IlluminatedButton
          label={pinned ? "PINNED" : "PIN"}
          size="xs"
          color="yellow"
          active={pinned}
          onClick={togglePin}
          title={
            pinned
              ? "UNPIN — the preamp follows input selection again"
              : "PIN the preamp to this input — selecting other channels will not rebind it (wrong-channel-edit protection)"
          }
        />

        {/* 48 V state lamp — advisory, never a fake DSP claim */}
        <div
          className="flex items-center gap-1.5 h-6 px-2 rounded-sm border border-[var(--console-border)] whitespace-nowrap"
          title={
            phantomUsable
              ? "48 V phantom state. Browsers cannot switch hardware phantom power — enable it on your audio interface for condenser microphones. The state is tracked and logged as an operating reminder."
              : "48 V exists only on MIC-class inputs carrying a live capture."
          }
        >
          <LED on={ch.phantom48} color="red" size={5} />
          <span
            className={`text-[8px] font-bold tracking-widest ${
              ch.phantom48 ? "text-[var(--console-red)]" : "text-[var(--console-text-faint)]"
            }`}
          >
            48V
          </span>
        </div>

        <div
          className="hidden min-[1700px]:flex items-center gap-1.5 h-6 px-2 rounded-sm border border-[var(--console-border)] whitespace-nowrap"
          title="All live captures are opened with echo cancellation, noise suppression and auto gain control DISABLED — the raw, honest input reaches the preamp like a real line/mic feed."
        >
          <LED on={ch.source === "live"} color="green" size={5} />
          <span className="text-[8px] font-bold tracking-widest text-[var(--console-text-dim)]">RAW CAPTURE</span>
        </div>

        <div className="flex-1" />

        <div
          className="flex items-center gap-1.5 whitespace-nowrap"
          title={`Gain-staging law — ride GAIN for ${CLASS_TARGET[ch.inputClass]} dBFS RMS at the PRE OUT meter; keep peaks below −6 dBFS`}
        >
          <Radio size={10} className="text-[var(--console-green)]" />
          <span className="text-[8px] tracking-widest text-[var(--console-text-dim)]">
            TARGET {CLASS_TARGET[ch.inputClass]} dBFS RMS
          </span>
        </div>
      </div>

      {/* ── the surface — every pro stage, labeled, room to operate ─────── */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[auto_auto_150px_minmax(0,1fr)] xl:grid-cols-[auto_auto_150px_minmax(0,1fr)_176px] gap-3 p-2 items-stretch">
        {/* GAIN — the preamp's own long-throw control */}
        <div className="flex flex-col items-center justify-center shrink-0">
          <Fader
            value={ch.sourceLevel}
            min={-60}
            max={0}
            height={204}
            width={48}
            defaultValue={-12}
            color={ch.color}
            ticks={GAIN_TICKS}
            onChange={(v) => updateBound({ sourceLevel: v })}
            label="GAIN"
          />
          <span className="text-[7px] tracking-widest text-[var(--console-text-faint)] mt-1 text-center">
            INPUT STAGE · dB {ch.pad ? "· PAD −20 IN" : ""}
          </span>
        </div>

        {/* PRE OUT meter — the gain-staging tap */}
        <div className="flex flex-col items-center justify-center shrink-0">
          <LevelMeter
            getLevel={() => getEngine().getChannelInputLevel(ch.id)}
            width={12}
            height={204}
            segments={18}
            showHold
            label="PRE OUT"
          />
        </div>

        {/* numeric readouts + gain-staging coach */}
        <PreReadout chId={ch.id} active={ch.source !== "open"} />

        {/* stage controls — the conditioning knobs */}
        <div className="min-w-0 flex flex-col justify-center gap-2.5 px-3 border-x border-[var(--console-border)]">
          <div className="flex flex-wrap items-start justify-center gap-x-3 gap-y-2">
            <Knob
              size="md"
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
              size="md"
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
                title="High-pass filter — rumble and stage rumble cut ahead of the EQ"
              />
              <Knob
                size="md"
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
                title="Low-pass filter — hiss / RF ceiling above the program band"
              />
              <Knob
                size="md"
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
              size="md"
              label="TIME ALIGN"
              unit="ms"
              value={ch.delayMs}
              min={0}
              max={200}
              defaultValue={0}
              onChange={(v) => updateBound({ delayMs: Math.round(v) })}
              fmt={(v) => (v <= 0 ? "0" : v.toFixed(0))}
            />
          </div>

          {/* character + clip guard — the saturation stage's pro controls */}
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1.5 border-t border-[var(--console-border)]">
            <div className="flex items-center gap-1.5">
              <span className="console-label" title="Saturation character — knee shape and harmonic balance of the DRIVE stage">
                CHARACTER
              </span>
              {CHARS.map((c) => (
                <IlluminatedButton
                  key={c.id}
                  label={c.label}
                  size="xs"
                  color="amber"
                  active={ch.driveChar === c.id}
                  onClick={() => updateBound({ driveChar: c.id })}
                  title={c.note}
                />
              ))}
            </div>
            <IlluminatedButton
              label="CLIP GUARD"
              size="xs"
              color="yellow"
              active={ch.clipGuard}
              onClick={() => updateBound({ clipGuard: !ch.clipGuard })}
              title="Analog-style peak protection — 20:1 limiter at −1 dBFS on the preamp output. True hard bypass when off (zero added latency)."
            />
          </div>
        </div>

        {/* hardware switch column — the connector end of the preamp */}
        <div className="hidden xl:flex flex-col justify-center gap-2.5 shrink-0">
          <div className="flex flex-col gap-2 px-1">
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
              disabled={!phantomUsable}
            />
            <ToggleSwitch
              on={ch.polarity}
              onToggle={(v) => updateBound({ polarity: v })}
              label="Ø INV"
              color="amber"
            />
          </div>

          {/* input class — MIC / LINE / DI with the modeled load */}
          <div className="flex flex-col gap-1 px-1 pt-1.5 border-t border-[var(--console-border)]">
            <span className="console-label" title="Input class — modeled source load, gain law and 48 V gating">
              INPUT CLASS
            </span>
            <div className="flex gap-1">
              {(["mic", "line", "di"] as const).map((cls) => (
                <IlluminatedButton
                  key={cls}
                  label={cls.toUpperCase()}
                  size="xs"
                  color="green"
                  active={ch.inputClass === cls}
                  onClick={() => setClass(cls)}
                  title={`${cls.toUpperCase()} — ${CLASS_NOTE[cls]} · load ${CLASS_Z[cls]}`}
                />
              ))}
            </div>
            <div className="flex items-center justify-between px-0.5 pt-0.5">
              <span className="console-label" style={{ fontSize: 7 }}>
                Z IN
              </span>
              <span className="console-num text-[9px] text-[var(--sig-cyan)]">{CLASS_Z[ch.inputClass]}</span>
            </div>
          </div>
        </div>
      </div>

      {/* ── instrument input (Hi-Z) — the DI experience, only when class = DI ── */}
      {ch.inputClass === "di" && <InstrumentPanel ch={ch} updateBound={updateBound} />}

      {/* ── DI BOX — the direct injection stage, ahead of the preamp ────── */}
      {ch.inputClass === "di" && <DiBoxPanel ch={ch} updateBound={updateBound} />}

      {/* ── signal-flow ribbon — live trace of the bound channel ────────── */}
      <FlowRibbon ch={ch} onSelectWorkspace={setWorkspace} />
    </section>
  );
}

// ---------------------------------------------------------------------------
/**
 * ▸ INSTRUMENT INPUT (Hi-Z) — the real-world DI experience, achieved digitally.
 *
 * Research-grounded on how a pro instrument input works in the physical world
 * (Focusrite ISA variable-Z, UA 610's 2.2 MΩ Hi-Z, SSL Big Six / Audient iD
 * JFET instrument inputs, Radial's pickup-load controls) and how each part is
 * modeled here with the exact network math:
 *
 *   PHYSICAL WORLD                      DIGITAL MODEL
 *   ─────────────────────────────────   ─────────────────────────────────────
 *   guitar → 1/4" TS → interface's      bind the interface input to this
 *   INST / Hi-Z jack                    channel (HARDWARE INPUT picker below)
 *   pickup = inductive R+L source       PICKUP models — series R+L of real
 *                                       single-coil / humbucker / bass pickups
 *   cable capacitance ~100 pF/m         CABLE knob, 0–12 m → pF
 *   input impedance: 1M / 470k / 220k   Z IN buttons — the "Z trick": each
 *   / 47k (variable-Z inputs)           load damps the pickup resonance
 *   loaded divider = RLC lowpass        computeInstLoad() → the exact biquad
 *   gain-staging at instrument level    −20 dBFS RMS target on the PRE OUT
 *
 * The honest split: a browser cannot switch hardware impedance or supply a
 * Hi-Z jack — the operator plugs into the interface's INST jack and binds
 * that input here; the console then models the whole connector network so
 * the loading, resonance and cable tone behave exactly like the real input.
 */
function InstrumentPanel({
  ch,
  updateBound,
}: {
  ch: ChannelCfg;
  updateBound: (patch: Partial<ChannelCfg>) => void;
}) {
  const availableInputs = useConsole((s) => s.availableInputs);
  const inputPermission = useConsole((s) => s.inputPermission);
  const engineStarted = useConsole((s) => s.engineStarted);
  const assignChannelInput = useConsole((s) => s.assignChannelInput);
  const refreshInputs = useConsole((s) => s.refreshInputs);
  const pushLog = useConsole((s) => s.pushLog);

  const load = computeInstLoad(
    ch.instPickup,
    ch.instCablePf,
    ch.diOn ? DI_INPUT_Z[ch.diType === "active" ? "active" : "passive"] : ch.instZ
  );
  const zNote = INST_Z_OPTIONS.find((o) => o.z === ch.instZ)?.note ?? "";
  const pickupNote = INST_PICKUP_MODELS[ch.instPickup]?.note ?? "";

  const setZ = (z: ChannelCfg["instZ"]) => {
    if (z === ch.instZ) return;
    updateBound({ instZ: z });
    const l = computeInstLoad(ch.instPickup, ch.instCablePf, z);
    pushLog(
      "info",
      "preamp",
      `${ch.id.toUpperCase()} instrument input Z → ${z >= 1e6 ? "1 MΩ" : `${z / 1000} kΩ`} (${zNote}) — network ${
        l.flat ? "flat (load-immune)" : `resonance ${(l.f0 / 1000).toFixed(2)} kHz · Q ${l.q.toFixed(2)} · peak +${l.peakDb.toFixed(1)} dB`
      }`
    );
  };

  return (
    <div
      className="border-t border-[var(--console-border)] bg-[var(--console-panel-2)]/40 px-3 py-1 flex flex-col gap-1 shrink-0"
      role="group"
      aria-label="Instrument input — Hi-Z DI stage"
    >
      {/* panel header */}
      <div className="flex items-center gap-2.5 flex-wrap">
        <span className="text-[10px] font-bold tracking-[0.14em] text-[var(--sig-cyan)] whitespace-nowrap">
          INSTRUMENT INPUT · Hi-Z / DI
        </span>
        <span className="text-[8px] tracking-widest text-[var(--console-text-faint)] hidden md:inline whitespace-nowrap">
          PICKUP + CABLE + Z-IN NETWORK — PHYSICS-EXACT, LIKE THE REAL INSTRUMENT JACK
        </span>
        <div className="flex-1" />
        <div
          className="flex items-center gap-1.5 h-5 px-2 rounded-sm border border-[var(--console-border)] whitespace-nowrap"
          title={
            ch.diOn
              ? "DI in circuit — the console jack sees the DI's balanced mic-level output: 48 V is legal here. It POWERS an active DI; the passive transformer blocks it (real-world law)"
              : "Instrument inputs never carry phantom power — hardware law, enforced by the class switch. Engage the DI BOX to make this a DI-fed MIC input"
          }
        >
          <LED on={ch.diOn ? ch.phantom48 : false} color="red" size={4} />
          <span className="text-[7px] font-bold tracking-widest text-[var(--console-text-faint)]">
            {ch.diOn ? (ch.phantom48 ? "48V ON · DI-FED" : "48V READY · DI-FED") : "48V OFF · INST"}
          </span>
        </div>
        <div
          className="flex items-center gap-1.5 h-5 px-2 rounded-sm border border-[var(--console-border)] whitespace-nowrap"
          title="Gain staging for instrument level — ride GAIN for ≈ −20 dBFS RMS on the PRE OUT meter"
        >
          <Radio size={9} className="text-[var(--console-green)]" />
          <span className="text-[7px] tracking-widest text-[var(--console-text-dim)]">TARGET −20 dBFS RMS</span>
        </div>
      </div>

      {/* controls row */}
      <div className="flex items-start gap-3 flex-wrap">
        {/* Z IN — the variable impedance "Z trick" */}
        <div className="flex flex-col gap-1 min-w-[168px]">
          <span className="console-label" title="Input impedance — loading a passive pickup damps its resonance: the classic variable-Z trick (ISA / UA 610 / Radial)">
            Z IN · LOAD {ch.diOn && "· DI RULES"}
          </span>
          <div className={`grid grid-cols-2 gap-1 ${ch.diOn ? "opacity-40" : ""}`}>
            {INST_Z_OPTIONS.map((o) => (
              <IlluminatedButton
                key={o.z}
                label={o.label}
                size="xs"
                color="green"
                active={!ch.diOn && ch.instZ === o.z}
                onClick={() => setZ(o.z)}
                title={`${o.note} — ${o.label}Ω input load on the modeled pickup network${ch.diOn ? " (applies when the DI is OUT — while the DI is in circuit its own input Z rules)" : ""}`}
              />
            ))}
          </div>
          <span className="text-[7px] tracking-wider text-[var(--console-text-faint)] truncate" title={zNote}>
            {ch.diOn
              ? `DI INPUT Z ${DI_INPUT_Z[ch.diType === "active" ? "active" : "passive"] / 1000}k — THE BOX LOADS THE PICKUP`
              : zNote.toUpperCase()}
          </span>
        </div>

        {/* PICKUP model */}
        <div className="flex flex-col gap-1 min-w-[196px]">
          <span className="console-label" title="Modeled instrument source — series resistance + inductance of real magnetic pickups. ACTIVE = buffered low-Z (load-immune). FLAT = honest, no model.">
            PICKUP MODEL
          </span>
          <div className="grid grid-cols-3 gap-1">
            {(["single", "humbucker", "bass", "active", "flat"] as const).map((p) => (
              <IlluminatedButton
                key={p}
                label={p === "single" ? "SINGLE" : p === "humbucker" ? "HUMBR" : p.toUpperCase()}
                size="xs"
                color="amber"
                active={ch.instPickup === p}
                onClick={() => updateBound({ instPickup: p })}
                title={INST_PICKUP_MODELS[p].note}
              />
            ))}
          </div>
          <span className="text-[7px] tracking-wider text-[var(--console-text-faint)] truncate" title={pickupNote}>
            {pickupNote.toUpperCase()}
          </span>
        </div>

        {/* CABLE — the capacitance model */}
        <div className="flex flex-col items-center gap-1">
          <Knob
            size="md"
            label="CABLE"
            unit="m"
            value={ch.instCablePf / 100}
            min={0}
            max={12}
            step={0.5}
            defaultValue={3}
            onChange={(v) => updateBound({ instCablePf: Math.round(v * 100) })}
            fmt={(v) => v.toFixed(1)}
            title="Instrument cable length — ~100 pF per metre. With the pickup inductance it sets the resonant corner: longer cable = darker, exactly like the physical world"
          />
          <span className="text-[7px] tracking-widest text-[var(--console-text-faint)]">
            {ch.instCablePf} pF CAP
          </span>
        </div>

        {/* computed network readouts */}
        <div className="flex flex-col gap-1 min-w-[172px] console-panel-inset px-2 py-1.5">
          <span className="console-label" title="The solved pickup + cable + Z-in network — the response the preamp applies at the connector">
            LOAD RESPONSE
          </span>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[7px] tracking-widest text-[var(--console-text-faint)]">RES FREQ</span>
            <span className="console-num text-[10px] text-[var(--sig-green)]">
              {load.flat ? "FLAT" : load.f0 >= 1000 ? `${(load.f0 / 1000).toFixed(2)} kHz` : `${Math.round(load.f0)} Hz`}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[7px] tracking-widest text-[var(--console-text-faint)]">RES PEAK</span>
            <span
              className={`console-num text-[10px] ${load.peakDb > 0.05 ? "text-[var(--console-yellow)]" : "text-[var(--console-text-dim)]"}`}
            >
              {load.peakDb > 0.05 ? `+${load.peakDb.toFixed(1)} dB` : "—"}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[7px] tracking-widest text-[var(--console-text-faint)]">LEVEL LOSS</span>
            <span className="console-num text-[10px] text-[var(--console-text-dim)]">
              {load.makeupDb < -0.05 ? `${load.makeupDb.toFixed(1)} dB` : "0.0 dB"}
            </span>
          </div>
        </div>

        {/* HARDWARE INPUT — the real-world hookup half of the experience */}
        <div className="flex flex-col gap-1 flex-1 min-w-[228px]">
          <span className="console-label" title="The physical half of the instrument input: bind the interface's INST/Hi-Z capture to this channel">
            HARDWARE INPUT · BIND
          </span>
          <div className="flex items-center gap-1.5">
            <LED
              on={ch.source === "live"}
              color="green"
              size={5}
              title={ch.source === "live" ? `Live capture bound: ${ch.inputLabel ?? ""}` : "No hardware input bound"}
            />
            <select
              value={ch.inputDeviceId ?? ""}
              onChange={(e) => void assignChannelInput(ch.id, e.target.value || null)}
              className="flex-1 min-w-0 h-6 px-1.5 rounded-sm border border-[var(--console-border)] bg-[var(--console-panel)] console-num text-[9px] text-[var(--console-text)] truncate"
              title="Bind the hardware input your instrument is plugged into — 1/4-inch TS into the interface's INST / Hi-Z jack, then select it here"
            >
              <option value="">OPEN — NO HARDWARE INPUT</option>
              {availableInputs.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </option>
              ))}
            </select>
            {availableInputs.length === 0 && (
              <button
                className="bezel-btn go shrink-0"
                onClick={() => void refreshInputs(true)}
                title="Enumerate the hardware input devices (needs the engine started + capture permission granted)"
              >
                SYNC INPUTS
              </button>
            )}
          </div>
          <span className="text-[7px] tracking-wider text-[var(--console-text-faint)] leading-relaxed">
            GUITAR / BASS → 1/4&rdquo; TS → THE INTERFACE&rsquo;S INST / Hi-Z JACK → BIND THAT INPUT HERE
            {!engineStarted && " · START THE ENGINE TO SCAN"}
            {engineStarted && inputPermission !== "granted" && availableInputs.length === 0 && " · GRANT CAPTURE ACCESS"}
          </span>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
/**
 * ▸DI BOX — the direct injection stage, real-world exact.
 *
 * One DI per instrument channel, living in the shared preamp surface and
 * editing the bound input's own settings (the selected-channel law — nothing
 * is duplicated per channel). Research-grounded on the real boxes (Radial
 * JDI/J48, Countryman Type 85, Klark Teknik DN-100):
 *
 *   PHYSICAL WORLD                      DIGITAL MODEL
 *   ─────────────────────────────────   ─────────────────────────────────────
 *   Hi-Z IN jack (1 M active / 140 k    pickup network re-solves with the
 *   passive reflected primary)          DI's own input Z (Z trick above dims)
 *   input pad 0 / −15 / −30 dB          diPad gain ahead of the conversion
 *   transformer: galvanic isolation,    diDc DC-block (f₋₃dB = Z_s/2πLp, the
 *   DC blocked, saturates when hot      real primary-inductance law) + diSat
 *                                        iron curve (passive only; clean JFET
 *                                        on active)
 *   active buffer: 48 V phantom or      flat path; PWR chip shows 48 V when
 *   internal 9 V battery                phantom is on, else the battery
 *   REAL TRANSFORMER ISOLATION: iron    notch depth per topology matrix —
 *   blocks common-mode hum BY PHYSICS   passive GND −18 dB (CMRR floor),
 *   even at GND; LIFT = total; active   passive LIFT −30 (total galvanic),
 *   GND passes it, LIFT breaks loop     active GND −6, active LIFT −24
 *   GROUND-LOOP TEST: inject the real   synthesized mains stack at the source
 *   hum and hear the isolation law      point (ahead of the DI) — proof mode
 *   THRU jack → the player's amp        patchable output source THRU:chId
 *   balanced MIC-LEVEL out → preamp     channel becomes a DI-fed MIC input
 *
 * Signal position (the reason this sits here and not elsewhere):
 *   GUITAR → [PICKUP NETWORK] → [DI: PAD → IRON → LIFT] → [PREAMP GAIN] → …
 *                                └→ THRU (pre-DI) → OUTPUT PATCH → REAL AMP
 * The box is physically AHEAD of the preamp gain, so console gain never
 * changes how hard the transformer is driven — only the source level and
 * the DI pad do, exactly like an external box on the stage floor.
 */
function DiBoxPanel({
  ch,
  updateBound,
}: {
  ch: ChannelCfg;
  updateBound: (patch: Partial<ChannelCfg>) => void;
}) {
  const pushLog = useConsole((s) => s.pushLog);
  const on = ch.diOn === true;
  const active = ch.diType === "active";
  const lift = ch.diLift !== false;
  const inZ = DI_INPUT_Z[active ? "active" : "passive"];

  const toggleDi = () => {
    const next = !on;
    updateBound({ diOn: next });
    pushLog(
      "info",
      "preamp",
      next
        ? `${ch.id.toUpperCase()} DI box IN — ${active ? "active JFET buffer · 1 MΩ load · powered from 48 V when present" : "passive transformer · 140 kΩ load · REAL GALVANIC ISOLATION (iron CMRR even at GND, 48 V immune)"}, ground ${lift ? "LIFTED" : "connected"} — the channel input is now a DI-fed MIC input`
        : `${ch.id.toUpperCase()} DI box OUT — the instrument feeds the console's INST jack directly (${ch.instZ >= 1e6 ? "1 MΩ" : `${ch.instZ / 1000} kΩ`} load, no isolation)`
    );
  };

  const setType = (t: ChannelCfg["diType"]) => {
    if (t === ch.diType) return;
    updateBound({ diType: t });
    pushLog(
      "info",
      "preamp",
      `${ch.id.toUpperCase()} DI type → ${t === "active" ? "ACTIVE — JFET buffer, 1 MΩ load, clean headroom, 48 V phantom or 9 V powered" : "PASSIVE — transformer isolation, 140 kΩ load, iron saturates when hot, no power needed"}`
    );
  };

  const setPad = (db: ChannelCfg["diPadDb"]) => {
    if (db === ch.diPadDb) return;
    updateBound({ diPadDb: db });
    pushLog(
      "info",
      "preamp",
      db === 0
        ? `${ch.id.toUpperCase()} DI pad OUT — full level hits the conversion stage`
        : `${ch.id.toUpperCase()} DI pad −${db} dB in — protecting the ${active ? "buffer headroom" : "transformer iron"} from a hot source; make the level back up at GAIN`
    );
  };

  const setLift = (l: boolean) => {
    if (l === lift) return;
    updateBound({ diLift: l });
    pushLog(
      l ? "info" : "warn",
      "preamp",
      l
        ? active
          ? `${ch.id.toUpperCase()} ground LIFT — pin 1 opens, the hum loop is broken: the ${ch.diMainsHz} Hz mains stack (7 harmonics) drops ${DI_NOTCH_DB_MATRIX.active.lift} dB. Ground-referenced electronics keep a small residual (−24 dB, the honest active-DI law).`
          : `${ch.id.toUpperCase()} ground LIFT — TOTAL galvanic isolation: the loop itself is broken AND the transformer iron stands in the way — ${DI_NOTCH_DB_MATRIX.passive.lift} dB on the ${ch.diMainsHz} Hz mains stack. Real DSP: an interface with an actual ground-loop hum comes up clean.`
        : active
          ? `${ch.id.toUpperCase()} ground CONNECTED — the active DI's ground-referenced input lets the loop's hum ride in (only ${DI_NOTCH_DB_MATRIX.active.gnd} dB of differential rejection). LIFT the ground to break the loop.`
          : `${ch.id.toUpperCase()} ground CONNECTED — pin-1 continuity restored, but the transformer's iron CMRR still holds the hum down ${DI_NOTCH_DB_MATRIX.passive.gnd} dB (the physics of galvanic isolation: no electrical path crosses the iron). LIFT for total isolation.`
    );
  };

  const setMains = (hz: 50 | 60) => {
    if (hz === ch.diMainsHz) return;
    updateBound({ diMainsHz: hz });
    pushLog(
      "info",
      "preamp",
      `${ch.id.toUpperCase()} DI mains reference → ${hz} Hz — the lift notch stack now targets ${hz}, ${hz * 2}, ${hz * 3} … ${hz * 7} Hz`
    );
  };

  const setHumTest = (v: boolean) => {
    if (v === (ch.diHumTest === true)) return;
    updateBound({ diHumTest: v });
    pushLog(
      "info",
      "preamp",
      v
        ? `${ch.id.toUpperCase()} GROUND-LOOP TEST — a synthesized ${ch.diMainsHz} Hz mains hum stack (fundamental + 6 harmonics, drifting like a real loop) is injected at the source point, ahead of the DI. Hear the isolation law: DI OUT = raw buzz · ${on ? (active ? "ACTIVE + GND = buzz · ACTIVE + LIFT = clean" : "PASSIVE + GND = iron CMRR keeps it down · PASSIVE + LIFT = silence") : "engage the DI to hear it work"}.`
        : `${ch.id.toUpperCase()} ground-loop test off — hum stack removed`
    );
  };

  const setThru = (v: boolean) => {
    if (v === (ch.diThruOn === true)) return;
    updateBound({ diThruOn: v });
    pushLog(
      "info",
      "preamp",
      v
        ? `${ch.id.toUpperCase()} THRU jack connected — the pre-DI instrument feed is live as output source "THRU:${ch.id.toUpperCase()}" (patch it to a hardware output in OUTPUTS to drive a real amp / reamp rig)`
        : `${ch.id.toUpperCase()} THRU jack disconnected`
    );
  };

  return (
    <div
      className="border-t border-[var(--console-border)] bg-[var(--console-panel-2)]/40 px-3 py-1.5 flex flex-col gap-1.5 shrink-0"
      role="group"
      aria-label="DI box — direct injection stage"
    >
      {/* header */}
      <div className="flex items-center gap-2.5 flex-wrap">
        <span className="text-[10px] font-bold tracking-[0.14em] text-[var(--sig-cyan)] whitespace-nowrap">
          DI BOX · DIRECT INJECTION
        </span>
        <span className="text-[8px] tracking-widest text-[var(--console-text-faint)] hidden md:inline whitespace-nowrap">
          {active
            ? "JFET BUFFER · LIFT BREAKS THE LOOP · AHEAD OF THE PREAMP"
            : "REAL TRANSFORMER ISOLATION — IRON CMRR EVEN AT GND · TOTAL AT LIFT · AHEAD OF THE PREAMP"}
        </span>
        <div className="flex-1" />
        {on && (
          <div
            className="flex items-center gap-1.5 h-5 px-2 rounded-sm border whitespace-nowrap"
            style={{
              borderColor: !active || lift ? "var(--sig-cyan-dim)" : "var(--console-border)",
              background: active && !lift ? "transparent" : "rgba(45,212,191,0.07)",
            }}
            title={
              active
                ? lift
                  ? `ISOLATION −24 dB — pin 1 open: the loop is broken, the ${ch.diMainsHz} Hz mains stack (7 harmonics) notches out. Ground-referenced electronics keep a small residual (the honest active-DI law).`
                  : `ISOLATION −6 dB only — the active DI's ground-referenced input lets a ground loop ride in. LIFT the ground to break the loop.`
                : lift
                  ? `TOTAL GALVANIC ISOLATION −30 dB — the loop itself is broken AND the transformer iron stands in the way: no electrical path crosses to the secondary, DC is blocked, the ${ch.diMainsHz} Hz mains stack (7 harmonics) is notched out. If your interface has a real ground-loop hum, this is where it dies.`
                  : `IRON CMRR −18 dB — the transformer blocks shield-borne hum BY PHYSICS even with pin 1 tied (galvanic isolation: only the magnetic coupling the music rides on crosses the iron). LIFT for total isolation (−30 dB).`
            }
          >
            <LED on={lift || !active} color={active ? "green" : "cyan"} size={4} />
            <span className="text-[7px] font-bold tracking-widest text-[var(--sig-cyan)]">
              ISO{" "}
              {active
                ? lift
                  ? `LOOP BROKEN ${DI_NOTCH_DB_MATRIX.active.lift} dB`
                  : `GND-REF ${DI_NOTCH_DB_MATRIX.active.gnd} dB`
                : lift
                  ? `GALVANIC ${DI_NOTCH_DB_MATRIX.passive.lift} dB`
                  : `IRON CMRR ${DI_NOTCH_DB_MATRIX.passive.gnd} dB`}
            </span>
          </div>
        )}
        {on && (
          <div
            className="flex items-center gap-1.5 h-5 px-2 rounded-sm border border-[var(--console-border)] whitespace-nowrap"
            title={
              active
                ? ch.phantom48
                  ? "Power source: 48 V phantom from the console's mic input — the pro way to run an active DI (J48 / Type 85 law)"
                  : "Power source: internal 9 V battery. Turn 48 V on at the preamp to run it from phantom instead."
                : "The passive transformer needs no power — and blocks phantom DC by design (48 V safe)"
            }
          >
            <LED on={active} color={active ? "green" : "amber"} size={4} />
            <span className="text-[7px] font-bold tracking-widest text-[var(--console-text-faint)]">
              PWR {active ? (ch.phantom48 ? "48V" : "9V BATT") : "IRON · 48V SAFE"}
            </span>
          </div>
        )}
        {on && (
          <div
            className="flex items-center gap-1.5 h-5 px-2 rounded-sm border border-[var(--console-border)] whitespace-nowrap"
            title="Output stage: balanced, mic-level-equivalent feed into the console's MIC preamp input. The analog −20 dB conversion loss is compensated by the preamp's mic gain law — stage at the PRE OUT meter as usual."
          >
            <LED on color="green" size={4} />
            <span className="text-[7px] font-bold tracking-widest text-[var(--console-text-dim)]">MIC LEVEL OUT</span>
          </div>
        )}
      </div>

      {/* controls */}
      <div className="flex items-start gap-3 flex-wrap" style={{ opacity: on ? 1 : 0.62 }}>
        {/* IN / OUT — the box's bypass switch */}
        <div className="flex flex-col gap-1 justify-center min-w-[104px]">
          <IlluminatedButton
            label={on ? "DI IN" : "DI OUT"}
            size="sm"
            color="green"
            active={on}
            onClick={toggleDi}
            title={
              on
                ? "DI box in circuit — the instrument crosses the direct box before this preamp. Click to take it out (straight into the console's INST jack)"
                : "Insert the DI box — real isolation between the instrument and the preamp: pickup load moves to the DI's input Z, DC is blocked, the ground lift kills hum, 48 V becomes legal"
            }
          />
          <span className="text-[7px] tracking-widest text-[var(--console-text-faint)] text-center">
            {on ? "IN CIRCUIT" : "BYPASSED"}
          </span>
        </div>

        {/* TYPE — passive transformer vs active buffer */}
        <div className="flex flex-col gap-1 min-w-[178px]">
          <span className="console-label" title="Topology — PASSIVE: transformer isolation, iron character, no power, 48 V immune. ACTIVE: JFET buffer, flat and clean, 1 MΩ load, phantom or battery powered.">
            TYPE · TOPOLOGY
          </span>
          <div className="flex gap-1">
            <IlluminatedButton
              label="PASSIVE"
              size="xs"
              color="amber"
              active={!active}
              onClick={() => setType("passive")}
              title="Passive transformer (Radial JDI class) — galvanic isolation, 140 kΩ reflected load on passive pickups, gentle iron saturation when hit hard, needs no power, immune to phantom"
            />
            <IlluminatedButton
              label="ACTIVE"
              size="xs"
              color="amber"
              active={active}
              onClick={() => setType("active")}
              title="Active JFET buffer (Radial J48 / Countryman class) — 1 MΩ transparent load, clean headroom, powered from the console's 48 V phantom when present, else its internal 9 V battery"
            />
          </div>
          <span className="text-[7px] tracking-wider text-[var(--console-text-faint)] truncate">
            {active ? "JFET · 1 MΩ · FLAT" : `IRON · ${inZ / 1000} kΩ · ISOLATED`}
          </span>
        </div>

        {/* PAD — the input attenuator */}
        <div className="flex flex-col gap-1 min-w-[150px]">
          <span className="console-label" title="Input pad — real DI law: the pad sits AHEAD of the conversion stage to keep hot active instruments from saturating the transformer / clipping the buffer. The preamp gain then makes the level back up.">
            PAD · INPUT
          </span>
          <div className="flex gap-1">
            {([0, 15, 30] as const).map((db) => (
              <IlluminatedButton
                key={db}
                label={db === 0 ? "0 dB" : `−${db}`}
                size="xs"
                color="yellow"
                active={ch.diPadDb === db}
                onClick={() => setPad(db)}
                title={
                  db === 0
                    ? "No pad — full instrument level into the conversion stage"
                    : `−${db} dB pad — for hot active pickups / keyboards; keeps the ${active ? "buffer" : "iron"} clean, ride GAIN back up after`
                }
              />
            ))}
          </div>
          <span className="text-[7px] tracking-wider text-[var(--console-text-faint)] truncate">
            {ch.diPadDb ? `−${ch.diPadDb} dB BEFORE CONVERSION` : "FULL LEVEL IN"}
          </span>
        </div>

        {/* GROUND LIFT — the isolation switch */}
        <div className="flex flex-col gap-1 min-w-[178px]">
          <span
            className="console-label"
            title="Ground lift — LIFT breaks the ground loop exactly like the real switch. On a PASSIVE box the transformer iron is the real isolation (CMRR even at GND); on an ACTIVE box the lift IS the isolation (ground-referenced input). The notch depths follow the real topology law."
          >
            GROUND · LIFT
          </span>
          <div className="flex gap-1">
            <IlluminatedButton
              label="LIFT"
              size="xs"
              color="green"
              active={on && lift}
              onClick={() => setLift(true)}
              title={
                active
                  ? `LIFT — pin 1 opens, the loop is broken: ${DI_NOTCH_DB_MATRIX.active.lift} dB on the ${ch.diMainsHz} Hz mains stack (removes REAL interface ground-loop hum)`
                  : `LIFT — total galvanic isolation: ${DI_NOTCH_DB_MATRIX.passive.lift} dB on the ${ch.diMainsHz} Hz mains stack. The loop is broken AND the iron stands in the way (removes REAL interface ground-loop hum)`
              }
            />
            <IlluminatedButton
              label="GND"
              size="xs"
              color="red"
              active={on && !lift}
              onClick={() => setLift(false)}
              title={
                active
                  ? `GND — ground-referenced input: a loop's hum rides in (only ${DI_NOTCH_DB_MATRIX.active.gnd} dB of differential rejection) — the honest active-DI failure position`
                  : `GND — pin-1 connected for continuity, but the iron's CMRR still holds hum down ${DI_NOTCH_DB_MATRIX.passive.gnd} dB — the physics of galvanic isolation`
              }
            />
          </div>
          <span className="text-[7px] tracking-wider text-[var(--console-text-faint)] truncate">
            {lift
              ? `BROKEN · ${ch.diMainsHz} Hz STACK ${DI_NOTCH_DB_MATRIX[active ? "active" : "passive"].lift} dB`
              : active
                ? `LOOP LIVE · HUM PASSES (${DI_NOTCH_DB_MATRIX.active.gnd} dB)`
                : `IRON HOLDS ${DI_NOTCH_DB_MATRIX.passive.gnd} dB · LIFT FOR −30 dB`}
          </span>
        </div>

        {/* GROUND-LOOP TEST — hear the isolation law */}
        <div className="flex flex-col gap-1 min-w-[168px]">
          <span
            className="console-label"
            title="Ground-loop test — injects a synthesized mains hum stack (fundamental + 6 harmonics, drifting like a real loop) at the SOURCE point, exactly where shield-borne hum enters the physical world: ahead of the DI. Then flip the DI / topology / lift switches and hear the real isolation law work. Follows the MAINS setting."
          >
            GROUND LOOP · TEST
          </span>
          <IlluminatedButton
            label={ch.diHumTest ? "HUM INJECTED" : "INJECT HUM"}
            size="xs"
            color="red"
            active={ch.diHumTest === true}
            onClick={() => setHumTest(!ch.diHumTest)}
            title={
              ch.diHumTest
                ? `Hum stack live at the source point — switch the DI / TYPE / LIFT controls and hear what each really does. Click to remove.`
                : `Inject the test hum — DI OUT = raw buzz · PASSIVE + GND = iron keeps it down · PASSIVE + LIFT = silence · ACTIVE + GND = buzz · ACTIVE + LIFT = clean. The exact real-world isolation law.`
            }
          />
          <span className="text-[7px] tracking-wider text-[var(--console-text-faint)] truncate">
            {ch.diHumTest
              ? `${ch.diMainsHz} Hz STACK LIVE — FLIP LIFT / TYPE / DI IN-OUT`
              : "PROOF SWITCH — HEAR THE ISOLATION LAW"}
          </span>
        </div>

        {/* MAINS — the hum frequency family */}
        <div className="flex flex-col gap-1 min-w-[124px]">
          <span className="console-label" title="Mains frequency — which hum family the lift rejects: 50 Hz (Europe / Africa / Asia) or 60 Hz (Americas / Japan). Match your local mains and real ground-loop hum dies.">
            MAINS · HUM FAMILY
          </span>
          <div className="flex gap-1">
            <IlluminatedButton
              label="50 Hz"
              size="xs"
              color="neutral"
              active={ch.diMainsHz === 50}
              onClick={() => setMains(50)}
              title="50 Hz mains (EU / Africa / Asia) — lift notches at 50, 100, 150 … 350 Hz"
            />
            <IlluminatedButton
              label="60 Hz"
              size="xs"
              color="neutral"
              active={ch.diMainsHz === 60}
              onClick={() => setMains(60)}
              title="60 Hz mains (Americas / Japan) — lift notches at 60, 120, 180 … 420 Hz"
            />
          </div>
          <span className="text-[7px] tracking-wider text-[var(--console-text-faint)] truncate">
            NOTCHES {ch.diMainsHz} · {ch.diMainsHz * 2} · {ch.diMainsHz * 3} …
          </span>
        </div>

        {/* THRU — the parallel amp feed */}
        <div className="flex flex-col gap-1 min-w-[190px] flex-1">
          <span className="console-label" title="THRU jack — the parallel pre-DI feed that drives the player's amp in the physical world. Digitally it becomes a patchable OUTPUT source: route it to a hardware output and run it into a real amp / reamp rig.">
            THRU · AMP FEED
          </span>
          <ToggleSwitch
            on={ch.diThruOn === true}
            onToggle={setThru}
            label="THRU"
            color="green"
            disabled={!on}
          />
          <span className="text-[7px] tracking-wider text-[var(--console-text-faint)] leading-relaxed">
            {on
              ? ch.diThruOn
                ? `LIVE → PATCH "THRU:${ch.id.toUpperCase()}" AS AN OUTPUT SOURCE (OUTPUTS WORKSPACE) → REAL AMP`
                : "JACK OPEN — CONNECT TO FEED AN AMP (PRE-DI, PARALLEL)"
              : "AVAILABLE WHEN THE DI IS IN CIRCUIT"}
          </span>
        </div>
      </div>

      {/* signal position — where the box sits in the graph */}
      <div
        className="text-[7px] tracking-wider text-[var(--console-text-faint)] console-panel-inset px-2 py-1 rounded-sm whitespace-nowrap overflow-hidden"
        title="The DI box's position in the signal graph — physically ahead of the preamp gain, so console gain never changes how hard the transformer is driven"
      >
        GUITAR{ch.diHumTest ? " (+ ⚡ HUM TEST STACK)" : ""} → [ PICKUP NET ] → [ DI: PAD →{" "}
        {active ? "JFET" : `IRON · Lp ${DI_PRIMARY_L_H}H`} → GROUND {lift ? "LIFT" : "GND"} →{" "}
        {active ? `ISO ${lift ? "−24 dB" : "−6 dB"}` : lift ? "GALVANIC −30 dB" : "CMRR −18 dB"} ] → MIC
        PREAMP (GAIN) {ch.diThruOn ? "· THRU → OUTPUT PATCH → REAL AMP" : ""}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
/** Preamp output readouts — rAF-polled straight into the DOM, zero React churn. */
function PreReadout({ chId, active }: { chId: string; active: boolean }) {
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
        clipRef.current.className = `text-[9px] font-bold tracking-widest ${
          clip.on ? "text-[var(--console-red)] console-blink" : "text-[var(--console-red)]"
        }`;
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
    <div className="flex flex-col justify-center gap-1.5 px-1 shrink-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="console-label">PRE RMS</span>
        <span
          ref={rmsRef}
          className="console-num text-[14px] font-semibold text-[var(--sig-green)]"
          style={{ textShadow: "0 0 8px var(--sig-green-glow)" }}
        >
          -∞
        </span>
      </div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="console-label">PRE PEAK</span>
        <span ref={peakRef} className="console-num text-[14px] font-semibold text-[var(--sig-green)]">
          -∞
        </span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="console-label">CLIP</span>
        <span
          ref={clipRef}
          className="text-[9px] font-bold tracking-widest text-[var(--console-red)]"
          style={{ opacity: 0.15 }}
        >
          ●
        </span>
      </div>
      <div
        ref={coachRef}
        className="console-panel-inset h-7 px-2 flex items-center text-[8px] font-bold tracking-widest rounded-sm"
        title="Gain-staging coach — ride GAIN so PRE RMS sits near the target with peaks below −6 dBFS"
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

/** The whole live channel trace, in true signal order. */
function FlowRibbon({
  ch,
  onSelectWorkspace,
}: {
  ch: ChannelCfg;
  onSelectWorkspace: (w: "channel" | "dynamics" | "geq" | "routing") => void;
}) {
  const peqActive = ch.peqBands.filter(
    (b) => b.on && (b.gain !== 0 || b.type.includes("pass") || b.type === "notch")
  ).length;
  const auxIds = Object.keys(ch.sends).filter((id) => id !== "MAIN");
  const sendsOn = auxIds.filter((id) => (ch.sendOns ? ch.sendOns[id] !== false : true) && (ch.sends[id] ?? -60) > -59.5);
  const effGain = ch.sourceLevel + (ch.pad ? -20 : 0);
  const charLabel = CHARS.find((c) => c.id === (ch.driveChar ?? "tube"))?.label ?? "TUBE";
  const diOn = ch.inputClass === "di" && ch.diOn === true;
  const diLoadZ = diOn ? DI_INPUT_Z[ch.diType === "active" ? "active" : "passive"] : ch.instZ;
  const diZLabel = diLoadZ >= 1e6 ? "1M" : `${Math.round(diLoadZ / 1000)}k`;

  return (
    <div className="h-9 px-3 flex items-center gap-2 border-t border-[var(--console-border)] overflow-x-auto console-scroll shrink-0">
      <span className="console-label shrink-0 flex items-center gap-1">
        {ch.phantom48 && <Lock size={8} className="text-[var(--console-red)]" />}
        SIGNAL FLOW · {ch.id.toUpperCase()}
      </span>
      <div className="flex items-center gap-1.5 flex-nowrap">
        <FlowChip
          label="DI"
          value={
            ch.inputClass !== "di"
              ? "—"
              : diOn
                ? `${ch.diType === "active" ? "ACT" : "PASS"}${ch.diPadDb ? ` −${ch.diPadDb}` : ""} ${ch.diLift !== false ? "LIFT" : "GND"} ISO${ch.diType === "active" ? (ch.diLift !== false ? "−24" : "−6") : ch.diLift !== false ? "−30" : "−18"}`
                : "OFF"
          }
          on={diOn}
          title={
            ch.inputClass !== "di"
              ? "DI box — instrument-class inputs carry the direct box (switch the INPUT CLASS to DI)"
              : diOn
                ? `DI box in circuit — ${ch.diType === "active" ? "active JFET buffer, 1 MΩ load" : "passive transformer, 140 kΩ load, REAL iron isolation"}${ch.diPadDb ? `, pad −${ch.diPadDb} dB` : ""}, ground ${ch.diLift !== false ? `LIFTED — ${ch.diType === "passive" ? "total galvanic isolation (−30 dB)" : "loop broken (−24 dB)"}` : `connected — ${ch.diType === "passive" ? "iron CMRR still holds (−18 dB)" : "hum path live (−6 dB)"}`}${ch.diThruOn ? ", THRU feeding an amp" : ""} — sits ahead of the preamp gain (panel above)`
                : "DI box out of circuit — the instrument feeds the console's own INST jack (no isolation)"
          }
        />
        {ch.diHumTest && (
          <span
            className="text-[7px] font-bold tracking-widest text-[var(--console-red)] console-blink shrink-0 px-1.5 py-0.5 rounded-sm border border-[var(--console-red)]/40 whitespace-nowrap"
            title="Ground-loop test stack is LIVE at the source point — flip the DI / TYPE / LIFT controls and hear the isolation law work"
          >
            ⚡ HUM TEST LIVE
          </span>
        )}
        <FlowChip
          label="GAIN"
          value={fmtDb(effGain)}
          on={ch.source !== "open"}
          title="Preamp input stage — GAIN with PAD folded in (dB)"
        />
        <FlowChip
          label="CLASS"
          value={
            ch.inputClass === "di"
              ? `DI ${PICKUP_LABELS[ch.instPickup ?? "single"]} ${diZLabel}${diOn ? "·BOX" : ""}`
              : (ch.inputClass ?? "mic").toUpperCase()
          }
          on={ch.source !== "open"}
          title={
            ch.inputClass === "di"
              ? `Instrument input — ${PICKUP_LABELS[ch.instPickup ?? "single"]} model, ${ch.instCablePf} pF cable, ${diZLabel} effective Z-in${diOn ? " (set by the DI box while it is in circuit)" : " (console INST jack)"} — panels above`
              : "Input class — modeled source load at the connector"
          }
        />
        <FlowChip label="TRIM" value={`${ch.trim >= 0 ? "+" : ""}${ch.trim.toFixed(1)}`} on={ch.trim !== 0} title="Line trim after the gain stage (dB)" />
        <FlowChip
          label="SAT"
          value={ch.driveDb > 0 ? `+${ch.driveDb.toFixed(1)} ${charLabel}` : "OFF"}
          on={ch.driveDb > 0}
          title="Analog-style soft saturation — odd unity-slope curves, no hidden make-up"
        />
        <FlowChip label="Ø" value={ch.polarity ? "INV" : "0°"} on={ch.polarity} title="Polarity — 180° invert for phase alignment" />
        <FlowChip
          label="GUARD"
          value={ch.clipGuard ? "ON" : "—"}
          on={ch.clipGuard}
          title="Preamp clip guard — 20:1 safety limiter at −1 dBFS"
        />
        <FlowChip
          label="TIME"
          value={ch.delayMs > 0 ? `${Math.round(ch.delayMs)}ms` : "0"}
          on={ch.delayMs > 0}
          title="Time alignment — preamp path delay (0–200 ms)"
        />
        <FlowChip
          label="HPF"
          value={ch.hpfOn ? (ch.hpfFreq >= 1000 ? `${(ch.hpfFreq / 1000).toFixed(1)}k` : `${Math.round(ch.hpfFreq)}`) : "OFF"}
          on={ch.hpfOn}
          onClick={() => onSelectWorkspace("channel")}
          title="High-pass filter — open the channel surface"
        />
        <FlowChip
          label="LPF"
          value={ch.lpfOn ? `${(ch.lpfFreq / 1000).toFixed(1)}k` : "OFF"}
          on={ch.lpfOn}
          onClick={() => onSelectWorkspace("channel")}
          title="Low-pass filter — open the channel surface"
        />
        <FlowChip
          label="EQ"
          value={ch.peqOn ? `${peqActive}/4${ch.geqInstanceId ? "+31" : ""}` : "OFF"}
          on={ch.peqOn && (peqActive > 0 || !!ch.geqInstanceId)}
          onClick={() => onSelectWorkspace(ch.geqInstanceId ? "geq" : "channel")}
          title="Equalization — PEQ band count, +31 when a graphic rack instance is patched"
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
          title="Channel fader — the mix level (the strip to the right)"
        />
        <FlowChip
          label="MAIN"
          value={ch.mainOn === false ? "OUT" : ch.mute ? "MUTE" : "ON"}
          on={ch.mainOn !== false && !ch.mute}
          onClick={() => onSelectWorkspace("routing")}
          title="MAIN mix assign — the channel's post-fader feed to the main bus"
        />
        <FlowChip
          label="SENDS"
          value={`${sendsOn.length}/${auxIds.length}`}
          on={sendsOn.length > 0}
          onClick={() => onSelectWorkspace("routing")}
          title="Active AUX sends; open the routing surface"
        />
      </div>
    </div>
  );
}
