"use client";
/**
 * OBS BRIDGE URL HELPERS — endpoint addresses for the stream bridge
 * (mini-services/obs-bridge, port 3031, reached through the gateway via
 * XTransformPort).
 *
 * The audio PRODUCER is the engined daemon (it drains the native engine's
 * broadcast tap and forwards Int16 PCM to the bridge server-side — the
 * browser left the audio path with the Web Audio engine's removal,
 * ADR-0001). This module only computes the URLs the console page and the OBS
 * browser-source player need; bridge STATUS arrives through the engine
 * client's obsBridge push.
 */

const BRIDGE_PORT = 3031;

/** Absolute HTTP URL for the OBS Media Source stream (goes through the gateway). */
export function obsStreamUrl(): string | null {
  if (typeof window === "undefined") return null;
  return `${window.location.origin}/stream.mp3?XTransformPort=${BRIDGE_PORT}`;
}

/** Absolute URL for the OBS Browser Source page (same route, source mode). */
export function obsSourceUrl(): string | null {
  if (typeof window === "undefined") return null;
  return `${window.location.origin}/?obs-source=1`;
}
