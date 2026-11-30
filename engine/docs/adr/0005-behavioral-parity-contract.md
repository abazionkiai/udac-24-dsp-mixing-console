# ADR-0005: Behavioral parity contract with the legacy Web Audio engine

**Status:** Accepted

## Decision

The native engine is a faithful port of the legacy graph semantics so that every
existing scene, preset and operator habit survives:

- Node-for-node channel strip order, bus/master/crossover/output/broadcast topology.
- `setTargetAtTime(v, t, tau)` becomes the per-sample one-pole smoother; the legacy
  time constants (0.01/0.02/0.03/0.05/0.08 etc.) are carried over verbatim.
- RBJ biquads (TDF2, double-precision coefficients), LR2/LR4/LR8 crossover cascades
  (Q = 0.5 / 1/sqrt(2) x N), Kellet pink noise, log sweep with 10/50 ms fades,
  hum stacks with 0.5 Hz wobble, DI RLC pickup solver, mains notch matrix, DI
  saturation `x - 0.25x^3`, saturation curves (tube/tape/trans), ceiling soft-knee
  `tanh` shoulder, excursion limiter, equal-power panner, W3C DynamicsCompressor
  algorithm (peak detector, quadratic soft knee, one-pole gain smoothing, linked
  channels, ~6 ms lookahead in the wet path).
- Intelligence supervisor: 40 ms tick, dt = 0.04, leveler phases/dwell/attack/release
  tables, guard stress latch (600 ms), re-strike (1500 ms), recovery (tau 1.2 s,
  guardReleaseMs), band attribution over 31 ISO bands, GEQ guard-cut composition
  (programmed clamp +/-15 dB, composed floor -45 dB).
- Meters stay raw `{peak, rms}` linear pairs; ballistics remain in the renderer.

Deliberate fixes (bugs in the legacy wiring, each verified by a test and listed in
the test report):
1. Master limiter "bypass" previously summed wet+dry into the compressor (always-on).
   The native engine implements a true crossfade bypass.
2. Broadcast rack previously started with wet=dry=1 (+6 dB) until first apply.
   The native engine initializes from `broadcastDsp` at build time.
3. LUFS is upgraded to ITU-R BS.1770-5 (ADR-0006) instead of the legacy ungated
   mono momentary approximation.

Known acceptable deviations (documented, tested where observable):
- Biquad coefficient refresh per 128-frame quantum (matches Web Audio granularity).
- WaveShaper oversampling uses polyphase halfband FIRs instead of Chromium's
  internal resampler (both are anti-aliasing measures; curve math is identical).
- `driveDb` engine clamp stays [0, 24] (legacy behavior); the store sanitizer keeps
  its [0, 12] range.
