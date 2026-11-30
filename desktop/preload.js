// UDAC desktop preload — safe, minimal bridge.
// The web app detects the desktop shell through window.udacDesktop and shows
// a "DESKTOP APP" pill in the top bar. Nothing else leaks into the renderer.
//
// engineDirect is set (packaged mode) when the Electron shell spawned the
// bundled engined daemon: the renderer then connects straight to it on the
// loopback interface instead of the dev gateway's port transform.
const { contextBridge } = require("electron");

const bridge = {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
};

if (process.env.UDAC_ENGINE_DIRECT === "1") {
  bridge.engineDirect = {
    ws: "ws://127.0.0.1:3010/",
    http: "http://127.0.0.1:3010",
  };
}

contextBridge.exposeInMainWorld("udacDesktop", bridge);
