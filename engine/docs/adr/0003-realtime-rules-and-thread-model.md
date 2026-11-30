# ADR-0003: Real-time rules and thread model

**Status:** Accepted (release blockers, enforced by tests)

## Decision

Threads:
- **Audio thread** (device callback; virtual backend paces it with `steady_clock`):
  runs the console graph in 128-frame quanta. May not allocate, block, log, touch
  the filesystem, enumerate devices, or free large resources. All buffers, queues and
  DSP state are preallocated at (re)build time.
- **Control thread(s):** FFI/daemon calls; parse JSON, stage typed mutations into a
  wait-free SPSC command queue consumed at quantum boundaries.
- **Analysis thread:** pulls fixed meter/spectrum windows via SPSC taps; runs FFTs,
  band energy, LUFS, feedback-risk scoring.
- **Supervisor timer (40 ms):** the intelligence loop (leveler, guard) and the 50 ms
  LUFS sampler, exactly as the legacy engine's JS intervals.
- **Disk thread:** recorder WAV writes fed by a bounded SPSC ring (overflow drops
  newest and counts, never blocks).
- **Reclamation:** graph objects retired at swap time are freed by the control thread
  after a grace period of 3 callback periods, never on the audio thread.

Parameter motion reproduces Web Audio `setTargetAtTime` as a per-sample one-pole
(`v += (target - v) * (1 - e^(-1/(sr*tau)))`); biquad coefficients are recomputed per
128-frame quantum from smoothed param values (same granularity as Web Audio's render
quantum coefficient refresh).

Guards: denormal flush-to-zero + NaN/Inf scrubbing at strip boundaries; overload
latches; safe-mute ramps; device-removal moves outputs to a documented safe state.

Verification:
- `UDAC_RT_GUARD` (debug builds) overrides `operator new/delete` and aborts if the
  audio thread allocates. The RT stress test runs under this guard.
- Callback duration, deadline slack, xruns (inter-arrival > 1.75x period, identical
  definition to the legacy CPU-probe worklet), queue overflow and drop counts are
  published in `udac_health`.

Warnings policy: `-Wall -Wextra -Wpedantic -Wshadow -Wdouble-promotion -Werror`
(gcc/clang) and `/W4 /WX /permissive-` (MSVC). `-Wconversion` is intentionally not
enabled for DSP translation units (float/double/int mixing is inherent to the ported
math and reviewed manually); recorded here as a deliberate deviation.

## Consequences

Predictable latency is measured, not promised: every release test report publishes
callback-time distributions from the reference run.
