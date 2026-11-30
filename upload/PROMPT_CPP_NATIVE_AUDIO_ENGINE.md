# Production Build Prompt — C++ Native Audio Engine

**Project:** Church Intelligence Audio Console  
**Deliverable:** A production-grade, hardware-agnostic C++ native real-time audio engine  
**Priority order:** (1) audible clarity and signal integrity, (2) stability and safe failure, (3) predictable latency, (4) routing and professional DSP capability, (5) maintainability and extensibility.

## Your role and execution rules

Act as a principal audio-software architect, DSP engineer, Windows pro-audio engineer, C++ systems engineer, test engineer, and technical lead. Build the native engine as a serious live-sound processing platform, not as a toy mixer or a collection of demos.

1. **Inspect before changing anything.** Read the existing repository, build scripts, architecture notes, coding conventions, current application integration, and tests. Identify existing reusable work. Do not overwrite unrelated product code. Produce an implementation plan and architecture decision records before making invasive changes.
2. **Keep the engine hardware-agnostic.** Do not hardcode or brand the design around Yamaha MG16XU, ASUS Xonar DGX, UMC1820, or any single mixer/interface. Those may be optional test devices only when physically available. Support analog mixers through their audio interfaces, digital mixers, USB interfaces, sound cards, and future network-audio adapters through capability-based backends.
3. **Do not build a fake “AI audio engine.”** The real-time DSP path must be deterministic, measured, and independent of AI/network services. AI may analyse telemetry or recommend settings outside the audio callback; it must never block, stall, or directly mutate live processing without an operator-approved, validated command.
4. **Do not claim production readiness without evidence.** Every claimed feature needs implementation, tests, failure handling, and operator documentation. Mark unavailable features honestly. No mock meters or fake device support.
5. **Work in vertical slices.** First deliver a real device-to-output path with metering, safe mute, routing, and diagnostics. Then add DSP and advanced modules in gated phases. Keep the app buildable after each phase.
6. **Keep a machine-readable capability matrix, test report, dependency/license inventory, threat model, and known-limitations register current.** Pin dependency versions and record why each dependency is selected.

## Product mission and non-negotiable architecture

Build a native C++ engine that can run as a reusable library behind the Church Intelligence Audio Console. The engine owns audio devices, clock domains, buffers, routing, DSP execution, metering, recording taps, and real-time diagnostics. The UI, AI services, databases, file browsers, and network clients remain outside the real-time audio thread.

Use a versioned, language-neutral control contract and a stable C ABI boundary where practical. Expose asynchronous control commands, state snapshots, meters, and device capabilities. Do not expose C++ object ownership across the UI boundary. A future Rust engine must be able to implement the same external contract and pass the same conformance suite.

### Initial capacity and formats

- Design for at least **64 logical input channels**, **64 logical buses**, and **32 physical output channels**, with configuration-driven expansion. Actual hardware channel counts are determined by the selected device and driver.
- Support mono, stereo, and linked multi-channel groups; flexible channel maps; arbitrary input-to-bus and bus-to-output routing; no hardcoded stereo-only graph.
- Negotiate device-native formats and support PCM integer formats plus float32/float64 where the driver exposes them. Use float32 as the normal internal audio format; use float64 for coefficient design, reference calculations, and selected accumulation/analysis tasks where justified. Never claim that double precision automatically sounds better.
- Target common pro-audio rates from 44.1 kHz through 192 kHz, subject to device support. Handle actual callback frame counts dynamically; do not assume a fixed block size.
- Validate 32, 64, 128, 256, 512, and 1024-frame callback configurations. Low buffer sizes are goals, not promises; let the driver and device determine supported settings.

## Required platform and hardware layer

Create a backend abstraction with device enumeration, stable device identity, input/output channel capabilities, supported sample formats/rates, buffer information, clock information when available, stream lifecycle, error reporting, loopback and device-change notifications.

**Windows is the first production target.** Provide:
- ASIO support through the current Steinberg ASIO SDK or a framework adapter. Verify and comply with the current ASIO SDK license before external distribution. For a proprietary/closed-source ASIO host, the current Steinberg FAQ says the proprietary ASIO SDK agreement applies even when accessing existing drivers; it is described as royalty-free, but it must be signed/countersigned before external distribution. Do not redistribute the SDK as a standalone toolkit.
- WASAPI shared and exclusive modes, event-driven buffering where supported, and Windows loopback capture for system/desktop audio. Use appropriate MMCSS scheduling for time-sensitive audio threads; do not blindly raise every thread to the highest priority.
- Clear device selection, channel mapping, sample-rate negotiation, exclusive-device conflict reporting, disconnect/reconnect handling, and a safe fallback to another supported backend only after explicit operator confirmation.

Design later adapters for macOS CoreAudio and Linux ALSA/JACK/PipeWire. Do not mark them supported until built and tested on their actual platforms. Multi-device aggregation is not guaranteed by the OS or driver. Model independent clock domains and provide high-quality asynchronous sample-rate conversion for clock drift; require hardware clock sync, aggregate-driver support, or explicit resampling where needed.

## Signal graph and routing contract

Implement a typed directed signal graph. Each node declares input/output arity, sample format, channel layout, latency, tail behaviour, bypass policy, and real-time safety classification. Validate the graph before activation: detect cycles, invalid channel maps, incompatible formats, unreachable outputs, and impossible routes. Support deliberate feedback paths only through an explicit, bounded feedback-safe feature, never by accidentally allowing a graph cycle.

Provide clear signal tracing: select any source channel and follow its route through every insert, send, subgroup, matrix, crossover lane, and physical output. Show gain, polarity, mute/solo state, meter data, latency, and clipping at each stage. A signal must be traceable end-to-end without guessing.

A single central engine owns the signal graph. Do not create a confusing second “main DSP” stage. Speaker-specific DSP belongs to configurable output lanes inside the same graph. A multi-way loudspeaker can fan out through a crossover into separate driver lanes; a full-range powered speaker can use a single output lane and its own EQ/delay/limiter if required.

Required source types: hardware inputs, virtual inputs, WASAPI loopback/desktop capture, media playback, internal buses, and future network-audio adapters. Required destinations: physical outputs, main L/R and mono, aux/foldback, subgroup, matrix, monitor, recording taps, stream outputs, and user-defined buses. Provide pre/post-fader sends, direct outs, insert points, mix-minus, and configurable output patching.

## Professional processing features

All processors must expose documented units, ranges, defaults, metering, bypass, latency, automation behaviour, parameter smoothing, and safe-state behaviour. Provide input/output trim, gain staging, polarity inversion, phase controls where meaningful, channel delay, pan/balance, stereo linking, channel/bus naming, mute, solo, PFL/AFL, fader groups, VCA-style control groups, snapshots/scenes, scene-safe controls, undoable parameter changes, and automation lanes.

### EQ and filtering

- Parametric EQ with at least 8 fully parametric bands per channel as a configurable baseline; support more bands without architectural redesign.
- Bell/peak, low/high shelf, low/high pass, band-pass, notch, all-pass, tilt, and variable-Q filter types.
- Selectable slopes and filter topologies, including Butterworth and Linkwitz-Riley where mathematically appropriate; provide a documented Bessel option if implemented.
- 31-band graphic EQ and user-configurable graphic band counts; per-channel, bus, and output EQ.
- Dynamic EQ with detector modes, attack/release, threshold, ratio/range, external sidechain where applicable, and gain-reduction metering.
- Frequency and phase plots, spectrum overlay, filter enable states, band audition, copy/paste, channel linking, and A/B comparison.
- Use double-precision coefficient calculation where useful, stable coefficient forms, validated pole/radius limits, denormal protection, and click-free parameter interpolation. Do not update filter coefficients discontinuously during a block if that can create artefacts.

### Crossovers and speaker DSP

- IIR crossover options: Linkwitz-Riley (including 2nd/4th/8th order where valid), Butterworth, and Bessel when designed and tested correctly.
- FIR linear-phase crossover option with selectable tap length/window/transition characteristics, explicit latency reporting, phase and pre-ringing trade-off explanation, and CPU budgeting.
- Per-output and per-driver-lane high/low-pass, EQ, delay, polarity, phase alignment, gain, mute, solo, limiter, and protection profile.
- Multi-way routing (2-way, 3-way, 4-way and user-defined) without assuming a specific speaker brand.
- Speaker alignment tools: distance/time alignment, polarity checks, impulse-response view, crossover summation and phase checks, and a safe output commissioning mode.
- Speaker protection must require confirmed driver/amplifier specifications. Never invent RMS, peak, impedance, excursion, or thermal limits. Make the operator confirm all protection thresholds before enabling a protective profile.

### Dynamics and corrective processing

Provide expander, gate, compressor, peak limiter, true-peak limiter with oversampling/lookahead options, multiband compression, de-esser, transient shaping, sidechain filtering, soft clipping/saturation as optional creative tools, and automatic gain control only as an explicitly enabled feature. Every lookahead or oversampled stage must report latency and CPU cost. Provide gain-reduction, input/output, threshold, and sidechain meters.

### Feedback intelligence

Implement feedback-risk monitoring using spectral peak persistence, narrowband growth, coherence/route context when available, and operator-configurable thresholds. Provide ring-out assistance and suggested narrow-band notches. Automatic notch insertion must be opt-in, bounded by maximum number/depth/Q, rate-limited, undoable, and accompanied by clear operator notification. Never let an AI model autonomously make unbounded live EQ changes. Detect feedback only where a valid microphone-to-speaker acoustic loop exists; explain that software cannot infer every acoustic condition from spectrum alone.

### Measurement, acoustic and room analysis

- Real-time spectrum analyser with selectable FFT sizes, averaging, peak hold, octave/third-octave views, spectrogram, and per-channel/bus/output selection.
- Calibrated SPL mode requiring known microphone sensitivity/calibration; uncalibrated mode must be labelled relative dB, not SPL.
- Measurement signal generator: sine, sweep, pink noise, white noise, and band-limited noise with safe level ramp/mute.
- Impulse response, transfer-function magnitude/phase, coherence where reference and measurement signals are available, delay estimation, and room-decay/RT60 estimates where methodology and signal quality support it.
- Measurement and auto-EQ must produce explainable recommendations with before/after plots and an operator confirmation step.

### Bass, instrument and virtual DI tools

Provide instrument input channel presets, bass EQ/dynamics, amp/cabinet simulation and IR convolution where appropriate, plus a Virtual DI processing mode for signals already captured by an interface. Clearly disclose that software cannot recreate a physical DI box's input impedance, transformer isolation, ground lift, or recover clipping/noise introduced before the ADC. Recommend a proper Hi-Z input or hardware DI for passive instruments when required. Keep “hardware DI” and “software-only” signal paths distinct in the user-visible routing model.

### Stream, record, playback and monitoring

- Independent front-of-house, monitor, and livestream mixes; mix-minus and configurable monitor buses.
- WASAPI loopback/system-audio capture on Windows; route selected desktop applications only where the platform provides reliable isolation, otherwise label the capture as system mix.
- Multitrack record taps at configurable graph points; recording disk I/O must run off the audio thread through preallocated bounded queues. Define overflow behaviour and never block the callback on disk/network I/O.
- Media playback and file decoding outside the callback; predecode/buffer and resample as required.
- Input/output meters: sample peak, RMS, peak hold, clip indicators, gain reduction, and true-peak/loudness metering aligned with ITU-R BS.1770-5. Label meter type and time window.
- Output mute/panic, per-output mute, safe start/stop ramps, and click/pop protection.

### Plugin and extension model

Support an extension architecture. VST3 hosting is a pro capability, but third-party plugins are untrusted native code. Use the current VST3 SDK (VST 3.8 is MIT-licensed according to Steinberg's developer portal) with required copyright/license notices and trademark guidance. Prefer a separate plugin-host process with bounded shared-memory audio transport, watchdog, crash detection, timeout policy, and automatic bypass/recovery. Do not run an untrusted plugin editor, disk I/O, or network code in the engine callback. A plugin may be allowed in-process only after explicit user choice and documented risk. Treat every plugin's latency, tail, channel layout, automation, and crash state as graph metadata.

## Real-time reliability rules (release blockers)

The device callback / render thread must not perform heap allocation/deallocation, blocking mutex/RW-lock acquisition, waits, file/network I/O, UI work, logging, device enumeration, plugin scanning, unbounded loops, or object destruction that may free large resources. Preallocate all buffers, DSP state, queues, and graph resources before activation. Use lock-free or wait-free communication suitable for the producer/consumer topology; prove the queue design and overflow policy. Prepare a new immutable graph off-thread, then swap at a safe block boundary; defer destruction to a non-real-time reclamation thread. Parameter changes must be smoothed and transferred through bounded queues/atomics.

Protect against denormals, NaN/Inf propagation, overload, graph reconfiguration, device removal, buffer-size change, suspend/resume, and callback errors. On critical failure, move outputs to a documented safe state with a short ramp/mute instead of emitting a pop or uncontrolled full-scale transient. Never claim absolute glitch-free operation across all Windows machines.

Instrument callback duration, deadline slack, maximum and percentile execution time, xrun/underrun/overrun counts, queue overflow, dropped frames, device resets, graph-swap duration, per-node CPU estimates, and clipping. Telemetry must be sampled/published without blocking the audio thread.

## Required engineering quality

- C++20 minimum (C++23 only where toolchain support is verified), CMake, clear module boundaries, warnings-as-errors for owned code where practical, clang-format, clang-tidy, static analysis, ASan/UBSan in test builds, and CI on the supported Windows toolchain.
- Separate `audio_core`, `dsp`, `routing`, `device_backends`, `plugin_host`, `measurement`, `recording`, and `engine_api` modules. No UI framework dependency in the DSP core.
- Prefer simple auditable DSP code or well-maintained libraries. JUCE 9 is an optional candidate for device/DSP/GUI infrastructure, not a hidden mandatory dependency. Before selecting it, evaluate the current JUCE 9 EULA: the June 2026 EULA lists Starter (up to USD 20,000 annual revenue/funding), Indie (up to USD 300,000), and Pro (no limit), with current subscription/perpetual terms. Verify directly before commercial release. Keep the core separable if licensing or future portability makes JUCE undesirable.
- Avoid obsolete VST2 dependencies. VST3 3.8 licensing is MIT per Steinberg's current portal. Audit every transitive dependency and codec license.
- Use CMake presets, reproducible release builds, debug symbols, crash dumps, signed installers where appropriate, and a software bill of materials.

## Validation and release gates

Create an automated signal-quality suite using generated impulses, logarithmic sweeps, stepped sines, multitone signals, pink noise, silence, near-full-scale peaks, DC, subsonic content, high-frequency content, and representative speech/music files. Compare every DSP stage against independently calculated high-precision reference vectors. Include deterministic offline render mode so tests do not depend on physical hardware.

Minimum test gates:
1. **Transparent path:** bypassed/unprocessed float path is bit-transparent where no format/rate conversion occurs; document any intentional conversion/dither.
2. **EQ:** compare magnitude/phase against a high-precision reference across rates, Q values, gain extremes, and Nyquist edge cases; target magnitude error no worse than 0.05 dB outside defined transition bands.
3. **Crossover:** verify branch response, phase, latency, polarity and summed response for each supported topology; target LR alignment/summation within 0.25 dB around the design crossover when its assumptions are met.
4. **Dynamics/limiting:** validate attack/release, threshold, ratio, sidechain, lookahead latency, oversampling and true-peak behaviour against reference vectors. True-peak/loudness meter compliance test against ITU-R BS.1770-5 reference vectors, target within 0.1 dBTP / 0.1 LU where applicable.
5. **Routing:** automated graph tests for 64+ logical inputs, 32+ outputs, arbitrary mapping, bus sends, split/merge, channel linking, scene recall and cycle rejection.
6. **Realtime stress:** benchmark 48 kHz with 32 input channels and 16 output channels under a documented representative DSP load, at 64/128/256 frames. On a named reference PC, aim for p99 engine processing below 50% of the block deadline and maximum below 80%; publish CPU, memory and callback distributions. These are benchmark acceptance targets, not universal hardware guarantees.
7. **Soak/fault tests:** run an 8-hour reference-system soak with device meters/recording/analysis active; target zero engine-generated xruns under the documented test load. Inject device disconnect, reconnect, format change, clock drift, queue overflow, plugin crash and CPU overload; verify safe recovery and clear diagnostics.
8. **Regression:** fixed test vectors and golden outputs for every release; compare both C++ and Rust engines using the same test suite, with documented floating-point tolerance rather than assuming bit-identical output for all DSP.

## Required delivery package

Deliver all of the following, not merely a design document:

1. Architecture and data-flow diagrams; module contracts; thread model; callback rules; failure-mode table; hardware backend matrix.
2. Working native engine vertical slice: enumerate/open device, input-to-output routing, channel meters, master mute, controlled shutdown, latency/callback diagnostics.
3. Professional DSP implementations in staged order, each with unit tests and independent reference tests.
4. CLI or test harness for device listing, offline graph rendering, benchmark runs, loopback/capture tests, and health report export.
5. Public/versioned engine API, example integration, configuration schema, preset format, and migration/version strategy.
6. Build and packaging scripts, CI, crash diagnostics, install/uninstall plan, dependency/SBOM/license report.
7. Operator documentation: safe setup, gain staging, device choice, latency trade-offs, signal tracing, feedback workflow, speaker protection commissioning, backup/restore, panic/mute, troubleshooting.
8. Test and benchmark report showing pass/fail evidence, supported configurations, untested configurations, and known limitations.

## Implementation phases and acceptance

- **Phase 0 — Discovery and architecture:** repository audit, architecture decisions, API contract, licensing review, test plan. No large refactor until approved by repository evidence.
- **Phase 1 — Reliable I/O kernel:** Windows ASIO/WASAPI backends, real device streams, callback instrumentation, safe mute, channel mapping, test harness.
- **Phase 2 — Routing and console core:** graph validation, 64+ logical channels, buses, sends, matrices, signal trace, snapshots, meters.
- **Phase 3 — Core DSP:** gain/polarity/delay, HPF/LPF, parametric/graphic EQ, dynamics, limiters, bypass/smoothing.
- **Phase 4 — Speaker management:** crossovers, per-output processing, time/phase alignment, protection, multichannel loudspeaker routing.
- **Phase 5 — Measurement/intelligence:** RTA, sweeps, transfer function, feedback-risk detection, assisted sound check and room analysis.
- **Phase 6 — Stream/record/plugins:** loopback, monitor/stream mixes, bounded recording, plugin isolation and validation.
- **Phase 7 — Production hardening:** long soak, fault injection, performance profiling, installers, documentation, licensing and release sign-off.

Do not skip gates or claim later-phase modules are complete because their UI controls exist. Keep each feature working end-to-end, measurable, and safe. Report blockers early with evidence and a specific fallback proposal.
