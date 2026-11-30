# UDAC / UHAC-24 — Universal Digital Audio Console

A **24-channel professional DSP mixing console** — a full
input-strip-per-channel experience (gain, 48 V, class/Hi-Z/DI, EQ,
compressor, buses, scenes, metering) running on a **native C++20 real-time
audio engine** (`engine/`, served by the `engined` daemon over a versioned
control protocol), with a **browser control surface**, a **phone remote
app**, and a **Windows desktop build**.

```
        ┌────────────────────────────────────────────────┐
        │  PC — the console (authority: audio engine)    │
        │  engined :3010 · C++20 engine · Next.js UI     │
        └──────┬─────────────────────────────▲───────────┘
   http :3000  │                             │ snapshots ≤250 ms · meters 12.5 Hz
   (web page)  │      ┌───────────────┐      │ validated commands
               ▼      │ REMOTE-HUB    │◄─────┘
        ┌────────────►│ :3035 broker  │◄─────────────┐
        │             └───────────────┘              │
   ┌────┴─────────┐  pairing code · sessions    ┌────┴─────────┐
   │ PHONE        │  rate limits · read-only    │ OBS STUDIO   │
   │ UDAC Remote  │  policy enforcement         │ obs-bridge   │
   │ APK / browser│                             │ :3031 mp3/ws │
   └──────────────┘                             └──────────────┘
```

| Surface | What it is |
|---|---|
| **PC console** | The mixer itself — `bun run dev`, then open the app |
| **UDAC Remote (Android)** | The phone control surface — an APK with an offline launcher that pairs over Wi-Fi |
| **remote-hub** | The secure broker between them (pairing codes, validation, throttling) |
| **obs-bridge** | Streams the finished master mix into OBS (browser source or MP3) |
| **Desktop app** | Electron shell that bundles everything into a Windows installer |

## Quick start (development)

```bash
bun install
bun run db:push        # SQLite via Prisma
cmake -S engine -B engine/build/release -DCMAKE_BUILD_TYPE=Release
cmake --build engine/build/release -j   # the native audio engine
bun run dev            # console on http://localhost:3000
```

Then start the engine daemon and the services (run each in its folder with
`bun run dev`):

| Service | Port | Job |
|---|---|---|
| `mini-services/engined` | 3010 | **the engine daemon** — dlopens the native C++ engine and serves control protocol v1 (audio + meters + snapshots); start this or the console has no audio backend |
| `mini-services/console-sync` | 3030 | live console-state sync between surfaces |
| `mini-services/obs-bridge` | 3031 | master mix → OBS (WS PCM + HTTP MP3) |
| `mini-services/remote-hub` | 3035 | phone ↔ PC control broker (pairing, security) |

## Get the phone app (APK)

The repo builds the signed APK on GitHub Actions and publishes it to
**[Releases](https://github.com/abazionkiai/udac-24-dsp-mixing-console/releases/latest)**:

1. Open the Releases page **on the phone** (signed in to GitHub).
2. Tap `UDAC-Remote-…-release.apk` → allow "install unknown apps" once → install.
3. Open **UDAC Remote** → type the PC address → **CONNECT**.
4. Enter the 6-digit pairing code from the console's **PHONE REMOTE** panel.

The console itself shows a **QR of the release link** in that panel — scan it
with the phone camera. Details, local builds and signing notes:
**[mobile/README.md](mobile/README.md)**.

## Repository map

| Path | Contents |
|---|---|
| `src/` | The console app — engine client, schema, UI, remote host/client |
| `engine/` | **The native C++20 audio engine** — [engine/README.md](engine/README.md) (architecture, backends, test report, limitations) |
| `src/lib/remote/` | Shared protocol (24 typed commands, clamps, snapshots) |
| `mobile/` | The Android APK project (Capacitor, committed `android/` tree) |
| `desktop/` | Electron shell + Windows packaging — [desktop/README.md](desktop/README.md) (spawns + supervises engined and ships the native engine) |
| `mini-services/` | Independent Bun services (see each folder's README) |
| `prisma/` | Database schema (SQLite) |
| `scripts/` | Icon generation, standalone bundling helpers |
| `public/hardware/` | **UHAC-24 DIY hardware docs** — build guide + full schematics (PDF/PNG/SVG) |
| `tests/`, `examples/` | Runtime/build test scripts, WebSocket examples |
| `upload/` | Project briefs and reference material |

## Security model (phone remote)

Nothing is trusted on the phone side beyond the pairing gate:

- 6-digit crypto code, 10-minute TTL, 5 failed attempts → source lockout.
- Every command is **validated twice** (hub whitelist + console re-validation),
  clamped to safe ranges, rate-limited (token bucket), and audited in the log.
- Phones can be flipped to **read-only** or kicked per device at any time;
  the console stays the single authority — phones send intents, never state.

## Hardware companion

`public/hardware/UHAC-24-Build-Guide.pdf` documents the DIY 24-channel audio
interface that pairs with this software: mic/line/inst cards, transformer-isolated
DI, summing and the control-surface wiring — sheet-by-sheet schematics included.

## License

MIT — see [LICENSE](LICENSE).
