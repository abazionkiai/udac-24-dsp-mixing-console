// Engine end-to-end: offline render spectrum, live virtual-device meters,
// recording, OBS tap, RT stress with representative load, command flood.
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <thread>

#include "../src/engine/engine.h"

using namespace udac;

static std::string tmpWav(const char* name) {
  return (std::filesystem::temp_directory_path() / name).string();
}

static int g_failed = 0, g_total = 0;
#define CHECK(cond)                                                \
  do {                                                             \
    ++g_total;                                                     \
    if (!(cond)) {                                                 \
      ++g_failed;                                                  \
      std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);  \
    }                                                              \
  } while (0)
#define CHECK_NEAR(a, b, tol)                                          \
  do {                                                                 \
    ++g_total;                                                         \
    const double _va = static_cast<double>(a);                         \
    const double _vb = static_cast<double>(b);                         \
    if (std::fabs(_va - _vb) > (tol)) {                                \
      ++g_failed;                                                      \
      std::printf("FAIL %s:%d: %s (%.6f) != %s (%.6f) tol %.6f\n",     \
                  __FILE__, __LINE__, #a, _va, #b, _vb,                \
                  static_cast<double>(tol));                           \
    }                                                                  \
  } while (0)

static Json sineChannelConfig() {
  Json cfg = Json::makeObj();
  Json channels = Json::makeArr();
  Json ch = Json::makeObj();
  ch.set("id", Json::makeStr("ch1"));
  ch.set("name", Json::makeStr("CH 1"));
  ch.set("source", Json::makeStr("sine"));
  ch.set("sineFreq", Json::makeNum(997.0));
  ch.set("sourceLevel", Json::makeNum(-6.0));
  channels.push(std::move(ch));
  cfg.set("channels", std::move(channels));
  Json master = Json::makeObj();
  master.set("limiterOn", Json::makeBool(false));
  master.set("limiterCeiling", Json::makeNum(0.0));
  master.set("outGain", Json::makeNum(0.0));
  cfg.set("master", std::move(master));
  return cfg;
}

static void testOfflineRender() {
  Engine e;
  std::string err;
  CHECK(e.applyConfig(sineChannelConfig(), err));
  const std::string renderPath = tmpWav("udac_render.wav");
  CHECK(e.offlineRender(2.0, renderPath, err));
  WavData rd;
  CHECK(wavReadFile(renderPath, rd, err));
  CHECK(rd.sampleRate == 48000);
  CHECK(rd.channels == 2);
  CHECK(rd.frames() > 95000 && rd.frames() < 97000);
  // Spectrum: peak near 997 Hz on the left channel.
  std::vector<float> mono(rd.frames());
  for (size_t i = 0; i < rd.frames(); ++i) mono[i] = rd.samples[i * 2];
  // Focus on the steady middle section.
  const size_t N = 65536;
  const size_t off = rd.frames() > N + 1000 ? 1000 : 0;
  std::vector<double> mag;
  Fft::magnitudeSpectrum(mono.data() + off, N, mag);
  const double binHz = 48000.0 / static_cast<double>(N);
  size_t peakBin = 0;
  double peak = 0.0;
  for (size_t k = 1; k < mag.size(); ++k) {
    if (mag[k] > peak) { peak = mag[k]; peakBin = k; }
  }
  const double peakHz = static_cast<double>(peakBin) * binHz;
  CHECK(peakHz > 990.0 && peakHz < 1004.0);
  // Amplitude sanity: -6 dB source, fader 0 dB, pan center -> ~ -9 dB/side.
  const double peakDb = 20.0 * std::log10(peak / (static_cast<double>(N) / 4.0));
  CHECK(peakDb > -12.0 && peakDb < -6.0);
  // Panned center: right channel matches left.
  double lp = 0.0, rp = 0.0;
  for (size_t i = 0; i < 4096; ++i) {
    lp = std::max(lp, std::fabs(static_cast<double>(rd.samples[(off + i) * 2])));
    rp = std::max(rp, std::fabs(static_cast<double>(rd.samples[(off + i) * 2 + 1])));
  }
  CHECK_NEAR(20.0 * std::log10(rp / lp), 0.0, 0.1);
}

static Json stressConfig(int nch) {
  Json cfg = Json::makeObj();
  Json channels = Json::makeArr();
  for (int i = 0; i < nch; ++i) {
    Json ch = Json::makeObj();
    ch.set("id", Json::makeStr("ch" + std::to_string(i + 1)));
    ch.set("source", Json::makeStr("pink"));
    ch.set("sourceLevel", Json::makeNum(-12.0));
    ch.set("peqOn", Json::makeBool(true));
    Json bands = Json::makeArr();
    const double freqs[kMaxPeqBands] = {100, 400, 1600, 6300, 200, 800, 3150, 12500};
    for (uint32_t b = 0; b < kMaxPeqBands; ++b) {
      Json bj = Json::makeObj();
      bj.set("on", Json::makeBool(true));
      bj.set("type", Json::makeStr(b == 5 ? "tilt" : (b == 6 ? "bandpass" : "peaking")));
      bj.set("freq", Json::makeNum(freqs[b] * (1.0 + 0.01 * i)));
      bj.set("gain", Json::makeNum(b % 2 == 0 ? 2.0 : -1.5));
      bj.set("q", Json::makeNum(1.2));
      bands.push(std::move(bj));
    }
    ch.set("peqBands", std::move(bands));
    Json comp = Json::makeObj();
    comp.set("on", Json::makeBool(true));
    comp.set("threshold", Json::makeNum(-18.0));
    comp.set("ratio", Json::makeNum(3.0));
    comp.set("attack", Json::makeNum(0.01));
    comp.set("release", Json::makeNum(0.18));
    comp.set("knee", Json::makeNum(6.0));
    comp.set("makeup", Json::makeNum(2.0));
    ch.set("comp", std::move(comp));
    ch.set("compOn", Json::makeBool(true));
    channels.push(std::move(ch));
  }
  cfg.set("channels", std::move(channels));
  Json geqs = Json::makeArr();
  Json geq = Json::makeObj();
  geq.set("id", Json::makeStr("geq-main"));
  Json gb = Json::makeArr();
  for (int i = 0; i < 31; ++i) gb.push(Json::makeNum((i % 3 - 1) * 2.0));
  geq.set("bands", std::move(gb));
  geqs.push(std::move(geq));
  cfg.set("geqInstances", std::move(geqs));
  Json xover = Json::makeObj();
  xover.set("enabled", Json::makeBool(true));
  xover.set("ways", Json::makeNum(3.0));
  Json pts = Json::makeArr();
  pts.push(Json::makeNum(110.0));
  pts.push(Json::makeNum(1200.0));
  xover.set("points", std::move(pts));
  xover.set("slope", Json::makeNum(24.0));
  Json sub = Json::makeObj();
  sub.set("enabled", Json::makeBool(true));
  xover.set("sub", std::move(sub));
  cfg.set("crossover", std::move(xover));
  return cfg;
}

static void testLiveEngine() {
  Engine e;
  std::string err;
  CHECK(e.applyConfig(sineChannelConfig(), err));
  CHECK(e.start("virtual", 48000, 256, err));
  std::this_thread::sleep_for(std::chrono::milliseconds(800));
  MeterFrame mf;
  CHECK(e.readMeters(mf));
  CHECK(mf.nCh >= 1);
  CHECK(mf.chOut[0][0] > 0.02);   // signal present post-fader
  CHECK(mf.chIn[0][0] > 0.02);    // preamp meter moves
  CHECK(mf.masterLv[0] > 0.005);  // master sees the mix
  // BS.1770-5 momentary for a -6 dBFS 997 Hz sine, panned centre (equal-power
  // -3 dB/side): z = 2 x (0.501 x 0.707)^2 / 2 -> LUFS = -0.691 + 10log10(z)
  // = -9.7. Tight-but-tolerant gate around the hand-computed value.
  CHECK(mf.roomLufs > -13.0 && mf.roomLufs < -8.0);
  // Spectrum read.
  std::vector<uint8_t> spec;
  double binHz = 0.0;
  CHECK(e.readSpectrum(0, spec, binHz));
  CHECK(spec.size() == 4096);
  CHECK_NEAR(binHz, 48000.0 / 8192.0, 1e-9);
  // Recording.
  const std::string recPath = tmpWav("udac_rec.wav");
  CHECK(e.recordStart(recPath, err));
  std::this_thread::sleep_for(std::chrono::milliseconds(1200));
  e.recordStop();
  WavData rd;
  CHECK(wavReadFile(recPath, rd, err));
  CHECK(rd.frames() > 40000 && rd.frames() < 70000);
  // OBS tap.
  CHECK(e.setObsTap(true));
  std::this_thread::sleep_for(std::chrono::milliseconds(300));
  std::vector<float> pcm(4800);
  size_t got = e.obsDrain(pcm.data(), 2400);
  CHECK(got > 100);
  e.setObsTap(false);
  // Command flood (hot path): 300 fader moves in a burst.
  Json base = sineChannelConfig();
  for (int i = 0; i < 300; ++i) {
    Json ch = Json::makeObj();
    ch.set("id", Json::makeStr("ch1"));
    ch.set("name", Json::makeStr("CH 1"));
    ch.set("source", Json::makeStr("sine"));
    ch.set("sineFreq", Json::makeNum(997.0));
    ch.set("sourceLevel", Json::makeNum(-6.0));
    ch.set("fader", Json::makeNum(-60.0 + 70.0 * (i % 10) / 10.0));
    CHECK(e.applyChannel("ch1", ch, err));
  }
  std::this_thread::sleep_for(std::chrono::milliseconds(400));
  Json health;
  CHECK(Json::parse(e.healthJson(), health, err));
  CHECK(health.numOr("cmdDrops", 1.0) == 0.0);
  CHECK(health.numOr("rtViolations", 1.0) == 0.0);
  // Channel removal (protocol v1): applyChannel with a null payload removes
  // the channel; a snapshot after reflects one fewer channel, and the
  // remaining channel keeps processing.
  {
    Json cfgSnapshot;
    CHECK(Json::parse(e.snapshotJson(), cfgSnapshot, err));
    const size_t before = cfgSnapshot.get("channels") ? cfgSnapshot.get("channels")->size() : 0;
    CHECK(before >= 1);
    CHECK(e.applyChannel("ch1", Json::null(), err));
    Json after;
    CHECK(Json::parse(e.snapshotJson(), after, err));
    const size_t afterN = after.get("channels") ? after.get("channels")->size() : 0;
    CHECK(afterN == before - 1);
    CHECK(!e.removeChannel("ch1", err));  // already removed: explicit failure
    CHECK(!e.removeChannel("nonexistent", err));
  }
  e.stop();
  CHECK(!e.isRunning());
}

static void testRtStress() {
  Engine e;
  std::string err;
  CHECK(e.applyConfig(stressConfig(32), err));  // 32 channels pink + PEQ + comp
  CHECK(e.start("virtual", 48000, 256, err));
  std::this_thread::sleep_for(std::chrono::milliseconds(100));
  // Representative load: 32 in / 16 logical outs is beyond the virtual
  // device, but all graph paths execute; monitor + 6 hardware pairs.
  // 5.1 s at 48 kHz / 256 frames = 187.5 callbacks/s -> ~956 expected.
  std::this_thread::sleep_for(std::chrono::milliseconds(5000));
  Json h;
  CHECK(Json::parse(e.healthJson(), h, err));
  const Json* cb = h.get("callback");
  const double cbCount = cb ? cb->numOr("count", 0.0) : 0.0;
  const double lastMs = cb ? cb->numOr("lastMs", 1e9) : 1e9;
  const double maxMs = cb ? cb->numOr("maxMs", 1e9) : 1e9;
  const double deadlineMs = cb ? cb->numOr("deadlineMs", 5.333) : 5.333;
  const double xruns = h.numOr("xruns", 1e9);
  Json stats;
  CHECK(Json::parse(e.statsJson(), stats, err));
  const double cbTotal = stats.numOr("callbackTotal", 0.0);
  // Sanitizer builds are 2-5x slower than the production build. The strict
  // real-time gates (callback count, deadline adherence, xrun ratio) are
  // evaluated on the release build (CI matrix); sanitized runs verify
  // memory/UB correctness of the same paths, so only "the loop stayed alive
  // and no catastrophic hang" is gated there. The inter-arrival xrun ratio
  // is intentionally not gated under sanitizers: it measures pacing fidelity
  // of the instrumented build, not of the engine.
#if defined(__SANITIZE_ADDRESS__) || defined(__SANITIZE_UNDEFINED__) || defined(__SANITIZE_THREAD__)
#define UDAC_SANITIZED_BUILD 1
#elif defined(__has_feature)
#if __has_feature(address_sanitizer) || __has_feature(undefined_behavior_sanitizer) || __has_feature(thread_sanitizer)
#define UDAC_SANITIZED_BUILD 1
#endif
#endif

#if defined(UDAC_SANITIZED_BUILD)
  std::printf("  (sanitizer build: correctness-only RT gates)\n");
  (void)lastMs; (void)xruns; (void)cbTotal;  // release-gate-only diagnostics
  CHECK(cbCount > 150);                          // callback loop stayed alive
  CHECK(maxMs < deadlineMs * 10.0);              // no catastrophic hang
#else
  std::printf("  RT stress: callbacks=%.0f last=%.3fms max=%.3fms deadline=%.3fms xruns=%.0f (%.3f%%)\n",
              cbCount, lastMs, maxMs, deadlineMs, xruns, cbTotal > 0 ? 100.0 * xruns / cbTotal : 0.0);
  CHECK(cbCount > 900);                          // ran for the duration
  CHECK(maxMs < deadlineMs * 3.0);               // no catastrophic overruns
  CHECK(xruns / std::max(1.0, cbTotal) < 0.10);
#endif
#undef UDAC_SANITIZED_BUILD
  e.stop();
}

static void testOfflineDeterminism() {
  Engine a, b;
  std::string err;
  CHECK(a.applyConfig(stressConfig(4), err));
  CHECK(b.applyConfig(stressConfig(4), err));
  const std::string pa = tmpWav("udac_det_a.wav");
  const std::string pb = tmpWav("udac_det_b.wav");
  CHECK(a.offlineRender(1.0, pa, err));
  CHECK(b.offlineRender(1.0, pb, err));
  WavData ra, rb;
  CHECK(wavReadFile(pa, ra, err));
  CHECK(wavReadFile(pb, rb, err));
  CHECK(ra.samples.size() == rb.samples.size());
  size_t diffs = 0;
  for (size_t i = 0; i < ra.samples.size(); ++i) {
    if (ra.samples[i] != rb.samples[i]) ++diffs;
  }
  CHECK(diffs == 0);  // bit-identical offline render
}

static void testRestartAndSafety() {
  Engine e;
  std::string err;
  CHECK(e.applyConfig(sineChannelConfig(), err));
  CHECK(e.start("virtual", 48000, 256, err));
  CHECK(e.setMonitorMuted(true));
  std::this_thread::sleep_for(std::chrono::milliseconds(150));
  // Restarting a running engine must not self-deadlock.
  CHECK(e.start("virtual", 48000, 256, err));
  std::this_thread::sleep_for(std::chrono::milliseconds(150));
  // Monitor mute must be preserved across applyConfig (safety invariant).
  CHECK(e.applyConfig(sineChannelConfig(), err));
  MasterRt* m = e.graph().master.load(std::memory_order_acquire);
  CHECK(m != nullptr && m->monitorMuted.load(std::memory_order_relaxed) == true);
  e.stop();
}

int main() {
  testOfflineRender();
  testLiveEngine();
  testRestartAndSafety();
  testOfflineDeterminism();
  testRtStress();
  std::printf("test_engine: %d/%d checks passed\n", g_total - g_failed, g_total);
  return g_failed ? 1 : 0;
}
