import type { CapacitorConfig } from "@capacitor/cli";

/**
 * UDAC REMOTE — Android shell configuration.
 *
 * The APK bundles a small OFFLINE launcher (www/) that:
 *   1. asks for the PC console address once (saved in an address book);
 *   2. probes the web server (http) and the control hub (websocket);
 *   3. hands the WebView over to the live remote surface:
 *        http://<pc>:<webport>/?remote=1&hub=<pc>:<hubport>
 *
 * From that point the surface is the SAME code the browser phone uses —
 * pairing code, snapshots, meters, commands — over a direct LAN socket.
 */
const config: CapacitorConfig = {
  appId: "com.udac.remote",
  appName: "UDAC Remote",
  webDir: "www",
  android: {
    // the console surface needs websockets + modern audio APIs
    allowMixedContent: true,
    webContentsDebuggingEnabled: false,
  },
  server: {
    // cleartext http:// + ws:// to the PC on the LAN is the entire point
    androidScheme: "https",
    cleartext: true,
    // Keep hand-off to local/RFC1918 LAN console addresses inside the
    // Capacitor WebView while external internet links still open externally.
    allowNavigation: [
      "localhost",
      "127.0.0.1",
      "192.168.*.*",
      "10.*.*.*",
      "172.16.*.*",
      "172.17.*.*",
      "172.18.*.*",
      "172.19.*.*",
      "172.20.*.*",
      "172.21.*.*",
      "172.22.*.*",
      "172.23.*.*",
      "172.24.*.*",
      "172.25.*.*",
      "172.26.*.*",
      "172.27.*.*",
      "172.28.*.*",
      "172.29.*.*",
      "172.30.*.*",
      "172.31.*.*",
      "*.local",
      "*.lan",
      "*.home",
      "*.internal",
    ],
  },
};

export default config;
