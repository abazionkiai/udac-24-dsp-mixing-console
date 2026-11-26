/**
 * ▸ HUB URL RESOLVER — the single place that decides HOW a surface reaches
 * the remote-hub broker (mini-services/remote-hub, socket.io path '/').
 *
 * One code path covers every deployment shape of the console:
 *
 *   1. SANDBOX / CLOUD (default, unchanged) — same-origin through the Caddy
 *      gateway:          io("/?XTransformPort=3035")
 *      The gateway re-routes the request to port 3035 internally.
 *
 *   2. DIRECT LAN (?hub=<host[:port]> on the page URL) — a plain socket.io
 *      connection to the hub itself:   io("http://<host>:3035", { path: "/" })
 *      Used by:
 *        · the ANDROID APK (the launcher navigates to
 *          http://<pc>:3000/?remote=1&hub=<pc>:3035)
 *        · the ELECTRON DESKTOP console (the shell loads its window with
 *          ?hub=127.0.0.1:3035 — no gateway exists on a desktop machine)
 *
 * The param lives in the URL, so it survives reloads and reconnects; it is
 * written by machines (launcher / Electron shell), never typed by a human.
 * Without it every existing deployment behaves exactly as before.
 */

export const HUB_DEFAULT_PORT = 3035;

export interface HubTarget {
  mode: "gateway" | "direct";
  /** gateway → "/?XTransformPort=3035" · direct → "http://<host>:<port>" */
  url: string;
  /** socket.io endpoint path — the hub serves engine.io at "/" */
  path: string;
}

const GATEWAY: HubTarget = { mode: "gateway", url: "/?XTransformPort=3035", path: "/socket.io" };

/** accept host · host:port · [v6]:port · scheme://host:port/path — reject junk */
function parseHubParam(raw: string): { host: string; port?: number } | null {
  const s = raw
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "") // strip accidental scheme
    .replace(/\/.*$/, "") // strip accidental path
    .replace(/\/+$/, "");
  if (!s) return null;
  const v6 = s.match(/^(\[[^\]]+\])(?::(\d+))?$/);
  const v4 = s.match(/^([a-z0-9.\-_]+)(?::(\d+))?$/i);
  const m = v6 ?? v4;
  if (!m) return null;
  const port = m[2] ? Number.parseInt(m[2], 10) : undefined;
  if (port != null && !(port > 0 && port < 65536)) return null;
  return { host: m[1], port };
}

/**
 * Resolve the hub target for the CURRENT page.
 * Safe during SSR (returns the gateway default — hooks only connect client-side).
 */
export function resolveHub(search?: string): HubTarget {
  if (typeof window === "undefined" && search === undefined) return GATEWAY;
  let qs = search;
  if (qs === undefined && typeof window !== "undefined") qs = window.location.search;
  if (!qs) return GATEWAY;
  const q = new URLSearchParams(qs);
  const parsed = parseHubParam(q.get("hub") ?? "");
  if (!parsed) return GATEWAY;
  const port = parsed.port ?? HUB_DEFAULT_PORT;
  return { mode: "direct", url: `http://${parsed.host}:${port}`, path: "/" };
}

/** socket.io connection options shared by host and remote clients */
export function hubSocketOptions(hub: HubTarget): { url: string; opts: Record<string, unknown> } {
  if (hub.mode === "direct") {
    return { url: hub.url, opts: { path: hub.path } };
  }
  return { url: hub.url, opts: {} };
}
