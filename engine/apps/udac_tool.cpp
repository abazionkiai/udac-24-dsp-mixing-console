// udac_tool: CLI harness - device listing, offline rendering, benchmark,
// health export (prompt deliverable 4).
#include <chrono>
#include <cstdio>
#include <cstring>
#include <string>
#include <thread>

#include "engine/engine.h"
#include "routing/snapshot.h"

using namespace udac;

static void printUsage() {
  std::printf("udac_tool - UDAC native engine harness\n"
              "  udac_tool devices\n"
              "  udac_tool render <seconds> <out.wav> [config.json]\n"
              "  udac_tool bench [seconds] [channels]\n"
              "  udac_tool health [seconds]\n"
              "  udac_tool probe <deviceId> [seconds] [sampleRate] [bufferFrames]\n"
              "  udac_tool trace <channelId> [config.json]\n");
}

static bool loadConfig(Engine& e, const char* path) {
  if (!path) return true;
  FILE* f = std::fopen(path, "rb");
  if (!f) {
    std::printf("cannot open %s\n", path);
    return false;
  }
  std::string json;
  char buf[65536];
  size_t r;
  while ((r = std::fread(buf, 1, sizeof(buf), f)) > 0) json.append(buf, r);
  std::fclose(f);
  std::string err;
  Json j;
  if (!Json::parse(json, j, err)) {
    std::printf("json error: %s\n", err.c_str());
    return false;
  }
  if (!e.applyConfig(j, err)) {
    std::printf("config error: %s\n", err.c_str());
    return false;
  }
  return true;
}

int main(int argc, char** argv) {
  if (argc < 2) {
    printUsage();
    return 1;
  }
  const std::string cmd = argv[1];
  Engine engine;
  if (cmd == "devices") {
    std::printf("%s\n", Engine::enumerateDevicesStatic().c_str());
    return 0;
  }
  if (cmd == "render") {
    if (argc < 4) { printUsage(); return 1; }
    if (!loadConfig(engine, argc > 4 ? argv[4] : nullptr)) return 1;
    std::string err;
    const double secs = std::atof(argv[2]);
    if (!engine.offlineRender(secs, argv[3], err)) {
      std::printf("render failed: %s\n", err.c_str());
      return 1;
    }
    std::printf("rendered %.2f s to %s\n", secs, argv[3]);
    return 0;
  }
  if (cmd == "bench" || cmd == "health") {
    const double secs = argc > 2 ? std::atof(argv[2]) : 10.0;
    const int nch = argc > 3 ? std::atoi(argv[3]) : 24;
    if (!loadConfig(engine, nullptr)) return 1;
    // Build a representative load: nch pink channels + GEQ + crossover + comp.
    Json cfg = Json::makeObj();
    Json channels = Json::makeArr();
    for (int i = 0; i < nch; ++i) {
      Json ch = Json::makeObj();
      ch.set("id", Json::makeStr("ch" + std::to_string(i + 1)));
      ch.set("name", Json::makeStr("CH" + std::to_string(i + 1)));
      ch.set("source", Json::makeStr("pink"));
      ch.set("sourceLevel", Json::makeNum(-12.0));
      ch.set("peqOn", Json::makeBool(true));
      Json bands = Json::makeArr();
      const double freqs[4] = {100, 400, 1600, 6300};
      for (int b = 0; b < 4; ++b) {
        Json bj = Json::makeObj();
        bj.set("on", Json::makeBool(true));
        bj.set("type", Json::makeStr("peaking"));
        bj.set("freq", Json::makeNum(freqs[b] * (1.0 + 0.01 * i)));
        bj.set("gain", Json::makeNum(b % 2 == 0 ? 2.0 : -1.5));
        bj.set("q", Json::makeNum(1.2));
        bands.push(std::move(bj));
      }
      ch.set("peqBands", std::move(bands));
      ch.set("compOn", Json::makeBool(true));
      Json comp = Json::makeObj();
      comp.set("on", Json::makeBool(true));
      comp.set("threshold", Json::makeNum(-18.0));
      comp.set("ratio", Json::makeNum(3.0));
      comp.set("attack", Json::makeNum(0.01));
      comp.set("release", Json::makeNum(0.18));
      comp.set("knee", Json::makeNum(6.0));
      comp.set("makeup", Json::makeNum(2.0));
      ch.set("comp", std::move(comp));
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
    std::string err;
    if (!engine.applyConfig(cfg, err)) {
      std::printf("bench config error: %s\n", err.c_str());
      return 1;
    }
    if (!engine.start("virtual", 48000, 256, err)) {
      std::printf("start error: %s\n", err.c_str());
      return 1;
    }
    std::printf("running %s for %.1f s (engine: %s)\n", cmd.c_str(), secs,
                engine.statsJson().c_str());
    for (double t = 0; t < secs; t += 1.0) {
      std::this_thread::sleep_for(std::chrono::milliseconds(1000));
      std::printf("t+%02.0fs %s\n", t + 1.0, engine.healthJson().c_str());
    }
    engine.stop();
    std::printf("final stats: %s\n", engine.statsJson().c_str());
    std::printf("final health: %s\n", engine.healthJson().c_str());
    return 0;
  }
  if (cmd == "probe") {
    if (argc < 3) { printUsage(); return 1; }
    const std::string devId = argv[2];
    const double secs = argc > 3 ? std::atof(argv[3]) : 2.0;
    const uint32_t sr = argc > 4 ? static_cast<uint32_t>(std::atoi(argv[4])) : 48000u;
    const uint32_t bf = argc > 5 ? static_cast<uint32_t>(std::atoi(argv[5])) : 256u;
    // Silent/open configuration so probing real speakers never emits unexpected audio.
    Json cfg = Json::makeObj();
    Json channels = Json::makeArr();
    Json ch = Json::makeObj();
    ch.set("id", Json::makeStr("ch1"));
    ch.set("name", Json::makeStr("PROBE"));
    ch.set("source", Json::makeStr("open"));
    channels.push(std::move(ch));
    cfg.set("channels", std::move(channels));
    std::string err;
    if (!engine.applyConfig(cfg, err)) {
      std::printf("probe config error: %s\n", err.c_str());
      return 1;
    }
    if (!engine.start(devId, sr, bf, err)) {
      std::printf("probe start failed (%s): %s\n", devId.c_str(), err.c_str());
      return 1;
    }
    const int ms = static_cast<int>(std::max(0.2, secs) * 1000.0);
    std::this_thread::sleep_for(std::chrono::milliseconds(ms));
    const std::string stats = engine.statsJson();
    const std::string health = engine.healthJson();
    engine.stop();
    std::printf("probe ok (%s)\nstats:  %s\nhealth: %s\n", devId.c_str(), stats.c_str(), health.c_str());
    Json h;
    if (Json::parse(health, h, err)) {
      const Json* cb = h.get("callback");
      const double cnt = cb ? cb->numOr("count", 0.0) : 0.0;
      const double scrubbed = h.numOr("scrubbedSamples", 0.0);
      if (cnt <= 0.0) {
        std::printf("probe failed: zero audio callbacks delivered\n");
        return 1;
      }
      if (scrubbed > 0.0) {
        std::printf("probe failed: %.0f non-finite samples scrubbed\n", scrubbed);
        return 1;
      }
    }
    return 0;
  }
  if (cmd == "trace") {
    if (argc < 3) { printUsage(); return 1; }
    if (!loadConfig(engine, argc > 3 ? argv[3] : nullptr)) return 1;
    std::printf("%s\n", engine.traceJson(argv[2]).c_str());
    return 0;
  }
  printUsage();
  return 1;
}
