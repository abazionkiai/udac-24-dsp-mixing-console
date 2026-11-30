# Operator Runbook — UDAC Native Engine

Audience: the person behind the console. This is the honest operating guide:
what is real, what is safe, and what to do when something goes wrong.

## 1. Starting up (safe order)

1. **Start `engined`** (or launch the desktop bundle). The daemon loads the
   native engine and restores the last console state automatically. Outputs
   start from the restored state with every source silent until you arm one —
   a restored `open` channel produces no signal.
2. **Open the console** (browser or desktop window). The surface shows
   `ENGINE RUNNING` with live rate/latency/stability in the top bar. If it
   shows OFFLINE, see §6.
3. Press **START ENGINE** once. This wires the surface to the daemon and
   applies the current console state; it does not re-power audio that is
   already running.
4. Bring sources up in the order: **input trim → channel fader → bus →
   master**. Watch PRE RMS (target −18 dBFS) before touching the fader.

## 2. Gain staging (the one law)

Set the level once at the first stage. The preamp meter's TARGET is
−18 dBFS RMS — the professional operating point (SMPTE RP 155 / K-System;
≈ +4 dBu analog equivalence). Keep every later stage near unity. If you find
yourself trimming the master to fix one channel, go back to that channel's
GAIN. The RESTORE workspace's audio-law presets encode the full discipline.

## 3. Panic and mute

- **MUTE ALL** — every channel fader to the safe floor through the engine's
  smoothing ramps. No clicks, no DC thumps.
- **MONITOR MUTE** — silences only the local monitor leg (breaks mic
  loopback / feedback). Channel faders, hardware output feeds and the OBS
  tap are unaffected.
- Both are engine commands: they take effect even if the UI is momentarily
  disconnected (the daemon holds the connection state).

## 4. Feedback workflow

1. The INTELLIGENCE workspace shows per-band energy and the guard state.
   Ring margin discipline: keep ≥ 6 dB gain-before-ring.
2. **AUTO mode**: the guard cuts attributed bands only on *sustained* limiter
   stress (≥ 600 ms beyond `guardStressDb`); transient limiting is normal and
   left alone. Recovery ramps back after `guardReleaseMs`.
3. **MANUAL mode**: nothing is applied for you — suggestions appear with
   band attribution; APPLY/DISMISS is the operator's call.
4. Honest limits: the engine detects feedback from spectral persistence and
   growth in the mic→speaker loop it can see. It cannot infer room geometry
   — pre-emptive narrow cuts at known hotspots stay an operator skill.

## 5. Recording and the OBS feed

- **Recording** (ANALYZER workspace) writes float32 WAV of the master mix on
   the engine host, then hands you a download. The recorder never blocks the
   audio thread; if the disk stalls, frames are dropped and counted (shown
   in health as `recorderDrops`).
- **ARM OBS FEED** taps the broadcast leg (post broadcast-DSP) and streams
   it through the obs-bridge — the browser is not in the audio path; the
   daemon is the producer. `WS LINK` shows the bridge state.

## 6. Troubleshooting

| Symptom | Meaning / action |
|---|---|
| Surface shows ENGINE OFFLINE | The daemon is unreachable: check `engined` is running (`/health?XTransformPort=3010`), then START ENGINE. |
| START ENGINE does nothing | Check the console log (SYSTEM INFO) for the daemon error; the daemon log shows driver errors verbatim. |
| RATE shows 0.0k | Telemetry push not arriving — the engine may run while the control socket is down; restart the surface connection, not the engine. |
| XRUNS climbing during heavy PC load | The callback is missing deadlines; close the load or raise the buffer size. Stability % is the honest health metric. |
| No sound from a channel | Check the strip: source must be armed (live/ pink/ white/ sine/ sweep/ file), PRE RMS should move; then follow the signal trace (ROUTING workspace) stage by stage. |
| Monitor silent but meters live | Check MONITOR MUTE, then the monitor endpoint in DEVICES; `canSelectSink` is always true on the native engine. |

## 7. Backup / restore

- The console state persists with the daemon (`engined/state.json`) and via
  the SCENES workspace (database). Scenes carry the full console config:
  channels, buses, GEQ curves, crossover, master, outputs, intelligence and
  the broadcast rack.
- Recall is a full graph apply: DSP state resets exactly like a console
  snapshot recall (ADR-0005). Routing, mutes and faders travel with the
  scene — check MUTE ALL state after recalling an old scene.

## 8. What is real and what is not (honesty table)

- Real: every meter, every spectrum bin, every LUFS figure (BS.1770-5),
  every gain reduction number — measured in the native engine.
- Real but advisory: phantom 48 V state reflects operator intent; the
  physical interface must actually supply hardware 48 V.
- Not available in v1: ASIO (licence-gated), macOS/Linux backends,
  multi-device aggregation, VST3 hosting (out-of-process design exists,
  implementation does not), calibrated SPL. See the known-limitations
  register in `engine/README.md`.
