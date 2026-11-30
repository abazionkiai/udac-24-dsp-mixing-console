# UDAC — Windows Desktop App

The whole console ships as a native Windows application: an Electron shell that
bundles the **native audio engine** (engined daemon + `udac_engine.dll`), the
Next.js standalone server (the same UI) and the phone-remote hub, then opens
everything in a dedicated window. No browser, no URL bar, no port to remember.

The desktop app uses **the exact same icon as the web app** (browser tab, PWA
install, taskbar, window title bar, installer, uninstaller) — generated from
one source: `scripts/make-icons.mjs`.

## Layout

```
desktop/
  main.js               Electron main process (spawns + supervises engined, hub
                        and the bundled server, opens the window)
  preload.js            Safe bridge — "DESKTOP APP" pill + direct engine transport
  package.json          Desktop-only dependencies (electron, electron-builder)
  electron-builder.yml  Windows packaging config (NSIS + portable)
  build/                Icons (icon.ico, icon.png, installerIcon.ico) — generated
  release/              Build output (created by electron-builder)
```

## Build the Windows installer

Prerequisites (on your Windows machine):

- Node.js 20+ (with npm)
- Bun (engine daemon compile + web toolchain)
- CMake 3.24+ and a C++20 toolchain (MSVC; for the native engine)

```powershell
# 1. web app: install + production build (standalone output)
npm install            # or: bun install
npm run build:desktop  # next build + copy static/public into .next/standalone

# 2. native engine + engined daemon (cmake Release build + bun compile)
node scripts/build-engine.mjs

# 3. desktop shell: install electron toolchain
cd desktop
npm install

# 4. package
npm run dist:win
```

Output in `desktop/release/`:

- `UDAC-Setup-1.0.0.exe` — NSIS installer (choose install dir, desktop + start
  menu shortcuts, uninstaller)
- `UDAC-Portable-1.0.0.exe` — single-file portable build (no install)

## Run in dev (live reload)

```powershell
# terminal 1 — web dev server
bun run dev            # http://localhost:3000

# terminal 2 — engine daemon (native audio)
cd mini-services/engined && bun run dev

# terminal 3 — remote hub (phone control link)
cd mini-services/remote-hub && bun run dev

# terminal 4 — desktop window pointed at it
cd desktop
npm install            # first time only
npm run dev
```

## Phone remote (UDAC Remote APK / browser)

The packaged app is the HOST of the phone remote-control system:

- it spawns the bundled **remote-hub** broker on `0.0.0.0:3035`
  (`resources/app-server/remote-hub/hub.js`, bundled by
  `scripts/copy-standalone.mjs` with `bun build --target=node`);
- the bundled web server binds `0.0.0.0` (port 3000 by default,
  `UDAC_WEB_PORT` to override) so phones on the Wi-Fi can load the remote
  surface;
- the console window receives `?hub=127.0.0.1:3035&lanip=<ip>&webport=<port>`
  — the PHONE REMOTE panel shows the exact phone address next to the
  6-digit pairing code.

On the phone: install the **UDAC Remote** APK (see `mobile/README.md`) or
open `http://<pc-address>:3000` in any browser, then enter the pairing code.
First run: allow UDAC through the Windows firewall prompt (private
networks). Everything stays on the LAN — the hub whitelists, rate-limits
and audits every phone command; the operator can flip phones to read-only
or kick them at any time from the PHONE REMOTE panel.

## What the shell does for audio

- **The native engine runs as a supervised child.** The shell spawns the
  bundled `engined` daemon (`resources/engine/engined.exe`) with
  `UDAC_ENGINE_LIB` pointing at the bundled `udac_engine.dll`, waits for its
  `/health` endpoint and restarts it with capped backoff if it ever dies.
  Audio, metering and snapshots all come from the C++ engine (ADR-0001); the
  web layer is a control surface.
- **Direct transport, no gateway.** The preload bridge exposes a loopback
  engine transport (`ws://127.0.0.1:3010`) to the renderer — the packaged app
  has no Caddy gateway, so the engine client connects straight to the daemon.
- **Media permissions** (for the OBS browser-source player if it is ever
  embedded) are granted by the shell; live capture itself happens inside the
  native engine's device backends (WASAPI/ASIO), not through Chromium.
- **Autoplay policy relaxed** — file previews start immediately; the console
  engine still requires the operator to press START ENGINE (a deliberate
  broadcast-style interlock, not a browser limit).
- The bundled server is spawned with `ELECTRON_RUN_AS_NODE` on a free
  localhost port; every child (server, hub, engined) is killed cleanly on
  quit, and a second launch just focuses the running instance
  (single-instance lock).

## Icon pipeline

Change the design in `scripts/make-icons.mjs`, then:

```powershell
bun scripts/make-icons.mjs
```

Regenerates every surface at once: `public/udac-icon.svg`, `public/favicon.ico`,
PWA icons, apple-touch-icon and `desktop/build/*.ico|png`. The in-app brand
mark (`src/components/console/UdacMark.tsx`) mirrors the same geometry — keep
the constants in sync.

## Rebuilding icons after changes

The icons are committed, so this is only needed when you edit the mark.
