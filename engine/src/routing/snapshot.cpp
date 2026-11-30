#include "snapshot.h"

#include <cmath>

#include "../audio_core/json.h"

namespace udac {

namespace {

double numOr(const Json* j, const char* k, double d) {
  if (!j) return d;
  const Json* v = j->get(k);
  return (v && v->isNum()) ? v->number : d;
}
bool boolOr(const Json* j, const char* k, bool d) {
  if (!j) return d;
  const Json* v = j->get(k);
  return (v && v->isBool()) ? v->boolean : d;
}
std::string strOr(const Json* j, const char* k, const std::string& d) {
  if (!j) return d;
  const Json* v = j->get(k);
  return (v && v->isStr()) ? v->str : d;
}
const Json* arrField(const Json* j, const char* k) {
  if (!j) return nullptr;
  const Json* v = j->get(k);
  return (v && v->isArr()) ? v : nullptr;
}

SourceType parseSource(const std::string& s) {
  if (s == "live") return SourceType::Live;
  if (s == "pink") return SourceType::Pink;
  if (s == "white") return SourceType::White;
  if (s == "sine") return SourceType::Sine;
  if (s == "sweep") return SourceType::Sweep;
  if (s == "file") return SourceType::File;
  return SourceType::Open;
}
const char* sourceName(SourceType t) {
  switch (t) {
    case SourceType::Live: return "live";
    case SourceType::Pink: return "pink";
    case SourceType::White: return "white";
    case SourceType::Sine: return "sine";
    case SourceType::Sweep: return "sweep";
    case SourceType::File: return "file";
    default: return "open";
  }
}
InputClass parseClass(const std::string& s) {
  return s == "line" ? InputClass::Line : (s == "di" ? InputClass::Di : InputClass::Mic);
}
const char* className(InputClass c) {
  return c == InputClass::Line ? "line" : (c == InputClass::Di ? "di" : "mic");
}
Pickup parsePickup(const std::string& s) {
  if (s == "humbucker") return Pickup::Humbucker;
  if (s == "bass") return Pickup::Bass;
  if (s == "active") return Pickup::Active;
  if (s == "flat") return Pickup::Flat;
  return Pickup::Single;
}
const char* pickupName(Pickup p) {
  switch (p) {
    case Pickup::Humbucker: return "humbucker";
    case Pickup::Bass: return "bass";
    case Pickup::Active: return "active";
    case Pickup::Flat: return "flat";
    default: return "single";
  }
}
DriveChar parseChar(const std::string& s) {
  return s == "tape" ? DriveChar::Tape : (s == "trans" ? DriveChar::Trans : DriveChar::Tube);
}
const char* charName(DriveChar c) {
  return c == DriveChar::Tape ? "tape" : (c == DriveChar::Trans ? "trans" : "tube");
}
DiType parseDiType(const std::string& s) { return s == "active" ? DiType::Active : DiType::Passive; }
const char* diTypeName(DiType t) { return t == DiType::Active ? "active" : "passive"; }
PeqType parsePeqType(const std::string& s) {
  if (s == "lowshelf") return PeqType::LowShelf;
  if (s == "highshelf") return PeqType::HighShelf;
  if (s == "notch") return PeqType::Notch;
  if (s == "lowpass") return PeqType::LowPass;
  if (s == "highpass") return PeqType::HighPass;
  if (s == "bandpass") return PeqType::Bandpass;
  if (s == "allpass") return PeqType::Allpass;
  if (s == "tilt") return PeqType::Tilt;
  return PeqType::Peaking;
}
const char* peqTypeName(PeqType t) {
  switch (t) {
    case PeqType::LowShelf: return "lowshelf";
    case PeqType::HighShelf: return "highshelf";
    case PeqType::Notch: return "notch";
    case PeqType::LowPass: return "lowpass";
    case PeqType::HighPass: return "highpass";
    case PeqType::Bandpass: return "bandpass";
    case PeqType::Allpass: return "allpass";
    case PeqType::Tilt: return "tilt";
    default: return "peaking";
  }
}

bool parsePeqBand(const Json* j, PeqBand& b) {
  b.on = boolOr(j, "on", false);
  b.type = parsePeqType(strOr(j, "type", "peaking"));
  b.freq = clampv(numOr(j, "freq", 100.0), 10.0, 21000.0);
  b.gain = clampv(numOr(j, "gain", 0.0), -24.0, 24.0);
  b.q = std::max(numOr(j, "q", 1.0), 0.1);
  return true;
}

bool parseComp(const Json* j, CompState& c) {
  c.on = boolOr(j, "on", false);
  c.threshold = clampv(numOr(j, "threshold", -18.0), -100.0, 0.0);
  c.ratio = clampv(numOr(j, "ratio", 3.0), 1.0, 20.0);
  c.attack = clampv(numOr(j, "attack", 0.01), 0.0, 1.0);
  c.release = clampv(numOr(j, "release", 0.18), 0.0, 1.0);
  c.knee = clampv(numOr(j, "knee", 6.0), 0.0, 40.0);
  c.makeup = clampv(numOr(j, "makeup", 0.0), 0.0, 24.0);
  return true;
}

}  // namespace

const char* peqBandTypeName(PeqType t) { return peqTypeName(t); }

bool parseChannelParams(const Json& jj, ChannelParams& p, std::string& err) {
  const Json* j = &jj;
  p.id = strOr(j, "id", "");
  if (p.id.empty() || p.id.size() > 64) { err = "channel id required (1..64 chars)"; return false; }
  p.name = strOr(j, "name", p.id).substr(0, 64);
  p.source = parseSource(strOr(j, "source", "open"));
  p.sourceLevel = clampv(numOr(j, "sourceLevel", -12.0), -60.0, 0.0);
  p.sineFreq = clampv(numOr(j, "sineFreq", 1000.0), 20.0, 20000.0);
  p.hasFile = boolOr(j, "hasFile", false);
  p.inputDeviceId = strOr(j, "inputDeviceId", "");
  p.pad = boolOr(j, "pad", false);
  p.phantom48 = boolOr(j, "phantom48", false);
  p.driveDb = clampv(numOr(j, "driveDb", 0.0), 0.0, 24.0);  // legacy engine clamp
  p.inputClass = parseClass(strOr(j, "inputClass", "mic"));
  const double z = numOr(j, "instZ", 1000000.0);
  p.instZ = (z == 470000.0 || z == 220000.0 || z == 47000.0) ? z : 1000000.0;
  p.instPickup = parsePickup(strOr(j, "instPickup", "single"));
  p.instCablePf = clampv(numOr(j, "instCablePf", 300.0), 0.0, 1500.0);
  p.diOn = boolOr(j, "diOn", false);
  p.diType = parseDiType(strOr(j, "diType", "passive"));
  const double dpad = numOr(j, "diPadDb", 0.0);
  p.diPadDb = (dpad == 15.0 || dpad == 30.0) ? dpad : 0.0;
  p.diLift = boolOr(j, "diLift", true);  // default LIFT (store parity)
  p.diMainsHz = numOr(j, "diMainsHz", 50.0) == 60.0 ? 60.0 : 50.0;
  p.diThruOn = boolOr(j, "diThruOn", false);
  p.diHumTest = boolOr(j, "diHumTest", false);
  p.driveChar = parseChar(strOr(j, "driveChar", "tube"));
  p.clipGuard = boolOr(j, "clipGuard", false);
  p.trim = clampv(numOr(j, "trim", 0.0), -24.0, 24.0);
  p.polarity = boolOr(j, "polarity", false);
  p.delayMs = clampv(numOr(j, "delayMs", 0.0), 0.0, 500.0);
  p.hpfOn = boolOr(j, "hpfOn", false);
  p.hpfFreq = clampv(numOr(j, "hpfFreq", 100.0), 10.0, 800.0);
  p.lpfOn = boolOr(j, "lpfOn", false);
  p.lpfFreq = clampv(numOr(j, "lpfFreq", 16000.0), 1000.0, 21000.0);
  p.peqOn = boolOr(j, "peqOn", true);
  if (const Json* bands = arrField(j, "peqBands")) {
    // Legacy 4-band payloads forward-fill to the 8-band baseline: missing
    // bands default to off with a spread frequency ladder (prompt baseline:
    // at least 8 fully parametric bands; old scenes stay bit-compatible).
    static const double kPeqDefaultFreqs[kMaxPeqBands] = {100.0, 400.0, 1600.0, 6300.0,
                                                         200.0, 800.0, 3150.0, 12500.0};
    for (size_t i = 0; i < kMaxPeqBands; ++i) {
      const Json* b = bands->at(i);
      PeqBand pb;
      if (b) parsePeqBand(b, pb);
      else { pb = PeqBand{}; pb.freq = kPeqDefaultFreqs[i]; }
      p.peqBands[i] = pb;
    }
  }
  p.compOn = boolOr(j, "compOn", false);
  parseComp(j->get("comp"), p.comp);
  p.geqInstanceId = strOr(j, "geqInstanceId", "");
  p.fader = clampv(numOr(j, "fader", 0.0), -60.0, 10.0);
  p.pan = clampv(numOr(j, "pan", 0.0), -1.0, 1.0);
  p.mute = boolOr(j, "mute", false);
  p.solo = boolOr(j, "solo", false);
  p.sends.clear();
  p.sendOns.clear();
  if (const Json* sends = j->get("sends"); sends && sends->isObj()) {
    for (const auto& kv : sends->obj) {
      if (kv.first == "MAIN" || kv.second.type != Json::Type::Num) continue;
      p.sends.emplace_back(kv.first.substr(0, 64), clampv(kv.second.number, -60.0, 10.0));
    }
  }
  if (const Json* ons = j->get("sendOns"); ons && ons->isObj()) {
    for (const auto& kv : ons->obj) {
      if (kv.first == "MAIN" || kv.second.type != Json::Type::Bool) continue;
      p.sendOns.emplace_back(kv.first.substr(0, 64), kv.second.boolean);
    }
  }
  p.mainOn = boolOr(j, "mainOn", true);
  p.color = strOr(j, "color", "");
  return true;
}

namespace {

void parseSub(const Json* j, SubParams& s) {
  s.enabled = boolOr(j, "enabled", false);
  s.freq = clampv(numOr(j, "freq", 80.0), 30.0, 150.0);
  const double sl = numOr(j, "slope", 24.0);
  s.slope = (sl == 12.0 || sl == 48.0) ? static_cast<int>(sl) : 24;
  s.gain = clampv(numOr(j, "gain", 0.0), -24.0, 10.0);
  s.polarity = boolOr(j, "polarity", false);
  s.delayMs = clampv(numOr(j, "delayMs", 0.0), 0.0, 500.0);
  s.rumbleOn = boolOr(j, "rumbleOn", true);
  s.rumbleHz = clampv(numOr(j, "rumbleHz", 25.0), 15.0, 40.0);
  s.redirect = boolOr(j, "redirect", false);
  s.limiterOn = boolOr(j, "limiterOn", true);
  s.limiterDb = clampv(numOr(j, "limiterDb", -6.0), -24.0, 0.0);
}

void parseIntel(const Json* j, IntelligenceCfg& c) {
  if (!j) return;  // defaults already initialized
  c.enabled = boolOr(j, "enabled", true);
  c.mode = strOr(j, "mode", "auto") == "manual" ? "manual" : "auto";
  c.agcOn = boolOr(j, "agcOn", true);
  c.agcTargetDb = clampv(numOr(j, "agcTargetDb", -18.0), -40.0, -3.0);
  c.agcCeilingDb = clampv(numOr(j, "agcCeilingDb", -6.0), -18.0, -0.5);
  c.agcDeadbandDb = clampv(numOr(j, "agcDeadbandDb", 2.0), 0.5, 6.0);
  c.agcResponse = strOr(j, "agcResponse", "standard");
  if (c.agcResponse != "slow" && c.agcResponse != "fast") c.agcResponse = "standard";
  c.agcMaxBoostDb = clampv(numOr(j, "agcMaxBoostDb", 24.0), 0.0, 36.0);
  c.agcMaxCutDb = clampv(numOr(j, "agcMaxCutDb", 12.0), 0.0, 24.0);
  c.agcExcluded.clear();
  if (const Json* ex = arrField(j, "agcExcluded")) {
    for (const auto& e : ex->arr) if (e.isStr()) c.agcExcluded.push_back(e.str.substr(0, 64));
  }
  c.masterAgcOn = boolOr(j, "masterAgcOn", false);
  c.guardOn = boolOr(j, "guardOn", true);
  c.guardStressDb = clampv(numOr(j, "guardStressDb", 5.0), 2.0, 12.0);
  c.guardStepDb = clampv(numOr(j, "guardStepDb", 3.0), 0.5, 12.0);
  c.guardMaxCutDb = clampv(numOr(j, "guardMaxCutDb", 18.0), 0.0, 30.0);
  c.guardReleaseMs = clampv(numOr(j, "guardReleaseMs", 3000.0), 500.0, 30000.0);
  c.softCeilingOn = boolOr(j, "softCeilingOn", true);
  c.manualChannelGain.clear();
  if (const Json* mg = j->get("manualChannelGain"); mg && mg->isObj()) {
    for (const auto& kv : mg->obj) {
      if (kv.second.isNum()) c.manualChannelGain.emplace_back(kv.first.substr(0, 64), clampv(kv.second.number, -24.0, 24.0));
    }
  }
}

void parseBroadcast(const Json* j, BroadcastDspParams& b) {
  if (!j) return;  // defaults already initialized
  b.enabled = boolOr(j, "enabled", true);
  b.targetLufs = clampv(numOr(j, "targetLufs", -14.0), -30.0, -9.0);
  b.speechCompThresholdDb = clampv(numOr(j, "speechCompThresholdDb", -20.0), -32.0, -8.0);
  b.speechCompRatio = clampv(numOr(j, "speechCompRatio", 2.5), 1.0, 8.0);
  b.limiterCeilingDb = clampv(numOr(j, "limiterCeilingDb", -1.0), -6.0, 0.0);
  b.lowCutHz = clampv(numOr(j, "lowCutHz", 90.0), 40.0, 160.0);
  b.presenceBoostDb = clampv(numOr(j, "presenceBoostDb", 1.5), -3.0, 6.0);
  b.monoSum = boolOr(j, "monoSum", false);
  b.avSyncOffsetMs = clampv(numOr(j, "avSyncOffsetMs", 0.0), 0.0, 500.0);
}

bool parsePatchModule(const Json* j, PatchModule& m) {
  m.id = strOr(j, "id", "");
  if (m.id.empty()) return false;
  const std::string k = strOr(j, "kind", "gain");
  if (k != "eq" && k != "delay" && k != "gain" && k != "limiter") return false;
  m.kind = k;
  m.eqId = strOr(j, "eqId", "");
  m.gainDb = clampv(numOr(j, "gainDb", 0.0), -24.0, 12.0);
  m.delayMs = clampv(numOr(j, "delayMs", 0.0), 0.0, 1000.0);
  m.thresholdDb = clampv(numOr(j, "thresholdDb", -6.0), -40.0, 0.0);
  m.bypass = boolOr(j, "bypass", false);
  return true;
}

}  // namespace

bool parseConsoleConfig(const Json& j, ConsoleConfig& c, std::string& err) {
  if (!j.isObj()) { err = "config must be an object"; return false; }

  // Channels.
  c.channels.clear();
  if (const Json* chs = arrField(&j, "channels")) {
    for (const auto& cj : chs->arr) {
      if (!cj.isObj()) continue;
      if (c.channels.size() >= kMaxChannels) break;
      ChannelParams p;
      if (!parseChannelParams(cj, p, err)) return false;
      c.channels.push_back(std::move(p));
    }
  }
  // Buses (MAIN guaranteed first).
  c.buses.clear();
  if (const Json* bs = arrField(&j, "buses")) {
    for (const auto& bj : bs->arr) {
      if (!bj.isObj() || c.buses.size() >= kMaxBuses) continue;
      BusParams b;
      b.id = strOr(&bj, "id", "");
      if (b.id.empty() || b.id.size() > 64) continue;
      b.name = strOr(&bj, "name", b.id).substr(0, 64);
      b.fader = clampv(numOr(&bj, "fader", 0.0), -60.0, 10.0);
      b.mute = boolOr(&bj, "mute", false);
      b.geqInstanceId = strOr(&bj, "geqInstanceId", "");
      c.buses.push_back(std::move(b));
    }
  }
  if (c.buses.empty() || c.buses[0].id != "MAIN") {
    BusParams main;
    main.id = "MAIN";
    main.name = "MAIN";
    c.buses.insert(c.buses.begin(), std::move(main));
  }
  // GEQ instances.
  c.geqInstances.clear();
  if (const Json* gs = arrField(&j, "geqInstances")) {
    for (const auto& gj : gs->arr) {
      if (!gj.isObj() || c.geqInstances.size() >= 32) continue;
      GeqCfg g;
      g.id = strOr(&gj, "id", "");
      if (g.id.empty()) continue;
      g.name = strOr(&gj, "name", g.id).substr(0, 64);
      if (const Json* bands = arrField(&gj, "bands")) {
        for (size_t i = 0; i < kGeqBands; ++i) {
          const Json* b = bands->at(i);
          g.bands[i] = b && b->isNum() ? clampv(b->number, -15.0, 15.0) : 0.0;
        }
      }
      g.range = numOr(&gj, "range", 12.0) == 15.0 ? 15 : 12;
      g.bypass = boolOr(&gj, "bypass", false);
      c.geqInstances.push_back(std::move(g));
    }
  }
  // Crossover.
  {
    const Json* x = j.get("crossover");
    CrossoverParams& cp = c.crossover;
    cp.enabled = boolOr(x, "enabled", false);
    const double w = numOr(x, "ways", 3.0);
    cp.ways = (w == 2.0 || w == 4.0) ? static_cast<int>(w) : 3;
    const double sl = numOr(x, "slope", 24.0);
    cp.slope = (sl == 12.0 || sl == 48.0) ? static_cast<int>(sl) : 24;
    cp.points.clear();
    if (const Json* pts = arrField(x, "points")) {
      for (const auto& pj : pts->arr) {
        if (pj.isNum()) cp.points.push_back(clampv(pj.number, 20.0, 20000.0));
      }
    }
    if (cp.points.size() != static_cast<size_t>(cp.ways) - 1) {
      // Store-parity defaults when the payload omits or under-specifies the
      // points (an equal-value resize fill would fail the strictly-ascending
      // validation and reject every config without a crossover section).
      switch (cp.ways) {
        case 2:  cp.points = {110.0}; break;
        case 3:  cp.points = {110.0, 1200.0}; break;
        default: cp.points = {110.0, 1200.0, 6000.0}; break;  // 4 ways
      }
    }
    const auto fillVec = [&](const char* key, std::vector<double>& v, double dflt, double lo, double hi) {
      v.clear();
      if (const Json* a = arrField(x, key)) {
        for (const auto& e : a->arr) if (e.isNum()) v.push_back(clampv(e.number, lo, hi));
      }
      v.resize(static_cast<size_t>(cp.ways), dflt);
    };
    fillVec("bandGains", cp.bandGains, 0.0, -24.0, 10.0);
    cp.bandPolarity.assign(static_cast<size_t>(cp.ways), false);
    if (const Json* pol = arrField(x, "bandPolarity")) {
      for (size_t i = 0; i < cp.bandPolarity.size() && i < pol->arr.size(); ++i) {
        if (pol->arr[i].isBool()) cp.bandPolarity[i] = pol->arr[i].boolean;
      }
    }
    fillVec("bandDelays", cp.bandDelays, 0.0, 0.0, 500.0);
    cp.inputEqId = strOr(x, "inputEqId", "");
    parseSub(x ? x->get("sub") : nullptr, cp.sub);
  }
  // Master.
  {
    const Json* m = j.get("master");
    c.master.monitorSource = strOr(m, "monitorSource", "MAIN").substr(0, 72);
    c.master.limiterOn = boolOr(m, "limiterOn", true);
    c.master.limiterCeiling = clampv(numOr(m, "limiterCeiling", -2.0), -24.0, 0.0);
    c.master.outGain = clampv(numOr(m, "outGain", -6.0), -60.0, 12.0);
    c.master.masterGeqId = strOr(m, "masterGeqId", "");
    if (c.master.masterGeqId.empty() && !c.geqInstances.empty()) {
      c.master.masterGeqId = c.geqInstances[0].id;  // store parity fallback
    }
  }
  // Outputs.
  c.outputs.clear();
  if (const Json* os = arrField(&j, "outputs")) {
    for (const auto& oj : os->arr) {
      if (!oj.isObj() || c.outputs.size() >= kMaxOutputs) continue;
      OutputCfg o;
      o.id = strOr(&oj, "id", "");
      if (o.id.empty()) continue;
      o.name = strOr(&oj, "name", o.id).substr(0, 64);
      o.source = strOr(&oj, "source", "MAIN").substr(0, 72);
      if (const Json* chain = arrField(&oj, "chain")) {
        for (const auto& mj : chain->arr) {
          if (!mj.isObj()) continue;
          PatchModule pm;
          if (parsePatchModule(&mj, pm)) o.chain.push_back(std::move(pm));
        }
      }
      o.gain = clampv(numOr(&oj, "gain", 0.0), -60.0, 12.0);
      o.mute = boolOr(&oj, "mute", true);  // new outputs default muted (store parity)
      o.delayMs = clampv(numOr(&oj, "delayMs", 0.0), 0.0, 600.0);
      o.invert = boolOr(&oj, "invert", false);
      o.hwDeviceId = strOr(&oj, "hwDeviceId", "");
      c.outputs.push_back(std::move(o));
    }
  }
  parseIntel(j.get("intelligence"), c.intelligence);
  parseBroadcast(j.get("broadcastDsp"), c.broadcastDsp);
  c.activeSceneName = strOr(&j, "activeSceneName", "");
  return true;
}

namespace {

Json peqBandJson(const PeqBand& b) {
  Json j = Json::makeObj();
  j.set("on", Json::makeBool(b.on));
  j.set("type", Json::makeStr(peqTypeName(b.type)));
  j.set("freq", Json::makeNum(b.freq));
  j.set("gain", Json::makeNum(b.gain));
  j.set("q", Json::makeNum(b.q));
  return j;
}
Json compJson(const CompState& c) {
  Json j = Json::makeObj();
  j.set("on", Json::makeBool(c.on));
  j.set("threshold", Json::makeNum(c.threshold));
  j.set("ratio", Json::makeNum(c.ratio));
  j.set("attack", Json::makeNum(c.attack));
  j.set("release", Json::makeNum(c.release));
  j.set("knee", Json::makeNum(c.knee));
  j.set("makeup", Json::makeNum(c.makeup));
  return j;
}

}  // namespace

Json serializeChannelParams(const ChannelParams& p) {
  Json j = Json::makeObj();
  j.set("id", Json::makeStr(p.id));
  j.set("name", Json::makeStr(p.name));
  j.set("source", Json::makeStr(sourceName(p.source)));
  j.set("sourceLevel", Json::makeNum(p.sourceLevel));
  j.set("sineFreq", Json::makeNum(p.sineFreq));
  j.set("hasFile", Json::makeBool(p.hasFile));
  j.set("inputDeviceId", Json::makeStr(p.inputDeviceId));
  j.set("pad", Json::makeBool(p.pad));
  j.set("phantom48", Json::makeBool(p.phantom48));
  j.set("driveDb", Json::makeNum(p.driveDb));
  j.set("inputClass", Json::makeStr(className(p.inputClass)));
  j.set("instZ", Json::makeNum(p.instZ));
  j.set("instPickup", Json::makeStr(pickupName(p.instPickup)));
  j.set("instCablePf", Json::makeNum(p.instCablePf));
  j.set("diOn", Json::makeBool(p.diOn));
  j.set("diType", Json::makeStr(diTypeName(p.diType)));
  j.set("diPadDb", Json::makeNum(p.diPadDb));
  j.set("diLift", Json::makeBool(p.diLift));
  j.set("diMainsHz", Json::makeNum(p.diMainsHz));
  j.set("diThruOn", Json::makeBool(p.diThruOn));
  j.set("diHumTest", Json::makeBool(p.diHumTest));
  j.set("driveChar", Json::makeStr(charName(p.driveChar)));
  j.set("clipGuard", Json::makeBool(p.clipGuard));
  j.set("trim", Json::makeNum(p.trim));
  j.set("polarity", Json::makeBool(p.polarity));
  j.set("delayMs", Json::makeNum(p.delayMs));
  j.set("hpfOn", Json::makeBool(p.hpfOn));
  j.set("hpfFreq", Json::makeNum(p.hpfFreq));
  j.set("lpfOn", Json::makeBool(p.lpfOn));
  j.set("lpfFreq", Json::makeNum(p.lpfFreq));
  j.set("peqOn", Json::makeBool(p.peqOn));
  Json bands = Json::makeArr();
  for (const auto& b : p.peqBands) bands.push(peqBandJson(b));
  j.set("peqBands", std::move(bands));
  j.set("compOn", Json::makeBool(p.compOn));
  j.set("comp", compJson(p.comp));
  j.set("geqInstanceId", Json::makeStr(p.geqInstanceId));
  j.set("fader", Json::makeNum(p.fader));
  j.set("pan", Json::makeNum(p.pan));
  j.set("mute", Json::makeBool(p.mute));
  j.set("solo", Json::makeBool(p.solo));
  Json sends = Json::makeObj();
  for (const auto& s : p.sends) sends.set(s.first, Json::makeNum(s.second));
  j.set("sends", std::move(sends));
  Json ons = Json::makeObj();
  for (const auto& s : p.sendOns) ons.set(s.first, Json::makeBool(s.second));
  j.set("sendOns", std::move(ons));
  j.set("mainOn", Json::makeBool(p.mainOn));
  j.set("color", Json::makeStr(p.color));
  return j;
}

Json serializeConsoleConfig(const ConsoleConfig& c) {
  Json j = Json::makeObj();
  Json channels = Json::makeArr();
  for (const auto& p : c.channels) channels.push(serializeChannelParams(p));
  j.set("channels", std::move(channels));

  Json buses = Json::makeArr();
  for (const auto& b : c.buses) {
    Json bj = Json::makeObj();
    bj.set("id", Json::makeStr(b.id));
    bj.set("name", Json::makeStr(b.name));
    bj.set("fader", Json::makeNum(b.fader));
    bj.set("mute", Json::makeBool(b.mute));
    bj.set("geqInstanceId", Json::makeStr(b.geqInstanceId));
    buses.push(std::move(bj));
  }
  j.set("buses", std::move(buses));

  Json geqs = Json::makeArr();
  for (const auto& g : c.geqInstances) {
    Json gj = Json::makeObj();
    gj.set("id", Json::makeStr(g.id));
    gj.set("name", Json::makeStr(g.name));
    Json bands = Json::makeArr();
    for (double b : g.bands) bands.push(Json::makeNum(b));
    gj.set("bands", std::move(bands));
    gj.set("range", Json::makeNum(g.range));
    gj.set("bypass", Json::makeBool(g.bypass));
    geqs.push(std::move(gj));
  }
  j.set("geqInstances", std::move(geqs));

  {
    const CrossoverParams& x = c.crossover;
    Json xj = Json::makeObj();
    xj.set("enabled", Json::makeBool(x.enabled));
    xj.set("ways", Json::makeNum(x.ways));
    Json pts = Json::makeArr();
    for (double p : x.points) pts.push(Json::makeNum(p));
    xj.set("points", std::move(pts));
    xj.set("slope", Json::makeNum(x.slope));
    Json bg = Json::makeArr();
    for (double g : x.bandGains) bg.push(Json::makeNum(g));
    xj.set("bandGains", std::move(bg));
    Json bp = Json::makeArr();
    for (bool p : x.bandPolarity) bp.push(Json::makeBool(p));
    xj.set("bandPolarity", std::move(bp));
    Json bd = Json::makeArr();
    for (double d : x.bandDelays) bd.push(Json::makeNum(d));
    xj.set("bandDelays", std::move(bd));
    const SubParams& s = x.sub;
    Json sj = Json::makeObj();
    sj.set("enabled", Json::makeBool(s.enabled));
    sj.set("freq", Json::makeNum(s.freq));
    sj.set("slope", Json::makeNum(s.slope));
    sj.set("gain", Json::makeNum(s.gain));
    sj.set("polarity", Json::makeBool(s.polarity));
    sj.set("delayMs", Json::makeNum(s.delayMs));
    sj.set("rumbleOn", Json::makeBool(s.rumbleOn));
    sj.set("rumbleHz", Json::makeNum(s.rumbleHz));
    sj.set("redirect", Json::makeBool(s.redirect));
    sj.set("limiterOn", Json::makeBool(s.limiterOn));
    sj.set("limiterDb", Json::makeNum(s.limiterDb));
    xj.set("sub", std::move(sj));
    xj.set("inputEqId", Json::makeStr(x.inputEqId));
    j.set("crossover", std::move(xj));
  }
  {
    Json mj = Json::makeObj();
    mj.set("monitorSource", Json::makeStr(c.master.monitorSource));
    mj.set("limiterOn", Json::makeBool(c.master.limiterOn));
    mj.set("limiterCeiling", Json::makeNum(c.master.limiterCeiling));
    mj.set("outGain", Json::makeNum(c.master.outGain));
    mj.set("masterGeqId", Json::makeStr(c.master.masterGeqId));
    j.set("master", std::move(mj));
  }
  {
    Json os = Json::makeArr();
    for (const auto& o : c.outputs) {
      Json oj = Json::makeObj();
      oj.set("id", Json::makeStr(o.id));
      oj.set("name", Json::makeStr(o.name));
      oj.set("source", Json::makeStr(o.source));
      Json chain = Json::makeArr();
      for (const auto& m : o.chain) {
        Json mjj = Json::makeObj();
        mjj.set("id", Json::makeStr(m.id));
        mjj.set("kind", Json::makeStr(m.kind));
        mjj.set("eqId", Json::makeStr(m.eqId));
        mjj.set("gainDb", Json::makeNum(m.gainDb));
        mjj.set("delayMs", Json::makeNum(m.delayMs));
        mjj.set("thresholdDb", Json::makeNum(m.thresholdDb));
        mjj.set("bypass", Json::makeBool(m.bypass));
        chain.push(std::move(mjj));
      }
      oj.set("chain", std::move(chain));
      oj.set("gain", Json::makeNum(o.gain));
      oj.set("mute", Json::makeBool(o.mute));
      oj.set("delayMs", Json::makeNum(o.delayMs));
      oj.set("invert", Json::makeBool(o.invert));
      oj.set("hwDeviceId", Json::makeStr(o.hwDeviceId));
      os.push(std::move(oj));
    }
    j.set("outputs", std::move(os));
  }
  {
    const IntelligenceCfg& ic = c.intelligence;
    Json ij = Json::makeObj();
    ij.set("enabled", Json::makeBool(ic.enabled));
    ij.set("mode", Json::makeStr(ic.mode));
    ij.set("agcOn", Json::makeBool(ic.agcOn));
    ij.set("agcTargetDb", Json::makeNum(ic.agcTargetDb));
    ij.set("agcCeilingDb", Json::makeNum(ic.agcCeilingDb));
    ij.set("agcDeadbandDb", Json::makeNum(ic.agcDeadbandDb));
    ij.set("agcResponse", Json::makeStr(ic.agcResponse));
    ij.set("agcMaxBoostDb", Json::makeNum(ic.agcMaxBoostDb));
    ij.set("agcMaxCutDb", Json::makeNum(ic.agcMaxCutDb));
    Json ex = Json::makeArr();
    for (const auto& e : ic.agcExcluded) ex.push(Json::makeStr(e));
    ij.set("agcExcluded", std::move(ex));
    ij.set("masterAgcOn", Json::makeBool(ic.masterAgcOn));
    ij.set("guardOn", Json::makeBool(ic.guardOn));
    ij.set("guardStressDb", Json::makeNum(ic.guardStressDb));
    ij.set("guardStepDb", Json::makeNum(ic.guardStepDb));
    ij.set("guardMaxCutDb", Json::makeNum(ic.guardMaxCutDb));
    ij.set("guardReleaseMs", Json::makeNum(ic.guardReleaseMs));
    ij.set("softCeilingOn", Json::makeBool(ic.softCeilingOn));
    Json mg = Json::makeObj();
    for (const auto& g : ic.manualChannelGain) mg.set(g.first, Json::makeNum(g.second));
    ij.set("manualChannelGain", std::move(mg));
    j.set("intelligence", std::move(ij));
  }
  {
    const BroadcastDspParams& b = c.broadcastDsp;
    Json bj = Json::makeObj();
    bj.set("enabled", Json::makeBool(b.enabled));
    bj.set("targetLufs", Json::makeNum(b.targetLufs));
    bj.set("speechCompThresholdDb", Json::makeNum(b.speechCompThresholdDb));
    bj.set("speechCompRatio", Json::makeNum(b.speechCompRatio));
    bj.set("limiterCeilingDb", Json::makeNum(b.limiterCeilingDb));
    bj.set("lowCutHz", Json::makeNum(b.lowCutHz));
    bj.set("presenceBoostDb", Json::makeNum(b.presenceBoostDb));
    bj.set("monoSum", Json::makeBool(b.monoSum));
    bj.set("avSyncOffsetMs", Json::makeNum(b.avSyncOffsetMs));
    j.set("broadcastDsp", std::move(bj));
  }
  j.set("activeSceneName", Json::makeStr(c.activeSceneName));
  return j;
}

}  // namespace udac
