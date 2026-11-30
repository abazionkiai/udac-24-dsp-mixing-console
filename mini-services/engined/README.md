# engined — reference host for the UDAC native engine

A thin, auditable Bun daemon (**zero audio logic**) that dlopens the C++
engine shared library through its pure-C ABI (`bun:ffi`) and serves the
versioned control protocol v1 (`engine/protocol/v1.md`) on **:3010**:

- **WebSocket** — control commands (`start`, `stop`, `apply`,
  `applyChannel`, `devices`, `assignInput`, `setObsTap`, recording,
  intelligence actions, `signalTrace`) + telemetry pushes
  (`meters` @ 30 Hz, `spectrum` @ 20 Hz per target, `stats`, `intel`,
  `events`, `obsBridge`).
- **HTTP** — `/health`, `/devices`, `/snapshot`, `/stats`, `/intel`,
  `/events`, `/trace`, `/config` (POST), `/upload` (multipart),
  `/recording/latest` (WAV download).

Using a non-C++ host is deliberate (ADR-0002): it proves the C ABI is the
real engine boundary. A future Rust engine only has to satisfy the same
protocol contract.

## Responsibilities

- Engine lifetime: create with persisted state (`state.json`), auto-start on
  boot (audio continuity — ADR-0001), SIGTERM-safe shutdown.
- Telemetry polling at its own cadence (the library never calls back).
- **OBS bridge producer**: when the OBS tap is armed, engined drains the
  broadcast PCM (`udac_obs_drain`) and forwards Int16 frames to the
  obs-bridge (:3031) — the browser left the audio path entirely.
- Recording files land in `<repo>/recordings/` (float32 WAV master mix).

## Run

```bash
# build the engine first (see engine/README.md)
cmake --build engine/build/release -j
bun run dev        # :3010, hot reload
```

Environment: `UDAC_ENGINE_LIB` overrides the library path (defaults to
`engine/build/release/libudac_engine.so` / `udac_engine.dll`).

The web client (`src/lib/engine/client.ts`) connects through the sandbox
gateway as `ws://<host>/?XTransformPort=3010` — never direct ports.

## Smoke test

```bash
bun test/proto-smoke.mjs   # against a running daemon
```

Verifies: ready handshake, config apply, 30 Hz meters with real levels,
spectra (post 4096 / pre 2048 bins), signal trace stages, snapshot
round-trip, recording start/stop, intel status.
