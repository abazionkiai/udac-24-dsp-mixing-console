# ADR-0007: Dependency, licence and SBOM policy

**Status:** Accepted

## Decision

The engine has **zero third-party runtime dependencies**. Everything - JSON
parser/writer, WAV codec, FFT, biquads, dynamics, oversamplers, WebSocket-facing
buffer marshalling - is first-party, auditable code with deterministic tests.
This keeps the SBOM trivial and eliminates supply-chain risk from the audio path.

Gated, opt-in components (never bundled by default):
- **Steinberg ASIO SDK** (`UDAC_ENABLE_ASIO`): proprietary licence; the developer
  must accept the agreement and download it separately; never committed or
  redistributed. CI never downloads it.
- **VST3 SDK** (plugin hosting): not used in v1 (ADR-0008).

`engined` daemon: Bun runtime (MIT core + third-party notices, single binary,
bundled by desktop packaging), no npm dependencies.

Toolchain: CMake >= 3.24, C++20 (gcc 14 / MSVC 19.3x verified in CI), CTest.
The full SBOM and licence inventory is maintained in `engine/docs/SBOM.md`.

## Consequences

- No version pinning burden beyond the toolchain; no codec/patent encumbrance in
  the engine (WAV/PCM only).
- Every hand-rolled primitive carries its own unit tests (JSON round-trip, WAV
  round-trip, FFT vs DFT reference, biquad vs analytic response).
