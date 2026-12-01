"use client";
/**
 * ▸ REMOTE HOST — the PC console side of the phone remote-control link.
 *
 * This console is the AUTHORITY of the pair:
 *   · registers itself with the remote-hub (port 3035) and owns the room;
 *   · displays the 6-digit pairing code the phone must enter;
 *   · re-validates + clamps every command a phone sends (the hub already
 *     filtered it — this is the second, authoritative validation) before it
 *     is allowed to touch the store / the audio engine;
 *   · pushes compact snapshots (throttled) and a 12 Hz meter stream to the
 *     paired phones.
 *
 * Security notes:
 *   · hostId survives page reloads in sessionStorage so the room (and the
 *     phones' session tokens) survive a console refresh;
 *   · every applied command is audited into the console log
 *     (source "REMOTE") — the operator always sees who moved what;
 *   · READ-ONLY policy + per-remote kick are one click away in the panel.
 */
import { useEffect, useRef, useState, useCallback } from "react";
import { io, type Socket } from "socket.io-client";
import { resolveHub, hubSocketOptions } from "@/lib/remote/hubUrl";
import { useConsole } from "@/store/consoleStore";
import { getEngine } from "@/lib/engine/client";
import {
  normalizeRemoteCommand,
  peakToDb10,
  type RemoteSnapshot,
  type RemoteCommand,
} from "@/lib/remote/protocol";

export interface RemotePresence {
  id: string;
  name: string;
  joinedAt: number;
  connected: boolean;
}

export interface RemoteHostState {
  hubConnected: boolean;
  hosting: boolean;
  error: string | null;
  code: string | null;
  codeExp: number | null;
  readOnly: boolean;
  remotes: RemotePresence[];
  rotateCode: () => void;
  setReadOnly: (v: boolean) => void;
  kick: (id: string) => void;
}

const HOST_ID_KEY = "udac-remote-hostId";
const SNAPSHOT_THROTTLE_MS = 250;
const METER_INTERVAL_MS = 80; // ≈12.5 Hz stream

/** Compact snapshot of exactly what a phone may see (no device ids, no graph). */
function buildSnapshot(): RemoteSnapshot {
  const s = useConsole.getState();
  const auxIds = s.buses.filter((b) => b.id !== "MAIN").map((b) => b.id);
  return {
    rev: s.syncRevision,
    host: "UDAC CONSOLE",
    scene: s.activeSceneName,
    engine: s.engineStarted,
    readOnly: false, // patched by the sender from the live policy state
    cue: s.master.monitorSource.startsWith("PFL:") ? s.master.monitorSource.slice(4) : null,
    channels: s.channels.map((c) => ({
      id: c.id,
      name: c.name,
      color: c.color,
      fader: c.fader,
      pan: c.pan,
      mute: c.mute,
      solo: c.solo,
      mainOn: c.mainOn !== false,
      gain: c.sourceLevel,
      pad: c.pad,
      phantom: c.phantom48,
      cls: c.inputClass,
      hpfOn: c.hpfOn,
      drive: c.driveDb,
      diOn: c.diOn,
      diType: c.diType,
      diLift: c.diLift,
      diPad: c.diPadDb,
      sends: auxIds.map((bus) => ({
        bus,
        v: c.sends[bus] ?? -60,
        on: c.sendOns ? c.sendOns[bus] !== false : true,
      })),
    })),
    buses: s.buses.map((b) => ({ id: b.id, name: b.name, fader: b.fader, mute: b.mute })),
  };
}

/** Apply one validated command to the authoritative store (host-side law). */
function applyRemoteCommand(from: { id: string; name: string }, cmd: RemoteCommand): void {
  // SECOND validation — never trust the relay, even though the hub filtered
  const c = normalizeRemoteCommand(cmd);
  if (!c) {
    useConsole.getState().pushLog("warn", "remote", `Rejected a malformed command from "${from.name}"`);
    return;
  }
  const st = useConsole.getState();
  const who = from.name.toUpperCase();
  const chName = (id: string) => st.channels.find((x) => x.id === id)?.name ?? id;

  switch (c.type) {
    // ── channel mix law ─────────────────────────────────────────────────
    case "ch.fader":
      st.updateChannel(c.ch, { fader: c.v });
      st.pushLog("info", "remote", `${who} — ${chName(c.ch)} FADER → ${c.v.toFixed(1)} dB`);
      break;
    case "ch.pan":
      st.updateChannel(c.ch, { pan: c.v });
      st.pushLog("info", "remote", `${who} — ${chName(c.ch)} PAN → ${c.v.toFixed(2)}`);
      break;
    case "ch.mute":
      st.updateChannel(c.ch, { mute: c.on });
      st.pushLog("info", "remote", `${who} — ${chName(c.ch)} ${c.on ? "MUTED" : "UNMUTED"}`);
      break;
    case "ch.solo":
      st.updateChannel(c.ch, { solo: c.on });
      st.pushLog("info", "remote", `${who} — ${chName(c.ch)} SOLO ${c.on ? "ON" : "OFF"}`);
      break;
    case "ch.main":
      st.updateChannel(c.ch, { mainOn: c.on });
      st.pushLog("info", "remote", `${who} — ${chName(c.ch)} MAIN ${c.on ? "ASSIGNED" : "REMOVED"}`);
      break;
    case "ch.cue": {
      const target = c.ch ? `PFL:${c.ch}` : "MAIN";
      if (st.master.monitorSource !== target) {
        st.updateMaster({ monitorSource: target });
        getEngine().setMonitorSource(target, true);
      }
      st.pushLog("info", "remote", `${who} — ${c.ch ? `CUE ${chName(c.ch)} (PFL)` : "CUE RELEASED"}`);
      break;
    }
    // ── channel preamp ──────────────────────────────────────────────────
    case "ch.gain":
      st.updateChannel(c.ch, { sourceLevel: c.db });
      st.pushLog("info", "remote", `${who} — ${chName(c.ch)} GAIN → ${c.db.toFixed(1)} dB`);
      break;
    case "ch.pad":
      st.updateChannel(c.ch, { pad: c.on });
      st.pushLog("info", "remote", `${who} — ${chName(c.ch)} PAD ${c.on ? "IN (−20 dB)" : "OUT"}`);
      break;
    case "ch.phantom":
      // the store gates 48 V to MIC-class inputs (real-world law)
      st.setChannelPhantom(c.ch, c.on);
      break;
    case "ch.class":
      st.updateChannel(c.ch, { inputClass: c.cls, phantom48: false });
      st.pushLog("info", "remote", `${who} — ${chName(c.ch)} input class → ${c.cls.toUpperCase()}`);
      break;
    case "ch.hpf":
      st.updateChannel(c.ch, { hpfOn: c.on });
      st.pushLog("info", "remote", `${who} — ${chName(c.ch)} HPF ${c.on ? "ON" : "OFF"}`);
      break;
    case "ch.drive":
      st.updateChannel(c.ch, { driveDb: c.db });
      st.pushLog("info", "remote", `${who} — ${chName(c.ch)} DRIVE → ${c.db.toFixed(1)} dB`);
      break;
    // ── DI box (real transformer isolation stage) ───────────────────────
    case "ch.di":
      st.updateChannel(c.ch, { diOn: c.on });
      st.pushLog("info", "remote", `${who} — ${chName(c.ch)} DI BOX ${c.on ? "IN CIRCUIT" : "BYPASSED"}`);
      break;
    case "ch.diType":
      st.updateChannel(c.ch, { diType: c.kind });
      st.pushLog("info", "remote", `${who} — ${chName(c.ch)} DI → ${c.kind.toUpperCase()}`);
      break;
    case "ch.diLift":
      st.updateChannel(c.ch, { diLift: c.on });
      st.pushLog("info", "remote", `${who} — ${chName(c.ch)} GROUND ${c.on ? "LIFTED" : "CONNECTED"}`);
      break;
    case "ch.diPad":
      st.updateChannel(c.ch, { diPadDb: c.db });
      st.pushLog("info", "remote", `${who} — ${chName(c.ch)} DI PAD → −${c.db} dB`);
      break;
    // ── AUX sends ───────────────────────────────────────────────────────
    case "ch.send": {
      const ch = st.channels.find((x) => x.id === c.ch);
      if (ch) st.updateChannel(c.ch, { sends: { ...ch.sends, [c.bus]: c.v } });
      break;
    }
    case "ch.sendOn": {
      const ch = st.channels.find((x) => x.id === c.ch);
      if (ch) st.updateChannel(c.ch, { sendOns: { ...(ch.sendOns ?? {}), [c.bus]: c.on } });
      break;
    }
    // ── buses (MASTER strip = MAIN bus, like the console surface) ───────
    case "bus.fader":
      st.updateBus(c.bus, { fader: c.v });
      break;
    case "bus.mute":
      st.updateBus(c.bus, { mute: c.on });
      break;
    // ── system ──────────────────────────────────────────────────────────
    case "engine.start":
      void st.startEngine().then(() => {
        useConsole.getState().pushLog("info", "remote", `${who} — ENGINE START requested from the phone`);
      });
      break;
    case "engine.stop":
      st.stopEngine();
      st.pushLog("warn", "remote", `${who} — ENGINE STOP requested from the phone`);
      break;
    case "muteAll":
      st.muteAll(c.on);
      break;
    case "clearSolo":
      st.clearSolo();
      break;
  }
}

export function useRemoteHost(): RemoteHostState {
  const [hubConnected, setHubConnected] = useState(false);
  const [hosting, setHosting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [codeExp, setCodeExp] = useState<number | null>(null);
  const [readOnly, setReadOnlyState] = useState(false);
  const [remotes, setRemotes] = useState<RemotePresence[]>([]);

  const socketRef = useRef<Socket | null>(null);
  const policyRef = useRef(false);
  const remotesRef = useRef<RemotePresence[]>([]);
  const snapshotTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    // hub target: ?hub=127.0.0.1:3035 (Electron shell, no gateway here) or
    // the same-origin gateway (sandbox default) — resolved once per mount
    const hub = resolveHub();
    const { url, opts } = hubSocketOptions(hub);
    const socket = io(url, {
      ...opts,
      transports: ["websocket", "polling"],
      forceNew: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1200,
      timeout: 8000,
    });
    socketRef.current = socket;

    // hostId survives reloads → the room, phones and tokens survive with it
    let hostId: string | null = null;
    try {
      hostId = sessionStorage.getItem(HOST_ID_KEY);
    } catch { /* private mode — fall back to a fresh id */ }

    socket.on("connect", () => {
      setHubConnected(true);
      setError(null);
      socket.emit("host:register", { hostId, hostName: "UDAC CONSOLE" });
    });
    socket.on("disconnect", () => setHubConnected(false));

    socket.on("host:ready", (p: { hostId: string; code: string; codeExp: number; readOnly: boolean; remotes: RemotePresence[] }) => {
      try {
        sessionStorage.setItem(HOST_ID_KEY, p.hostId);
      } catch { /* noop */ }
      setHosting(true);
      setCode(p.code);
      setCodeExp(p.codeExp);
      policyRef.current = p.readOnly;
      setReadOnlyState(p.readOnly);
      remotesRef.current = p.remotes ?? [];
      setRemotes(p.remotes ?? []);
    });

    socket.on("host:code", (p: { code: string; codeExp: number }) => {
      setCode(p.code);
      setCodeExp(p.codeExp);
    });

    socket.on("host:error", (p: { code: string; message: string }) => {
      setHosting(false);
      setError(p.message ?? "Host registration failed");
    });

    socket.on("host:remotes", (p: { remotes: RemotePresence[] }) => {
      remotesRef.current = p.remotes ?? [];
      setRemotes(p.remotes ?? []);
    });

    socket.on("host:remote-joined", (p: { id: string; name: string; resumed: boolean }) => {
      useConsole
        .getState()
        .pushLog("info", "remote", `PHONE "${p.name}" ${p.resumed ? "reconnected" : "paired"} — live remote control active`);
    });

    // a phone just paired / the hub wants fresh state → push a snapshot now
    socket.on("host:snapshot-request", () => {
      const snap = buildSnapshot();
      (snap as RemoteSnapshot).readOnly = policyRef.current;
      socket.emit("state:snapshot", snap);
    });

    // the phone's commands arrive here — validated once more, then applied
    socket.on("host:command", (p: { from: { id: string; name: string }; cmd: unknown }) => {
      if (!p || typeof p !== "object") return;
      if (policyRef.current) return; // defense-in-depth read-only enforcement
      applyRemoteCommand(p.from, p.cmd as RemoteCommand);
    });

    // ── snapshot broadcaster — throttled push on every console change ────
    const scheduleSnapshot = () => {
      if (snapshotTimer.current !== undefined) return;
      snapshotTimer.current = window.setTimeout(() => {
        snapshotTimer.current = undefined;
        if (!socket.connected) return;
        const snap = buildSnapshot();
        snap.readOnly = policyRef.current;
        socket.emit("state:snapshot", snap);
      }, SNAPSHOT_THROTTLE_MS);
    };

    const unsub = useConsole.subscribe((s, prev) => {
      if (
        s.channels !== prev.channels ||
        s.buses !== prev.buses ||
        s.master !== prev.master ||
        s.engineStarted !== prev.engineStarted ||
        s.activeSceneName !== prev.activeSceneName
      ) {
        scheduleSnapshot();
      }
    });

    // ── meter stream — 12.5 Hz, only while phones are listening ──────────
    const meterIv = window.setInterval(() => {
      if (!socket.connected || remotesRef.current.length === 0) return;
      const s = useConsole.getState();
      if (!s.engineStarted) return;
      const eng = getEngine();
      const ch = s.channels.map((c) => peakToDb10(eng.getChannelLevel(c.id).peak));
      const m: [number, number] = [
        peakToDb10(eng.getMasterLevelL().peak),
        peakToDb10(eng.getMasterLevelR().peak),
      ];
      socket.emit("host:meters", { t: Date.now(), ch, m });
    }, METER_INTERVAL_MS);

    // keepalive — full resync every 10 s so late/recovering phones converge
    const keepAlive = window.setInterval(() => {
      if (!socket.connected || remotesRef.current.length === 0) return;
      const snap = buildSnapshot();
      snap.readOnly = policyRef.current;
      socket.emit("state:snapshot", snap);
    }, 10_000);

    return () => {
      unsub();
      window.clearInterval(meterIv);
      window.clearInterval(keepAlive);
      if (snapshotTimer.current !== undefined) window.clearTimeout(snapshotTimer.current);
      socket.disconnect();
    };
  }, []);

  const rotateCode = useCallback(() => {
    socketRef.current?.emit("host:rotate-code");
  }, []);

  const setReadOnly = useCallback((v: boolean) => {
    policyRef.current = v;
    setReadOnlyState(v);
    socketRef.current?.emit("host:policy", { readOnly: v });
    useConsole.getState().pushLog("warn", "remote", `Remote phones set to ${v ? "READ-ONLY (listen only)" : "FULL CONTROL"}`);
  }, []);

  const kick = useCallback((id: string) => {
    socketRef.current?.emit("host:kick", { id });
  }, []);

  return { hubConnected, hosting, error, code, codeExp, readOnly, remotes, rotateCode, setReadOnly, kick };
}
