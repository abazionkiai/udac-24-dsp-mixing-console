// C ABI implementation (engine_api module, ADR-0002).
#include "udac/udac_engine.h"

#include <cstring>
#include <string>

#include "../engine/engine.h"
#include "../routing/snapshot.h"

using namespace udac;

namespace {

size_t writeStr(char* buf, size_t cap, const std::string& s) {
  const size_t need = s.size() + 1;
  if (buf && cap > 0) {
    const size_t n = std::min(need, cap) - 1;
    std::memcpy(buf, s.data(), n);
    buf[n] = '\0';
  }
  return need;
}

Engine* asEngine(udac_engine* h) { return reinterpret_cast<Engine*>(h); }

constexpr int kChStride = 12;
constexpr int kHeader = 7;

}  // namespace

extern "C" {

const char* udac_engine_version(void) { return engineVersionString(); }
int udac_abi_version(void) { return UDAC_ABI_VERSION; }

udac_engine* udac_engine_create(const char* jsonStart, char* err, size_t errCap) {
  try {
    Engine* e = new Engine();
    if (jsonStart && jsonStart[0] != '\0') {
      std::string jerr;
      Json j;
      if (!Json::parse(jsonStart, j, jerr)) {
        if (err && errCap) writeStr(err, errCap, jerr);
        delete e;
        return nullptr;
      }
      if (!e->applyConfig(j, jerr)) {
        if (err && errCap) writeStr(err, errCap, jerr);
        delete e;
        return nullptr;
      }
    }
    return reinterpret_cast<udac_engine*>(e);
  } catch (const std::exception& ex) {
    if (err && errCap) writeStr(err, errCap, ex.what());
    return nullptr;
  } catch (...) {
    if (err && errCap) writeStr(err, errCap, "engine create failed");
    return nullptr;
  }
}

void udac_engine_destroy(udac_engine* h) {
  try {
    if (h) delete asEngine(h);
  } catch (...) {}
}

int udac_engine_running(udac_engine* h) {
  return h && asEngine(h)->isRunning() ? 1 : 0;
}

int udac_engine_start(udac_engine* h, const char* jsonStart, char* err, size_t errCap) {
  if (!h) return 0;
  try {
    Engine* e = asEngine(h);
    std::string device = "";  // empty = platform default output
    uint32_t rate = 48000, buffer = 256;
    if (jsonStart && jsonStart[0] != '\0') {
      Json j;
      std::string jerr;
      if (!Json::parse(jsonStart, j, jerr)) {
        if (err && errCap) writeStr(err, errCap, jerr);
        return 0;
      }
      device = j.strOr("device", device);
      const double rNum = j.numOr("sampleRate", static_cast<double>(rate));
      const double bNum = j.numOr("bufferFrames", static_cast<double>(buffer));
      if (rNum > 0.0 && rNum <= 384000.0) rate = static_cast<uint32_t>(rNum);
      if (bNum > 0.0 && bNum <= 8192.0) buffer = static_cast<uint32_t>(bNum);
    }
    std::string serr;
    if (!e->start(device, rate, buffer, serr)) {
      if (err && errCap) writeStr(err, errCap, serr);
      return 0;
    }
    return 1;
  } catch (const std::exception& ex) {
    if (err && errCap) writeStr(err, errCap, ex.what());
    return 0;
  } catch (...) {
    if (err && errCap) writeStr(err, errCap, "engine start failed");
    return 0;
  }
}

void udac_engine_stop(udac_engine* h) {
  try {
    if (h) asEngine(h)->stop();
  } catch (...) {}
}

int udac_apply_config(udac_engine* h, const char* json, char* err, size_t errCap) {
  if (!h || !json) return 0;
  try {
    Json j;
    std::string jerr;
    if (!Json::parse(json, j, jerr)) {
      if (err && errCap) writeStr(err, errCap, jerr);
      return 0;
    }
    std::string aerr;
    if (!asEngine(h)->applyConfig(j, aerr)) {
      if (err && errCap) writeStr(err, errCap, aerr);
      return 0;
    }
    return 1;
  } catch (const std::exception& ex) {
    if (err && errCap) writeStr(err, errCap, ex.what());
    return 0;
  } catch (...) {
    return 0;
  }
}

int udac_apply_channel(udac_engine* h, const char* chId, const char* json, char* err,
                       size_t errCap) {
  if (!h || !chId || !json) return 0;
  try {
    Json j;
    std::string jerr;
    if (!Json::parse(json, j, jerr)) {
      if (err && errCap) writeStr(err, errCap, jerr);
      return 0;
    }
    std::string aerr;
    if (!asEngine(h)->applyChannel(chId, j, aerr)) {
      if (err && errCap) writeStr(err, errCap, aerr);
      return 0;
    }
    return 1;
  } catch (const std::exception& ex) {
    if (err && errCap) writeStr(err, errCap, ex.what());
    return 0;
  } catch (...) {
    return 0;
  }
}

int udac_remove_channel(udac_engine* h, const char* chId, char* err, size_t errCap) {
  if (!h || !chId) return 0;
  std::string aerr;
  if (!asEngine(h)->removeChannel(chId, aerr)) {
    if (err && errCap) writeStr(err, errCap, aerr);
    return 0;
  }
  return 1;
}

size_t udac_snapshot(udac_engine* h, char* buf, size_t cap) {
  if (!h) return writeStr(buf, cap, "{}");
  return writeStr(buf, cap, asEngine(h)->snapshotJson());
}

size_t udac_enumerate_devices(char* buf, size_t cap) {
  return writeStr(buf, cap, Engine::enumerateDevicesStatic());
}

int udac_assign_input(udac_engine* h, const char* chId, const char* endpointId, char* err,
                      size_t errCap) {
  if (!h) return 0;
  std::string aerr;
  if (!asEngine(h)->assignInput(chId ? chId : "", endpointId ? endpointId : "", aerr)) {
    if (err && errCap) writeStr(err, errCap, aerr);
    return 0;
  }
  return 1;
}

int udac_load_file(udac_engine* h, const char* chId, const char* path, char* err, size_t errCap) {
  if (!h) return 0;
  std::string aerr;
  if (!asEngine(h)->loadFile(chId ? chId : "", path ? path : "", aerr)) {
    if (err && errCap) writeStr(err, errCap, aerr);
    return 0;
  }
  return 1;
}

int udac_set_monitor_sink(udac_engine* h, const char* deviceId, char* err, size_t errCap) {
  if (!h) return 0;
  std::string aerr;
  if (!asEngine(h)->setMonitorSink(deviceId ? deviceId : "", aerr)) {
    if (err && errCap) writeStr(err, errCap, aerr);
    return 0;
  }
  return 1;
}

int udac_set_monitor_source(udac_engine* h, const char* sourceId, char* err, size_t errCap) {
  if (!h) return 0;
  std::string aerr;
  if (!asEngine(h)->setMonitorSource(sourceId ? sourceId : "", aerr)) {
    if (err && errCap) writeStr(err, errCap, aerr);
    return 0;
  }
  return 1;
}

int udac_set_monitor_muted(udac_engine* h, int muted) {
  if (!h) return 0;
  return asEngine(h)->setMonitorMuted(muted != 0) ? 1 : 0;
}

int udac_set_monitor_level(udac_engine* h, double db) {
  if (!h) return 0;
  return asEngine(h)->setMonitorLevelDb(db) ? 1 : 0;
}

int udac_set_obs_tap(udac_engine* h, int on) {
  if (!h) return 0;
  return asEngine(h)->setObsTap(on != 0) ? 1 : 0;
}

int udac_record_start(udac_engine* h, const char* path, char* err, size_t errCap) {
  if (!h) return 0;
  std::string aerr;
  if (!asEngine(h)->recordStart(path ? path : "", aerr)) {
    if (err && errCap) writeStr(err, errCap, aerr);
    return 0;
  }
  return 1;
}

void udac_record_stop(udac_engine* h) {
  if (h) asEngine(h)->recordStop();
}

int udac_recording(udac_engine* h) { return h && asEngine(h)->isRecording() ? 1 : 0; }

int udac_read_meters(udac_engine* h, double* out, int maxDoubles) {
  if (!h || !out || maxDoubles < kHeader) return 0;
  MeterFrame mf;
  if (!asEngine(h)->readMeters(mf)) return 0;
  const int nCh = static_cast<int>(std::min<uint32_t>(mf.nCh, kMaxChannels));
  const int nBus = static_cast<int>(std::min<uint32_t>(mf.nBus, kMaxBuses));
  const int nBands = static_cast<int>(std::min<uint32_t>(mf.nBands, kMaxCrossoverWays));
  const int nOut = static_cast<int>(std::min<uint32_t>(mf.nOut, kMaxOutputs));
  const int needed = kHeader + nCh * kChStride + nBus * 2 + nBands * 2 + 3 + 7 + nOut * 2 + 2 + 4;
  if (maxDoubles < needed) return -needed;  // negative = needed size
  int i = 0;
  out[i++] = 0x55444143;
  out[i++] = 1;
  out[i++] = static_cast<double>(static_cast<int64_t>(mf.tNanos));
  out[i++] = nCh;
  out[i++] = nBus;
  out[i++] = nBands;
  out[i++] = nOut;
  for (int c = 0; c < nCh; ++c) {
    out[i++] = mf.chIn[c][0]; out[i++] = mf.chIn[c][1];
    out[i++] = mf.chOut[c][0]; out[i++] = mf.chOut[c][1];
    out[i++] = mf.chDrive[c][0]; out[i++] = mf.chDrive[c][1];
    out[i++] = mf.chGr[c];
    out[i++] = mf.chClip[c];
    out[i++] = 0; out[i++] = 0; out[i++] = 0; out[i++] = 0;
  }
  for (int b = 0; b < nBus; ++b) { out[i++] = mf.busLv[b][0]; out[i++] = mf.busLv[b][1]; }
  for (int b = 0; b < nBands; ++b) { out[i++] = mf.bandLv[b][0]; out[i++] = mf.bandLv[b][1]; }
  out[i++] = mf.subLv[0]; out[i++] = mf.subLv[1]; out[i++] = mf.subGr;
  out[i++] = mf.masterLv[0]; out[i++] = mf.masterLv[1];
  out[i++] = mf.masterLR[0][0]; out[i++] = mf.masterLR[0][1];
  out[i++] = mf.masterLR[1][0]; out[i++] = mf.masterLR[1][1];
  out[i++] = mf.masterGr;
  for (int o = 0; o < nOut; ++o) { out[i++] = mf.outLv[o][0]; out[i++] = mf.outLv[o][1]; }
  out[i++] = mf.streamLv[0]; out[i++] = mf.streamLv[1];
  out[i++] = mf.roomLufs; out[i++] = mf.streamLufs;
  out[i++] = mf.roomTp; out[i++] = mf.streamTp;
  return i;
}

int udac_read_spectrum(udac_engine* h, int target, uint8_t* out, int maxBytes, double* binHzOut) {
  if (!h || !out || maxBytes <= 0) return 0;
  try {
    std::vector<uint8_t> bytes;
    double binHz = 0.0;
    if (!asEngine(h)->readSpectrum(target, bytes, binHz)) return 0;
    if (binHzOut) *binHzOut = binHz;
    const int n = static_cast<int>(std::min<size_t>(bytes.size(), static_cast<size_t>(maxBytes)));
    std::memcpy(out, bytes.data(), static_cast<size_t>(n));
    return n;
  } catch (...) {
    return 0;
  }
}

size_t udac_stats(udac_engine* h, char* buf, size_t cap) {
  if (!h) return writeStr(buf, cap, "{}");
  return writeStr(buf, cap, asEngine(h)->statsJson());
}

size_t udac_health(udac_engine* h, char* buf, size_t cap) {
  if (!h) return writeStr(buf, cap, "{}");
  return writeStr(buf, cap, asEngine(h)->healthJson());
}

size_t udac_intel_status(udac_engine* h, char* buf, size_t cap) {
  if (!h) return writeStr(buf, cap, "{}");
  return writeStr(buf, cap, asEngine(h)->intelStatusJson());
}

size_t udac_events(udac_engine* h, int limit, char* buf, size_t cap) {
  if (!h) return writeStr(buf, cap, "[]");
  return writeStr(buf, cap, asEngine(h)->eventsJson(static_cast<uint32_t>(limit > 0 ? limit : 50)));
}

size_t udac_signal_trace(udac_engine* h, const char* chId, char* buf, size_t cap) {
  if (!h) return writeStr(buf, cap, "{}");
  return writeStr(buf, cap, asEngine(h)->traceJson(chId ? chId : ""));
}

int udac_apply_suggestion(udac_engine* h, uint64_t id) {
  return h && asEngine(h)->applySuggestion(id) ? 1 : 0;
}

void udac_dismiss_suggestion(udac_engine* h, uint64_t id) {
  if (h) asEngine(h)->dismissSuggestion(id);
}

void udac_reset_guard(udac_engine* h) {
  if (h) asEngine(h)->resetGuard();
}

int udac_obs_drain(udac_engine* h, float* out, int maxFrames) {
  if (!h || !out || maxFrames <= 0) return 0;
  return static_cast<int>(asEngine(h)->obsDrain(out, static_cast<size_t>(maxFrames)));
}

int udac_offline_render(udac_engine* h, double seconds, const char* outPath, char* err,
                        size_t errCap) {
  if (!h) return 1;
  std::string aerr;
  if (!asEngine(h)->offlineRender(seconds, outPath ? outPath : "", aerr)) {
    if (err && errCap) writeStr(err, errCap, aerr);
    return 1;
  }
  return 0;
}

}  // extern "C"
