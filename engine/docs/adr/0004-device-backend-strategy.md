# ADR-0004: Device backend strategy

**Status:** Accepted

## Decision

Backend abstraction (`device_backends/device.h`): enumeration, stable identity,
channel capability, formats (float32 native), rates 44.1-192 kHz, dynamic callback
sizes, stream lifecycle, error reporting, device-change notification (polled events).

- **Virtual backend (all platforms):** deterministic synthetic I/O with a real
  paced real-time thread; 2 synthetic inputs, 8 outputs, 48 kHz default, 256-frame
  callbacks. Used for development, CI, the offline deterministic suite and the
  sandbox deployment. Honestly labelled `virtual` in device listings - it is a real
  backend, not a mock: the graph, meters, telemetry and RT rules all execute.
- **WASAPI (Windows, first production target):** shared + exclusive modes,
  event-driven buffering, MMCSS (`Pro Audio`), loopback capture for system audio.
  Compiled and unit-tested in CI on `windows-latest`; on-device validation requires
  real hardware and is documented as pending in the capability matrix.
- **ASIO adapter:** provided but gated behind `UDAC_ENABLE_ASIO` + a locally accepted
  Steinberg ASIO SDK (`UDAC_ASIO_SDK_PATH`). The SDK is never committed or
  redistributed (licence requirement). Marked `gated` until validated with the SDK
  and a real driver.
- **macOS CoreAudio / Linux ALSA/JACK/PipeWire:** future adapters, explicitly
  unsupported in v1.

Clock domains: v1 runs exactly ONE device stream. Multi-device aggregation is
rejected with an explicit operator-facing error; the prompt requires hardware clock
sync or asynchronous SRC for aggregation and v1 enforces the safe restriction
instead of shipping drifting aggregate playback (the legacy per-endpoint browser
contexts had no clock relationship at all).

## Consequences

- Channel counts beyond the active device's outputs (up to 32 logical) exist as
  mix buses; only device-present channels reach hardware.
- Cross-device output patching (legacy `hwDeviceId` per output) is validated against
  the single active device; mismatched endpoints report an error instead of
  silently drifting.
