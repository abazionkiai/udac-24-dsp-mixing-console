"use client";
/**
 * LIVE CONSOLE — the input-selector-first operating surface.
 *
 * Layout law (the operator's spec — the way a real large-format surface works,
 * and the answer to "we don't want a stuffy workspace"):
 *
 *   1. ▸ INPUT SELECT — THE TOP OF EVERYTHING. One well-labeled tab per input
 *      (status LED · CH n · name · MUTE/SOLO/CUE badges · live micro-meter).
 *      THIS IS THE ONLY THING THAT GROWS: the tabs increase with the connected
 *      available inputs — everything else on the surface is shared by all of
 *      them and re-binds on selection.
 *   2. ▸ THE UNIVERSAL PREAMP + THE ONE REUSABLE CHANNEL STRIP — the shared
 *      pro input stage (the full feature endowment, room to operate) and the
 *      ONE strip (one fader, pan, MUTE/SOLO, MAIN/AUX/CUE bus assigns and the
 *      HPF/PEQ/DYN/GEQ processing assigns) for the bound input. NO per-channel
 *      copies anywhere: selecting a different input re-binds both surfaces to
 *      that input's own stored settings.
 *   3. ▸ MASTER SECTION — one console-wide row (MAIN mix, AUX bus levels,
 *      output limiter). Console-level, not per-channel, so it never multiplies.
 *
 * Selecting an input anywhere (tab, strip PIN law) re-binds the preamp and
 * the strip to that input's own stored settings.
 */
import { Lock } from "lucide-react";
import { getEngine } from "@/lib/engine/client";
import { useConsole } from "@/store/consoleStore";
import { Fader, Knob, LevelMeter, IlluminatedButton } from "@/components/console/controls";
import InputTabBar from "@/components/console/InputTabBar";
import UniversalPreamp from "@/components/console/UniversalPreamp";
import ChannelOutput from "@/components/console/ChannelOutput";

export default function ConsoleWorkspace() {
  const channels = useConsole((s) => s.channels);
  const selected = useConsole((s) => s.selectedChannel);
  const pinnedTo = useConsole((s) => s.preampPinnedTo);
  const engineStarted = useConsole((s) => s.engineStarted);
  const soloActive = channels.some((c) => c.solo);
  const sceneName = useConsole((s) => s.activeSceneName);
  void selected; // selection drives the strip/preamp internally

  return (
    <div className="p-2.5 space-y-1.5">
      {/* ══ 1 · INPUT SELECT — THE TOP OF EVERYTHING ════════════════════════
       * One well-labeled tab per input — THE ONLY SECTION THAT GROWS. Picking
       * a tab takes over the preamp and the one strip below. */}
      <InputTabBar
        title="LIVE CONSOLE · INPUT SELECT"
        hint="THE ONLY SECTION THAT GROWS — ONE TAB PER CONNECTED INPUT, TAKES OVER THE PREAMP + STRIP"
        status={
          <>
            <span className="console-label hidden md:inline whitespace-nowrap">
              SCENE · {sceneName.toUpperCase()}
            </span>
            {pinnedTo && channels.some((c) => c.id === pinnedTo) && (
              <span className="flex items-center gap-1 text-[8px] font-bold tracking-widest text-[var(--console-yellow)] whitespace-nowrap">
                <Lock size={9} /> PREAMP PINNED
              </span>
            )}
            {soloActive && (
              <span className="text-[9px] font-bold tracking-widest text-[var(--console-yellow)] console-blink whitespace-nowrap">
                SOLO ACTIVE
              </span>
            )}
            {!engineStarted && (
              <span className="text-[9px] tracking-widest text-[var(--console-text-faint)] whitespace-nowrap">
                CONTROLS LIVE · START ENGINE FOR AUDIO
              </span>
            )}
          </>
        }
      />

      {/* ══ 2 · THE PREAMP + THE ONE REUSABLE STRIP ═════════════════════════
       * The preamp is the dominant section (flex-1). The strip carries the
       * ONE channel fader for the whole console — bound to the same input. */}
      <div className="flex gap-2 items-stretch">
        <div className="flex-1 min-w-0">
          <UniversalPreamp />
        </div>
        <div className="w-[368px] shrink-0">
          <ChannelOutput />
        </div>
      </div>

      {/* ══ 3 · MASTER — one console-wide row; never multiplies ════════════ */}
      <MasterSection />
    </div>
  );
}

// ---------------------------------------------------------------------------
/**
 * MASTER SECTION — one horizontal, console-wide row: MAIN mix, AUX bus
 * levels, master limiter. Nothing here is per-channel, so the surface stays
 * uncluttered no matter how many inputs are connected.
 */
function MasterSection() {
  const buses = useConsole((s) => s.buses);
  const master = useConsole((s) => s.master);
  const updateBus = useConsole((s) => s.updateBus);
  const updateMaster = useConsole((s) => s.updateMaster);
  const engineStarted = useConsole((s) => s.engineStarted);
  const main = buses.find((b) => b.id === "MAIN");
  const auxes = buses.filter((b) => b.id !== "MAIN");

  return (
    <div className="module console-texture flex flex-col" role="region" aria-label="Master section">
      <div className="h-6 px-2 flex items-center gap-3 border-b border-[var(--console-border)] rounded-t-sm bg-[var(--console-panel-2)]">
        <span className="text-[9px] font-bold tracking-[0.14em] text-[var(--console-amber)]">MASTER SECTION</span>
        <span className="text-[6.5px] tracking-widest text-[var(--console-text-faint)] hidden md:inline">
          CONSOLE-WIDE · MAIN MIX · AUX BUSES · OUTPUT LIMITER — NEVER MULTIPLIES WITH INPUTS
        </span>
        <span className="flex-1" />
        <span className="text-[6.5px] tracking-widest text-[var(--console-text-faint)] whitespace-nowrap">
          POST-GEQ MASTER PATH
        </span>
      </div>

      <div className="flex items-stretch gap-3 p-2 border border-t-0 border-[var(--console-border)] rounded-b-sm">
        {/* MAIN mix — the master fader */}
        <div className="flex flex-col items-center gap-1 shrink-0 pr-3 border-r border-[var(--console-border)]">
          <span className="console-label">MAIN MIX</span>
          <div className="flex gap-1.5 items-end flex-1">
            <LevelMeter getLevel={() => getEngine().getMasterLevel()} width={8} height={92} segments={10} showHold />
            <Fader
              value={main?.fader ?? 0}
              min={-60}
              max={10}
              height={92}
              width={32}
              defaultValue={0}
              ticks={[-60, -40, -20, 0, 10]}
              onChange={(v) => updateBus("MAIN", { fader: v })}
              label={(main?.fader ?? 0) <= -59.5 ? "-∞" : `${(main?.fader ?? 0).toFixed(1)}`}
            />
          </div>
          <IlluminatedButton
            label="MUTE"
            size="xs"
            color="red"
            active={main?.mute ?? false}
            onClick={() => updateBus("MAIN", { mute: !main?.mute })}
            title="MUTE MAIN — silence the entire master mix bus"
          />
        </div>

        {/* AUX bus masters — one compact column per bus */}
        {auxes.map((b) => (
          <div
            key={b.id}
            className="flex flex-col items-center gap-1 shrink-0 px-0.5"
            title={`${b.id} bus master — ${(b.fader <= -59.5 ? "-∞" : b.fader.toFixed(1))} dB`}
          >
            <span className="console-label" style={{ fontSize: 7 }}>
              {b.id.replace(/^AUX/i, "AUX ").trim()}
            </span>
            <div className="flex gap-1 items-end flex-1">
              <LevelMeter getLevel={() => getEngine().getBusLevel(b.id)} width={4} height={92} segments={9} showHold={false} />
              <Fader
                value={b.fader}
                min={-60}
                max={10}
                height={92}
                width={20}
                defaultValue={0}
                ticks={[0]}
                showReadout={false}
                onChange={(v) => updateBus(b.id, { fader: v })}
              />
            </div>
            <IlluminatedButton
              label="MUTE"
              size="xs"
              color="red"
              active={b.mute}
              onClick={() => updateBus(b.id, { mute: !b.mute })}
              title={`MUTE ${b.id} — silence this aux bus`}
            />
          </div>
        ))}

        <div className="flex-1" />

        {/* master output — limiter stack */}
        <div className="flex flex-col justify-center gap-1.5 shrink-0 pl-3 border-l border-[var(--console-border)]">
          <div className="flex items-center justify-between gap-2">
            <span className="console-label" style={{ fontSize: 6.5 }}>
              LIMITER
            </span>
            <IlluminatedButton
              label={master.limiterOn ? "ON" : "BYP"}
              size="xs"
              color="green"
              active={master.limiterOn}
              onClick={() => updateMaster({ limiterOn: !master.limiterOn })}
              title="Master output limiter — brickwall at the CEILING"
            />
          </div>
          <div className="flex items-center gap-2">
            <Knob
              size="sm"
              value={master.outGain}
              min={-40}
              max={6}
              bipolar
              defaultValue={-6}
              unit="dB"
              onChange={(v) => updateMaster({ outGain: v })}
              label="OUT GAIN"
              fmt={(v) => `${v.toFixed(1)}`}
            />
            <Knob
              size="sm"
              value={master.limiterCeiling}
              min={-12}
              max={0}
              defaultValue={-2}
              unit="dB"
              onChange={(v) => updateMaster({ limiterCeiling: v })}
              label="CEILING"
              fmt={(v) => v.toFixed(1)}
            />
          </div>
          <div className="console-panel-inset px-1.5 py-0.5 flex items-center justify-between gap-2">
            <span className="console-label" style={{ fontSize: 6 }}>
              LATENCY
            </span>
            <span className="console-num text-[8px] text-[var(--console-green)]">
              {engineStarted
                ? getEngine().getStats().outputLatencyMs != null
                  ? `${getEngine().getStats().outputLatencyMs!.toFixed(1)}ms`
                  : "n/a"
                : "— off"}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
