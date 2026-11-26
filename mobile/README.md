# UDAC REMOTE — Android APK

The native Android app of the UDAC phone remote-control surface. It pairs
with the **UDAC console running on your PC** (Windows desktop app or any
browser serving the console) over your Wi-Fi.

```
┌──────────────┐   Wi-Fi (same network)   ┌────────────────────────┐
│  UDAC Remote │ ──── http :3000 ───────▶ │  UDAC console (the PC) │
│    (APK)     │ ◀─── snapshots/meters ── │  web app + audio engine│
│              │ ──── ws :3035 commands ▶ │  remote-hub broker     │
└──────────────┘                          └────────────────────────┘
```

The APK bundles a small **offline launcher** (`www/`): type the PC address
once, it probes both the web server and the control hub, then hands the
WebView to the live remote surface — the same code the browser phone uses
(`/​?remote=1&hub=<pc>:3035`). Pair with the 6-digit code shown in the
console's **PHONE REMOTE** panel.

Everything security-relevant stays on the PC: the hub validates and
rate-limits every command, the console re-validates and audits each one,
and the operator can flip phones to read-only or kick them at any time.

---

## Get the APK (no local toolchain needed)

The repo builds the APK automatically on GitHub Actions
(`.github/workflows/build-apk.yml`):

- **Actions tab → build-apk → Run workflow** (or push a change under
  `mobile/`), then download the `udac-remote-apk` artifact.
- Push a tag (`v1.0.0`) to attach the APKs to a GitHub Release.
- `UDAC-Remote-debug.apk` is debug-signed and sideload-ready
  (enable "install unknown apps" once on the phone).
- `UDAC-Remote-release-unsigned.apk` is for your own release keystore.

## Build it locally (Android Studio)

Requirements: Node/Bun, JDK 17, Android Studio (SDK 34+).

```bash
bun install                 # inside mobile/
bunx cap sync android       # copies www/ into android assets
cd android
./gradlew assembleDebug     # → app/build/outputs/apk/debug/app-debug.apk
```

Or open `mobile/android` in Android Studio and run it on a device.

## Connect to the console

1. Start the UDAC console on the PC:
   - **Packaged desktop app** — it starts the remote hub (port 3035) and the
     web server (port 3000) automatically and shows the phone address in the
     PHONE REMOTE panel; allow UDAC through the Windows firewall on first
     run (private networks).
   - **Manual/dev** — `bun run dev` (project root) plus
     `bun run dev` in `mini-services/remote-hub`.
2. On the phone: open UDAC Remote → enter the PC address (e.g.
   `192.168.1.20`) → CONNECT.
3. Type the 6-digit pairing code from the console's PHONE REMOTE panel.

The console remembers the phone across reconnects (session token survives
Wi-Fi drops and app restarts within the host session).

## Project layout

```
mobile/
├── capacitor.config.ts     app id, cleartext LAN policy
├── www/                    the offline launcher (vanilla HTML/CSS/JS)
│   ├── index.html          connect screen + address book
│   ├── launcher.js         probes (http + ws) and hand-off
│   └── launcher.css        console-styled dark UI
└── android/                the committed Capacitor Android project
    ├── app/src/main/...    MainActivity (keep-screen-on), manifest
    │                       (cleartext traffic), UDAC icons/splash
    └── build.gradle        versionCode / versionName live here
```

- Icons/splash regenerate from the canonical mark:
  `bun scripts/make-android-icons.mjs` (after `scripts/make-icons.mjs`).
- The WebView never sleeps while the surface is live (mid-mix metering).
- Cleartext (`http://`/`ws://`) is enabled on purpose — the console is a
  LAN device. Keep the pairing code gate and read-only policy in mind when
  running on shared networks.

## Release signing (optional, for updates that upgrade in place)

Generate a keystore once, then add repo secrets `KEYSTORE_BASE64`,
`KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD` and extend the workflow
with `signingConfig` — the debug APK is fine for personal sideloading.
