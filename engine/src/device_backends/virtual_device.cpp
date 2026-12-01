#include "virtual_device.h"

#include <chrono>

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <avrt.h>
#endif

#include "../audio_core/denormal.h"

namespace udac {

using namespace std::chrono;

bool VirtualDevice::open(const StreamConfig& cfg, std::string& err) {
  (void)err;
  StreamConfig c = cfg;
  if (c.sampleRate == 0) c.sampleRate = 48000;
  if (c.bufferFrames == 0) c.bufferFrames = 256;
  if (c.inChannels == 0) c.inChannels = 2;
  if (c.outChannels == 0) c.outChannels = 8;
  if (c.inChannels > 64) c.inChannels = 64;
  if (c.outChannels > 32) c.outChannels = 32;
  info_.sampleRate = c.sampleRate;
  info_.bufferFrames = c.bufferFrames;
  info_.inChannels = c.inChannels;
  info_.outChannels = c.outChannels;
  info_.inputLatencyMs = 1000.0 * c.bufferFrames / c.sampleRate;
  info_.outputLatencyMs = 1000.0 * c.bufferFrames / c.sampleRate;
  inBuf_.assign(static_cast<size_t>(c.inChannels) * c.bufferFrames, 0.0f);
  outBuf_.assign(static_cast<size_t>(c.outChannels) * c.bufferFrames, 0.0f);
  inPlanes_.resize(c.inChannels);
  outPlanes_.resize(c.outChannels);
  for (uint32_t i = 0; i < c.inChannels; ++i)
    inPlanes_[i] = inBuf_.data() + static_cast<size_t>(i) * c.bufferFrames;
  for (uint32_t i = 0; i < c.outChannels; ++i)
    outPlanes_[i] = outBuf_.data() + static_cast<size_t>(i) * c.bufferFrames;
  return true;
}

bool VirtualDevice::start(AudioCallback cb, std::string& err) {
  (void)err;
  if (running_.exchange(true)) return true;
  cb_ = std::move(cb);
  thread_ = std::thread([this] { run(); });
  return true;
}

void VirtualDevice::stop() {
  if (!running_.exchange(false)) return;
  if (thread_.joinable()) thread_.join();
}

void VirtualDevice::run() {
  enableFtzDaz();
#if defined(_WIN32)
  DWORD mmcssIdx = 0;
  HANDLE hMmcss = AvSetMmThreadCharacteristicsW(L"Pro Audio", &mmcssIdx);
#if defined(CREATE_WAITABLE_TIMER_HIGH_RESOLUTION)
  HANDLE hTimer = CreateWaitableTimerExW(
      nullptr, nullptr, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS);
#endif
#endif
  const auto periodNs = nanoseconds(static_cast<int64_t>(
      1e9 * static_cast<double>(info_.bufferFrames) / static_cast<double>(info_.sampleRate)));
  auto next = steady_clock::now() + periodNs;
  while (running_.load(std::memory_order_relaxed)) {
#if defined(_WIN32) && defined(CREATE_WAITABLE_TIMER_HIGH_RESOLUTION)
    if (hTimer) {
      const auto now = steady_clock::now();
      if (next > now) {
        const auto rem100ns = duration_cast<nanoseconds>(next - now).count() / 100;
        if (rem100ns > 0) {
          LARGE_INTEGER due{};
          due.QuadPart = -rem100ns;
          if (SetWaitableTimer(hTimer, &due, 0, nullptr, nullptr, FALSE)) {
            WaitForSingleObject(hTimer, INFINITE);
          }
        }
      }
    } else {
      std::this_thread::sleep_until(next);
    }
#else
    std::this_thread::sleep_until(next);
#endif
    next += periodNs;
    if (steady_clock::now() > next + periodNs) next = steady_clock::now() + periodNs;  // resync
    std::fill(outBuf_.begin(), outBuf_.end(), 0.0f);
    cb_(inPlanes_.data(), outPlanes_.data(), info_.bufferFrames);
  }
#if defined(_WIN32)
#if defined(CREATE_WAITABLE_TIMER_HIGH_RESOLUTION)
  if (hTimer) CloseHandle(hTimer);
#endif
  if (hMmcss) AvRevertMmThreadCharacteristics(hMmcss);
#endif
}

std::vector<DeviceInfo> VirtualBackend::enumerate() {
  DeviceInfo d;
  d.id = "virtual";
  d.name = "Virtual Engine Device (deterministic I/O)";
  d.backend = "virtual";
  d.isInput = true;
  d.isOutput = true;
  d.inChannels = 2;
  d.outChannels = 8;
  d.sampleRates = {44100, 48000, 88200, 96000, 176400, 192000};
  d.defaultRate = 48000;
  d.isDefault = true;
  return {d};
}

std::unique_ptr<IDevice> VirtualBackend::open(const std::string& deviceId, const StreamConfig& cfg,
                                              std::string& err) {
  if (deviceId != "virtual") {
    err = "unknown virtual device id";
    return nullptr;
  }
  auto dev = std::make_unique<VirtualDevice>();
  if (!dev->open(cfg, err)) return nullptr;
  return dev;
}

}  // namespace udac
