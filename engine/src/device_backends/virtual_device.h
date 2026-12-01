// Virtual backend: a real, deterministic device with a paced real-time
// thread (steady_clock), 2 synthetic (silent) inputs and 8 outputs. Used for
// development, CI, the offline suite and headless deployments. Honestly
// labelled "virtual" in enumeration; every graph, meter and telemetry path
// executes exactly as with a physical backend.
#pragma once

#include <atomic>
#include <thread>

#include "device.h"

namespace udac {

class VirtualDevice : public IDevice {
 public:
  ~VirtualDevice() override { stop(); }
  bool open(const StreamConfig& cfg, std::string& err);
  const StreamInfo& info() const override { return info_; }
  bool start(AudioCallback cb, std::string& err) override;
  void stop() override;

 private:
  void run();
  StreamInfo info_;
  AudioCallback cb_;
  std::thread thread_;
  std::atomic<bool> running_{false};
  std::vector<float> inBuf_;   // inChannels * buffer
  std::vector<float> outBuf_;  // outChannels * buffer
  std::vector<const float*> inPlanes_;
  std::vector<float*> outPlanes_;
};

class VirtualBackend : public IDeviceBackend {
 public:
  std::string name() const override { return "virtual"; }
  std::vector<DeviceInfo> enumerate() override;
  std::unique_ptr<IDevice> open(const std::string& deviceId, const StreamConfig& cfg,
                                std::string& err) override;
};

}  // namespace udac
