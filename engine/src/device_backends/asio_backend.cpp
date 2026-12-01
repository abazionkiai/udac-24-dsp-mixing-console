// ASIO device adapter (ADR-0004) — gated behind the Steinberg ASIO SDK.
//
// LICENCE GATE (non-negotiable): the Steinberg ASIO SDK must be downloaded by
// the builder after accepting its licence agreement; it is NEVER redistributed
// with this repository and NEVER committed. Build with:
//   cmake -DUDAC_ENABLE_ASIO=ON -DUDAC_ASIO_SDK_PATH=<sdk root containing common/asio.h>
// The CMake gate fails loudly when the SDK header is absent. This file only
// uses the public interface contract declared in common/asio.h (the IASIO
// COM interface + ASIOCallbacks), called directly the same way Steinberg's
// own host sample does — no SDK .cpp files are compiled in.
//
// Design (per the platform brief):
//   - driver discovery through HKLM\SOFTWARE\ASIO (driver name -> CLSID),
//   - stable identity "asio:<clsid>",
//   - full-duplex buffers created in one ASIOCreateBuffers call,
//   - buffer size negotiated within the driver's min/max/granularity,
//   - sample-rate negotiation via ASIOCanSampleRate/ASIOSetSampleRate,
//   - per-channel sample formats from ASIOGetChannelInfo (int32 / int24 /
//     int16 / float32 / float64, LSB, host endian),
//   - the bufferSwitch callbacks run on the DRIVER's real-time thread: the
//     work there is pure arithmetic over preallocated planes and one atomic
//     load — no locks, no allocation (ADR-0003),
//   - latency reported from ASIOGetLatencies,
//   - a message-only window is provided to ASIOInit (some drivers require a
//     valid hwnd; a hidden window is the documented robust pattern),
//   - one initialized driver per process (an ASIO SDK constraint, guarded),
//   - teardown order: driver stop -> callback pointer cleared -> buffers
//     disposed -> driver released -> window/com torn down, all on the
//     control thread after the engine stopped the stream.
//
// Enumeration is registry-only: it never initializes a driver (driver init
// is intrusive — exclusive control, possible UI). Channel counts are
// therefore reported as discovered-on-open.

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

#include <windows.h>
#include <objbase.h>

#include "asio.h"  // Steinberg ASIO SDK (licence-gated; see header comment)

#include "device.h"
#include "../audio_core/denormal.h"

namespace {

using udac::AudioCallback;
using udac::DeviceInfo;
using udac::IDevice;
using udac::IDeviceBackend;
using udac::StreamConfig;
using udac::StreamInfo;

// ---------------------------------------------------------------------------
// Registry driver discovery (control thread)
// ---------------------------------------------------------------------------

struct AsioDriverEntry {
  std::string name;   // registry key under HKLM\SOFTWARE\ASIO
  std::string clsid;  // "{...}" string
};

std::vector<AsioDriverEntry> listRegistryDrivers() {
  std::vector<AsioDriverEntry> out;
  HKEY asioRoot = nullptr;
  if (RegOpenKeyExA(HKEY_LOCAL_MACHINE, "SOFTWARE\\ASIO", 0, KEY_READ, &asioRoot) != ERROR_SUCCESS)
    return out;
  char nameBuf[256];
  for (DWORD i = 0;; ++i) {
    DWORD nameLen = sizeof(nameBuf);
    const LONG r =
        RegEnumKeyExA(asioRoot, i, nameBuf, &nameLen, nullptr, nullptr, nullptr, nullptr);
    if (r == ERROR_NO_MORE_ITEMS) break;
    if (r != ERROR_SUCCESS) continue;
    HKEY driverKey = nullptr;
    if (RegOpenKeyExA(asioRoot, nameBuf, 0, KEY_READ, &driverKey) != ERROR_SUCCESS) continue;
    char clsidBuf[64];
    DWORD clsidLen = sizeof(clsidBuf);
    DWORD type = 0;
    if (RegQueryValueExA(driverKey, "CLSID", nullptr, &type, reinterpret_cast<LPBYTE>(clsidBuf),
                         &clsidLen) == ERROR_SUCCESS &&
        type == REG_SZ) {
      AsioDriverEntry e;
      e.name.assign(nameBuf, nameLen);
      e.clsid.assign(clsidBuf, clsidLen);
      while (!e.clsid.empty() && e.clsid.back() == '\0') e.clsid.pop_back();
      if (!e.clsid.empty()) out.push_back(std::move(e));
    }
    RegCloseKey(driverKey);
  }
  RegCloseKey(asioRoot);
  return out;
}

std::string asioErrorMessage(ASIOError e) {
  switch (e) {
    case ASE_OK: return "ok";
    case ASE_SUCCESS: return "success";
    case ASE_NotPresent: return "hardware input or output is not present or available";
    case ASE_HWMalfunction: return "hardware is malfunctioning";
    case ASE_InvalidParameter: return "invalid parameter";
    case ASE_InvalidMode: return "invalid mode";
    case ASE_SPNotAdvancing: return "sample position not advancing";
    case ASE_NoClock: return "no sample clock";
    case ASE_NoMemory: return "not enough memory";
    default: return "unknown asio error " + std::to_string(static_cast<int>(e));
  }
}

// ---------------------------------------------------------------------------
// Process-wide driver state (ASIO allows one initialized driver per process).
// The active-device pointer is read from the driver's real-time callback —
// it is a plain atomic load, never a lock (ADR-0003).
// ---------------------------------------------------------------------------

std::mutex g_asioMutex;                    // guards driver lifecycle (control thread)
IASIO* g_activeDriver = nullptr;           // under g_asioMutex
std::atomic<class AsioDevice*> g_activeDevice{nullptr};  // RT-readable

// Hidden message-only window: some ASIO drivers require a valid hwnd in
// ASIOInit. Created/destroyed on the control thread.
HWND makeMessageWindow() {
  WNDCLASSW wc{};
  wc.lpfnWndProc = DefWindowProcW;
  wc.lpszClassName = L"udac_asio_host";
  RegisterClassW(&wc);
  return CreateWindowExW(0, L"udac_asio_host", L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr,
                         GetModuleHandleW(nullptr), nullptr);
}

// ---------------------------------------------------------------------------
// The device
// ---------------------------------------------------------------------------

class AsioDevice : public IDevice {
 public:
  ~AsioDevice() override {
    stop();
    // Teardown (control thread; the stream has stopped, callbacks ceased).
    g_activeDevice.store(nullptr, std::memory_order_release);
    std::lock_guard<std::mutex> asioLock(g_asioMutex);
    if (driver_) {
      driver_->disposeBuffers();
      driver_->Release();
    }
    g_activeDriver = nullptr;
    if (messageWindow_) DestroyWindow(messageWindow_);
    if (uninitCom_) CoUninitialize();
  }

  const StreamInfo& info() const override { return info_; }

  bool start(AudioCallback cb, std::string& err) override {
    if (running_.exchange(true)) return true;
    cb_ = std::move(cb);
    stopFlag_.store(false, std::memory_order_release);
    const ASIOError e = driver_->start();
    if (e != ASE_OK && e != ASE_SUCCESS) {
      stop();
      err = "asio: driver start failed: " + asioErrorMessage(e);
      return false;
    }
    return true;
  }

  void stop() override {
    if (!running_.exchange(false)) return;
    stopFlag_.store(true, std::memory_order_release);
    if (driver_) driver_->stop();
  }

  std::string lastError() const override {
    std::lock_guard<std::mutex> lock(errMutex_);
    return failMessage_;
  }

  // Invoked from the DRIVER's real-time thread (bufferSwitch* callbacks).
  void processBuffers(long doubleBufferIndex) {
    if (stopFlag_.load(std::memory_order_relaxed)) return;
    udac::enableFtzDaz();
    const long frames = bufferSize_;
    if (inputCount_ > 0) {
      for (long i = 0; i < inputCount_; ++i) {
        const ASIOBufferInfo& bi = buffers_[static_cast<size_t>(i)];
        const void* src = bi.buffers[doubleBufferIndex];
        float* dst = inPlanes_[static_cast<size_t>(i)];
        convertIn(src, inputTypes_[static_cast<size_t>(i)], dst, frames);
      }
    }
    if (cb_) {
      cb_(inputCount_ > 0 ? inPlanes_.data() : nullptr,
          outputCount_ > 0 ? outPlanes_.data() : nullptr, static_cast<uint32_t>(frames));
    }
    if (outputCount_ > 0) {
      for (long o = 0; o < outputCount_; ++o) {
        const ASIOBufferInfo& bi = buffers_[static_cast<size_t>(inputCount_ + o)];
        void* dst = bi.buffers[doubleBufferIndex];
        const float* src = outPlanes_[static_cast<size_t>(o)];
        convertOut(src, outputTypes_[static_cast<size_t>(o)], dst, frames);
      }
      driver_->outputReady();
    }
  }

  void noteFailure(const std::string& msg) {
    {
      std::lock_guard<std::mutex> lock(errMutex_);
      if (failMessage_.empty()) failMessage_ = msg;
    }
    stopFlag_.store(true, std::memory_order_release);
  }

  void sampleRateChanged(double rate) {
    // Driver-initiated rate change: fail loudly so the operator restarts the
    // engine deterministically at a known rate (never silently resample).
    noteFailure("asio: driver changed sample rate to " + std::to_string(rate) +
                " (restart the engine)");
  }

  static std::unique_ptr<AsioDevice> open(const std::string& deviceId, const StreamConfig& cfg,
                                          std::string& err);

 private:
  AsioDevice() = default;

  static inline void convertIn(const void* src, long type, float* dst, long frames) {
    switch (type) {
      case ASIOSTInt32LSB: {
        const auto* s = static_cast<const int32_t*>(src);
        for (long i = 0; i < frames; ++i) dst[i] = static_cast<float>(s[i]) * (1.0f / 2147483648.0f);
        break;
      }
      case ASIOSTInt24LSB: {
        const auto* s = static_cast<const uint8_t*>(src);
        for (long i = 0; i < frames; ++i) {
          const uint32_t raw = static_cast<uint32_t>(s[i * 3]) |
                               (static_cast<uint32_t>(s[i * 3 + 1]) << 8) |
                               (static_cast<uint32_t>(s[i * 3 + 2]) << 16);
          const auto v = (raw & 0x800000u) ? static_cast<int32_t>(raw | 0xFF000000u)
                                           : static_cast<int32_t>(raw);
          dst[i] = static_cast<float>(v) * (1.0f / 8388608.0f);
        }
        break;
      }
      case ASIOSTInt16LSB: {
        const auto* s = static_cast<const int16_t*>(src);
        for (long i = 0; i < frames; ++i) dst[i] = static_cast<float>(s[i]) * (1.0f / 32768.0f);
        break;
      }
      case ASIOSTFloat32LSB: {
        std::memcpy(dst, src, static_cast<size_t>(frames) * sizeof(float));
        break;
      }
      case ASIOSTFloat64LSB: {
        const auto* s = static_cast<const double*>(src);
        for (long i = 0; i < frames; ++i) dst[i] = static_cast<float>(s[i]);
        break;
      }
      default: {
        for (long i = 0; i < frames; ++i) dst[i] = 0.0f;
        break;  // unsupported channel type: silence (noted at open time)
      }
    }
  }

  static inline void convertOut(const float* src, long type, void* dst, long frames) {
    switch (type) {
      case ASIOSTInt32LSB: {
        auto* d = static_cast<int32_t*>(dst);
        for (long i = 0; i < frames; ++i) {
          const float c = src[i] < -1.0f ? -1.0f : (src[i] > 1.0f ? 1.0f : src[i]);
          const double scaled = static_cast<double>(c) * 2147483647.0;
          d[i] = static_cast<int32_t>(
              scaled < -2147483648.0 ? -2147483648.0
                                     : (scaled > 2147483647.0 ? 2147483647.0 : scaled));
        }
        break;
      }
      case ASIOSTInt24LSB: {
        auto* d = static_cast<uint8_t*>(dst);
        for (long i = 0; i < frames; ++i) {
          const float c = src[i] < -1.0f ? -1.0f : (src[i] > 1.0f ? 1.0f : src[i]);
          const auto v = static_cast<int32_t>(c * 8388607.0f);
          d[i * 3] = static_cast<uint8_t>(v & 0xFF);
          d[i * 3 + 1] = static_cast<uint8_t>((v >> 8) & 0xFF);
          d[i * 3 + 2] = static_cast<uint8_t>((v >> 16) & 0xFF);
        }
        break;
      }
      case ASIOSTInt16LSB: {
        auto* d = static_cast<int16_t*>(dst);
        for (long i = 0; i < frames; ++i) {
          const float c = src[i] < -1.0f ? -1.0f : (src[i] > 1.0f ? 1.0f : src[i]);
          d[i] = static_cast<int16_t>(c * 32767.0f);
        }
        break;
      }
      case ASIOSTFloat32LSB: {
        std::memcpy(dst, src, static_cast<size_t>(frames) * sizeof(float));
        break;
      }
      case ASIOSTFloat64LSB: {
        auto* d = static_cast<double*>(dst);
        for (long i = 0; i < frames; ++i) d[i] = static_cast<double>(src[i]);
        break;
      }
      default: {
        break;  // unsupported output channel type: nothing to write
      }
    }
  }

  IASIO* driver_ = nullptr;
  HWND messageWindow_ = nullptr;
  bool uninitCom_ = false;
  long inputCount_ = 0, outputCount_ = 0;
  long bufferSize_ = 0;
  std::vector<ASIOBufferInfo> buffers_;
  ASIOCallbacks callbacks_{};
  std::vector<long> inputTypes_, outputTypes_;
  std::vector<float> inPool_, outPool_;
  std::vector<float*> inPlanes_, outPlanes_;
  AudioCallback cb_;
  std::atomic<bool> running_{false};
  std::atomic<bool> stopFlag_{false};
  mutable std::mutex errMutex_;
  std::string failMessage_;
  StreamInfo info_;
};

// ASIO delivers C function pointers; they route through the atomic active
// device pointer (one driver per process, guarded at open time).
void asioBufferSwitch(long doubleBufferIndex, ASIOBool) {
  AsioDevice* d = g_activeDevice.load(std::memory_order_acquire);
  if (d) d->processBuffers(doubleBufferIndex);
}

void asioSampleRateChanged(ASIOSampleRate sRate) {
  AsioDevice* d = g_activeDevice.load(std::memory_order_acquire);
  if (d) d->sampleRateChanged(sRate);
}

long asioMessage(long selector, long value, void*, double*) {
  switch (selector) {
    case kAsioSelectorSupported:
      if (value == kAsioResetRequest || value == kAsioEngineVersion ||
          value == kAsioResyncRequest || value == kAsioLatenciesChanged)
        return 1;
      return 0;
    case kAsioEngineVersion:
      return 2;
    case kAsioResetRequest:
    case kAsioResyncRequest:
    case kAsioLatenciesChanged: {
      // The driver asks for a restart — surface it instead of pretending.
      AsioDevice* d = g_activeDevice.load(std::memory_order_acquire);
      if (d) d->noteFailure("asio: driver requested a reset (restart the engine)");
      return 1;  // request acknowledged
    }
    case kAsioBufferSizeChange:
      return 0;  // not supported on the fly
    default:
      return 0;
  }
}

ASIOTime* asioBufferSwitchTimeInfo(ASIOTime* params, long doubleBufferIndex, ASIOBool direct) {
  asioBufferSwitch(doubleBufferIndex, direct);
  return params;
}

std::unique_ptr<AsioDevice> AsioDevice::open(const std::string& deviceId, const StreamConfig& cfg,
                                             std::string& err) {
  if (deviceId.rfind("asio:", 0) != 0) {
    err = "asio: malformed device id";
    return nullptr;
  }
  const std::string clsidStr = deviceId.substr(strlen("asio:"));

  std::lock_guard<std::mutex> asioLock(g_asioMutex);
  if (g_activeDriver) {
    err = "asio: a driver is already active in this process (ASIO allows one; "
          "stop the engine first)";
    return nullptr;
  }

  const std::wstring wideClsid(clsidStr.begin(), clsidStr.end());
  CLSID clsid{};
  if (CLSIDFromString(wideClsid.c_str(), &clsid) != S_OK) {
    err = "asio: invalid CLSID in device id";
    return nullptr;
  }

  HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
  const bool uninitCom = SUCCEEDED(hr);
  if (FAILED(hr) && hr != RPC_E_CHANGED_MODE) {
    err = "asio: CoInitializeEx failed";
    return nullptr;
  }

  IASIO* driver = nullptr;
  // Steinberg's own host sample resolves IASIO through the driver CLSID
  // (the ASIO driver convention); same call shape here.
  hr = CoCreateInstance(clsid, nullptr, CLSCTX_INPROC_SERVER, clsid,
                        reinterpret_cast<void**>(&driver));
  if (FAILED(hr) || !driver) {
    if (uninitCom) CoUninitialize();
    err = "asio: driver CoCreateInstance failed (driver not installed?)";
    return nullptr;
  }

  auto failWith = [&](const std::string& msg) {
    driver->Release();
    if (uninitCom) CoUninitialize();
    err = msg;
    return nullptr;
  };

  HWND wnd = makeMessageWindow();
  if (!driver->init(wnd)) {
    char msg[128] = {0};
    driver->getErrorMessage(msg);
    if (wnd) DestroyWindow(wnd);
    return failWith(std::string("asio: ASIOInit failed") +
                    (msg[0] ? std::string(": ") + msg : ""));
  }

  long inCh = 0, outCh = 0;
  if (driver->getChannels(&inCh, &outCh) != ASE_OK || (inCh <= 0 && outCh <= 0)) {
    if (wnd) DestroyWindow(wnd);
    return failWith("asio: driver reports no channels");
  }
  inCh = std::min<long>(inCh, 64);
  outCh = std::min<long>(outCh, 32);

  const double wantRate = cfg.sampleRate ? cfg.sampleRate : 48000.0;
  if (driver->canSampleRate(wantRate) == ASE_OK) {
    if (driver->setSampleRate(wantRate) != ASE_OK) {
      if (wnd) DestroyWindow(wnd);
      return failWith("asio: ASIOSetSampleRate failed");
    }
  }
  // If the requested rate is unsupported the driver's current rate stands —
  // reported honestly through StreamInfo below.

  long minBuf = 0, maxBuf = 0, prefBuf = 0, gran = 0;
  if (driver->getBufferSize(&minBuf, &maxBuf, &prefBuf, &gran) != ASE_OK || minBuf <= 0) {
    if (wnd) DestroyWindow(wnd);
    return failWith("asio: ASIOGetBufferSize failed");
  }
  long frames = static_cast<long>(cfg.bufferFrames ? cfg.bufferFrames : 256);
  if (gran > 1) frames = ((frames + gran - 1) / gran) * gran;
  frames = std::max<long>(minBuf, std::min<long>(maxBuf, frames));
  (void)prefBuf;

  auto dev = std::unique_ptr<AsioDevice>(new AsioDevice());
  dev->driver_ = driver;
  dev->messageWindow_ = wnd;
  dev->uninitCom_ = uninitCom;
  dev->inputCount_ = inCh;
  dev->outputCount_ = outCh;
  dev->bufferSize_ = frames;

  // Per-channel formats.
  dev->inputTypes_.assign(static_cast<size_t>(inCh), ASIOSTInt32LSB);
  dev->outputTypes_.assign(static_cast<size_t>(outCh), ASIOSTInt32LSB);
  bool unsupportedType = false;
  auto channelTypeOk = [](long t) {
    switch (t) {
      case ASIOSTInt16LSB:
      case ASIOSTInt24LSB:
      case ASIOSTInt32LSB:
      case ASIOSTFloat32LSB:
      case ASIOSTFloat64LSB:
        return true;
      default:
        return false;
    }
  };
  for (long c = 0; c < inCh; ++c) {
    ASIOChannelInfo ci{};
    ci.channel = c;
    ci.isInput = ASIOTrue;
    if (driver->getChannelInfo(&ci) == ASE_OK) {
      dev->inputTypes_[static_cast<size_t>(c)] = ci.type;
      if (!channelTypeOk(ci.type)) unsupportedType = true;
    } else {
      unsupportedType = true;
    }
  }
  for (long c = 0; c < outCh; ++c) {
    ASIOChannelInfo ci{};
    ci.channel = c;
    ci.isInput = ASIOFalse;
    if (driver->getChannelInfo(&ci) == ASE_OK) {
      dev->outputTypes_[static_cast<size_t>(c)] = ci.type;
      if (!channelTypeOk(ci.type)) unsupportedType = true;
    } else {
      unsupportedType = true;
    }
  }

  // Buffers: inputs then outputs, one full-duplex creation.
  const size_t total = static_cast<size_t>(inCh + outCh);
  dev->buffers_.assign(total, ASIOBufferInfo{});
  for (long i = 0; i < inCh; ++i) {
    dev->buffers_[static_cast<size_t>(i)].isInput = ASIOTrue;
    dev->buffers_[static_cast<size_t>(i)].channelNum = i;
  }
  for (long o = 0; o < outCh; ++o) {
    dev->buffers_[static_cast<size_t>(inCh) + static_cast<size_t>(o)].isInput = ASIOFalse;
    dev->buffers_[static_cast<size_t>(inCh) + static_cast<size_t>(o)].channelNum = o;
  }

  dev->callbacks_ = ASIOCallbacks{};
  dev->callbacks_.bufferSwitch = &asioBufferSwitch;
  dev->callbacks_.sampleRateChanged = &asioSampleRateChanged;
  dev->callbacks_.asioMessage = &asioMessage;
  dev->callbacks_.bufferSwitchTimeInfo = &asioBufferSwitchTimeInfo;
  if (driver->createBuffers(dev->buffers_.data(), static_cast<long>(total), frames,
                            &dev->callbacks_) != ASE_OK) {
    dev->driver_ = nullptr;  // failWith releases the driver once
    if (wnd) DestroyWindow(wnd);
    dev->messageWindow_ = nullptr;
    dev->uninitCom_ = false;
    return failWith("asio: ASIOCreateBuffers failed (device in use?)");
  }

  // Planar pools (preallocated; the driver thread never allocates).
  const size_t stride = static_cast<size_t>(frames) + 8;
  if (inCh > 0) {
    dev->inPool_.assign(static_cast<size_t>(inCh) * stride, 0.0f);
    dev->inPlanes_.resize(static_cast<size_t>(inCh));
    for (long i = 0; i < inCh; ++i)
      dev->inPlanes_[static_cast<size_t>(i)] = dev->inPool_.data() + static_cast<size_t>(i) * stride;
  }
  if (outCh > 0) {
    dev->outPool_.assign(static_cast<size_t>(outCh) * stride, 0.0f);
    dev->outPlanes_.resize(static_cast<size_t>(outCh));
    for (long o = 0; o < outCh; ++o)
      dev->outPlanes_[static_cast<size_t>(o)] =
          dev->outPool_.data() + static_cast<size_t>(o) * stride;
  }

  ASIOSampleRate actualRate = wantRate;
  driver->getSampleRate(&actualRate);
  long inLatency = 0, outLatency = 0;
  driver->getLatencies(&inLatency, &outLatency);

  dev->info_.sampleRate = static_cast<uint32_t>(std::llround(actualRate));
  dev->info_.bufferFrames = static_cast<uint32_t>(frames);
  dev->info_.inChannels = static_cast<uint32_t>(inCh);
  dev->info_.outChannels = static_cast<uint32_t>(outCh);
  dev->info_.inputLatencyMs =
      1000.0 * static_cast<double>(std::max<long>(inLatency, 0)) / actualRate;
  dev->info_.outputLatencyMs =
      1000.0 * static_cast<double>(std::max<long>(outLatency, 0)) / actualRate;
  if (unsupportedType) {
    // Non-fatal warning: unsupported channel types run silent without stopping the stream.
    std::lock_guard<std::mutex> lock(dev->errMutex_);
    if (dev->failMessage_.empty()) {
      dev->failMessage_ =
          "asio: one or more channels use an unsupported sample type (those channels run silent)";
    }
  }

  g_activeDriver = driver;
  g_activeDevice.store(dev.get(), std::memory_order_release);
  return dev;
}

// ---------------------------------------------------------------------------
// Backend
// ---------------------------------------------------------------------------

class AsioBackend : public IDeviceBackend {
 public:
  std::string name() const override { return "asio"; }

  std::vector<DeviceInfo> enumerate() override {
    std::vector<DeviceInfo> out;
    for (const auto& d : listRegistryDrivers()) {
      DeviceInfo info;
      info.id = "asio:" + d.clsid;
      info.name = d.name + " (ASIO)";
      info.backend = "asio";
      info.isInput = true;
      info.isOutput = true;
      // Channel counts and rates are discovered on open: initialising an
      // ASIO driver is intrusive (exclusive control, possible UI), so
      // enumeration stays registry-only by design.
      info.inChannels = 0;
      info.outChannels = 0;
      info.sampleRates = {};
      info.defaultRate = 48000;
      out.push_back(std::move(info));
    }
    return out;
  }

  std::unique_ptr<IDevice> open(const std::string& deviceId, const StreamConfig& cfg,
                                std::string& err) override {
    return AsioDevice::open(deviceId, cfg, err);
  }
};

}  // namespace

std::unique_ptr<IDeviceBackend> createAsioBackend(const std::string& sdkInclude) {
  (void)sdkInclude;  // the SDK include path is wired through CMake, not runtime
  return std::make_unique<AsioBackend>();
}
