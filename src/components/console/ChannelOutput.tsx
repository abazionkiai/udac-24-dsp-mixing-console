"use client";
/**
 * ▸ CHANNEL OUTPUT — THE ONE REUSABLE STRIP.
 *
 * Exactly one channel fader, one meter, one set of mix assigns for the whole
 * surface — bound to the same input the preamp is on (selection takes over
 * the strip; PIN protects it). Per-channel volume controls are never
 * duplicated: every input keeps its own stored fader/pan/mute/solo/send
 * values, and this single strip edits whichever input is bound.
 *
 * Assigns (all fully labeled, one per routing decision a channel owns — the
 * complete block from the reference surface, ONE reusable copy):
 *   MUTE · SOLO — the mix law
 *   MAIN — post-fader feed to the main mix (removable, meters keep working)
 *   AUX 1–4 — post-fader sends, each with its own ON assign + level
 *   CUE PFL — pre-fader listen on the local monitor leg (works while muted)
 *   HPF — the conditioning filter's own engage (frequency lives on the preamp)
 *   PEQ · DYN · GEQ — processing assigns: select this input + open the surface
 */
import { getEngine } from "@/lib/engine/client";
import { useConsole } from "@/store/consoleStore";
import type { ChannelCfg } from "@/lib/consoleTypes";
import { Fader, Knob, LevelMeter, IlluminatedButton } from "@/components/console/controls";

const MIX_TICKS = [-60, -48, -36, -24, -18, -12, -6, 0, 6, 10];

export default function ChannelOutput() {
  const channels = useConsole((s) => s.channels);
  const selectedId = useConsole((s) => s.selectedChannel);
  const pinnedTo = useConsole((s) => s.preampPinnedTo);
  const update = useConsole((s) => s.updateChannel);
  const toggleSendOn = useConsole((s) => s.toggleChannelSendOn);
  const toggleMain = useConsole((s) => s.toggleChannelMain);
  const cueChannel = useConsole((s) => s.cueChannel);
  const setWorkspace = useConsole((s) => s.setWorkspace);
  const buses = useConsole((s) => s.buses);
  const monitorSource = useConsole((s) => s.master.monitorSource);
  const auxBuses = buses.filter((b) => b.id !== "MAIN");

  const boundId = pinnedTo ?? selectedId;
  const ch = channels.find((c) => c.id === boundId) ?? channels[0];

  if (!ch) {
    return (
      <section className="module h-24 flex items-center justify-center" aria-label="Channel output strip">
        <span className="console-label">CHANNEL STRIP STANDING BY — NO INPUT SELECTED</span>
      </section>
    );
  }

  const updateBound = (patch: Partial<ChannelCfg>) => update(ch.id, patch);
  const cued = monitorSource === `PFL:${ch.id}`;
  const mainOn = ch.mainOn !== false;

  return (
    <section
      className="module console-texture flex flex-col h-full"
      role="region"
      aria-label="Channel output — the one reusable fader and assign strip"
    >
      {/* ── header — whose strip is on the surface ───────────────────────── */}
      <div className="h-8 px-3 flex items-center gap-2.5 border-b border-[var(--console-border)] shrink-0">
        <span className="text-[10px] font-bold tracking-[0.14em] text-[var(--sig-cyan)] whitespace-nowrap">
          CHANNEL OUTPUT · MIX
        </span>
        <div
          className="flex items-center gap-2 h-6 px-2.5 rounded-sm border whitespace-nowrap min-w-0 flex-1 overflow-hidden"
          style={{ borderColor: ch.color, background: `${ch.color}14`, color: ch.color }}
          title={`The one reusable strip — bound to ${ch.name} (${ch.id.toUpperCase()}). Every input keeps its own fader, pan, assigns and sends; this strip edits the bound input.`}
        >
          <span className="text-[10px] font-bold tracking-wider truncate">
            STRIP → {ch.id.replace("ch", "CH ").toUpperCase()} · {ch.name.toUpperCase()}
          </span>
        </div>
      </div>

      <div className="flex-1 flex gap-3 p-2 items-stretch">
        {/* the one reusable fader + post-fader meter */}
        <div className="flex gap-1.5 shrink-0">
          <Fader
            value={ch.fader}
            min={-60}
            max={10}
            height={204}
            width={52}
            defaultValue={0}
            color={ch.color}
            ticks={MIX_TICKS}
            onChange={(v) => updateBound({ fader: v })}
            label="FADER"
          />
          <LevelMeter
            getLevel={() => getEngine().getChannelLevel(ch.id)}
            width={12}
            height={204}
            segments={18}
            showHold
            label="POST"
          />
        </div>

        {/* strip controls + assigns */}
        <div className="flex-1 min-w-0 flex flex-col gap-2 justify-center">
          {/* mix law — fully labeled, touch-sized */}
          <div className="flex items-center gap-2">
            <IlluminatedButton
              label="MUTE"
              size="sm"
              color="red"
              active={ch.mute}
              full
              onClick={() => updateBound({ mute: !ch.mute })}
              title={`Mute ${ch.name} — removes it from every bus (soft-gain law, click-free)`}
            />
            <IlluminatedButton
              label="SOLO"
              size="sm"
              color="yellow"
              active={ch.solo}
              full
              onClick={() => updateBound({ solo: !ch.solo })}
              title={`Solo-in-place ${ch.name} — every other channel drops from the mix while held on`}
            />
            <Knob
              size="sm"
              label="PAN"
              value={ch.pan}
              min={-1}
              max={1}
              defaultValue={0}
              bipolar
              step={0.02}
              onChange={(v) => updateBound({ pan: v })}
              fmt={(v) => (Math.abs(v) < 0.02 ? "C" : `${v < 0 ? "L" : "R"}${Math.round(Math.abs(v) * 100)}`)}
            />
          </div>

          {/* bus assigns */}
          <div className="flex flex-col gap-1.5 pt-1.5 border-t border-[var(--console-border)]">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="console-label shrink-0" style={{ fontSize: 7 }}>
                BUS ASSIGNS
              </span>
              <IlluminatedButton
                label="MAIN MIX"
                size="xs"
                color="green"
                active={mainOn}
                onClick={() => toggleMain(ch.id)}
                title={
                  mainOn
                    ? `Remove ${ch.name} from the MAIN mix — AUX sends, meters and PFL keep working`
                    : `Assign ${ch.name} to the MAIN mix (post-fader)`
                }
              />
              <IlluminatedButton
                label={cued ? "CUE ON" : "CUE PFL"}
                size="xs"
                color="amber"
                active={cued}
                blink={cued}
                onClick={() => cueChannel(ch.id)}
                title={`Pre-fader listen — cue ${ch.name} on the local monitor leg. Works even while muted or cut from the mix. Press again to release.`}
              />
              <span className="text-[7px] tracking-wider text-[var(--console-text-faint)] shrink-0 hidden lg:inline ml-auto">
                POST SENDS
              </span>
            </div>

            {/* AUX sends — one assign + one level per bus */}
            <div className="grid grid-cols-2 gap-1.5">
              {auxBuses.slice(0, 4).map((b) => {
                const on = ch.sendOns ? ch.sendOns[b.id] !== false : true;
                const lvl = ch.sends[b.id] ?? -60;
                return (
                  <div
                    key={b.id}
                    className="well px-1.5 py-1 flex items-center gap-1.5"
                    title={`${ch.name} → ${b.name}: ${on ? `${lvl.toFixed(1)} dB send` : "send OFF (level kept)"}`}
                  >
                    <IlluminatedButton
                      label={b.id.replace(/^AUX/i, "AUX ").trim() || b.name.toUpperCase()}
                      size="xs"
                      color="yellow"
                      active={on}
                      onClick={() => toggleSendOn(ch.id, b.id)}
                      title={`${on ? "Remove" : "Assign"} the ${b.name} send for ${ch.name} — the level is kept, only the assign moves`}
                    />
                    <Knob
                      size="sm"
                      label="LEVEL"
                      value={Math.max(lvl, -60)}
                      min={-60}
                      max={6}
                      defaultValue={-60}
                      disabled={!on}
                      onChange={(v) =>
                        updateBound({ sends: { ...ch.sends, [b.id]: v <= -59.5 ? -60 : v } })
                      }
                      fmt={(v) => (v <= -59.5 ? "OFF" : `${v > 0 ? "+" : ""}${v.toFixed(0)}`)}
                    />
                  </div>
                );
              })}
            </div>
          </div>

          {/* processing assigns — the channel's conditioning + processing law.
           * HPF engages here (frequency lives on the preamp); PEQ / DYN / GEQ
           * select this input and jump to their dedicated surfaces. */}
          <div className="flex flex-col gap-1 pt-1.5 border-t border-[var(--console-border)]">
            <div className="flex items-center gap-x-2 gap-y-1 flex-wrap">
              <span className="console-label shrink-0" style={{ fontSize: 7 }}>
                PROCESSING
              </span>
              <span className="text-[6.5px] tracking-widest text-[var(--console-text-faint)] shrink-0 hidden lg:inline">
                HPF ENGAGES HERE · PEQ / DYN / GEQ OPEN THE SURFACE
              </span>
            </div>
            <div className="grid grid-cols-4 gap-1">
              <IlluminatedButton
                label="HPF"
                size="xs"
                color="green"
                active={ch.hpfOn}
                onClick={() => updateBound({ hpfOn: !ch.hpfOn })}
                title={`High-pass filter — ${ch.hpfOn ? "engaged" : "bypassed"} (frequency lives on the preamp above, currently ${ch.hpfOn ? `${ch.hpfFreq >= 1000 ? `${(ch.hpfFreq / 1000).toFixed(1)}k` : ch.hpfFreq} Hz` : "off"})`}
              />
              <IlluminatedButton
                label="PEQ"
                size="xs"
                color="green"
                active={ch.peqOn && ch.peqBands.some((b) => b.on && (b.gain !== 0 || b.type.includes("pass")))}
                onClick={() => setWorkspace("channel")}
                title="Parametric EQ — the selected input's channel processing surface"
              />
              <IlluminatedButton
                label="DYN"
                size="xs"
                color="green"
                active={ch.compOn}
                onClick={() => setWorkspace("dynamics")}
                title="Dynamics / compressor — the selected input's dynamics surface"
              />
              <IlluminatedButton
                label="GEQ"
                size="xs"
                color="amber"
                active={!!ch.geqInstanceId}
                onClick={() => setWorkspace("geq")}
                title="31-band graphic EQ — assigned rack instance; open the GEQ rack"
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
