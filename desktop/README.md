# UDAC — Windows Desktop App

The whole console ships as a native Windows application: an Electron shell that
bundles the Next.js standalone server (the same engine, graph and UI) and opens
it in a dedicated window. No browser, no URL bar, no port to remember.

The desktop app uses **the exact same icon as the web app** (browser tab, PWA
install, taskbar, window title bar, installer, uninstaller) — generated from
one source: `scripts/make-icons.mjs`.

## Layout

```
desktop/
  main.js               Electron main process (starts the bundled server, opens the window)
  preload.js            Safe bridge — the app shows a "DESKTOP APP" pill when present
  package.json          Desktop-only dependencies (electron, electron-builder)
  electron-builder.yml  Windows packaging config (NSIS + portable)
  build/                Icons (icon.ico, icon.png, installerIcon.ico) — generated
  release/              Build output (created by electron-builder)
```

## Build the Windows installer

Prerequisites (on your Windows machine):

- Node.js 20+ (with npm)
- Bun (optional — npm also works for the web app)

```powershell
# 1. web app: install + production build (standalone output)
npm install            # or: bun install
npm run build:desktop  # next build + copy static/public into .next/standalone

# 2. desktop shell: install electron toolchain
cd desktop
npm install

# 3. package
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

# terminal 2 — desktop window pointed at it
cd desktop
npm install            # first time only
npm run dev
```

## What the shell does for audio

- **Microphone permission** is granted by the shell
  (`setPermissionRequestHandler`) — live inputs enumerate without a browser
  permission prompt.
- **`setSinkId` output routing works** (Chromium audio stack) — per-output
  hardware endpoint mapping, virtual cables and the OBS bridge behave exactly
  like in the browser.
- **Autoplay policy relaxed** — file players and test generators start
  immediately; the console engine still requires the operator to press
  START ENGINE (a deliberate broadcast-style interlock, not a browser limit).
- The bundled server is spawned with `ELECTRON_RUN_AS_NODE` on a free
  localhost port and killed cleanly on quit; a second launch just focuses the
  running instance (single-instance lock).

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
