"use client";
/**
 * Engine telemetry hook — serves the native engine's pushed statistics
 * (sample rate, latencies, callback stability, DSP node count, xruns).
 */
import { useEffect, useState } from "react";
import { getEngine } from "@/lib/engine/client";
import { type EngineStats } from "@/lib/engine/types";

export function useEngineStats(active = true): EngineStats {
  const [stats, setStats] = useState<EngineStats>(() => getEngine().getStats());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setStats(getEngine().getStats()), 500);
    return () => window.clearInterval(id);
  }, [active]);
  return stats;
}

/** rAF-based hook for a polled live value (meters etc.) without re-renders per frame */
export function useRafPoll(cb: () => void, active = true): void {
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    let alive = true;
    const loop = () => {
      if (!alive) return;
      cb();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [cb, active]);
}
