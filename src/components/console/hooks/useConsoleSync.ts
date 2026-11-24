"use client";
/**
 * Multi-console synchronization — socket.io client for the console-sync
 * mini-service (port 3030 via gateway). Implements:
 *   - broadcast local state changes (debounced)
 *   - receive remote state changes
 *   - presence of connected consoles
 *   - engine log relay
 */
import { useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { useConsole, type SerializedConsole } from "@/store/consoleStore";

export interface PresenceEntry {
  socketId: string;
  workspace: string;
  connectedAt: number;
}

export function useConsoleSync() {
  const [connected, setConnected] = useState(false);
  const [presence, setPresence] = useState<PresenceEntry[]>([]);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const applyingRemote = useRef(false);
  const lastSentRev = useRef(0);

  useEffect(() => {
    const socket = io("/?XTransformPort=3030", {
      transports: ["websocket", "polling"],
      forceNew: true,
      reconnection: true,
      reconnectionAttempts: 8,
      reconnectionDelay: 1200,
      timeout: 8000,
    });
    socketRef.current = socket;

    socket.on("connect", () => setConnected(true));
    socket.on("disconnect", () => setConnected(false));
    socket.on("presence:update", (list: PresenceEntry[]) => setPresence(list ?? []));
    socket.on("activity:pong", (p: { t: number }) => setLatencyMs(Date.now() - p.t));

    socket.on("state:remote", (env: { revision: number; clientId: string; state: SerializedConsole }) => {
      if (!env || env.clientId === useConsole.getState().clientId) return;
      applyingRemote.current = true;
      useConsole.getState().remoteApply(env.state, env.revision);
      // keep local revision above remote so our next edit wins
      if (useConsole.getState().syncRevision <= env.revision) {
        useConsole.setState({ syncRevision: env.revision + 1 });
      }
      applyingRemote.current = false;
    });

    const ping = window.setInterval(() => socket.emit("activity:ping"), 5000);
    const flap = window.setInterval(() => {
      socket.emit("workspace:focus", { workspace: useConsole.getState().workspace });
    }, 4000);

    return () => {
      window.clearInterval(ping);
      window.clearInterval(flap);
      socket.disconnect();
    };
  }, []);

  // broadcast local changes (debounced)
  useEffect(() => {
    let timer: number | undefined;
    const unsub = useConsole.subscribe((state, prev) => {
      if (applyingRemote.current) return;
      const changed =
        state.channels !== prev.channels ||
        state.buses !== prev.buses ||
        state.geqInstances !== prev.geqInstances ||
        state.crossover !== prev.crossover ||
        state.master !== prev.master ||
        state.outputs !== prev.outputs ||
        state.activeSceneName !== prev.activeSceneName;
      if (!changed || state.syncRevision <= lastSentRev.current) return;
      const socket = socketRef.current;
      if (!socket || !socket.connected) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        lastSentRev.current = state.syncRevision;
        const cfg: SerializedConsole = {
          ...useConsole.getState().config(),
          activeSceneName: useConsole.getState().activeSceneName,
        };
        socket.emit("state:update", {
          revision: useConsole.getState().syncRevision,
          clientId: useConsole.getState().clientId,
          origin: useConsole.getState().workspace,
          state: cfg,
        });
      }, 180);
    });
    return () => {
      window.clearTimeout(timer);
      unsub();
    };
  }, []);

  return { connected, presence, latencyMs };
}
