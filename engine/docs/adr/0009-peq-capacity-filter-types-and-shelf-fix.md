# ADR-0009: PEQ capacity, filter types, and the shelf-design fix

**Status:** Accepted
**Date:** 2026-11-30
**Supersedes:** none; amends ADR-0005 (behavioral parity) in two additive ways.

## Context

The production prompt mandates "Parametric EQ with at least 8 fully
parametric bands per channel as a configurable baseline" and bell/shelf,
HP/LP, band-pass, notch, all-pass and tilt filter types. The parity port
(ADR-0005) shipped 4 bands and 6 types — faithful to the legacy console, but
below the prompt baseline.

During the post-migration audit a **real DSP defect** surfaced: the RBJ
lowshelf/highshelf `a2` denominator coefficient carried the `2√A·α` term with
the wrong sign. The result: every shelf was a broken resonant notch
(a +6 dB lowshelf measured −16.8 dB in the bass). The consistency-style
reference tests could not see it — they compare the implementation against
the analytic response of the *same* coefficients, which validates the
solver, not the design. The web display module (`src/lib/engine/display.ts`)
had carried the correct signs all along, confirming the divergence was
introduced in the C++ port and the audio was wrong since it shipped.

## Decision

1. **8-band PEQ baseline.** `kMaxPeqBands = 8`; the wire array grows from 4
   to 8 entries. Forward compatibility is exact: legacy 4-band payloads
   parse to 8 bands with the new bands defaulted OFF on a spread frequency
   ladder (100/400/1600/6300/200/800/3150/12500) — identical to the store's
   sanitizer behavior. Old scenes sound identical and round-trip.
2. **New filter types.** Wire-stable `PeqType` gains `bandpass` (RBJ,
   constant 0 dB peak), `allpass`, and `tilt` appended to the existing
   enum order (existing codes unchanged). Tilt is a two-section design:
   `lowshelf(−g/2) + highshelf(+g/2)` at the pivot — flat at the pivot,
   ± g/2 dB at the extremes, exactly g dB of broadband tilt. The channel
   strip carries 1–2 biquad sections per band (`kMaxPeqBands × 2` slots)
   with the section count derived from the wire code.
3. **Shelf fix (fix #5).** `a2` for both shelves = the `a0` value with the
   alpha term negated:
   - lowshelf:  `a2 = (A+1) + (A−1)·cos(w0) − 2√A·α`
   - highshelf: `a2 = (A+1) − (A−1)·cos(w0) − 2√A·α`
   Verified by invariant search (A=1 identity, DC/Nyquist gain symmetry,
   corner = half gain) and locked by new **absolute shape gates** in
   `test_dsp` (DC = full gain, HF = 0, corner = half) plus bandpass/allpass/
   tilt reference checks — the test suite now validates filter *shapes*,
   not only implementation consistency.
4. **Additive protocol items (still v1).** `applyChannel` accepts a null
   payload = channel removal (the client's `removeChannel` previously sent
   null and the engine rejected it — ghost channels); a new `removeChannel`
   command and `setMonitorLevel {db}` command; `loadFile` restricts paths to
   the daemon-managed recordings directory unless `UDAC_ENGINE_ALLOW_ANY_PATH=1`.
   All are additive to the frozen v1 surface; nothing existing changed
   meaning. The C ABI grows `udac_remove_channel` (additive symbol, ABI 1).

## Consequences

- UI: the channel PEQ renders 8 band cards with the full type list; the PEQ
  canvas draws through the same section designer as the engine
  (`peqBandSpecs`), so display and DSP can no longer drift on band design.
- Audio: shelves finally match the display curves and the original Web
  Audio behavior. Any persisted scene using shelves will sound *correct*
  now (it was wrong before).
- Engine CPU: 2× PEQ bands; tilt adds one extra biquad section. Negligible
  against the RT stress budget (32-channel representative load unchanged).
