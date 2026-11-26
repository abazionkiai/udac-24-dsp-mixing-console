import { headers } from "next/headers";
import AppGate from "@/components/AppGate";

/**
 * Route shell — the initial front-end mode is resolved EXACTLY at the server
 * (search params + user-agent), so each device paints its correct first frame:
 *   /                → frame + startup boot screen (desktop)
 *                      or the PHONE REMOTE surface (phones auto-detect)
 *   /?console=1      → the console surface itself (hydration splash only)
 *   /?remote=1       → the phone remote control surface (forced)
 *   /?desktop=1      → the full console even on a phone
 *   /?obs-source=1   → the invisible OBS renderer (never a visible splash)
 */
export default async function Home({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const pick = (key: string) => {
    const v = params[key];
    return Array.isArray(v) ? v[0] : v;
  };

  // phone first-paint — server-side user-agent sniff (the client refines it
  // with pointer/viewport heuristics after hydration)
  const h = await headers();
  const ua = (h.get("user-agent") ?? "").toLowerCase();
  const uaPhone = /android|iphone|ipod|mobile|windows phone/.test(ua) && !/ipad|tablet/.test(ua);

  const initialMode: "frame" | "console" | "obs" | "remote" =
    pick("obs-source") === "1"
      ? "obs"
      : pick("console") === "1"
        ? "console"
        : pick("remote") === "1"
          ? "remote"
          : pick("desktop") === "1"
            ? "frame"
            : uaPhone
              ? "remote"
              : "frame";

  // machine-provided deployment params (Electron shell / APK launcher):
  //   hub     — direct hub address the console host connects to
  //   lanip   — the PC's LAN address, shown to the operator for phone pairing
  //   webport — the port the phone loads this surface from
  // forwarded verbatim into the console iframe (server-side — hydration-safe)
  const fwd = (["hub", "lanip", "webport"] as const)
    .map((k) => {
      const v = pick(k);
      return v ? `${k}=${encodeURIComponent(v)}` : null;
    })
    .filter((s): s is string => s != null)
    .join("&");

  return <AppGate initialMode={initialMode} forwardedParams={fwd} />;
}
