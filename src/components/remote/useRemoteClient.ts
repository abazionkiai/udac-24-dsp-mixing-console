"use client";
/**
 * ▸ REMOTE CLIENT — the phone side of the phone ↔ PC control link.
 *
 * A deliberately DUMB client — that is the security posture:
 *   · it never receives (or asks for) devices, files, graph internals;
 *   · it sends only typed commands from the whitelist;
 *   · the console snapshot is display state, not a merge source — there is
 *     no "sync conflict" because only ONE side ever writes.
 *
 * Reliability:
 *   · session token survives page reloads / WiFi drops (resume, no re-pair);
 *   · optimistic UI: local edits render instantly and are confirmed by the
 *     next host snapshot (≤ 250 ms) — with a short overlay window so a late
 *     snapshot never reverts a touch in flight;
 *   · socket.io auto-reconnect with infinite attempts.
 */
import { useEffect, useRef, useState, useCallback } from "react";
import { io, type Socket } from "socket.io-client";
import { resolveHub, hubSocketOptions } from "@/lib/remote/hubUrl";
import {
  isRemoteSnapshot,
  type RemoteCommand,
  type RemoteMeters,
  type RemoteSnapshot,
} from "@/lib/remote/protocol";

const SESSION_KEY = "udac-remote-session";
const NAME_KEY = "udac-remote-name";
/** how long a local edit overrides incoming snapshots (ms) */
const OPTIMISTIC_MS = 700;
/** latency ping cadence (ms) */
const PING_MS = 4000;

export type RemoteLink =
  | "connecting" // hub socket connecting
  | "no-host" // hub reachable, no console hosting
  | "need-code" // room open — waiting for the operator's code
  | "pairing" // code submitted, waiting for the verdict
  | "live" // paired — full remote control surface
  | "lost" // host went away (room closed)
  | "kicked" // operator disconnected this phone
  | "error"; // transport-level failure

export interface Overlay {
  /** semantic key — "ch:ch1:fader" | "bus:MAIN:fader" … */
  set(key: string, value: number | boolean | string, ms?: number): void;
  get<T>(key: string, snapshotValue: T): T;
}

interface Session {
  remoteId: string;
  token: string;
}

export interface RemoteClientState {
  link: RemoteLink;
  message: string | null;
  snapshot: RemoteSnapshot | null;
  readOnly: boolean;
  latencyMs: number | null;
  hostName: string | null;
  deviceName: string;
  setDeviceName: (name: string) => void;
  pair: (code: string) => void;
  send: (cmd: RemoteCommand, overlayKey?: string, overlayValue?: number | boolean | string) => void;
  disconnect: () => void;
  metersRef: React.MutableRefObject<RemoteMeters | null>;
  overlayRef: React.MutableRefObject<Overlay>;
}

export function useRemoteClient(): RemoteClientState {
  const [link, setLink] = useState<RemoteLink>("connecting");
  // link through a ref — socket handlers & intervals are registered once but
  // must always see the CURRENT phase (stale closures would freeze the probe
  // loop on its initial state)
  const linkRef = useRef<RemoteLink>("connecting");
  const setLinkPhase = useCallback((l: RemoteLink) => {
    linkRef.current = l;
    setLink(l);
  }, []);
  const [message, setMessage] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<RemoteSnapshot | null>(null);
  const [readOnly, setReadOnly] = useState(false);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [hostName, setHostName] = useState<string | null>(null);
  const [deviceName, setDeviceNameState] = useState("MY PHONE");

  const socketRef = useRef<Socket | null>(null);
  const seqRef = useRef(0);
  const sessionRef = useRef<Session | null>(null);
  const metersRef = useRef<RemoteMeters | null>(null);

  // optimistic overlay — short-lived local truth for in-flight touches
  const [, setOverlayTick] = useState(0);
  const overlayMap = useRef(new Map<string, { v: number | boolean | string; until: number }>());
  const overlayRef = useRef<Overlay>({
    set(key, value, ms = OPTIMISTIC_MS) {
      overlayMap.current.set(key, { v: value, until: Date.now() + ms });
      setOverlayTick((t) => (t + 1) & 0xffff);
    },
    get<T>(key: string, snapshotValue: T): T {
      const e = overlayMap.current.get(key);
      if (!e) return snapshotValue;
      if (Date.now() > e.until) {
        overlayMap.current.delete(key);
        return snapshotValue;
      }
      return (typeof snapshotValue === typeof e.v ? e.v : snapshotValue) as T;
    },
  });

  // restore session + name (after mount — a lazy useState initializer would
  // read storage during SSR and desync hydration; post-mount is the
  // hydration-safe pattern for persisted identity)
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (raw) {
        const s = JSON.parse(raw) as Session;
        if (s && typeof s.remoteId === "string" && typeof s.token === "string") sessionRef.current = s;
      }
      const n = localStorage.getItem(NAME_KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- persisted identity must load AFTER hydration (see comment above)
      if (n) setDeviceNameState(n);
    } catch { /* private mode */ }
  }, []);

  const setDeviceName = useCallback((name: string) => {
    const clean = name.replace(/[^\w \-.]/g, "").slice(0, 24) || "MY PHONE";
    setDeviceNameState(clean);
    try { localStorage.setItem(NAME_KEY, clean); } catch { /* noop */ }
  }, []);

  const clearSession = useCallback(() => {
    sessionRef.current = null;
    try { sessionStorage.removeItem(SESSION_KEY); } catch { /* noop */ }
  }, []);

  useEffect(() => {
    // hub target: ?hub=<host:port> (APK / direct-LAN mode) or the same-origin
    // gateway (sandbox default) — resolved once per mount, machine-provided
    const hub = resolveHub();
    const { url, opts } = hubSocketOptions(hub);
    const socket = io(url, {
      ...opts,
      transports: ["websocket", "polling"],
      forceNew: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      timeout: 8000,
    });
    socketRef.current = socket;

    const probe = () => {
      socket.emit("remote:probe");
    };

    socket.on("connect", () => {
      setMessage(null);
      if (sessionRef.current) {
        socket.emit("remote:resume", sessionRef.current);
      } else {
        if (linkRef.current !== "pairing") setLinkPhase("connecting");
        probe();
      }
    });

    socket.on("disconnect", () => {
      if (linkRef.current === "live") setLinkPhase("lost");
      // keep the explicit reasons (kicked / host lost) — they matter more
      // than the generic reconnect notice
      if (linkRef.current !== "kicked" && linkRef.current !== "lost") {
        setMessage("Connection dropped — reconnecting…");
      }
    });

    socket.on("remote:probe:reply", (p: { roomOpen: boolean; hostName: string | null }) => {
      if (sessionRef.current) return; // resume path owns the state
      if (linkRef.current === "pairing") return; // a pair attempt is in flight
      setHostName(p.hostName ?? null);
      setLinkPhase(p.roomOpen ? "need-code" : "no-host");
    });

    socket.on("remote:paired", (p: { remoteId: string; token: string; hostName: string; readOnly: boolean; resumed: boolean }) => {
      sessionRef.current = { remoteId: p.remoteId, token: p.token };
      try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(sessionRef.current)); } catch { /* noop */ }
      setHostName(p.hostName);
      setReadOnly(p.readOnly);
      setMessage(null);
      setLinkPhase("live");
    });

    socket.on("remote:snapshot", (p: unknown) => {
      if (!isRemoteSnapshot(p)) return;
      setSnapshot(p);
      setReadOnly(p.readOnly);
    });

    socket.on("remote:meters", (p: RemoteMeters) => {
      if (p && typeof p.t === "number" && Array.isArray(p.ch)) metersRef.current = p;
    });

    socket.on("remote:policy", (p: { readOnly: boolean }) => setReadOnly(!!p.readOnly));

    socket.on("remote:host-lost", () => {
      clearSession();
      setSnapshot(null);
      setLinkPhase("lost");
      setMessage("The console closed the link (host offline).");
    });

    socket.on("remote:host-back", () => {
      setMessage(null);
    });

    socket.on("remote:kicked", (p: { reason?: string }) => {
      clearSession();
      setSnapshot(null);
      setLinkPhase("kicked");
      setMessage(p?.reason ?? "Disconnected by the console operator.");
    });

    socket.on("remote:error", (p: { code: string; message: string }) => {
      const code = p?.code ?? "ERROR";
      setMessage(p?.message ?? "Pairing failed.");
      if (code === "NO_HOST") {
        setLinkPhase("no-host");
      } else if (code === "BAD_SESSION") {
        clearSession();
        setLinkPhase("need-code");
      } else {
        // BAD_CODE · CODE_EXPIRED · LOCKED · ROOM_FULL — back to the code pad
        setLinkPhase("need-code");
      }
    });

    const ping = window.setInterval(() => {
      if (socket.connected) socket.emit("remote:activity");
    }, PING_MS);
    socket.on("remote:activity:pong", (p: { t: number }) => setLatencyMs(Math.max(0, Date.now() - p.t)));

    // periodic re-probe while waiting for a host (phone sits on the pairing
    // screen; the moment the console starts hosting we flip to the code pad)
    const probeIv = window.setInterval(() => {
      if (socket.connected && !sessionRef.current &&
          (linkRef.current === "no-host" || linkRef.current === "need-code" || linkRef.current === "connecting")) {
        probe();
      }
    }, 3000);

    return () => {
      window.clearInterval(ping);
      window.clearInterval(probeIv);
      socket.disconnect();
    };
  }, [clearSession, setLinkPhase]);

  // deviceName through a ref so pair() always sends the latest name
  const deviceNameRef = useRef<string>("");
  useEffect(() => { deviceNameRef.current = deviceName; }, [deviceName]);

  const pair = useCallback((code: string) => {
    const socket = socketRef.current;
    if (!socket || !socket.connected) return;
    setLinkPhase("pairing");
    setMessage(null);
    socket.emit("remote:pair", { code, name: deviceNameRef.current || "MY PHONE" });
  }, [setLinkPhase]);

  const send = useCallback((cmd: RemoteCommand, overlayKey?: string, overlayValue?: number | boolean | string) => {
    if (overlayKey !== undefined && overlayValue !== undefined) {
      overlayRef.current.set(overlayKey, overlayValue);
    }
    const socket = socketRef.current;
    if (!socket || !socket.connected) return;
    socket.emit("remote:command", { seq: ++seqRef.current, cmd });
  }, []);

  const disconnect = useCallback(() => {
    socketRef.current?.emit("remote:leave");
    clearSession();
    setSnapshot(null);
    setLinkPhase("need-code");
  }, [clearSession, setLinkPhase]);

  return {
    link, message, snapshot, readOnly, latencyMs, hostName,
    deviceName, setDeviceName, pair, send, disconnect,
    metersRef, overlayRef,
  };
}
