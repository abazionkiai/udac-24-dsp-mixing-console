# ADR-0006: Loudness and true-peak metering per ITU-R BS.1770-5

**Status:** Accepted

## Context

The legacy engine measured momentary loudness with a mono down-mix, no gating, and
no true-peak anywhere. The product displays LUFS in the OBS workspace and the prompt
requires BS.1770-5 alignment within 0.1 LU / 0.1 dBTP where applicable.

## Decision

- K-weighting: high-shelf (+3.999 dB @ 1681.97 Hz, Q 0.7071) then high-pass
  (38.13 Hz, Q 0.5), applied per channel; mean-square over 400 ms blocks with 75 %
  overlap (100 ms hop).
- Momentary (400 ms) and short-term (3 s) loudness are exposed on the room
  (master) and stream (broadcast) legs. Integrated LUFS with the standard gating
  sequence (absolute -70 LUFS, relative -10 LU) is accumulated while streaming.
- True-peak: 4x oversampled sample peak (polyphase halfband chain), reported as
  dBTP alongside LUFS.
- `getRoomLufs()` / `getStreamLufs()` keep returning the momentary value for UI
  continuity; integrated + true-peak are published in the health/meter frames.
- Uncalibrated SPL-style displays remain labelled relative dB (no fake SPL).

## Consequences

- The meter readback is now standards-aligned and testable: the suite checks a
  -20 dBFS 997 Hz sine (K-weighting ~0 dB at 1 kHz) reads -23.01 +/- 0.1 LUFS
  momentary, and true-peak of an interleaved near-Nyquist sine exceeds sample peak.
- Gating state persists across blocks; a `reset` is issued on engine start.
