// WASAPI device backend (ADR-0004) — the Windows production target.
//
// Implements the full platform contract from the engine brief:
//   - shared AND exclusive stream modes (exclusive = engine float32 first,
//     then 24/16-bit PCM fallback, with the documented buffer re-alignment
//     procedure on AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED),
//   - event-driven buffering where the platform supports it (shared and
//     exclusive; WASAPI loopback clients must poll, so they do),
//   - loopback capture of the render mix for system/desktop audio,
//   - MMCSS "Pro Audio" scheduling on the audio thread (best-effort: if the
//     task profile is unavailable the thread still runs, just unscheduled),
//   - stable device identity ("wasapi:<endpoint-id>", "wasapi-exclusive:",
//     "wasapi-loopback:"), default-endpoint detection, channel counts from
//     the negotiated format,
//   - device-change notifications via IMMNotificationClient surfaced through
//     a monotonic change generation (the outer layer re-enumerates on demand),
//   - explicit device-conflict error reporting (DEVICE_IN_USE, INVALIDATED,
//     UNSUPPORTED_FORMAT are surfaced verbatim to the operator), and mid-stream
//     device loss is surfaced through IDevice::lastError() for the engine log.
//
// Thread model (ADR-0003): the render/capture thread is the device audio
// thread. It performs no allocation after start(), no blocking calls other
// than the event wait, and all format conversion is branch-light arithmetic
// over preallocated planar buffers. Enumeration/COM control work happens on
// the control thread only.
//
// Compile gates: WIN32 + UDAC_ENABLE_WASAPI (CMake defines UDAC_HAVE_WASAPI).
// Links: ole32, avrt.

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <avrt.h>
#include <mmreg.h>
#include <ks.h>
#include <ksmedia.h>
#include <functiondiscoverykeys_devpkey.h>

// KSDATAFORMAT_SUBTYPE_* GUIDs are declared via DEFINE_GUIDNAMED and
// resolved from uuid.lib at link time.
#pragma comment(lib, "uuid.lib")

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
// Small Win32 helpers (control thread only)
// ---------------------------------------------------------------------------

std::string toNarrow(LPCWSTR w, int chars) {
  if (chars <= 0 || !w) return {};
  const int n = WideCharToMultiByte(CP_UTF8, 0, w, chars, nullptr, 0, nullptr, nullptr);
  if (n <= 0) return {};
  std::string out(static_cast<size_t>(n), '\0');
  WideCharToMultiByte(CP_UTF8, 0, w, chars, out.data(), n, nullptr, nullptr);
  return out;
}

std::wstring toWide(const std::string& s) {
  if (s.empty()) return {};
  const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
  if (n <= 0) return {};
  std::wstring wide(static_cast<size_t>(n), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), wide.data(), n);
  return wide;
}

std::string endpointIdNarrow(IMMDevice* dev) {
  LPWSTR id = nullptr;
  if (FAILED(dev->GetId(&id)) || !id) return {};
  std::string out = toNarrow(id, static_cast<int>(wcslen(id)));
  CoTaskMemFree(id);
  return out;
}

std::string friendlyName(IMMDevice* dev) {
  IPropertyStore* store = nullptr;
  if (FAILED(dev->OpenPropertyStore(STGM_READ, &store)) || !store) return {};
  std::string out;
  PROPVARIANT pv;
  PropVariantInit(&pv);
  if (SUCCEEDED(store->GetValue(PKEY_Device_FriendlyName, &pv)) &&
      pv.vt == VT_LPWSTR && pv.pwszVal) {
    out = toNarrow(pv.pwszVal, static_cast<int>(wcslen(pv.pwszVal)));
  }
  PropVariantClear(&pv);
  store->Release();
  return out;
}

std::string hrMessage(HRESULT hr, const char* context) {
  char buf[160];
  std::snprintf(buf, sizeof(buf), "wasapi: %s failed (0x%08lX)", context,
                static_cast<unsigned long>(hr));
  if (hr == AUDCLNT_E_DEVICE_IN_USE) return std::string(buf) + ": device in use (exclusive conflict)";
  if (hr == AUDCLNT_E_DEVICE_INVALIDATED) return std::string(buf) + ": device invalidated (removed?)";
  if (hr == AUDCLNT_E_UNSUPPORTED_FORMAT) return std::string(buf) + ": unsupported format";
  return buf;
}

bool formatIsFloat(const WAVEFORMATEX* f) {
  if (!f) return true;
  if (f->wFormatTag == WAVE_FORMAT_IEEE_FLOAT) return true;
  if (f->wFormatTag == WAVE_FORMAT_EXTENSIBLE &&
      f->cbSize >= sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX)) {
    return reinterpret_cast<const WAVEFORMATEXTENSIBLE*>(f)->SubFormat ==
           KSDATAFORMAT_SUBTYPE_IEEE_FLOAT;
  }
  return false;
}

int formatBytesPerSample(const WAVEFORMATEX* f) {
  if (!f) return 4;
  if (f->wFormatTag == WAVE_FORMAT_EXTENSIBLE &&
      f->cbSize >= sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX)) {
    const auto* ex = reinterpret_cast<const WAVEFORMATEXTENSIBLE*>(f);
    if (ex->SubFormat == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT) return 4;
  }
  if (f->wFormatTag == WAVE_FORMAT_IEEE_FLOAT) return 4;
  return f->wBitsPerSample / 8;
}

// ---------------------------------------------------------------------------
// Format helpers
// ---------------------------------------------------------------------------

// Builds an exclusive-mode float32 extensible format at the given rate/chs.
WAVEFORMATEXTENSIBLE makeFloatExt(UINT32 rate, WORD channels) {
  WAVEFORMATEXTENSIBLE ex{};
  ex.Format.wFormatTag = WAVE_FORMAT_EXTENSIBLE;
  ex.Format.nChannels = channels;
  ex.Format.nSamplesPerSec = rate;
  ex.Format.wBitsPerSample = 32;
  ex.Format.nBlockAlign = static_cast<WORD>(channels * 4);
  ex.Format.nAvgBytesPerSec = rate * ex.Format.nBlockAlign;
  ex.Format.cbSize = sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX);
  ex.Samples.wValidBitsPerSample = 32;
  ex.dwChannelMask =
      channels == 1   ? KSAUDIO_SPEAKER_MONO
      : channels == 2 ? KSAUDIO_SPEAKER_STEREO
      : channels == 4 ? KSAUDIO_SPEAKER_QUAD
      : channels == 6 ? KSAUDIO_SPEAKER_5POINT1
      : channels == 8 ? KSAUDIO_SPEAKER_7POINT1_SURROUND
                      : (KSAUDIO_SPEAKER_STEREO);
  ex.SubFormat = KSDATAFORMAT_SUBTYPE_IEEE_FLOAT;
  return ex;
}

WAVEFORMATEXTENSIBLE makePcmExt(UINT32 rate, WORD channels, WORD bits) {
  WAVEFORMATEXTENSIBLE ex = makeFloatExt(rate, channels);
  ex.Format.wBitsPerSample = bits;
  ex.Format.nBlockAlign = static_cast<WORD>(channels * (bits / 8));
  ex.Format.nAvgBytesPerSec = rate * ex.Format.nBlockAlign;
  ex.Samples.wValidBitsPerSample = bits;
  ex.SubFormat = KSDATAFORMAT_SUBTYPE_PCM;
  return ex;
}

// Scoped COM init: only balances the call when it succeeded.
class ComApartment {
 public:
  ComApartment() : hr_(CoInitializeEx(nullptr, COINIT_MULTITHREADED)) {}
  ~ComApartment() {
    if (SUCCEEDED(hr_)) CoUninitialize();
  }
  HRESULT hr() const { return hr_; }

 private:
  HRESULT hr_;
};

// ---------------------------------------------------------------------------
// Process-wide shared context: the device enumerator + a registered
// IMMNotificationClient that counts device-state changes. Intentionally
// never destroyed (leaky singleton): its teardown ordering against COM
// process shutdown is not worth the risk for an object that must live until
// the last backend instance is gone anyway.
// ---------------------------------------------------------------------------

class NotificationClient;

class WasapiShared {
 public:
  static WasapiShared& instance() {
    static WasapiShared* s = new WasapiShared();
    return *s;
  }

  IMMDeviceEnumerator* enumerator() { return enum_.get(); }
  uint64_t changeGeneration() const { return changeGen_.load(std::memory_order_relaxed); }
  void bumpGeneration() { changeGen_.fetch_add(1, std::memory_order_relaxed); }

 private:
  friend class NotificationClient;
  friend bool initShared();
  struct Releaser {
    void operator()(IMMDeviceEnumerator* p) const {
      if (p) p->Release();
    }
  };
  std::unique_ptr<IMMDeviceEnumerator, Releaser> enum_;
  std::atomic<uint64_t> changeGen_{0};
};

class NotificationClient : public IMMNotificationClient {
 public:
  explicit NotificationClient(WasapiShared* owner) : owner_(owner), refs_(1) {}

  ULONG STDMETHODCALLTYPE AddRef() override { return ++refs_; }
  ULONG STDMETHODCALLTYPE Release() override {
    const ULONG n = --refs_;
    if (n == 0) delete this;
    return n;
  }
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    if (riid == IID_IUnknown || riid == __uuidof(IMMNotificationClient)) {
      *ppv = static_cast<IMMNotificationClient*>(this);
      AddRef();
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }

  // Every change bumps the generation; consumers re-enumerate on demand.
  HRESULT STDMETHODCALLTYPE OnDeviceStateChanged(LPCWSTR, DWORD) override {
    owner_->bumpGeneration();
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE OnDeviceAdded(LPCWSTR) override {
    owner_->bumpGeneration();
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE OnDeviceRemoved(LPCWSTR) override {
    owner_->bumpGeneration();
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE OnDefaultDeviceChanged(EDataFlow, ERole, LPCWSTR) override {
    owner_->bumpGeneration();
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE OnPropertyValueChanged(LPCWSTR, const PROPERTYKEY) override {
    return S_OK;
  }

 private:
  WasapiShared* owner_;
  std::atomic<ULONG> refs_;
};

// Initialises the shared context on first use (control thread). Returns
// false only when the enumerator genuinely cannot be created.
bool initShared() {
  static std::mutex initMutex;
  std::lock_guard<std::mutex> lock(initMutex);
  static bool done = false;
  static bool ok = false;
  if (done) return ok;
  done = true;
  // Keep one MTA reference alive for the process lifetime matching the leaky
  // WasapiShared singleton so COM interfaces remain valid across control calls.
  (void)CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  WasapiShared& s = WasapiShared::instance();
  IMMDeviceEnumerator* e = nullptr;
  const HRESULT hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL,
                                       __uuidof(IMMDeviceEnumerator),
                                       reinterpret_cast<void**>(&e));
  if (FAILED(hr) || !e) return false;
  s.enum_.reset(e);
  auto* notify = new NotificationClient(&s);
  if (SUCCEEDED(e->RegisterEndpointNotificationCallback(notify))) {
    // The enumerator holds its own reference on success; the leaky shared
    // context keeps the registration alive for process lifetime.
  } else {
    notify->Release();
  }
  ok = true;
  return true;
}

// ---------------------------------------------------------------------------
// Device
// ---------------------------------------------------------------------------

enum class Mode { Render, Capture, Loopback };

class WasapiDevice : public IDevice {
 public:
  ~WasapiDevice() override {
    stop();
    releaseCom();
  }

  const StreamInfo& info() const override { return info_; }

  bool start(AudioCallback cb, std::string& err) override {
    if (running_.exchange(true)) return true;
    cb_ = std::move(cb);
    stopFlag_.store(false, std::memory_order_release);
    {
      std::lock_guard<std::mutex> lock(clientMutex_);
      if (mode_ == Mode::Render && render_ && bufferFrames_ > 0) {
        // Pre-fill the render buffer with silence before Start() per MSDN
        // WASAPI contract so the first buffer isn't garbage or an instant xrun.
        BYTE* data = nullptr;
        if (SUCCEEDED(render_->GetBuffer(bufferFrames_, &data))) {
          render_->ReleaseBuffer(bufferFrames_, AUDCLNT_BUFFERFLAGS_SILENT);
        }
      }
      if (audioClient_) {
        const HRESULT hr = audioClient_->Start();
        if (FAILED(hr)) {
          running_.store(false, std::memory_order_release);
          err = hrMessage(hr, "IAudioClient::Start");
          return false;
        }
      }
    }
    thread_ = std::thread([this] { run(); });
    return true;
  }

  void stop() override {
    const bool wasRunning = running_.exchange(false);
    stopFlag_.store(true, std::memory_order_release);
    if (event_) SetEvent(event_);
    if (thread_.joinable()) thread_.join();
    if (wasRunning) {
      std::lock_guard<std::mutex> lock(clientMutex_);
      if (audioClient_) audioClient_->Stop();
    }
    releaseCom();
  }

  void releaseCom() {
    std::lock_guard<std::mutex> lock(clientMutex_);
    if (audioClient_) {
      audioClient_->Release();
      audioClient_ = nullptr;
    }
    if (render_) {
      render_->Release();
      render_ = nullptr;
    }
    if (capture_) {
      capture_->Release();
      capture_ = nullptr;
    }
    if (event_) {
      CloseHandle(event_);
      event_ = nullptr;
    }
  }

  std::string lastError() const override {
    std::lock_guard<std::mutex> lock(errMutex_);
    return failMessage_;
  }

  // ---- construction-time open (control thread) ----
  static std::unique_ptr<WasapiDevice> open(const std::string& deviceId, Mode mode,
                                            bool exclusive, const StreamConfig& cfg,
                                            std::string& err);

 private:
  WasapiDevice() = default;

  void run();
  void runEventDriven();
  void runPolling();  // loopback: WASAPI loopback clients cannot use events
  void renderPass(UINT32 frames);
  void capturePass(bool keepCadence);

  inline void deinterleave(const BYTE* src, UINT32 frames) {
    const WORD chs = fmtChannels_;
    const int bps = fmtBytesPerSample_;
    for (UINT32 f = 0; f < frames; ++f) {
      for (WORD c = 0; c < chs; ++c) {
        const BYTE* p = src + (static_cast<size_t>(f) * chs + c) * static_cast<size_t>(bps);
        float v;
        if (bps == 4) {
          std::memcpy(&v, p, 4);
          if (!fmtFloat_) {
            int32_t raw;
            std::memcpy(&raw, p, 4);
            v = static_cast<float>(raw) * (1.0f / 2147483648.0f);
          }
        } else if (bps == 3) {
          const int32_t raw = static_cast<int32_t>(static_cast<uint32_t>(p[0]) |
                                                   (static_cast<uint32_t>(p[1]) << 8) |
                                                   (static_cast<uint32_t>(p[2]) << 16));
          const int32_t s = (raw & 0x800000) ? (raw | ~0xFFFFFF) : raw;  // sign-extend
          v = static_cast<float>(s) * (1.0f / 8388608.0f);
        } else {
          const int16_t raw = static_cast<int16_t>(static_cast<uint16_t>(p[0]) |
                                                   (static_cast<uint16_t>(p[1]) << 8));
          v = static_cast<float>(raw) * (1.0f / 32768.0f);
        }
        inPlanes_[c][f] = v;
      }
    }
  }

  inline void interleave(BYTE* dst, UINT32 frames) {
    const WORD chs = fmtChannels_;
    const int bps = fmtBytesPerSample_;
    for (UINT32 f = 0; f < frames; ++f) {
      for (WORD c = 0; c < chs; ++c) {
        const float s = outPlanes_[c][f];
        const float clamped = s < -1.0f ? -1.0f : (s > 1.0f ? 1.0f : s);
        BYTE* p = dst + (static_cast<size_t>(f) * chs + c) * static_cast<size_t>(bps);
        if (bps == 4 && fmtFloat_) {
          std::memcpy(p, &s, 4);
        } else if (bps == 4) {
          const double scaled = static_cast<double>(clamped) * 2147483647.0;
          const auto raw = static_cast<int32_t>(
              scaled < -2147483648.0 ? -2147483648.0
                                     : (scaled > 2147483647.0 ? 2147483647.0 : scaled));
          std::memcpy(p, &raw, 4);
        } else if (bps == 3) {
          const auto raw = static_cast<int32_t>(clamped * 8388607.0f);
          p[0] = static_cast<BYTE>(raw & 0xFF);
          p[1] = static_cast<BYTE>((raw >> 8) & 0xFF);
          p[2] = static_cast<BYTE>((raw >> 16) & 0xFF);
        } else {
          const auto raw = static_cast<int16_t>(clamped * 32767.0f);
          p[0] = static_cast<BYTE>(raw & 0xFF);
          p[1] = static_cast<BYTE>((raw >> 8) & 0xFF);
        }
      }
    }
  }

  void fail(HRESULT hr, const char* ctx) {
    {
      std::lock_guard<std::mutex> lock(errMutex_);
      if (failMessage_.empty()) failMessage_ = hrMessage(hr, ctx);
    }
    stopFlag_.store(true, std::memory_order_release);
  }

  // Configuration (set at open, immutable afterwards).
  Mode mode_ = Mode::Render;
  bool exclusive_ = false;
  WORD fmtChannels_ = 2;
  int fmtBytesPerSample_ = 4;
  bool fmtFloat_ = true;
  UINT32 bufferFrames_ = 0;  // device buffer size in frames
  double periodSec_ = 0.005;
  WAVEFORMATEXTENSIBLE ext_{};  // exclusive-mode negotiated format storage

  // COM objects: owned by the control thread; the audio thread only calls
  // the documented streaming methods (GetBuffer/ReleaseBuffer/...).
  IAudioClient* audioClient_ = nullptr;
  IAudioRenderClient* render_ = nullptr;
  IAudioCaptureClient* capture_ = nullptr;
  HANDLE event_ = nullptr;
  std::mutex clientMutex_;

  // Buffers (preallocated at open; audio thread only afterwards).
  std::vector<float> inPool_, outPool_;
  std::vector<float*> inPlanes_, outPlanes_;
  size_t planeFloats_ = 0;

  AudioCallback cb_;
  std::thread thread_;
  std::atomic<bool> running_{false};
  std::atomic<bool> stopFlag_{false};
  mutable std::mutex errMutex_;
  std::string failMessage_;
  StreamInfo info_;
};

std::unique_ptr<WasapiDevice> WasapiDevice::open(const std::string& deviceId, Mode mode,
                                                 bool exclusive, const StreamConfig& cfg,
                                                 std::string& err) {
  if (exclusive && mode != Mode::Render) {
    err = "wasapi: exclusive mode is only available for render endpoints";
    return nullptr;
  }
  ComApartment com;
  (void)com;
  if (!initShared()) {
    err = "wasapi: device enumerator unavailable";
    return nullptr;
  }
  IMMDeviceEnumerator* en = WasapiShared::instance().enumerator();

  // Resolve the endpoint by stable id.
  const bool loopback = mode == Mode::Loopback;
  const std::string prefix =
      loopback ? "wasapi-loopback:" : (exclusive ? "wasapi-exclusive:" : "wasapi:");
  if (deviceId.rfind(prefix, 0) != 0) {
    err = "wasapi: malformed device id";
    return nullptr;
  }
  const std::wstring endpointWide = toWide(deviceId.substr(prefix.size()));
  if (endpointWide.empty()) {
    err = "wasapi: malformed endpoint id";
    return nullptr;
  }
  IMMDevice* endpoint = nullptr;
  HRESULT hr = en->GetDevice(endpointWide.c_str(), &endpoint);
  if (FAILED(hr) || !endpoint) {
    err = "wasapi: endpoint not found (device removed?)";
    return nullptr;
  }

  IAudioClient* client = nullptr;
  hr = endpoint->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr,
                          reinterpret_cast<void**>(&client));
  if (FAILED(hr) || !client) {
    endpoint->Release();
    err = hrMessage(hr, "IMMDevice::Activate");
    return nullptr;
  }

  auto dev = std::unique_ptr<WasapiDevice>(new WasapiDevice());
  dev->mode_ = mode;
  dev->exclusive_ = exclusive;

  WAVEFORMATEX* mix = nullptr;        // CoTaskMemFree'd before return
  const WAVEFORMATEX* chosen = nullptr;

  if (!exclusive) {
    hr = client->GetMixFormat(&mix);
    if (FAILED(hr) || !mix) {
      if (mix) CoTaskMemFree(mix);
      client->Release();
      endpoint->Release();
      err = hrMessage(hr, "GetMixFormat");
      return nullptr;
    }
    chosen = mix;
    // Shared mode runs at the mix rate. If the caller asked for a different
    // rate, try to honour it via IsFormatSupported before falling back to
    // the mix format (reported honestly through StreamInfo).
    if (cfg.sampleRate != 0 && mix->nSamplesPerSec != cfg.sampleRate) {
      WAVEFORMATEXTENSIBLE want = makeFloatExt(cfg.sampleRate, mix->nChannels);
      WAVEFORMATEX* alt = nullptr;
      hr = client->IsFormatSupported(AUDCLNT_SHAREMODE_SHARED, &want.Format, &alt);
      if (hr == S_OK) {
        dev->ext_ = want;
        chosen = &dev->ext_.Format;
        if (alt) CoTaskMemFree(alt);
      } else if (hr == S_FALSE && alt) {
        CoTaskMemFree(mix);
        mix = alt;
        chosen = mix;
      } else if (alt) {
        CoTaskMemFree(alt);
      }
    }
  } else {
    // Exclusive: negotiate float32 first, then 24-bit, then 16-bit PCM.
    const UINT32 wantRate = cfg.sampleRate ? cfg.sampleRate : 48000;
    const WORD wantCh =
        static_cast<WORD>(cfg.outChannels > 0 && cfg.outChannels <= 32 ? cfg.outChannels : 2);
    hr = AUDCLNT_E_UNSUPPORTED_FORMAT;
    for (int attempt = 0; attempt < 3 && !chosen; ++attempt) {
      WAVEFORMATEXTENSIBLE want =
          attempt == 0 ? makeFloatExt(wantRate, wantCh)
                       : (attempt == 1 ? makePcmExt(wantRate, wantCh, 24)
                                       : makePcmExt(wantRate, wantCh, 16));
      WAVEFORMATEX* alt = nullptr;
      hr = client->IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, &want.Format, &alt);
      if (hr == S_OK) {
        dev->ext_ = want;
        chosen = &dev->ext_.Format;
      } else if (hr == S_FALSE && alt) {
        // Closest match the driver supports — adopt it without reading past
        // a plain 18-byte WAVEFORMATEX.
        const size_t copyBytes =
            (alt->wFormatTag == WAVE_FORMAT_EXTENSIBLE &&
             alt->cbSize >= sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX))
                ? sizeof(WAVEFORMATEXTENSIBLE)
                : sizeof(WAVEFORMATEX);
        std::memset(&dev->ext_, 0, sizeof(dev->ext_));
        std::memcpy(&dev->ext_, alt, copyBytes);
        chosen = &dev->ext_.Format;
        CoTaskMemFree(alt);
      } else if (alt) {
        CoTaskMemFree(alt);
      }
    }
    if (!chosen) {
      client->Release();
      endpoint->Release();
      err = hrMessage(hr, "IsFormatSupported(exclusive)");
      return nullptr;
    }
  }

  const UINT32 rate = chosen->nSamplesPerSec;
  const WORD channels = chosen->nChannels;
  const REFERENCE_TIME hnsDuration = static_cast<REFERENCE_TIME>(
      2.0 * (cfg.bufferFrames ? cfg.bufferFrames : 256) * 10000000.0 / static_cast<double>(rate));

  const AUDCLNT_SHAREMODE share =
      exclusive ? AUDCLNT_SHAREMODE_EXCLUSIVE : AUDCLNT_SHAREMODE_SHARED;
  // Loopback clients cannot use event-driven buffering (documented WASAPI
  // constraint); they poll at the stream period instead.
  DWORD flags = 0;
  if (mode != Mode::Loopback) flags |= AUDCLNT_STREAMFLAGS_EVENTCALLBACK;
  if (mode == Mode::Loopback) flags |= AUDCLNT_STREAMFLAGS_LOOPBACK;
  if (mode == Mode::Render && !exclusive)
    flags |= AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;

  hr = client->Initialize(share, flags, hnsDuration, exclusive ? hnsDuration : 0, chosen, nullptr);
  // Documented exclusive-mode alignment procedure (MSDN): query the aligned
  // buffer size, release the failed IAudioClient, re-activate a fresh one,
  // and initialize with the aligned duration.
  if (hr == AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED && exclusive) {
    UINT32 alignedFrames = 0;
    if (SUCCEEDED(client->GetBufferSize(&alignedFrames)) && alignedFrames > 0) {
      const REFERENCE_TIME aligned = static_cast<REFERENCE_TIME>(
          (static_cast<double>(alignedFrames) * 10000000.0 / static_cast<double>(rate)) + 0.5);
      client->Release();
      client = nullptr;
      hr = endpoint->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr,
                              reinterpret_cast<void**>(&client));
      if (SUCCEEDED(hr) && client) {
        hr = client->Initialize(share, flags, aligned, aligned, chosen, nullptr);
      }
    }
  }
  endpoint->Release();
  if (FAILED(hr) || !client) {
    if (mix) CoTaskMemFree(mix);
    if (client) client->Release();
    err = hrMessage(hr, "IAudioClient::Initialize");
    return nullptr;
  }

  UINT32 bufferFrames = 0;
  hr = client->GetBufferSize(&bufferFrames);
  if (FAILED(hr) || bufferFrames == 0) {
    if (mix) CoTaskMemFree(mix);
    client->Release();
    err = hrMessage(hr, "GetBufferSize");
    return nullptr;
  }

  HANDLE event = nullptr;
  if (mode != Mode::Loopback) {
    event = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    if (!event) {
      if (mix) CoTaskMemFree(mix);
      client->Release();
      err = "wasapi: CreateEvent failed";
      return nullptr;
    }
    hr = client->SetEventHandle(event);
    if (FAILED(hr)) {
      CloseHandle(event);
      if (mix) CoTaskMemFree(mix);
      client->Release();
      err = hrMessage(hr, "SetEventHandle");
      return nullptr;
    }
  }

  if (mode == Mode::Render) {
    hr = client->GetService(__uuidof(IAudioRenderClient),
                            reinterpret_cast<void**>(&dev->render_));
  } else {
    hr = client->GetService(__uuidof(IAudioCaptureClient),
                            reinterpret_cast<void**>(&dev->capture_));
  }
  if (FAILED(hr)) {
    if (event) CloseHandle(event);
    if (mix) CoTaskMemFree(mix);
    client->Release();
    err = hrMessage(hr, "GetService");
    return nullptr;
  }

  // Immutable runtime format description.
  dev->audioClient_ = client;
  dev->event_ = event;
  dev->bufferFrames_ = bufferFrames;
  dev->fmtChannels_ = channels;
  dev->fmtBytesPerSample_ = formatBytesPerSample(chosen);
  dev->fmtFloat_ = formatIsFloat(chosen);
  dev->periodSec_ = static_cast<double>(bufferFrames) / static_cast<double>(rate);

  // Preallocate planar pools (the audio thread never allocates).
  const size_t planeFloats = static_cast<size_t>(bufferFrames) + 8;
  dev->planeFloats_ = planeFloats;
  if (mode != Mode::Render) {
    dev->inPool_.assign(static_cast<size_t>(channels) * planeFloats, 0.0f);
    dev->inPlanes_.resize(channels);
    for (WORD c = 0; c < channels; ++c)
      dev->inPlanes_[c] = dev->inPool_.data() + static_cast<size_t>(c) * planeFloats;
  }
  if (mode == Mode::Render) {
    dev->outPool_.assign(static_cast<size_t>(channels) * planeFloats, 0.0f);
    dev->outPlanes_.resize(channels);
    for (WORD c = 0; c < channels; ++c)
      dev->outPlanes_[c] = dev->outPool_.data() + static_cast<size_t>(c) * planeFloats;
  }

  REFERENCE_TIME latency = 0;
  client->GetStreamLatency(&latency);
  const double rawLatencyMs = static_cast<double>(latency) / 10000.0;
  const double bufferMs = 1000.0 * static_cast<double>(bufferFrames) / static_cast<double>(rate);
  // In shared mode, GetStreamLatency() often returns 0 before Start() or
  // excludes the endpoint buffer period; report at least the endpoint period.
  const double latencyMs = rawLatencyMs > 0.0 ? rawLatencyMs : bufferMs;

  dev->info_.sampleRate = rate;
  dev->info_.bufferFrames = bufferFrames;
  dev->info_.inChannels = mode == Mode::Render ? 0u : static_cast<uint32_t>(channels);
  dev->info_.outChannels = mode == Mode::Render ? static_cast<uint32_t>(channels) : 0u;
  dev->info_.inputLatencyMs = mode == Mode::Render ? 0.0 : latencyMs;
  dev->info_.outputLatencyMs = mode == Mode::Render ? latencyMs : 0.0;

  if (mix) CoTaskMemFree(mix);
  return dev;
}

void WasapiDevice::run() {
  ComApartment com;
  (void)com;
  udac::enableFtzDaz();
  // MMCSS scheduling: "Pro Audio" is the documented profile for pro-audio
  // threads. Best-effort — if the profile is unavailable we still run.
  DWORD taskIndex = 0;
  HANDLE mmcss = AvSetMmThreadCharacteristicsW(L"Pro Audio", &taskIndex);
  if (mode_ == Mode::Loopback) {
    runPolling();
  } else {
    runEventDriven();
  }
  if (mmcss) AvRevertMmThreadCharacteristics(mmcss);
}

void WasapiDevice::runEventDriven() {
  const DWORD timeoutMs =
      static_cast<DWORD>(std::min(200.0, std::max(50.0, periodSec_ * 4000.0)));
  while (!stopFlag_.load(std::memory_order_relaxed)) {
    const DWORD wr = WaitForSingleObject(event_, timeoutMs);
    if (stopFlag_.load(std::memory_order_relaxed)) break;
    if (wr != WAIT_OBJECT_0) continue;  // spurious/timeout: next event carries data
    if (mode_ == Mode::Render) {
      UINT32 toWrite = bufferFrames_;
      if (!exclusive_) {
        UINT32 padding = 0;
        const HRESULT hr = audioClient_->GetCurrentPadding(&padding);
        if (FAILED(hr)) {
          fail(hr, "GetCurrentPadding");
          break;
        }
        toWrite = bufferFrames_ > padding ? bufferFrames_ - padding : 0;
      }
      if (toWrite > 0) renderPass(toWrite);
    } else {
      capturePass(false);
    }
  }
}

void WasapiDevice::runPolling() {
  using clock = std::chrono::steady_clock;
  const auto period =
      std::chrono::nanoseconds(static_cast<long long>(periodSec_ * 1e9));
  auto next = clock::now() + period;
  while (!stopFlag_.load(std::memory_order_relaxed)) {
    std::this_thread::sleep_until(next);
    next += period;
    if (clock::now() > next + period) next = clock::now() + period;  // resync
    if (stopFlag_.load(std::memory_order_relaxed)) break;
    capturePass(true);
  }
}

void WasapiDevice::renderPass(UINT32 frames) {
  BYTE* data = nullptr;
  const HRESULT hr = render_->GetBuffer(frames, &data);
  if (FAILED(hr)) {
    fail(hr, "GetBuffer(render)");
    return;
  }
  if (static_cast<size_t>(frames) > planeFloats_) {
    // Defensive: cannot happen — the device never exceeds its buffer size.
    render_->ReleaseBuffer(0, 0);
    return;
  }
  cb_(nullptr, outPlanes_.data(), frames);
  interleave(data, frames);
  render_->ReleaseBuffer(frames, 0);
}

void WasapiDevice::capturePass(bool keepCadence) {
  UINT32 packetFrames = 0;
  DWORD flags = 0;
  for (;;) {
    HRESULT hr = capture_->GetNextPacketSize(&packetFrames);
    if (FAILED(hr)) {
      fail(hr, "GetNextPacketSize");
      return;
    }
    if (packetFrames == 0) {
      // Loopback streams deliver no data while the render mix is silent;
      // keep the callback cadence with a zero-frame tick.
      if (keepCadence && cb_) cb_(inPlanes_.data(), nullptr, 0);
      return;
    }
    BYTE* data = nullptr;
    hr = capture_->GetBuffer(&data, &packetFrames, &flags, nullptr, nullptr);
    if (FAILED(hr)) {
      fail(hr, "GetBuffer(capture)");
      return;
    }
    if (packetFrames > 0) {
      if (static_cast<size_t>(packetFrames) <= planeFloats_) {
        if (flags & AUDCLNT_BUFFERFLAGS_SILENT) {
          for (WORD c = 0; c < fmtChannels_; ++c)
            std::memset(inPlanes_[c], 0, static_cast<size_t>(packetFrames) * sizeof(float));
        } else {
          deinterleave(data, packetFrames);
        }
        if (cb_) cb_(inPlanes_.data(), nullptr, packetFrames);
      }
    }
    capture_->ReleaseBuffer(packetFrames);
  }
}

// ---------------------------------------------------------------------------
// Backend
// ---------------------------------------------------------------------------

class WasapiBackend : public IDeviceBackend {
 public:
  std::string name() const override { return "wasapi"; }

  uint64_t changeGeneration() const override {
    return WasapiShared::instance().changeGeneration();
  }

  std::vector<DeviceInfo> enumerate() override {
    std::vector<DeviceInfo> out;
    ComApartment com;
    (void)com;
    if (!initShared()) return out;
    IMMDeviceEnumerator* en = WasapiShared::instance().enumerator();

    auto addFlow = [&](EDataFlow flow) {
      IMMDeviceCollection* col = nullptr;
      if (FAILED(en->EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE, &col)) || !col) return;
      UINT32 n = 0;
      col->GetCount(&n);
      for (UINT32 i = 0; i < n; ++i) {
        IMMDevice* dev = nullptr;
        if (FAILED(col->Item(i, &dev)) || !dev) continue;
        const std::string id = endpointIdNarrow(dev);
        const std::string nameStr = friendlyName(dev);
        dev->Release();
        if (id.empty()) continue;

        // Channel / rate facts from a throwaway mix-format query (control
        // thread; this is enumeration, never the audio path).
        UINT32 channels = 2;
        UINT32 rate = 48000;
        bool isDefault = false;
        IMMDevice* byId = nullptr;
        if (SUCCEEDED(en->GetDevice(toWide(id).c_str(), &byId))) {
          IAudioClient* probe = nullptr;
          if (SUCCEEDED(byId->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr,
                                       reinterpret_cast<void**>(&probe)))) {
            WAVEFORMATEX* mix = nullptr;
            if (SUCCEEDED(probe->GetMixFormat(&mix)) && mix) {
              channels = mix->nChannels;
              rate = mix->nSamplesPerSec;
              CoTaskMemFree(mix);
            }
            probe->Release();
          }
          byId->Release();
        }
        IMMDevice* def = nullptr;
        if (SUCCEEDED(en->GetDefaultAudioEndpoint(flow, eConsole, &def))) {
          const std::string defId = endpointIdNarrow(def);
          def->Release();
          isDefault = defId == id;
        }

        const std::string label = nameStr.empty()
                                      ? (flow == eRender ? "WASAPI Render" : "WASAPI Capture")
                                      : nameStr;
        if (flow == eRender) {
          DeviceInfo d;
          d.id = "wasapi:" + id;
          d.name = label + " (shared)";
          d.backend = "wasapi";
          d.isInput = false;
          d.isOutput = true;
          d.outChannels = channels;
          d.sampleRates = {rate};
          d.defaultRate = rate;
          d.isDefault = isDefault;
          out.push_back(d);
          // Exclusive variant of the same endpoint.
          DeviceInfo x = d;
          x.id = "wasapi-exclusive:" + id;
          x.name = label + " (exclusive)";
          x.isDefault = false;
          out.push_back(x);
          // Loopback capture of the render mix (system/desktop audio).
          DeviceInfo lb;
          lb.id = "wasapi-loopback:" + id;
          lb.name = label + " (loopback: system mix)";
          lb.backend = "wasapi";
          lb.isInput = true;
          lb.isOutput = false;
          lb.inChannels = channels;
          lb.sampleRates = {rate};
          lb.defaultRate = rate;
          lb.loopback = true;
          out.push_back(lb);
        } else {
          DeviceInfo d;
          d.id = "wasapi:" + id;
          d.name = label;
          d.backend = "wasapi";
          d.isInput = true;
          d.isOutput = false;
          d.inChannels = channels;
          d.sampleRates = {rate};
          d.defaultRate = rate;
          d.isDefault = isDefault;
          out.push_back(d);
        }
      }
      col->Release();
    };
    addFlow(eRender);
    addFlow(eCapture);
    return out;
  }

  std::unique_ptr<IDevice> open(const std::string& deviceId, const StreamConfig& cfg,
                                std::string& err) override {
    Mode mode = Mode::Render;
    bool exclusive = false;
    if (deviceId.rfind("wasapi-exclusive:", 0) == 0) {
      exclusive = true;
    } else if (deviceId.rfind("wasapi-loopback:", 0) == 0) {
      mode = Mode::Loopback;
    } else if (deviceId.rfind("wasapi:", 0) == 0) {
      // Disambiguate render vs capture endpoints sharing the "wasapi:" prefix.
      ComApartment com;
      (void)com;
      if (!initShared()) {
        err = "wasapi: device enumerator unavailable";
        return nullptr;
      }
      IMMDeviceEnumerator* en = WasapiShared::instance().enumerator();
      const std::wstring wide = toWide(deviceId.substr(strlen("wasapi:")));
      IMMDevice* dev = nullptr;
      if (FAILED(en->GetDevice(wide.c_str(), &dev)) || !dev) {
        err = "wasapi: endpoint not found";
        return nullptr;
      }
      EDataFlow flow = eRender;
      IMMEndpoint* ep = nullptr;
      if (SUCCEEDED(dev->QueryInterface(__uuidof(IMMEndpoint), reinterpret_cast<void**>(&ep))) &&
          ep) {
        ep->GetDataFlow(&flow);
        ep->Release();
      }
      dev->Release();
      mode = flow == eCapture ? Mode::Capture : Mode::Render;
    } else {
      err = "wasapi: unknown device id";
      return nullptr;
    }
    return WasapiDevice::open(deviceId, mode, exclusive, cfg, err);
  }
};

}  // namespace

std::unique_ptr<IDeviceBackend> createWasapiBackend() {
  return std::make_unique<WasapiBackend>();
}
