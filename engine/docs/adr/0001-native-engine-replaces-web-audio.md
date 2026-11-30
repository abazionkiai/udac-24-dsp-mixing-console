# ADR-0001: Replace the Web Audio engine with a native C++ engine

**Status:** Accepted (supersedes the in-browser Web Audio engine)
**Date:** 2025 (engine migration)

## Context

The console ran its entire DSP chain (24 channels, buses, GEQ rack, crossover, master,
broadcast leg, intelligence supervisor) inside the browser via the Web Audio API. This
caps sample-accurate determinism, forces audio through the Chromium render quantum,
prevents ASIO-class device access, and couples signal integrity to a UI process.

The product mission (live-sound platform for a church console) requires a real-time,
hardware-agnostic engine owned by a native process, with the UI strictly outside the
audio thread.

## Decision

1. All audio processing moves to a C++20 engine (`engine/`), built with CMake, exposing
   a versioned C ABI (`include/udac/udac_engine.h`).
2. The web application becomes a control surface. It keeps the exact state model,
   scenes, remote protocol and store actions, but every engine call is forwarded to the
   native engine through the `engined` daemon (ADR-0002).
3. The legacy Web Audio engine (`src/lib/audio/*`) is deleted, not disabled. The only
   retained `AudioContext` in the repository is the OBS browser-source stream player
   (`ObsSourceRenderer`), which is a remote playback endpoint (a consumer of the
   engine's stream mix), not the console engine.
4. Behavioral parity: the native engine ports the legacy DSP semantics verbatim
   (ADR-0005) so existing scenes, presets and muscle memory remain valid.

## Consequences

- Audio runs even when no browser tab is open (daemon lifetime), and no browser
  update can change DSP behavior.
- Per-knob control latency now includes a WebSocket hop (~1-3 ms LAN); meters are
  pushed at 33 Hz. Acceptable for a control surface; the audio path itself is native.
- Live microphone capture moves from `getUserMedia` to native device backends.
- File decode is WAV (PCM 16/24/32f) in v1; browser codecs are gone. Documented in
  the known-limitations register.
