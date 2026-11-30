# ADR-0002: Versioned C ABI + `engined` daemon as the UI boundary

**Status:** Accepted

## Context

The prompt requires a language-neutral, versioned control contract and a stable C ABI
where practical. No C++ object ownership may cross the UI boundary, and a future Rust
engine must be able to implement the same external contract and pass the same
conformance suite.

## Decision

1. The engine core is a shared library (`libudac_engine.so` / `udac_engine.dll`)
   exporting a pure-C, opaque-handle API (`udac_engine.h`), ABI version 1.
   - Bulk state crosses as JSON strings (the exact camelCase `ConsoleConfig` shape the
     web store already persists), parsed on the calling (control) thread.
   - Hot parameters, meters, spectra and PCM taps use typed buffer-out calls
     (`udac_read_meters`, `udac_read_spectrum`, `udac_read_obs_pcm`).
   - The library never calls back into the host: events, meters and health are polled.
2. `engined` (mini-services/engined, Bun + `bun:ffi`) is the reference host: it
   dlopens the library and serves the JSON control protocol v1 over WebSocket +
   HTTP on :3010. Using a non-C++ host proves the ABI is the real boundary.
3. Protocol versioning: every message carries `v:1`; unknown commands fail loudly,
   never silently. The protocol schema lives in `engine/protocol/` and is the
   conformance target for any future engine implementation.

## Consequences

- The daemon is thin, auditable TypeScript (~800 lines) with no audio logic.
- Bun runs on Windows and Linux, so one daemon implementation serves all platforms;
  desktop packaging bundles the single-file Bun runtime (SBOM entry).
- Any host (Electron, a future Rust daemon, test harnesses) can drive the same ABI.
