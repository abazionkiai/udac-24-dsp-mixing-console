import { NextResponse } from "next/server";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function hostWithoutPort(hostHeader: string): string {
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    return end >= 0 ? h.slice(0, end + 1) : h;
  }
  const colon = h.indexOf(":");
  return colon >= 0 ? h.slice(0, colon) : h;
}

/**
 * Guard mutating Next.js API routes (POST / PUT / DELETE):
 *   1. Blocks cross-site CSRF requests via Sec-Fetch-Site and Origin/Host checks.
 *   2. When UDAC_LOCAL_API_ONLY=1 (set by the packaged Electron shell where
 *      Next.js listens on 0.0.0.0 for LAN phones), restricts mutations strictly
 *      to loopback callers so LAN devices remain read-only remote surfaces.
 */
export function guardApiMutation(req: Request): NextResponse | null {
  const host = req.headers.get("host")?.trim() ?? "";

  const fetchSite = req.headers.get("sec-fetch-site")?.toLowerCase();
  if (fetchSite === "cross-site") {
    return NextResponse.json(
      { error: "Cross-site mutation rejected" },
      { status: 403 },
    );
  }

  const origin = req.headers.get("origin");
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (host && originHost !== host.toLowerCase()) {
        return NextResponse.json(
          { error: "Cross-origin mutation rejected" },
          { status: 403 },
        );
      }
    } catch {
      return NextResponse.json(
        { error: "Invalid Origin header" },
        { status: 403 },
      );
    }
  }

  if (process.env.UDAC_LOCAL_API_ONLY === "1") {
    const hostname = hostWithoutPort(host);
    if (!LOOPBACK_HOSTS.has(hostname)) {
      return NextResponse.json(
        { error: "API mutations are restricted to the local console host" },
        { status: 403 },
      );
    }
  }

  return null;
}
