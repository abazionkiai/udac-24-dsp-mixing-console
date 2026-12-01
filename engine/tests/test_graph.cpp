// Graph validation, signal trace, and console-graph integration checks.
#include <cstdio>
#include <filesystem>

#include "../src/engine/engine.h"
#include "../src/routing/console_graph.h"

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

static void testValidation() {
  ConsoleConfig c;
  c.buses.push_back(BusParams{"MAIN", "MAIN", 0, false, ""});
  c.buses.push_back(BusParams{"AUX1", "AUX 1", 0, false, ""});
  GeqCfg g;
  g.id = "geq-main";
  c.geqInstances.push_back(g);
  ChannelParams ch;
  ch.id = "ch1";
  ch.geqInstanceId = "geq-main";
  ch.sends = {{"AUX1", -6.0}};
  c.channels.push_back(ch);
  c.master.masterGeqId = "geq-main";
  CHECK(validateConfig(c).empty());
  // Duplicate channel id.
  ConsoleConfig bad = c;
  bad.channels.push_back(ch);
  CHECK(!validateConfig(bad).empty());
  // Bad crossover geometry.
  bad = c;
  bad.crossover.ways = 3;
  bad.crossover.points = {2000, 1000};
  CHECK(!validateConfig(bad).empty());
  // ways/points mismatch.
  bad = c;
  bad.crossover.ways = 4;
  bad.crossover.points = {100};
  CHECK(!validateConfig(bad).empty());
  // Bus list must start with MAIN.
  bad = c;
  bad.buses[0].id = "XMAIN";
  CHECK(!validateConfig(bad).empty());
  // Missing GEQ reference on a channel.
  bad = c;
  bad.channels[0].geqInstanceId = "nope";
  CHECK(!validateConfig(bad).empty());
}

static void testCapacity() {
  // 64 channels x 64 buses x 32 outputs is the designed capacity: the engine
  // accepts the config and the offline renderer processes it.
  ConsoleConfig c;
  c.buses.push_back(BusParams{"MAIN", "MAIN", 0, false, ""});
  for (int i = 1; i <= 63; ++i) {
    c.buses.push_back(BusParams{"AUX" + std::to_string(i), "AUX" + std::to_string(i), 0, false, ""});
  }
  for (int i = 0; i < 64; ++i) {
    ChannelParams ch;
    ch.id = "ch" + std::to_string(i + 1);
    ch.source = SourceType::Pink;
    for (int b = 1; b <= 63; ++b) {
      ch.sends.emplace_back("AUX" + std::to_string(b), -30.0);
    }
    c.channels.push_back(ch);
  }
  for (int i = 0; i < 32; ++i) {
    OutputCfg o;
    o.id = "OUT" + std::to_string(i + 1);
    o.source = i == 0 ? "MAIN" : ("AUX" + std::to_string((i % 63) + 1));
    o.mute = i > 0;
    c.outputs.push_back(o);
  }
  CHECK(validateConfig(c).empty());
  Json j = serializeConsoleConfig(c);
  ConsoleConfig c2;
  std::string err;
  CHECK(parseConsoleConfig(j, c2, err));
  CHECK(c2.channels.size() == 64);
  CHECK(c2.buses.size() == 64);
  CHECK(c2.outputs.size() == 32);
  Engine e;
  CHECK(e.applyConfig(j, err));
  const std::string capPath =
      (std::filesystem::temp_directory_path() / "udac_capacity.wav").string();
  CHECK(e.offlineRender(0.2, capPath, err));
  WavData rd;
  CHECK(wavReadFile(capPath, rd, err));
  CHECK(rd.frames() >= 9600);
}

static void testTrace() {
  Engine e;
  std::string err;
  Json cfg = Json::makeObj();
  Json channels = Json::makeArr();
  Json ch = Json::makeObj();
  ch.set("id", Json::makeStr("vox"));
  ch.set("name", Json::makeStr("VOX"));
  ch.set("source", Json::makeStr("pink"));
  channels.push(std::move(ch));
  cfg.set("channels", std::move(channels));
  CHECK(e.applyConfig(cfg, err));
  const std::string trace = e.traceJson("vox");
  Json t;
  CHECK(Json::parse(trace, t, err));
  const Json* stages = t.get("stages");
  CHECK(stages && stages->isArr() && stages->arr.size() >= 8);
  bool hasRouting = false;
  for (const auto& s : stages->arr) {
    if (s.strOr("stage", "") == "routing") hasRouting = true;
  }
  CHECK(hasRouting);
  CHECK(e.traceJson("nope").find("error") != std::string::npos);
}

static void testGraphBuilds() {
  // The builders produce a complete graph from a representative config,
  // including the crossover + sub + broadcast + patch chains.
  Engine e;
  std::string err;
  Json cfg;
  std::string src = R"({
    "channels": [{"id": "ch1", "source": "white", "geqInstanceId": "g1"}],
    "buses": [{"id": "MAIN"}, {"id": "AUX1", "geqInstanceId": "g1"}],
    "geqInstances": [{"id": "g1", "bands": [0, 3, -3]}],
    "crossover": {"enabled": true, "ways": 2, "points": [500], "slope": 24,
                  "sub": {"enabled": true, "freq": 80, "redirect": true},
                  "inputEqId": "g1"},
    "outputs": [{"id": "OUT1", "source": "BAND:0",
                 "chain": [{"id": "m1", "kind": "eq", "eqId": "g1"},
                           {"id": "m2", "kind": "limiter", "thresholdDb": -6}],
                 "hwDeviceId": "virtual"}],
    "master": {"masterGeqId": "g1"},
    "broadcastDsp": {"enabled": true}
  })";
  CHECK(Json::parse(src, cfg, err));
  CHECK(e.applyConfig(cfg, err));
  // Hardware mapping resolves against the ACTIVE device (ADR-0004): start
  // the virtual device (8 outs) so output patching can be verified.
  CHECK(e.start("virtual", 48000, 256, err));
  ConsoleGraph& g = e.graph();
  MasterRt* m = g.master.load(std::memory_order_relaxed);
  CHECK(m != nullptr);
  CHECK(m->geqCurve != nullptr);
  CrossoverRt* x = g.crossover.load(std::memory_order_relaxed);
  CHECK(x != nullptr);
  CHECK(x->bands.size() == 2);
  CHECK(x->bands[0].hp.size() == 2);   // redirect HP on LOW band (LR4)
  CHECK(x->bands[0].lp.size() == 2);
  CHECK(x->bands[1].hp.size() == 2);
  CHECK(x->bands[1].lp.size() == 0);   // top band has no LP
  CHECK(x->subEnabled);
  CHECK(x->sub.rumble.size() == 2);
  CHECK(x->sub.lpf.size() == 2);
  CHECK(x->inputEqCurve != nullptr);
  OutputRt* o = g.outputs[0].load(std::memory_order_relaxed);
  CHECK(o != nullptr);
  CHECK(o->chain.size() == 2);
  CHECK(o->chain[0].eqCurve != nullptr);
  CHECK(o->hwChannel == 2);  // monitor pair occupies 0/1
  BroadcastRt* b = g.broadcast.load(std::memory_order_relaxed);
  CHECK(b && b->built);
  ChannelRt* ch = g.channels[0].load(std::memory_order_relaxed);
  CHECK(ch != nullptr);
  CHECK(ch->geqCurve != nullptr);
  CHECK(ch->sends.empty());  // no sends configured
  BusRt* aux = g.buses[1].load(std::memory_order_relaxed);
  CHECK(aux && aux->geqCurve != nullptr);
}

static void testPartialApply() {
  // Documented partial-apply contract: sections absent from the payload keep
  // their current values (udac_engine.h / protocol v1). A patch that only
  // touches the master must not wipe channels, buses, GEQs or outputs.
  Engine e;
  std::string err;
  Json full = Json::makeObj();
  {
    Json channels = Json::makeArr();
    Json ch = Json::makeObj();
    ch.set("id", Json::makeStr("ch1"));
    ch.set("name", Json::makeStr("VOX"));
    ch.set("source", Json::makeStr("pink"));
    channels.push(std::move(ch));
    full.set("channels", std::move(channels));
    Json buses = Json::makeArr();
    Json b0 = Json::makeObj();
    b0.set("id", Json::makeStr("MAIN"));
    buses.push(std::move(b0));
    Json b1 = Json::makeObj();
    b1.set("id", Json::makeStr("AUX1"));
    buses.push(std::move(b1));
    full.set("buses", std::move(buses));
    Json geqs = Json::makeArr();
    Json g = Json::makeObj();
    g.set("id", Json::makeStr("geq-main"));
    geqs.push(std::move(g));
    full.set("geqInstances", std::move(geqs));
    Json master = Json::makeObj();
    master.set("masterGeqId", Json::makeStr("geq-main"));
    master.set("outGain", Json::makeNum(0.0));
    full.set("master", std::move(master));
    Json outputs = Json::makeArr();
    Json o = Json::makeObj();
    o.set("id", Json::makeStr("OUT1"));
    o.set("source", Json::makeStr("MAIN"));
    outputs.push(std::move(o));
    full.set("outputs", std::move(outputs));
  }
  CHECK(e.applyConfig(full, err));
  // Patch ONLY the master out gain.
  Json patch = Json::makeObj();
  Json master = Json::makeObj();
  master.set("outGain", Json::makeNum(-3.0));
  patch.set("master", std::move(master));
  CHECK(e.applyConfig(patch, err));
  const ConsoleConfig& c = e.config();
  CHECK(c.channels.size() == 1 && c.channels[0].id == "ch1");
  CHECK(c.buses.size() == 2);
  CHECK(c.geqInstances.size() == 1);
  CHECK(c.outputs.size() == 1);
  CHECK(c.master.masterGeqId == "geq-main");
  CHECK(c.master.outGain == -3.0);  // patched value landed
  CHECK(c.channels[0].geqInstanceId.empty());  // channel params preserved verbatim
  // Cross-section validation still applies after a merge: pointing the kept
  // channel at a missing GEQ while patching master must be rejected.
  Json bad = Json::makeObj();
  Json badCh = Json::makeArr();
  Json badChObj = Json::makeObj();
  badChObj.set("id", Json::makeStr("ch1"));
  badChObj.set("geqInstanceId", Json::makeStr("nope"));
  badCh.push(std::move(badChObj));
  bad.set("channels", std::move(badCh));
  CHECK(!e.applyConfig(bad, err));
}

int main() {
  testValidation();
  testCapacity();
  testTrace();
  testGraphBuilds();
  testPartialApply();
  std::printf("test_graph: %d/%d checks passed\n", g_total - g_failed, g_total);
  return g_failed ? 1 : 0;
}
