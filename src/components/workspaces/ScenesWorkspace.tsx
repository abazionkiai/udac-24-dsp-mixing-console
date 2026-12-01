"use client";
/**
 * SCENES — snapshot management backed by the console database (Prisma).
 * Save / recall / delete / export / import full console configurations,
 * plus session autosave.
 */
import { useCallback, useEffect, useState } from "react";
import { Download, Lock, RefreshCw, Save, Trash2, Upload } from "lucide-react";
import { useConsole, type SerializedConsole } from "@/store/consoleStore";
import { IlluminatedButton } from "@/components/console/controls";

interface SceneDto {
  id: string;
  name: string;
  description?: string;
  category: string;
  isLocked: boolean;
  graphRevision: number;
  dataParsed: SerializedConsole | null;
  updatedAt: string;
}

export default function ScenesWorkspace() {
  const [scenes, setScenes] = useState<SceneDto[]>([]);
  const [sceneName, setSceneName] = useState("");
  const [busy, setBusy] = useState(false);
  const [importRef, setImportRef] = useState<HTMLInputElement | null>(null);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/scenes");
      const d = await r.json();
      setScenes(d.scenes ?? []);
    } catch {
      /* offline */
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/scenes")
      .then((r) => r.json())
      .then((d: { scenes?: SceneDto[] }) => {
        if (active) setScenes(d.scenes ?? []);
      })
      .catch(() => {
        /* offline */
      });
    return () => {
      active = false;
    };
  }, []);

  const saveScene = async () => {
    if (!sceneName.trim()) return;
    setBusy(true);
    try {
      const state = useConsole.getState();
      const payload: SerializedConsole = { ...state.config(), activeSceneName: sceneName.trim() };
      const r = await fetch("/api/scenes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: sceneName.trim(), data: payload }),
      });
      if (r.ok) {
        state.pushLog("info", "scenes", `Scene saved: ${sceneName.trim()}`);
        setSceneName("");
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  };

  const recallScene = (s: SceneDto) => {
    if (s.dataParsed) {
      useConsole.getState().recallConfig(s.dataParsed, s.name, "scenes");
    }
  };

  const deleteScene = async (s: SceneDto) => {
    if (s.isLocked || s.category === "factory") return;
    const r = await fetch(`/api/scenes/${s.id}`, { method: "DELETE" });
    if (r.ok) {
      useConsole.getState().pushLog("info", "scenes", `Scene deleted: ${s.name}`);
      await refresh();
    }
  };

  const exportScene = (s: SceneDto) => {
    const blob = new Blob([JSON.stringify(s.dataParsed ?? {}, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${s.name.replace(/\s+/g, "_")}.udac-scene.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importScene = async (file: File) => {
    try {
      const data = JSON.parse(await file.text()) as SerializedConsole;
      useConsole.getState().recallConfig(data, file.name.replace(/\.json$/, ""), "scenes");
      useConsole.getState().pushLog("info", "scenes", `Scene imported: ${file.name}`);
    } catch {
      useConsole.getState().pushLog("error", "scenes", `Failed to import scene file: ${file.name}`);
    }
  };

  const autosave = async () => {
    const state = useConsole.getState();
    await fetch("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: state.activeSceneName, state: { ...state.config(), activeSceneName: state.activeSceneName } }),
    });
    state.pushLog("info", "scenes", "Session autosaved to database");
  };

  return (
    <div className="p-3 space-y-3 h-full flex flex-col">
      <div className="console-panel h-11 px-3 flex items-center gap-3 shrink-0">
        <Save size={13} className="text-[var(--console-amber)]" />
        <span className="text-[11px] font-bold tracking-[0.16em] text-[var(--console-amber)]">SCENES · SNAPSHOTS</span>
        <span className="console-label hidden lg:inline">FULL CONSOLE STATE — CHANNELS · EQ RACK · ROUTING · CROSSOVER</span>
        <div className="flex-1" />
        <button onClick={() => void refresh()} className="h-7 px-2.5 rounded-sm border border-[var(--console-border)] text-[9px] tracking-widest text-[var(--console-text-dim)] hover:text-[var(--console-amber)] flex items-center gap-1">
          <RefreshCw size={11} /> REFRESH
        </button>
      </div>

      <div className="console-panel p-3 flex items-center gap-2 flex-wrap shrink-0">
        <input
          value={sceneName}
          onChange={(e) => setSceneName(e.target.value)}
          placeholder="scene name… e.g. SUNDAY SERVICE"
          className="h-9 w-64 bg-[var(--console-inset)] border border-[var(--console-border)] rounded-sm px-3 text-[11px] console-num text-[var(--console-text)] placeholder:text-[var(--console-text-faint)] outline-none focus:border-[var(--console-amber-dim)]"
        />
        <button
          onClick={() => void saveScene()}
          disabled={busy || !sceneName.trim()}
          className="h-9 px-4 rounded-sm border border-[var(--console-amber-dim)] text-[10px] tracking-widest text-[var(--console-amber)] hover:bg-[var(--console-amber)]/10 disabled:opacity-30"
        >
          SAVE CURRENT CONSOLE
        </button>
        <div className="flex-1" />
        <button onClick={() => void autosave()} className="h-9 px-4 rounded-sm border border-[var(--console-border)] text-[9px] tracking-widest text-[var(--console-text-dim)] hover:text-[var(--console-green)] hover:border-[var(--console-green-dim)]">
          AUTOSAVE SESSION
        </button>
        <button
          onClick={() => importRef?.click()}
          className="h-9 px-3 rounded-sm border border-[var(--console-border)] text-[9px] tracking-widest text-[var(--console-text-dim)] hover:text-[var(--console-amber)] flex items-center gap-1.5"
        >
          <Upload size={11} /> IMPORT
        </button>
        <input
          ref={setImportRef}
          type="file"
          accept=".json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importScene(f);
            e.target.value = "";
          }}
        />
      </div>

      {/* scene library — capped scroll zone: the screen never grows, the
          list scrolls inside its panel (standard console list behavior) */}
      <div className="flex-1 min-h-0 overflow-y-auto console-scroll pr-1">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {scenes.map((s) => (
          <div key={s.id} className="console-panel p-3 space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 min-w-0">
                {s.category === "factory" ? (
                  <Lock size={11} className="text-[var(--console-text-faint)] shrink-0" />
                ) : null}
                <span className="text-[11px] font-bold tracking-wide truncate text-[var(--console-text)]">
                  {s.name.toUpperCase()}
                </span>
              </div>
              <span className="text-[7.5px] console-num text-[var(--console-text-faint)] shrink-0">
                {s.category === "factory" ? "FACTORY" : `r${s.graphRevision}`}
              </span>
            </div>
            <div className="text-[8.5px] console-num text-[var(--console-text-faint)]">
              {new Date(s.updatedAt).toLocaleString()}
              {s.dataParsed && (
                <>
                  {" · "}
                  {s.dataParsed.channels?.length ?? 0} CH · {s.dataParsed.geqInstances?.length ?? 0}×31-BAND EQ
                </>
              )}
            </div>
            <div className="flex items-center gap-1.5 pt-1 border-t border-[var(--console-border)]">
              <IlluminatedButton label="RECALL" size="xs" color="amber" onClick={() => recallScene(s)} />
              <IlluminatedButton label="EXPORT" size="xs" onClick={() => exportScene(s)} />
              <div className="flex-1" />
              {s.category !== "factory" && (
                <button
                  onClick={() => void deleteScene(s)}
                  className="text-[var(--console-text-faint)] hover:text-[var(--console-red)] p-1"
                  aria-label={`Delete ${s.name}`}
                >
                  <Trash2 size={12} />
                </button>
              )}
              <Download size={0} className="hidden" />
            </div>
          </div>
        ))}
        {scenes.length === 0 && (
          <div className="console-panel p-6 text-center text-[10px] text-[var(--console-text-faint)]">
            No scenes yet — save the current console state as your first snapshot.
          </div>
        )}
        </div>
      </div>
    </div>
  );
}
