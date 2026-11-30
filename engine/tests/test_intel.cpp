// Intelligence behaviours through the public API: leveler engagement, guard
// strike/recovery under stress, manual suggestions, reset.
#include <cmath>
#include <cstdio>
#include <thread>

#include "../src/engine/engine.h"

using namespace udac;

static int g_failed = 0, g_total = 0;
#define CHECK(cond)                                                \
  do {                                                             \
    ++g_total;                                                     \
    if (!(cond)) {                                                 \
      ++g_failed;                                                  \
      std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);  \
    }                                                              \
  } while (0)

static Json status(Engine& e) {
  Json j;
  std::string err;
  CHECK(Json::parse(e.intelStatusJson(), j, err));
  return j;
}

static Json loudConfig(double levelDb, const char* mode) {
  Json cfg = Json::makeObj();
  Json channels = Json::makeArr();
  Json ch = Json::makeObj();
  ch.set("id", Json::makeStr("ch1"));
  ch.set("name", Json::makeStr("CH 1"));
  ch.set("source", Json::makeStr("sine"));
  ch.set("sineFreq", Json::makeNum(997.0));
  ch.set("sourceLevel", Json::makeNum(levelDb));
  ch.set("fader", Json::makeNum(10.0));  // drive it hot
  channels.push(std::move(ch));
  cfg.set("channels", std::move(channels));
  // Store parity: the console always carries a master GEQ instance - guard
  // cuts compose into it (publishMasterGuardCurve targets masterGeqId).
  Json geqs = Json::makeArr();
  Json geq = Json::makeObj();
  geq.set("id", Json::makeStr("geq-main"));
  Json bands = Json::makeArr();
  for (int i = 0; i < 31; ++i) bands.push(Json::makeNum(0.0));
  geq.set("bands", std::move(bands));
  geqs.push(std::move(geq));
  cfg.set("geqInstances", std::move(geqs));
  Json master = Json::makeObj();
  master.set("limiterOn", Json::makeBool(true));
  master.set("limiterCeiling", Json::makeNum(-2.0));
  master.set("outGain", Json::makeNum(6.0));
  master.set("masterGeqId", Json::makeStr("geq-main"));
  cfg.set("master", std::move(master));
  Json intel = Json::makeObj();
  intel.set("enabled", Json::makeBool(true));
  intel.set("mode", Json::makeStr(mode));
  intel.set("agcOn", Json::makeBool(true));
  intel.set("agcTargetDb", Json::makeNum(-18.0));
  intel.set("agcCeilingDb", Json::makeNum(-6.0));
  intel.set("guardOn", Json::makeBool(true));
  intel.set("guardStressDb", Json::makeNum(4.0));
  intel.set("guardStepDb", Json::makeNum(4.0));
  intel.set("guardMaxCutDb", Json::makeNum(24.0));
  intel.set("guardReleaseMs", Json::makeNum(2000.0));
  cfg.set("intelligence", std::move(intel));
  return cfg;
}

static void testLeveler() {
  Engine e;
  std::string err;
  CHECK(e.applyConfig(loudConfig(-24.0, "auto"), err));  // quiet source
  CHECK(e.start("virtual", 48000, 256, err));
  // Quiet channel: leveler should start boosting toward the target.
  std::this_thread::sleep_for(std::chrono::milliseconds(2500));
  Json st = status(e);
  const Json* ch = st.get("channels");
  CHECK(ch && ch->isArr() && !ch->arr.empty());
  double gainDb = ch->arr[0].numOr("gainDb", 0.0);
  std::string phase = ch->arr[0].strOr("phase", "idle");
  const bool engaged = ch->arr[0].boolOr("engaged", false);
  std::printf("  leveler: gain=%.2f dB phase=%s engaged=%d\n", gainDb, phase.c_str(), engaged);
  CHECK(engaged);
  CHECK(gainDb > 1.0);  // riding upward
  // Meter frame present.
  MeterFrame mf;
  CHECK(e.readMeters(mf));
  CHECK(mf.chDrive[0][1] > 1e-4);
  e.stop();
}

static void testGuardAuto() {
  Engine e;
  std::string err;
  CHECK(e.applyConfig(loudConfig(0.0, "auto"), err));  // hot source
  CHECK(e.start("virtual", 48000, 256, err));
  std::this_thread::sleep_for(std::chrono::milliseconds(2500));
  Json st = status(e);
  const Json* m = st.get("master");
  CHECK(m);
  const double gr = m->numOr("limiterGrDb", 0.0);
  const bool stress = m->boolOr("stress", false);
  const Json* cuts = m->get("guardCuts");
  double maxCut = 0.0;
  if (cuts) for (const auto& c : cuts->arr) maxCut = std::min(maxCut, c.number);
  const double trim = m->numOr("guardTrimDb", 0.0);
  const double clipEvents = m->numOr("clipEvents10s", 0.0);
  std::printf("  guard(auto): gr=%.2f stress=%d maxCut=%.2f trim=%.2f events=%.0f\n",
              gr, stress, maxCut, trim, clipEvents);
  CHECK(gr < -1.0 || stress || maxCut < -0.01 || trim < -0.01);
  // Recovery: mute the channel, wait past guardReleaseMs (2 s) + margin.
  Json ch = Json::makeObj();
  ch.set("id", Json::makeStr("ch1"));
  ch.set("name", Json::makeStr("CH 1"));
  ch.set("source", Json::makeStr("pink"));
  ch.set("sourceLevel", Json::makeNum(0.0));
  ch.set("fader", Json::makeNum(-60.0));
  ch.set("mute", Json::makeBool(true));
  CHECK(e.applyChannel("ch1", ch, err));
  std::this_thread::sleep_for(std::chrono::milliseconds(4500));
  Json st2 = status(e);
  const Json* m2 = st2.get("master");
  const Json* cuts2 = m2->get("guardCuts");
  double maxCut2 = 0.0;
  if (cuts2) for (const auto& c : cuts2->arr) maxCut2 = std::min(maxCut2, c.number);
  const double trim2 = m2->numOr("guardTrimDb", 0.0);
  std::printf("  guard(recovery): maxCut=%.3f trim=%.3f\n", maxCut2, trim2);
  CHECK(maxCut2 > maxCut + 0.5 || maxCut == 0.0);   // cuts released toward 0
  CHECK(trim2 > trim - 0.1);
  e.stop();
}

static void testGuardManualAndSuggestions() {
  Engine e;
  std::string err;
  CHECK(e.applyConfig(loudConfig(0.0, "manual"), err));
  CHECK(e.start("virtual", 48000, 256, err));
  std::this_thread::sleep_for(std::chrono::milliseconds(2500));
  Json st = status(e);
  const Json* m = st.get("master");
  CHECK(m);
  const Json* sugg = m->get("suggestions");
  const bool hasSuggestion = sugg && sugg->isArr() && !sugg->arr.empty();
  std::printf("  guard(manual): suggestions=%zu stress=%d\n",
              sugg ? sugg->arr.size() : 0, m->boolOr("stress", false));
  CHECK(hasSuggestion);
  // Channel-kind suggestions are applied by the store (manual channel gain);
  // the engine-side actionable kinds are band (guardCuts) and broadband
  // (guardTrim). Pick the first actionable one and verify it moves its target.
  uint64_t actionableId = 0;
  std::string actionableKind;
  if (sugg) {
    for (const auto& s : sugg->arr) {
      const std::string kind = s.strOr("kind", "");
      if (kind == "band" || kind == "broadband") {
        actionableId = static_cast<uint64_t>(s.numOr("id", 0.0));
        actionableKind = kind;
        break;
      }
    }
  }
  CHECK(actionableId != 0);
  if (actionableId != 0) {
    const Json* cutsBefore = m->get("guardCuts");
    double before = 0.0;
    if (cutsBefore) for (const auto& c : cutsBefore->arr) before = std::min(before, c.number);
    const double trimBefore = m->numOr("guardTrimDb", 0.0);
    CHECK(e.applySuggestion(actionableId));
    std::this_thread::sleep_for(std::chrono::milliseconds(500));
    Json st2 = status(e);
    const Json* m2 = st2.get("master");
    const Json* cutsAfter = m2->get("guardCuts");
    double after = 0.0;
    if (cutsAfter) for (const auto& c : cutsAfter->arr) after = std::min(after, c.number);
    const double trimAfter = m2->numOr("guardTrimDb", 0.0);
    std::printf("  suggestion applied (%s): cuts %.2f -> %.2f trim %.2f -> %.2f\n",
                actionableKind.c_str(), before, after, trimBefore, trimAfter);
    if (actionableKind == "band") {
      CHECK(after < before);
    } else {
      CHECK(trimAfter < trimBefore);
    }
  }
  e.resetGuard();
  Json st3 = status(e);
  const Json* cuts3 = st3.get("master")->get("guardCuts");
  if (cuts3) for (const auto& c : cuts3->arr) CHECK(c.number == 0.0);
  e.stop();
}

static void testEventsAndStats() {
  Engine e;
  std::string err;
  CHECK(e.applyConfig(loudConfig(-12.0, "auto"), err));
  CHECK(e.start("virtual", 48000, 256, err));
  // stabilityPct only becomes meaningful above 200 callbacks (the stats
  // contract returns -1 below that); 1.3 s at 187.5 callbacks/s ~ 244.
  std::this_thread::sleep_for(std::chrono::milliseconds(1300));
  Json ev;
  CHECK(Json::parse(e.eventsJson(50), ev, err));
  CHECK(ev.isArr() && !ev.arr.empty());  // engine-started event
  Json stats;
  CHECK(Json::parse(e.statsJson(), stats, err));
  CHECK(stats.numOr("sampleRate", 0) == 48000);
  CHECK(stats.numOr("nodeCount", 0) > 10);
  CHECK(stats.numOr("callbackTotal", 0) > 50);
  CHECK(stats.numOr("stabilityPct", -1) >= 0.0);
  e.stop();
}

int main() {
  testLeveler();
  testGuardAuto();
  testGuardManualAndSuggestions();
  testEventsAndStats();
  std::printf("test_intel: %d/%d checks passed\n", g_total - g_failed, g_total);
  return g_failed ? 1 : 0;
}
