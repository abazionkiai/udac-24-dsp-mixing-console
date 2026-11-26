"use client";
/**
 * APP GATE — one route, four front-ends:
 *   /                 → FIXED FRAME — the scaled 1600×900 console screen
 *                       (never scrolls; fits any window uniformly), shown
 *                       behind the STARTUP boot screen until the surface is
 *                       loaded (the console's power-on moment).
 *                       Phones auto-upgrade to the REMOTE surface instead
 *                       (the full console stays one link away).
 *   /?console=1       → the console surface itself, rendered inside the fixed
 *                       frame's iframe at exactly the design size
 *   /?remote=1        → the PHONE REMOTE surface — the secure live-control
 *                       view of the console hosting on this network
 *   /?desktop=1       → force the full console even on a phone
 *   /?obs-source=1    → the invisible OBS Browser Source renderer that
 *                       replays the bridge-relayed processed master mix
 *                       for OBS to capture natively.
 */
import { useSyncExternalStore, useState, useEffect } from "react";
import FixedFrame from "@/components/console/FixedFrame";
import ConsoleApp from "@/components/console/ConsoleApp";
import ObsSourceRenderer from "@/components/obs/ObsSourceRenderer";
import RemoteSurface from "@/components/remote/RemoteSurface";
import StartupScreen from "@/components/console/StartupScreen";

const noopSubscribe = () => () => {};

export type GateMode = "frame" | "console" | "obs" | "remote";

/** phone heuristic — UA first, refined by coarse pointer + small viewport */
function isPhone(): boolean {
  if (typeof window === "undefined") return false;
  const ua = navigator.userAgent;
  const uaPhone = /Android|iPhone|iPod|Mobile|Windows Phone/i.test(ua) && !/iPad|Tablet/i.test(ua);
  if (uaPhone) return true;
  const coarse = window.matchMedia?.("(pointer: coarse)")?.matches ?? false;
  const small = Math.min(window.innerWidth, window.innerHeight) < 500;
  return coarse && small;
}

function readMode(): GateMode {
  if (typeof window === "undefined") return "console";
  const q = new URLSearchParams(window.location.search);
  if (q.get("obs-source") === "1") return "obs";
  if (q.get("console") === "1") return "console";
  if (q.get("remote") === "1") return "remote";
  if (q.get("desktop") === "1") return "frame";
  return isPhone() ? "remote" : "frame";
}

export default function AppGate({
  initialMode = "frame",
  forwardedParams = "",
}: {
  /** exact mode resolved server-side from the URL + user-agent (correct first paint) */
  initialMode?: GateMode;
  /** machine deployment params (hub / lanip / webport) — forwarded to the console iframe */
  forwardedParams?: string;
}) {
  // client keeps reading the live URL mode (defensive — matches the server
  // value on every route this app uses)
  const mode = useSyncExternalStore(noopSubscribe, readMode, () => initialMode);
  // startup gate — the boot screen holds until the console surface underneath
  // reports loaded, then crossfades away (one power-on per page load)
  const [surfaceReady, setSurfaceReady] = useState(false);
  const [splashGone, setSplashGone] = useState(false);

  // SURFACE READINESS — the iframe begins fetching during SSR HTML parse, so
  // its load event can fire BEFORE hydration attaches the onLoad listener.
  // Poll the actual document state after mount (the honest source of truth),
  // and keep an absolute fallback so the operator is never trapped behind
  // the boot screen (a console that can't power on is worse than one that
  // shows a little early).
  useEffect(() => {
    if (mode !== "frame") return;
    const hardFallback = window.setTimeout(() => setSurfaceReady(true), 8000);
    const iv = window.setInterval(() => {
      const f = document.getElementById("console-surface") as HTMLIFrameElement | null;
      if (f?.contentDocument?.readyState === "complete") {
        window.clearInterval(iv);
        setSurfaceReady(true);
      }
    }, 150);
    return () => {
      window.clearTimeout(hardFallback);
      window.clearInterval(iv);
    };
  }, [mode]);

  if (mode === "obs") return <ObsSourceRenderer />;
  if (mode === "console") return <ConsoleApp />;
  if (mode === "remote") return <RemoteSurface />;
  return (
    <>
      {/* the console mounts and loads underneath the splash — the surface is
          warm before the boot screen ever lets it show */}
      <FixedFrame onSurfaceReady={() => setSurfaceReady(true)} forwardedParams={forwardedParams} />
      {!splashGone && (
        <StartupScreen mode="boot" surfaceReady={surfaceReady} onGone={() => setSplashGone(true)} />
      )}
    </>
  );
}
