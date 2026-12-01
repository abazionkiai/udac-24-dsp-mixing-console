// Typed in-process C++ facade tests (zero-JSON control & lock-free readouts).
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <thread>

#include "engine/engine.h"

#define CHECK(cond, msg)                                                      \
  do {                                                                        \
    if (!(cond)) {                                                            \
      std::fprintf(stderr, "FAIL [%s:%d]: %s\n", __FILE__, __LINE__, (msg));  \
      std::exit(1);                                                           \
    }                                                                         \
  } while (0)

int main() {
  using namespace udac;

  Engine eng;
  std::string err;

  // Build a minimal typed ConsoleConfig without touching JSON at all.
  ConsoleConfig cfg;
  BusParams mainBus;
  mainBus.id = "MAIN";
  mainBus.name = "Main Mix";
  cfg.buses.push_back(mainBus);
  BusParams aux1;
  aux1.id = "AUX1";
  aux1.name = "Aux 1";
  cfg.buses.push_back(aux1);

  GeqCfg masterGeq;
  masterGeq.id = "geq-main";
  masterGeq.name = "Main 31-Band";
  cfg.geqInstances.push_back(masterGeq);
  cfg.master.masterGeqId = "geq-main";
  cfg.master.outGain = 0.0;
  cfg.master.limiterOn = true;
  cfg.master.limiterCeiling = -1.0;

  ChannelParams ch;
  ch.id = "ch1";
  ch.name = "Tone 1k";
  ch.source = SourceType::Sine;
  ch.sourceLevel = -12.0;
  ch.sineFreq = 1000.0;
  ch.mainOn = true;
  ch.fader = 0.0;
  ch.sends.push_back({"AUX1", -6.0});
  ch.sendOns.push_back({"AUX1", true});
  cfg.channels.push_back(ch);

  OutputCfg out1;
  out1.id = "out1";
  out1.name = "Main Out";
  out1.source = "MAIN";
  cfg.outputs.push_back(out1);

  CHECK(eng.applyConfigStruct(cfg, err), ("applyConfigStruct: " + err).c_str());

  // Verify MasterRt::master ring was enlarged to full 8192-sample FFT window.
  MasterRt* m = eng.graph().master.load(std::memory_order_acquire);
  CHECK(m != nullptr, "master node present");
  CHECK(m->master.cap == 8192, "MasterRt::master ring capacity must be 8192 for full 8192-pt FFT");

  // Start virtual device and let analysis publish meters, spectrum, and guard pods.
  CHECK(eng.start("virtual", 48000, 128, err), ("start virtual: " + err).c_str());
  CHECK(eng.activeDeviceId() == "virtual", "activeDeviceId == virtual");

  // Hot-path zero-JSON mutations while running.
  ch.fader = -3.0;
  ch.peqOn = true;
  ch.peqBands[0].on = true;
  ch.peqBands[0].freq = 1000.0;
  ch.peqBands[0].gain = 3.0;
  CHECK(eng.applyChannelStruct("ch1", ch, err), ("applyChannelStruct: " + err).c_str());

  aux1.fader = -2.5;
  CHECK(eng.applyBusStruct("AUX1", aux1, err), ("applyBusStruct: " + err).c_str());

  cfg.master.outGain = -1.5;
  CHECK(eng.applyMasterStruct(cfg.master, err), ("applyMasterStruct: " + err).c_str());

  masterGeq.bands[15] = 2.5;  // 1 kHz band
  CHECK(eng.applyGeqStruct("geq-main", masterGeq, err), ("applyGeqStruct: " + err).c_str());

  // Validation rejects unknown IDs cleanly.
  CHECK(!eng.applyBusStruct("NO_SUCH_BUS", aux1, err), "reject unknown bus");
  CHECK(!eng.applyGeqStruct("no-such-geq", masterGeq, err), "reject unknown geq");

  // Wait up to 800 ms for live audio + analysis tick.
  MeterFrame mf{};
  SpectrumPod sp{};
  GuardPod gp{};
  bool gotMeters = false, gotSpec = false, gotGuard = false;
  for (int i = 0; i < 40; ++i) {
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    if (eng.readMeters(mf) && mf.masterLv[0] > 0.01) gotMeters = true;
    if (eng.readSpectrumPod(sp) && sp.postBins == 4096) {
      for (uint32_t b = 0; b < sp.postBins; ++b) {
        if (sp.post[b] > 80) { gotSpec = true; break; }
      }
    }
    if (eng.readGuardPod(gp)) gotGuard = true;
    if (gotMeters && gotSpec && gotGuard) break;
  }
  CHECK(gotMeters, "lock-free MeterFrame showed live 1 kHz signal");
  CHECK(gotSpec, "lock-free SpectrumPod showed live 4096-bin post-master FFT");
  CHECK(gotGuard, "lock-free GuardPod readable");
  CHECK(sp.postBinHz > 5.0 && sp.postBinHz < 7.0, "postBinHz ~ 48000/8192 = 5.859 Hz");

  // Typed stats, health, intel, events, config snapshot.
  const EngineStatsSnap st = eng.readStats();
  CHECK(st.sampleRate == 48000, "stats sampleRate == 48000");
  CHECK(st.state == "running", "stats state == running");
  CHECK(st.nodeCount > 50, "stats nodeCount > 50");

  const EngineHealthSnap hl = eng.readHealth();
  CHECK(hl.running, "health running");
  CHECK(hl.device == "virtual", "health device == virtual");
  CHECK(hl.cbCount > 0, "health cbCount > 0");
  CHECK(hl.rtViolations == 0, "health rtViolations == 0");

  const IntelStatusSnap in = eng.readIntelStatus();
  CHECK(in.channels.size() == 1, "intel channels == 1");
  CHECK(in.channels[0].id == "ch1", "intel channel id == ch1");

  const auto evs = eng.readEvents(20);
  CHECK(!evs.empty(), "events non-empty");

  const ConsoleConfig snap = eng.readConfigSnapshot();
  CHECK(snap.channels.size() == 1 && std::abs(snap.channels[0].fader - (-3.0)) < 1e-6,
        "config snapshot preserves channel fader");
  CHECK(std::abs(snap.master.outGain - (-1.5)) < 1e-6, "config snapshot preserves master outGain");

  eng.setMonitorMuted(true);
  eng.setMonitorLevelDb(-6.0);
  CHECK(eng.monitorMuted(), "monitorMuted == true");
  CHECK(std::abs(eng.monitorLevelDb() - (-6.0)) < 1e-6, "monitorLevelDb == -6.0");

  eng.stop();
  CHECK(!eng.isRunning(), "stopped cleanly");
  std::printf("test_facade: ALL CHECKS PASSED\n");
  return 0;
}
