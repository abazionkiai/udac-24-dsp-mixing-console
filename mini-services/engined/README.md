# engined — reference host for the UDAC native engine

A thin, auditable Bun daemon (**zero audio logic**) that dlopens the C++
engine shared library through its pure-C ABI (`bun:ffi`) and serves the
versioned control protocol v1 (`engine/protocol/v1.md`) on **:3010**:

- **WebSocket** — control commands (`start`, `stop`, `apply`,
  `applyChannel` (null payload = remove), `removeChannel`, `devices`,
  `assignInput`, `setMonitorLevel`, `setObsTap`, recording, intelligence
  actions, `signalTrace`) + telemetry pushes (`meters` @ 30 Hz,
  `spectrum` @ 20 Hz per target, `stats` @ 2 Hz, `intel` @ 4 Hz, `events`,
  `obsBridge` @ 1 Hz while armed).
- **HTTP** — `/health`, `/devices`, `/snapshot`, `/stats`, `/intel`,
  `/events`, `/trace`, `/config` (POST), `/upload` (multipart),
  `/recording/latest` (WAV download).

Using a non-C++ host is deliberate (ADR-0002): it proves the C ABI is the
real engine boundary. A future Rust engine only has to satisfy the same
protocol contract.

## Responsibilities

- Engine lifetime: create with persisted state (`state.json` — device,
  rate, buffer size and the last applied config), auto-start on boot (audio
  continuity — ADR-0001), SIGTERM-safe shutdown. Hot-path mutations
  (applyChannel, removals, input assignment, monitor routing) persist on a
  500 ms debounce; a full `apply` persists immediately.
- Telemetry polling at the frozen protocol cadences (the library never calls
  back); pushes are skipped entirely while no client is connected, and a
  slow client's socket backpressure drops spectra first (protocol v1).
- **OBS bridge producer**: when the OBS tap is armed, engined drains the
  broadcast PCM (`udac_obs_drain`) and forwards Int16 frames to the
  obs-bridge (:3031) — the browser left the audio path entirely.
- Recording files land in `<repo>/recordings/` (float32 WAV master mix).
  `loadFile` paths are restricted to that directory tree (uploaded via
  `/upload`); set `UDAC_ENGINE_ALLOW_ANY_PATH=1` to lift the restriction for
  local development.

## Run

```bash
# build the engine first (see engine/README.md)
cmake --build engine/build/release -j
bun run dev        # :3010, hot reload
```

Environment: `UDAC_ENGINE_LIB` overrides the library path (defaults to
`engine/build/release/libudac_engine.so` / `udac_engine.dll`).

The web client (`src/lib/engine/client.ts`) connects through the sandbox
gateway as `ws://<host>/?XTransformPort=3010` — never direct ports. The
packaged desktop app is the one exception: its Electron shell spawns this
daemon and the preload bridge hands the renderer a direct loopback
transport.

## Smoke test

```bash
bun test/proto-smoke.mjs   # against a running daemon
```

Verifies: ready handshake, config apply, 30 Hz meters with real levels,
spectra (post 4096 / pre 2048 bins), signal trace stages, snapshot
round-trip, channel removal (null payload + explicit command), monitor
level, recording start/stop, intel status — all against the frozen protocol
cadences (also a CI gate in `.github/workflows/engine.yml`).
