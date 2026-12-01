// UDAC desktop preload — safe, minimal, sandbox-compatible bridge.
// The web app detects the desktop shell through window.udacDesktop and shows
// a "DESKTOP APP" pill in the top bar. Nothing else leaks into the renderer.
//
// engineDirect (including the per-launch loopback auth token) is fetched once
// from the main process via IPC rather than process.env, so BrowserWindow
// runs with sandbox: true and secrets never appear in env/argv.
const { contextBridge, ipcRenderer } = require("electron");

const bridge = {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
};

try {
  const cfg = ipcRenderer.sendSync("udac:get-bridge-config");
  if (cfg && cfg.engineDirect) {
    bridge.engineDirect = cfg.engineDirect;
  }
} catch {
  /* dev mode or IPC unavailable */
}

contextBridge.exposeInMainWorld("udacDesktop", bridge);
