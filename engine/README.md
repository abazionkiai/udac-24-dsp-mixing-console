# UDAC Native Engine

A production-grade, hardware-agnostic C++20 real-time audio engine for the
Universal Digital Audio Console. It owns devices, clock domains, buffers,
routing, DSP execution, metering, recording taps and real-time diagnostics.
The web UI is a control surface — strictly outside the audio thread
(ADR-0001). All DSP semantics are a faithful port of the legacy Web Audio
graph (ADR-0005) so every scene, preset and operator habit survives.

```
┌────────────── browser (control surface) ───────────────┐
│  consoleStore ── getEngine() ── EngineClient           │
│        ▲                                  │ WS :3010   │
│        │ state model                      ▼            │
│  useConsoleSync / remote-hub      ┌──── engined ────┐  │
│  (browser↔browser / phone relay)  │ Bun + bun:ffi   │  │
└───────────────────────────────────│ dlopen C ABI v1 │  │
                                    └───────┬─────────┘  │
                                            │ C ABI (opaque handle, polled)
                                   ┌────────▼─────────┐
                                   │  udac_engine.so  │
                                   │ ┌──────────────┐ │
                                   │ │ audio thread │ │ 128-frame quanta,
                                   │ │  (device cb) │ │ SPSC cmds, atomics
                                   │ ├──────────────┤ │
                                   │ │ analysis thd │ │ meters/FFT/LUFS/guard
                                   │ ├──────────────┤ │
                                   │ │ supervisor   │ │ 40 ms intelligence tick
                                   │ ├──────────────┤ │
                                   │ │ disk thread  │ │ recorder WAV writes
                                   │ └──────────────┘ │
                                   │ device backends  │ virtual / WASAPI / ASIO*
                                   └──────────────────┘
```

## Modules

| Module | Path | Contract |
|---|---|---|
| `audio_core` | `src/audio_core` | Json codec, WAV I/O, SPSC rings, param smoother, atomic snapshots, reclaimer, RT allocation guard, denormal/NaN scrubbing. |
| `dsp` | `src/dsp` | RBJ biquads (TDF2, double coefficients — bell/shelf/HP/LP/notch/all-pass/band-pass + the two-section tilt), W3C-parity compressor, waveshapers, generators (Kellet pink, log sweep, hum stacks), FFT, BS.1770-5 K-weighting + true peak. |
| `routing` | `src/routing` | Console graph (channels→buses→master→crossover→outputs→broadcast), snapshot codec, graph validation, signal trace, command application. |
| `engine` | `src/engine` | Engine lifecycle, device ownership, telemetry, intelligence supervisor, suggestions, recording, OBS tap, offline render. |
| `device_backends` | `src/device_backends` | Capability-based backends: `virtual` (deterministic, paced), `wasapi` (Windows), `asio` (gated). |
| `measurement` | `src/measurement` | Analysis thread: meter frames, spectra, band energies, feedback-risk scoring. |
| `recording` | `src/recording` | Bounded SPSC-fed WAV recorder (overflow drops + counts, never blocks audio). |
| `engine_api` | `src/engine_api` | The published C ABI (`include/udac/udac_engine.h`), ABI version 1. |

Thread model, callback rules and the verification gates live in
ADR-0003; the C ABI and daemon boundary in ADR-0002; device strategy in
ADR-0004; parity contract in ADR-0005; loudness in ADR-0006; dependency
policy in ADR-0007; out-of-process plugins in ADR-0008; the PEQ 8-band
baseline, new filter types and the shelf-design fix in ADR-0009.

## Build & test

```bash
cmake -S engine -B engine/build/release -DCMAKE_BUILD_TYPE=Release
cmake --build engine/build/release -j
cd engine/build/release && ctest --output-on-failure

# Sanitized correctness run (relaxed RT gates by design — see test_engine.cpp)
cmake -S engine -B engine/build/asan -DCMAKE_BUILD_TYPE=Debug \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer" \
  -DCMAKE_EXE_LINKER_FLAGS="-fsanitize=address,undefined" -DUDAC_BUILD_TOOL=OFF
```

The daemon (`mini-services/engined`) dlopens the built library and serves
control protocol v1 (`protocol/v1.md`) on :3010.

## Hardware backend matrix

| Backend | Platform | State | Notes |
|---|---|---|---|
| `virtual` | all | **tested (CI)** | Deterministic synthetic I/O, paced real-time thread, 2 in / 8 out, 44.1–192 kHz. Drives the offline suite, CI, and sandbox deployment. |
| `WASAPI` | Windows | **compiled + unit-tested (CI)**; on-device validation pending real hardware | Shared + exclusive, event-driven, MMCSS "Pro Audio", loopback capture for system audio. |
| `ASIO` | Windows | **gated** | Requires the Steinberg ASIO SDK (licence must be accepted; never redistributed). Build with `-DUDAC_ENABLE_ASIO=ON -DUDAC_ASIO_SDK_PATH=...`. |
| CoreAudio / ALSA / JACK / PipeWire | macOS / Linux | **unsupported in v1** | Future adapters; not claimed until built and tested on real platforms. |

## Failure-mode table (excerpt — full contract in ADR-0003)

| Failure | Engine behaviour |
|---|---|
| Audio-thread allocation | `UDAC_RT_GUARD` aborts debug/test builds; release reports `rtViolations` in health. |
| Command-queue overflow | Bounded control-side wait (50 ms), then drop + count (`cmdDrops`) + payload freed; parameters stay consistent (older command holds). |
| Recorder overflow | Newest frames dropped and counted (`recorderDrops`); the callback never blocks on disk. |
| Device removal / open failure | Engine stops cleanly; start errors surface the driver message verbatim; daemon falls back only per ADR-0004 (explicit, logged). |
| NaN/Inf or denormals | Scrubbed at strip boundaries; FTZ/DAZ enabled on the audio thread. |
| Daemon crash | Engine dies with it; `engined` restores the persisted state on restart (audio continuity, ADR-0001). |
| Browser/tab closed | Audio keeps running (daemon lifetime); control returns on reconnect. |

## Known-limitations register (honest, v1)

1. **Multi-device aggregation is rejected.** v1 runs exactly one device
   stream per engine (ADR-0004): aggregating independent clocks without
   hardware sync or asynchronous SRC would drift. Outputs beyond the active
   device's channels exist as mix buses only.
2. **WASAPI on-device validation is pending.** The backend compiles and its
   deterministic suite passes in CI (`windows-latest`), but real-driver
   validation (exclusive mode, format negotiation, loopback against physical
   hardware) is not yet performed — it is tracked, not claimed.
3. **ASIO is licence-gated**, not merely compile-gated: the Steinberg ASIO
   SDK agreement must be accepted by the builder; the SDK is never
   redistributed with this repository.
4. **File decode is WAV only** (PCM 16/24/32f). Browser codecs died with the
   Web Audio engine (ADR-0001); other formats arrive via a future
   out-of-process decoder or a later backend.
5. **Spectrum frames are JSON/base64 on protocol v1** (~130 KB/s at 20 Hz).
   Fine on localhost/LAN; a binary meters extension is a v2 protocol item if
   WAN control is ever required.
6. **macOS/Linux device backends do not exist.** No CoreAudio/ALSA/JACK/
   PipeWire adapters exist in v1 (the engine core itself builds and passes
   its deterministic suite on Linux CI).
7. **Plugin hosting (VST3) is out-of-process by design** (ADR-0008) and not
   yet implemented — no plugin editor, scan or bridge exists in v1. Nothing
   pretends otherwise.
8. **Uncalibrated SPL displays are relative dB**, never SPL
   (microphone sensitivity/calibration is not implemented).
9. **The dynamics family is the W3C-parity compressor port** (channel comp,
   master limiter, sub excursion limiter, clip guard). The prompt's wider
   family — gate/expander, true-peak brickwall limiter with oversampling,
   multiband compression, de-esser, transient shaper, sidechain filtering,
   detector-based dynamic EQ — is **not implemented** in v1.
10. **Crossovers are IIR Linkwitz-Riley only** (12/24/48 dB/oct, correct
    LR8 Butterworth-pole Qs). FIR linear-phase crossovers and selectable
    Butterworth/Bessel topologies are not implemented.
11. **The measurement suite is digital-domain**: RTA spectra, band energies,
    BS.1770-5 loudness/true-peak, feedback-risk monitoring. Impulse-response
    capture, transfer-function magnitude/phase, coherence, delay estimation
    and RT60 are not implemented (they need a reference/measurement channel
    architecture, planned with Phase 5).
12. **Recording is the stereo master mix only.** Multitrack record taps at
    configurable graph points (per-channel/bus) are not implemented.
13. **No VCA/fader groups, channel-link groups or automation lanes.**
    Snapshots/scenes and solo/mute/PFL exist; group control does not.
14. **GEQ is fixed at 31 ISO bands.** User-configurable graphic band counts
    (e.g. 15-band) are not implemented.

## Test report — v1.0.0 (this tree)

Run matrix: `ubuntu` sandbox, gcc 14, CMake 4.4.

| Suite | Checks | ASan+UBSan | Release |
|---|---|---|---|
| `test_core` (rings, smoother, json, wav, reclaimer, 8-band PEQ codec) | 104 | PASS | PASS |
| `test_dsp` (biquads vs reference + absolute shelf-shape gates, PEQ section designer incl. bandpass/allpass/tilt, LR summation, dynamics, generators, FFT, K-weighting/BS.1770-5) | 202 | PASS | PASS |
| `test_graph` (validation, 64×64×32 capacity, trace, builds, partial apply) | 54 | PASS | PASS |
| `test_engine` (offline render/spectrum, live meters, recording, OBS tap, RT stress with 8-band PEQ + tilt load, flood, removal, determinism) | 351 | PASS (correctness gates) | PASS (strict RT gates) |
| `test_intel` (leveler, guard auto/manual, suggestions, events/stats) | 67 | PASS | PASS |

Release RT stress evidence (32 channels pink + 8-band PEQ (incl. tilt) + comp
+ GEQ + crossover, 48 kHz / 256 frames, virtual backend): 955 callbacks /
5.1 s, last 2.14 ms, max 5.60 ms vs 5.33 ms deadline (one boundary graze),
**0 xruns, 100 % stability**, bit-identical offline determinism across
engines. Sanitized runs execute the same paths with correctness-only timing
gates (documented in the test source; sanitizers instrument 2–5× slowdowns by
design).

Protocol conformance: `mini-services/engined/test/proto-smoke.mjs` —
30 Hz meters, 20 Hz spectra (post 4096 bins / pre 2048), 4 Hz intel, 2 Hz
stats, signal trace, snapshot round-trip, channel removal, monitor level,
recording, LUFS — PASS against the running daemon (also a CI gate in
`engine.yml`).

## Operator safety summary

See `docs/OPERATOR.md` for the full operator runbook (gain staging, safe
start/stop, panic/mute, feedback workflow, troubleshooting). The two rules
that matter most:

- **MUTE ALL / MONITOR MUTE are always client-side commands to the engine**
  — they ride the same safe-ramp path as every parameter (no pops).
- **The engine keeps running if the browser dies.** Stop it from the console
  (ENGINE OFF) or `engined` shutdown; outputs ramp to the documented safe
  state (ADR-0003).
