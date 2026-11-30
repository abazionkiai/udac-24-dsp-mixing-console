# ADR-0008: Plugin hosting is out-of-process by design, not implemented in v1

**Status:** Accepted (honest capability boundary)

## Context

The prompt requires VST3 hosting treated as untrusted native code: separate host
process, bounded shared-memory audio transport, watchdog, crash detection, timeout
policy, automatic bypass/recovery. Nothing less is acceptable, and a half-built
in-process host would violate the zero-shortcut rule.

## Decision

v1 ships **no plugin runtime**. The design is fixed here so the extension point is
stable:

- A plugin-host child process owns all third-party plugin code (scan, edit
  controllers, GUI). The engine communicates only through:
  - a bounded lock-free shared-memory audio ring (power-of-two frames, overflow =
    bypass + count),
  - a control socket for parameter/state/latency negotiation,
  - a watchdog (heartbeat deadline = 3 callback periods; miss => process kill +
    automatic hard-bypass + operator event).
- Plugin latency, tail, channel layout and crash state become graph metadata like
  any other node (ADR-0003 rules apply).
- VST3 SDK 3.8 (MIT) would be vendored as a pinned submodule only when this phase
  is funded, with copyright/trademark notices per Steinberg's guidance.

The capability matrix marks plugin hosting `not-implemented` with this ADR as the
accepted design. No UI control for it exists.
