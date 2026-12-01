// Core primitives: JSON codec, WAV codec, SPSC rings, smoother, snapshot
// codec, RLC solver, validation.
#include <cmath>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <string>

#include "../src/audio_core/json.h"
#include "../src/audio_core/param_smoother.h"
#include "../src/audio_core/spsc_ring.h"
#include "../src/audio_core/atomic_snapshot.h"
#include "../src/audio_core/reclaimer.h"
#include "../src/audio_core/wav.h"
#include "../src/routing/console_graph.h"
#include "../src/routing/snapshot.h"

using namespace udac;

static int g_failed = 0, g_total = 0;
#define CHECK(cond)                                                    \
  do {                                                                 \
    ++g_total;                                                         \
    if (!(cond)) {                                                     \
      ++g_failed;                                                      \
      std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);      \
    }                                                                  \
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

static void testJson() {
  std::string err;
  Json j;
  CHECK(Json::parse("{\"a\":1,\"b\":[true,null,-2.5e-3,\"x\\u00e9\\n\"]}", j, err));
  CHECK(j.get("a") && j.get("a")->isNum() && j.get("a")->number == 1.0);
  CHECK(j.get("b") && j.get("b")->isArr() && j.get("b")->arr.size() == 4);
  CHECK(j.get("b")->arr[3].str == "x\xc3\xa9\n");
  const std::string dumped = j.dump();
  Json j2;
  CHECK(Json::parse(dumped, j2, err));
  CHECK(j2.dump() == dumped);
  CHECK(!Json::parse("{\"a\":1} trailing", j, err));
  CHECK(!Json::parse("{\"a\":", j, err));
  CHECK(!Json::parse("", j, err));
  std::string deep;
  for (int i = 0; i < 100; ++i) deep += "[";
  for (int i = 0; i < 100; ++i) deep += "]";
  CHECK(!Json::parse(deep, j, err));  // depth limit 64
  // Precision round-trip.
  CHECK(Json::parse("{\"v\":0.1234567890123456789}", j, err));
  CHECK_NEAR(j.numOr("v", 0), 0.123456789012345678, 1e-15);
}

static void testWav() {
  std::string err;
  // Write float32 and read back.
  {
    const std::string wavPath =
        (std::filesystem::temp_directory_path() / "udac_test_f32.wav").string();
    WavWriter* w = WavWriter::create(wavPath, 48000, 2, err);
    CHECK(w != nullptr);
    std::vector<float> data(4800);
    for (size_t i = 0; i < 2400; ++i) {
      data[i * 2] = static_cast<float>(std::sin(static_cast<double>(i) * 0.01));
      data[i * 2 + 1] = -0.5f;
    }
    CHECK(w->write(data.data(), 2400));
    CHECK(w->close());
    WavData rd;
    CHECK(wavReadFile(wavPath, rd, err));
    CHECK(rd.sampleRate == 48000);
    CHECK(rd.channels == 2);
    CHECK(rd.frames() == 2400);
    CHECK_NEAR(rd.samples[0], static_cast<double>(data[0]), 1e-9);
    CHECK_NEAR(rd.samples[4799], -0.5, 1e-9);
  }
  // Hand-crafted int16 buffer.
  {
    std::vector<uint8_t> bytes;
    auto u32 = [&](uint32_t v) { for (int i = 0; i < 4; ++i) bytes.push_back(static_cast<uint8_t>(v >> (i * 8))); };
    auto u16 = [&](uint16_t v) { for (int i = 0; i < 2; ++i) bytes.push_back(static_cast<uint8_t>(v >> (i * 8))); };
    const char* riff = "RIFF";
    bytes.insert(bytes.end(), riff, riff + 4);
    u32(36 + 16);
    const char* wave = "WAVE";
    bytes.insert(bytes.end(), wave, wave + 4);
    const char* fmt = "fmt ";
    bytes.insert(bytes.end(), fmt, fmt + 4);
    u32(16);
    u16(1);   // PCM
    u16(1);   // mono
    u32(44100);
    u32(88200);
    u16(2);
    u16(16);
    const char* dat = "data";
    bytes.insert(bytes.end(), dat, dat + 4);
    u32(4);
    u16(16384);  // 0.5
    u16(static_cast<uint16_t>(static_cast<int16_t>(-16384)));  // -0.5
    WavData rd;
    CHECK(wavReadMemory(bytes.data(), bytes.size(), rd, err));
    CHECK(rd.channels == 1 && rd.sampleRate == 44100 && rd.frames() == 2);
    CHECK_NEAR(rd.samples[0], 0.5, 1e-6);
    CHECK_NEAR(rd.samples[1], -0.5, 1e-6);
  }
}

static void testRings() {
  SpscRing<int> r;
  CHECK(r.init(8));
  int v = 0;
  CHECK(!r.pop(v));
  for (int i = 0; i < 8; ++i) CHECK(r.push(i));
  CHECK(!r.push(99));  // full
  for (int i = 0; i < 8; ++i) {
    CHECK(r.pop(v));
    CHECK(v == i);
  }
  SpscFloatRing fr;
  CHECK(fr.init(16));
  float buf[10] = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10};
  CHECK(fr.push(buf, 10));
  float out[10];
  CHECK(fr.pop(out, 10) == 10);
  CHECK(out[0] == 1 && out[9] == 10);
}

static void testSmoother() {
  Smoother s;
  s.init(0.0);
  s.setTau(48000, 0.02);
  s.setTarget(1.0);
  // Closed form after 960 samples (= 1 tau at 48 kHz): 1 - e^-1 = 0.6321.
  for (int i = 0; i < 960; ++i) s.next();
  CHECK_NEAR(s.current(), 1.0 - std::exp(-1.0), 1e-6);
  Smoother b;
  b.init(5.0);
  b.setTau(48000, 0.5);
  b.setTarget(10.0);
  b.stepN(48000);  // 2 tau (tau = 0.5 s = 24000 samples)
  CHECK_NEAR(b.current(), 10.0 - 5.0 * std::exp(-2.0), 1e-6);
}

static void testSeqSnapshotAndReclaimer() {
  struct Pod {
    double a = 0;
    int b = 0;
  };
  SeqSnapshot<Pod> snap;
  Pod p{1.5, 2};
  snap.publish(p);
  Pod q;
  CHECK(snap.load(q));
  CHECK(q.a == 1.5 && q.b == 2);
  Reclaimer rec;
  bool freed = false;
  rec.retire(nowNanos() - 1, [&freed] { freed = true; });
  rec.tick(nowNanos());
  CHECK(freed);
}

static void testSnapshotCodec() {
  const std::string src = R"({
    "channels": [{
      "id": "ch1", "name": "CH 1", "source": "pink", "sourceLevel": -12,
      "driveDb": 6, "driveChar": "tape", "inputClass": "di", "instPickup": "humbucker",
      "instCablePf": 300, "instZ": 1000000, "diOn": true, "diType": "passive",
      "diPadDb": 15, "diLift": false, "diMainsHz": 60, "diThruOn": true,
      "delayMs": 3.5, "hpfOn": true, "hpfFreq": 120, "peqOn": true,
      "peqBands": [{"on": true, "type": "lowshelf", "freq": 200, "gain": 3, "q": 0.9},
                   {"on": false}, {"on": false}, {"on": false},
                   {"on": true, "type": "bandpass", "freq": 3150, "gain": 0, "q": 2.0},
                   {"on": true, "type": "tilt", "freq": 1000, "gain": 4, "q": 0.7},
                   {"on": true, "type": "allpass", "freq": 8000, "gain": 0, "q": 1.0}],
      "compOn": true, "comp": {"on": true, "threshold": -20, "ratio": 4, "attack": 0.02,
                               "release": 0.25, "knee": 6, "makeup": 3},
      "geqInstanceId": "geq-main", "fader": -3.25, "pan": 0.5, "mute": false, "solo": false,
      "sends": {"AUX1": -6.5}, "sendOns": {"AUX1": true}, "mainOn": true
    }],
    "buses": [{"id": "MAIN", "name": "MAIN", "fader": 0, "mute": false}],
    "geqInstances": [{"id": "geq-main", "name": "MAIN 31", "bands": [3, -3, 0],
                      "range": 15, "bypass": false}],
    "crossover": {"enabled": true, "ways": 3, "points": [110, 1200], "slope": 48,
                   "bandGains": [0, -1, 1], "bandPolarity": [false, true, false],
                   "bandDelays": [0, 0.5, 0],
                   "sub": {"enabled": true, "freq": 90, "limiterDb": -6}},
    "master": {"monitorSource": "MAIN", "limiterOn": true, "limiterCeiling": -2,
               "outGain": -6, "masterGeqId": "geq-main"},
    "outputs": [{"id": "OUT1", "source": "MAIN", "chain":
                 [{"id": "m1", "kind": "limiter", "thresholdDb": -6}],
                 "gain": 0, "mute": false, "delayMs": 0, "invert": false}],
    "intelligence": {"enabled": true, "mode": "auto", "agcOn": true, "agcTargetDb": -18},
    "broadcastDsp": {"enabled": true, "monoSum": true, "avSyncOffsetMs": 120}
  })";
  std::string err;
  Json j;
  CHECK(Json::parse(src, j, err));
  ConsoleConfig cfg;
  CHECK(parseConsoleConfig(j, cfg, err));
  CHECK(cfg.channels.size() == 1);
  const ChannelParams& ch = cfg.channels[0];
  CHECK(ch.source == SourceType::Pink);
  CHECK(ch.driveDb == 6.0);
  CHECK(ch.driveChar == DriveChar::Tape);
  CHECK(ch.inputClass == InputClass::Di);
  CHECK(ch.instPickup == Pickup::Humbucker);
  CHECK(ch.diPadDb == 15.0);
  CHECK(!ch.diLift);
  CHECK(ch.diMainsHz == 60.0);
  CHECK(ch.peqBands[0].type == PeqType::LowShelf);
  CHECK_NEAR(ch.peqBands[0].freq, 200.0, 1e-9);
  // 8-band baseline: explicit new-type bands parse; a legacy 7-band payload
  // forward-fills band 8 with the default ladder (off).
  CHECK(ch.peqBands.size() == kMaxPeqBands);
  CHECK(ch.peqBands[4].type == PeqType::Bandpass);
  CHECK_NEAR(ch.peqBands[4].freq, 3150.0, 1e-9);
  CHECK(ch.peqBands[5].type == PeqType::Tilt);
  CHECK_NEAR(ch.peqBands[5].gain, 4.0, 1e-9);
  CHECK(ch.peqBands[6].type == PeqType::Allpass);
  CHECK(!ch.peqBands[7].on);
  CHECK_NEAR(ch.peqBands[7].freq, 12500.0, 1e-9);  // default ladder tail
  CHECK(std::string(peqBandTypeName(PeqType::Tilt)) == "tilt");
  CHECK(ch.comp.ratio == 4.0);
  CHECK(ch.sends.size() == 1 && ch.sends[0].second == -6.5);
  CHECK(cfg.geqInstances.size() == 1);
  CHECK(cfg.geqInstances[0].range == 15);
  CHECK(cfg.crossover.slope == 48);
  CHECK(cfg.crossover.bandPolarity[1] == true);
  CHECK(cfg.crossover.sub.enabled);
  CHECK(cfg.broadcastDsp.monoSum);
  CHECK_NEAR(cfg.broadcastDsp.avSyncOffsetMs, 120.0, 1e-9);
  CHECK(cfg.outputs.size() == 1 && cfg.outputs[0].chain[0].kind == "limiter");
  // Round-trip.
  const std::string out1 = serializeConsoleConfig(cfg).dump();
  Json j2;
  CHECK(Json::parse(out1, j2, err));
  ConsoleConfig cfg2;
  CHECK(parseConsoleConfig(j2, cfg2, err));
  CHECK(serializeConsoleConfig(cfg2).dump() == out1);
  // Validation.
  CHECK(validateConfig(cfg).empty());
  ConsoleConfig bad = cfg;
  bad.crossover.points = {1200, 110};  // descending
  CHECK(!validateConfig(bad).empty());
  bad = cfg;
  bad.channels[0].geqInstanceId = "missing";
  CHECK(!validateConfig(bad).empty());
}

static void testRlcSolver() {
  // single coil, 1 MOhm, 300 pF (hand-computed reference).
  const InstLoad il = computeInstLoad(Pickup::Single, 300.0, 1000000.0);
  CHECK_NEAR(il.f0, 6215.9, 15.0);  // sqrt(1.006e6 / 6.6e-4)/2pi
  CHECK_NEAR(il.q, 6.45, 0.05);     // sqrt(a0*a2)/a1 clamped <= 8
  CHECK(il.makeupDb < 0.0);
  // Flat model -> flat response.
  const InstLoad flat = computeInstLoad(Pickup::Flat, 300.0, 1000000.0);
  CHECK_NEAR(flat.f0, 28000.0, 1e-9);
  CHECK_NEAR(flat.q, 0.7071, 1e-4);
}

int main() {
  testJson();
  testWav();
  testRings();
  testSmoother();
  testSeqSnapshotAndReclaimer();
  testSnapshotCodec();
  testRlcSolver();
  std::printf("test_core: %d/%d checks passed\n", g_total - g_failed, g_total);
  return g_failed ? 1 : 0;
}
