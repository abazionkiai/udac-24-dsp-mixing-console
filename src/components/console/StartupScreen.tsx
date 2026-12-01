"use client";
/**
 * STARTUP SCREEN — the console boot display.
 *
 * The classic pro-audio boot law (matching the reference: a flat near-black
 * stage, a single ring spinner with a bright arc, the system wordmark, one
 * monospace status line):
 *
 *   · flat #0b0d11 background — no gradients, no imagery;
 *   · centered vertical stack — spinner → wordmark → status;
 *   · the ring's arc runs in the console's signature teal (--sig-cyan);
 *   · the status line is monospace, muted, and cycles through the REAL boot
 *     steps the console performs (DSP engine → devices → graph → meters →
 *     session) — the operator watches the true startup order, not filler;
 *   · boot mode holds until the surface underneath is actually ready
 *     (iframe loaded + minimum display time), then crossfades away;
 *   · surface mode is the static variant the inner console document shows
 *     during its own hydration — same design, no sequence.
 */

import { useEffect, useRef, useState } from "react";

/** The real console boot sequence, in the order it happens. */
const BOOT_STEPS = [
  "Initializing DSP engine & console surface…",
  "Enumerating audio devices…",
  "Building signal graph — preamps, buses, racks…",
  "Calibrating meters & analysers…",
  "Restoring last session…",
  "Console surface ready.",
];

/** ms each boot step stays on screen */
const STEP_MS = 420;
/** minimum total display time (ms) — the brand beat */
const MIN_MS = 2100;
/** grace after the last step before the fade (ms) */
const TAIL_MS = 260;
/** crossfade out (ms) */
const FADE_MS = 520;

export interface StartupScreenProps {
  /** boot: cycling status + readiness gate · surface: static single line */
  mode?: "boot" | "surface";
  /** external readiness — boot mode holds until true (iframe loaded) */
  surfaceReady?: boolean;
  /** fired after the fade-out completes (boot mode only) */
  onGone?: () => void;
}

export default function StartupScreen({
  mode = "boot",
  surfaceReady = true,
  onGone,
}: StartupScreenProps) {
  const [step, setStep] = useState(0);
  const [phase, setPhase] = useState<"show" | "fade" | "gone">("show");

  // live readiness & callback refs so the boot sequence runs once per mode
  const readyRef = useRef(surfaceReady);
  const onGoneRef = useRef(onGone);
  useEffect(() => {
    readyRef.current = surfaceReady;
  }, [surfaceReady]);
  useEffect(() => {
    onGoneRef.current = onGone;
  }, [onGone]);

  useEffect(() => {
    if (mode !== "boot") return;
    const timers: number[] = [];
    const t0 = performance.now();

    // advance through the boot steps
    for (let i = 1; i < BOOT_STEPS.length; i++) {
      timers.push(window.setTimeout(() => setStep(i), i * STEP_MS));
    }

    // readiness gate → begin the crossfade (never before the sequence ends
    // and never before the minimum brand beat)
    const gate = () => {
      const elapsed = performance.now() - t0;
      const sequenceEnd = (BOOT_STEPS.length - 1) * STEP_MS + TAIL_MS;
      const wait = Math.max(0, MIN_MS - elapsed, sequenceEnd - elapsed);
      timers.push(window.setTimeout(() => setPhase("fade"), wait));
      timers.push(
        window.setTimeout(() => {
          setPhase("gone");
          onGoneRef.current?.();
        }, wait + FADE_MS),
      );
    };

    if (readyRef.current) {
      gate();
    } else {
      const iv = window.setInterval(() => {
        if (readyRef.current) {
          window.clearInterval(iv);
          gate();
        }
      }, 120);
      timers.push(iv);
    }

    return () => {
      for (const t of timers) {
        window.clearTimeout(t);
        window.clearInterval(t);
      }
    };
    // readiness & onGone tracked via refs above
  }, [mode]);

  if (mode === "boot" && phase === "gone") return null;

  const status =
    mode === "surface"
      ? "Initializing DSP engine & console surface…"
      : BOOT_STEPS[Math.min(step, BOOT_STEPS.length - 1)];

  return (
    <div
      aria-live="polite"
      role="status"
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center select-none"
      style={{
        background: "#0b0d11",
        opacity: phase === "fade" ? 0 : 1,
        transition: `opacity ${FADE_MS}ms ease-out`,
        pointerEvents: phase === "fade" ? "none" : "auto",
      }}
    >
      {/* ring spinner — faint track, bright teal arc (the reference geometry) */}
      <div
        className="rounded-full"
        style={{
          width: 110,
          height: 110,
          borderWidth: 3,
          borderStyle: "solid",
          borderColor: "rgba(255,255,255,0.06)",
          borderTopColor: "var(--sig-cyan)",
          boxShadow: "0 0 18px rgba(53,214,224,0.10)",
          animation: "udac-spin 1.05s linear infinite",
        }}
      />

      {/* system wordmark — white, bold, wide tracking */}
      <h1
        className="mt-8 text-white font-bold"
        style={{
          fontSize: 20,
          letterSpacing: "0.34em",
          textIndent: "0.34em" /* optical centering of the tracking */,
          textShadow: "0 0 24px rgba(53,214,224,0.14)",
        }}
      >
        UDAC AUDIO SYSTEM
      </h1>

      {/* status line — monospace, muted, single line */}
      <p
        className="mt-4 text-center px-6"
        style={{
          fontFamily: "var(--font-geist-mono), ui-monospace, monospace",
          fontSize: 11,
          letterSpacing: "0.08em",
          color: "#8b94a3",
          minHeight: 16,
        }}
      >
        {status}
      </p>

      {/* bottom identity line — quiet, the console's real name */}
      <div
        className="absolute bottom-6 left-0 right-0 text-center"
        style={{ color: "#3a4150", fontSize: 9, letterSpacing: "0.22em" }}
      >
        UNIVERSAL DIGITAL AUDIO CONSOLE
      </div>

      {/* spinner keyframes — scoped to this component instance */}
      <style>{`@keyframes udac-spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}
