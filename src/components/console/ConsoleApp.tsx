"use client";
/**
 * ConsoleApp — application shell.
 * One engine · one signal graph · multiple synchronized workspaces.
 *
 * The console is a fully client-side instrument (audio engine, meters,
 * clocks); the shell renders after mount to avoid SSR/hydration mismatches
 * of live time- and telemetry-driven content.
 */
import { useSyncExternalStore, useEffect } from "react";
import { useConsole } from "@/store/consoleStore";
import { useConsoleSync } from "./hooks/useConsoleSync";
import { useRemoteHost } from "./hooks/useRemoteHost";
import TopBar from "./TopBar";
import NavRail from "./NavRail";
import FooterBar from "./FooterBar";
import WorkspaceRouter from "./WorkspaceRouter";
import StartupScreen from "./StartupScreen";

const emptySubscribe = () => () => {};

export default function ConsoleApp() {
  // hydration-safe client detection (server renders false, client renders true)
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const { connected, presence, latencyMs } = useConsoleSync();
  // PHONE REMOTE — this console is the host/authority: pairing code,
  // snapshot/meter streams out, validated commands in (see useRemoteHost)
  const remote = useRemoteHost();

  // discover live inputs on mount (no permission prompt — labels stay generic
  // until the operator starts the engine or runs SYNC INPUTS). Hot-plug aware.
  useEffect(() => {
    void useConsole.getState().refreshInputs(false);
    if (typeof navigator !== "undefined" && navigator.mediaDevices?.addEventListener) {
      const onChange = () => void useConsole.getState().refreshInputs(false);
      navigator.mediaDevices.addEventListener("devicechange", onChange);
      return () => navigator.mediaDevices.removeEventListener("devicechange", onChange);
    }
  }, []);

  if (!mounted) {
    // the surface document's own hydration splash — same design as the boot
    // screen, static (the frame-level boot overlay covers the load period)
    return <StartupScreen mode="surface" />;
  }

  return (
    <div className="console-root h-screen flex flex-col overflow-hidden">
      <TopBar syncConnected={connected} presence={presence} latencyMs={latencyMs} remote={remote} />
      <div className="flex-1 flex min-h-0">
        <NavRail />
        {/* The workspace pane is the ONLY zone that may scroll — and only
            when a page's content genuinely exceeds the frame (deep
            engineering pages). The screen itself never moves: the chrome
            (top bar, nav rail, footer) stays locked, like a console surface. */}
        <main className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden console-scroll">
          <div className="h-full flex flex-col">
            <WorkspaceRouter />
          </div>
        </main>
      </div>
      <FooterBar />
    </div>
  );
}
