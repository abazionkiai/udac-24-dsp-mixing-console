# SBOM — UDAC native engine + engined daemon (v1.0.0)

Policy: ADR-0007. Every dependency is first-party audited code unless listed
below; pinned versions; licence audit before any new dependency.

## C++ engine (`engine/`)

| Component | Version | Origin | Licence | Notes |
|---|---|---|---|---|
| udac_engine_core / udac_engine | 1.0.0 | this repository | project licence | 100% first-party: Json codec, WAV I/O, SPSC rings, RBJ biquads, W3C-parity compressor, Kellet pink noise, FFT, BS.1770-5 K-weighting, console graph, engine supervisor, C API. |
| C++20 standard library | toolchain | vendor | per toolchain | gcc 14 / MSVC 19 tested in CI. |
| Win32 WASAPI / avrt / ole32 | system | Microsoft | system | Windows production backend only. |
| Steinberg ASIO SDK | not vendored | Steinberg | proprietary agreement | **Never committed or redistributed.** Build-time gated behind `UDAC_ENABLE_ASIO` + explicit SDK path after licence acceptance (ADR-0004). |

**No third-party runtime libraries** are linked by the engine beyond the
standard library and the OS audio APIs. Deliberately absent: JUCE (licence
post-2026 EULA still requires evaluation; core stays separable), VST2
(obsolete), any audio-file codec (WAV decode is in-house).

## engined daemon (`mini-services/engined/`)

| Component | Version | Licence | Notes |
|---|---|---|---|
| Bun runtime | 1.3.x | MIT | Host process; also the future desktop bundle runtime. |
| `bun:ffi` | bundled with Bun | MIT | The C ABI binding — proves the boundary (ADR-0002). |
| `@types/bun` (dev) | ^1.4.5 | MIT | Types only. |

## Engine client (web, `src/lib/engine/`)

First-party TypeScript over the platform WebSocket — no new npm
dependencies. The transport, metering cache and telemetry surface are
in-house; the console's existing web stack (Next.js/React/Zustand) is
unchanged by the native-engine migration.

## Licence posture

- Engine sources: this repository's licence (see root `LICENSE`).
- ASIO SDK integration code (`asio_backend.cpp`) is written by this project
  against the SDK headers; the SDK itself is downloaded by the developer
  after accepting the Steinberg agreement and is never distributed.
