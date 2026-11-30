// Device backend abstraction (ADR-0004): enumeration, capability report,
// stream lifecycle. Backends are owned by the control side; the IDevice
// callback runs on the backend's real-time thread and must obey ADR-0003.
#pragma once

#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "../audio_core/essentials.h"

namespace udac {

struct DeviceInfo {
  std::string id;      // stable identity: "virtual", "wasapi:<endpoint>", "asio:<clsid>"
  std::string name;
  std::string backend;  // virtual | wasapi | asio
  bool isInput = false, isOutput = false;
  uint32_t inChannels = 0, outChannels = 0;
  std::vector<uint32_t> sampleRates;  // empty = negotiable
  uint32_t defaultRate = 48000;
  bool isDefault = false;
  bool loopback = false;  // system/desktop capture (WASAPI loopback)
};

struct StreamConfig {
  uint32_t sampleRate = 48000;
  uint32_t bufferFrames = 256;
  uint32_t inChannels = 0;   // 0 = device default
  uint32_t outChannels = 0;
};

struct StreamInfo {
  uint32_t sampleRate = 0;
  uint32_t bufferFrames = 0;
  uint32_t inChannels = 0, outChannels = 0;
  double inputLatencyMs = 0.0, outputLatencyMs = 0.0;
};

// Called on the backend's audio thread. in/out are planar, deinterleaved,
// valid for the call duration only. Either side may be nullptr when the
// device has no channels in that direction (capture-only, loopback, render).
using AudioCallback = std::function<void(const float* const* in, float** out, uint32_t frames)>;

class IDevice {
 public:
  virtual ~IDevice() = default;
  virtual const StreamInfo& info() const = 0;
  virtual bool start(AudioCallback cb, std::string& err) = 0;
  virtual void stop() = 0;
  // Mid-stream failure diagnostics (control thread; empty when healthy).
  // Surfaced by the engine into its event log so a pulled cable or an
  // invalidated exclusive session is reported, not silently ignored.
  virtual std::string lastError() const { return {}; }
};

class IDeviceBackend {
 public:
  virtual ~IDeviceBackend() = default;
  virtual std::string name() const = 0;
  virtual std::vector<DeviceInfo> enumerate() = 0;  // control thread only
  virtual std::unique_ptr<IDevice> open(const std::string& deviceId, const StreamConfig& cfg,
                                        std::string& err) = 0;
  // Monotonic device-change counter (adds/removes/default switch). Backends
  // without OS notification support keep the default 0 (never changes).
  virtual uint64_t changeGeneration() const { return 0; }
};

// Registry: virtual always; WASAPI on Windows; ASIO when the gated SDK is
// provided. Never blocks, never touches the audio thread.
std::vector<std::unique_ptr<IDeviceBackend>> createBackends();
std::vector<DeviceInfo> enumerateAllDevices();

}  // namespace udac
