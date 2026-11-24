// UDAC desktop preload — safe, minimal bridge.
// The web app detects the desktop shell through window.udacDesktop and shows
// a "DESKTOP APP" pill in the top bar. Nothing else leaks into the renderer.
const { contextBridge } = require("electron");

contextBridge.exposeInMainWorld("udacDesktop", {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
});
