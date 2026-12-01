#include "state/console_state.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

#include "audio_core/json.h"
#include "device_backends/device.h"

namespace udac::ui {

namespace {
constexpr const char* kChannelHex[10] = {
    "#f5a623", "#fb923c", "#facc15", "#34d17b", "#2dd4bf",
    "#e879a9", "#a3e635", "#f87171", "#c084fc", "#94a3b8",
};

void initDefaultPeqBands(std::array<PeqBand, kMaxPeqBands>& bands) {
  static constexpr double kDefaultFreqs[8] = {
      60.0, 120.0, 280.0, 600.0, 1400.0, 3200.0, 6800.0, 12000.0
  };
  for (size_t i = 0; i < kMaxPeqBands; ++i) {
    bands[i].on = false;
    bands[i].type = (i == 0) ? PeqType::LowShelf : (i == 7 ? PeqType::HighShelf : PeqType::Peaking);
    bands[i].freq = kDefaultFreqs[i];
    bands[i].gain = 0.0;
    bands[i].q = 1.0;
  }
}

ChannelParams makeStarterChannel(size_t idx) {
  ChannelParams ch;
  ch.id = "ch" + std::to_string(idx + 1);
  ch.name = "INPUT " + std::to_string(idx + 1);
  ch.source = SourceType::Open;
  ch.sourceLevel = -12.0;
  ch.sineFreq = 1000.0;
  ch.inputClass = InputClass::Mic;
  ch.instZ = 1000000.0;
  ch.instPickup = Pickup::Single;
  ch.instCablePf = 300.0;
  ch.diLift = true;
  ch.diMainsHz = 50.0;
  ch.driveChar = DriveChar::Tube;
  ch.hpfFreq = 80.0;
  ch.lpfFreq = 16000.0;
  ch.peqOn = true;
  initDefaultPeqBands(ch.peqBands);
  ch.comp.on = false;
  ch.comp.threshold = -18.0;
  ch.comp.ratio = 3.0;
  ch.comp.attack = 0.01;
  ch.comp.release = 0.18;
  ch.comp.knee = 6.0;
  ch.comp.makeup = 0.0;
  ch.fader = 0.0;
  ch.pan = 0.0;
  ch.mainOn = true;
  ch.color = kChannelHex[idx % 10];
  for (int a = 1; a <= 4; ++a) {
    const std::string bid = "AUX" + std::to_string(a);
    ch.sends.push_back({bid, -60.0});
    ch.sendOns.push_back({bid, false});
  }
  return ch;
}
}  // namespace

const std::array<WorkspaceMeta, static_cast<size_t>(WorkspaceId::Count)>& AllWorkspaces() {
  static const std::array<WorkspaceMeta, static_cast<size_t>(WorkspaceId::Count)> kTabs = {{
      {WorkspaceId::Overview,     "OVW",  "Overview",     "01", true},
      {WorkspaceId::Console,      "MIX",  "Live Console", "02", true},
      {WorkspaceId::Channel,      "CH",   "Channel",      "03", true},
      {WorkspaceId::Geq,          "GEQ",  "31-Band EQ",   "04", true},
      {WorkspaceId::Dynamics,     "DYN",  "Dynamics",     "05", true},
      {WorkspaceId::Intelligence, "INT",  "Intelligence", "06", false},
      {WorkspaceId::Restore,      "RST",  "Restore",      "07", false},
      {WorkspaceId::Routing,      "RTG",  "Routing",      "08", false},
      {WorkspaceId::Crossover,    "XOV",  "Crossover",    "09", false},
      {WorkspaceId::Analyzer,     "RTA",  "Analyzer",     "10", true},
      {WorkspaceId::Outputs,      "OUT",  "Outputs",      "11", false},
      {WorkspaceId::Devices,      "DEV",  "Devices",      "12", true},
      {WorkspaceId::Obs,          "OBS",  "OBS Stream",   "13", false},
      {WorkspaceId::Scenes,       "SCN",  "Scenes",       "14", false},
      {WorkspaceId::Hardware,     "HW",   "Hardware",     "15", false},
  }};
  return kTabs;
}

ConsoleConfig ConsoleState::makeDefaultConfig() {
  ConsoleConfig c;
  c.activeSceneName = "Init Console";

  BusParams mainBus;
  mainBus.id = "MAIN";
  mainBus.name = "Main Mix";
  mainBus.fader = 0.0;
  c.buses.push_back(mainBus);
  for (int i = 1; i <= 4; ++i) {
    BusParams b;
    b.id = "AUX" + std::to_string(i);
    b.name = "AUX " + std::to_string(i);
    b.fader = 0.0;
    c.buses.push_back(b);
  }

  GeqCfg g;
  g.id = "geq-main";
  g.name = "Main 31-Band";
  g.range = 12;
  g.bypass = false;
  c.geqInstances.push_back(g);

  c.master.monitorSource = "MAIN";
  c.master.limiterOn = true;
  c.master.limiterCeiling = -1.0;
  c.master.outGain = -3.0;
  c.master.masterGeqId = "geq-main";

  for (size_t i = 0; i < 4; ++i) {
    c.channels.push_back(makeStarterChannel(i));
  }

  OutputCfg out1;
  out1.id = "out-main";
  out1.name = "Main L/R";
  out1.source = "MAIN";
  c.outputs.push_back(out1);

  return c;
}

ConsoleState::ConsoleState() = default;
ConsoleState::~ConsoleState() { shutdown(); }

bool ConsoleState::initialize(const std::filesystem::path& userDataRoot,
                              bool autoStartAudio, std::string& err) {
  if (!db.open(userDataRoot, err)) {
    return false;
  }
  refreshDbCaches();
  refreshDevices();

  PersistedEngineState saved;
  if (db.loadEngineState(saved) && saved.hasConfig) {
    cfg = std::move(saved.config);
    selectedDeviceId = saved.deviceId;
    requestedRate    = saved.sampleRate ? saved.sampleRate : 48000;
    requestedBuffer  = saved.bufferFrames ? saved.bufferFrames : 256;
    statusBanner = "Restored session from state.json";
  } else {
    cfg = makeDefaultConfig();
    statusBanner = "Fresh console initialized";
  }

  if (cfg.buses.empty()) {
    BusParams mb; mb.id = "MAIN"; mb.name = "Main Mix";
    cfg.buses.push_back(mb);
  }
  if (cfg.geqInstances.empty()) {
    GeqCfg g; g.id = "geq-main"; g.name = "Main 31-Band";
    cfg.geqInstances.push_back(g);
    cfg.master.masterGeqId = g.id;
  }
  ensureSelectionsValid();

  std::string cfgErr;
  if (!engine.applyConfigStruct(cfg, cfgErr)) {
    // Fallback to clean default if a legacy state.json was malformed
    cfg = makeDefaultConfig();
    ensureSelectionsValid();
    if (!engine.applyConfigStruct(cfg, cfgErr)) {
      err = "Engine config apply failed: " + cfgErr;
      return false;
    }
  }

  // Pick default output device if none persisted
  if (selectedDeviceId.empty()) {
    for (const auto& d : devices) {
      if (d.isDefault && d.outChannels > 0) { selectedDeviceId = d.id; break; }
    }
    if (selectedDeviceId.empty()) {
      for (const auto& d : devices) {
        if (d.outChannels > 0) { selectedDeviceId = d.id; break; }
      }
    }
    if (selectedDeviceId.empty()) selectedDeviceId = "virtual";
  }

  if (autoStartAudio) {
    if (!startEngine(selectedDeviceId, requestedRate, requestedBuffer)) {
      // Fall back to virtual engine so DSP & meters work even on headless boxes without speakers
      if (selectedDeviceId != "virtual") {
        startEngine("virtual", 48000, 128);
      }
    }
  }
  pollTelemetry(0.0, true);
  return true;
}

void ConsoleState::shutdown() {
  if (engine.isRecording()) {
    engine.recordStop();
  }
  flushStateSave();
  engine.stop();
  db.close();
}

void ConsoleState::pollTelemetry(double nowSec, bool fullRefresh) {
  lastNowSec_ = nowSec;
  hasMeters   = engine.readMeters(meters);
  hasSpectrum = engine.readSpectrumPod(spectrum);
  hasGuard    = engine.readGuardPod(guard);

  double peak = 0.0;
  if (hasMeters && engine.isRunning()) {
    peak = std::max({peak, meters.masterLv[0], meters.masterLv[1],
                     meters.masterLR[0][0], meters.masterLR[1][0],
                     meters.subLv[0], meters.streamLv[0]});
    const uint32_t nCh = std::min<uint32_t>(meters.nCh, kMaxChannels);
    for (uint32_t i = 0; i < nCh; ++i) {
      peak = std::max({peak, meters.chIn[i][0], meters.chOut[i][0]});
    }
  }
  maxMeterLinear_ = peak;
  scheduler.onAudioActivity(maxMeterLinear_, engine.isRecording(), nowSec);

  if (fullRefresh || (nowSec - lastSlowPollSec_) >= 0.35) {
    lastSlowPollSec_ = nowSec;
    stats  = engine.readStats();
    health = engine.readHealth();
    intel  = engine.readIntelStatus();
    events = engine.readEvents(50);

    latencyHistory[latencyHistPos] = static_cast<float>(health.cbLastMs);
    latencyHistPos = (latencyHistPos + 1) % latencyHistory.size();
  }
}

void ConsoleState::tickPersistence(double nowSec) {
  lastNowSec_ = nowSec;
  if (stateDirty_ && (nowSec - stateDirtyAtSec_) >= 0.50) {
    flushStateSave();
  }
}

void ConsoleState::scheduleStateSave() {
  stateDirty_ = true;
  stateDirtyAtSec_ = lastNowSec_;
}

void ConsoleState::flushStateSave() {
  if (!db.isOpen()) return;
  PersistedEngineState st;
  st.deviceId     = engine.isRunning() ? engine.activeDeviceId() : selectedDeviceId;
  st.sampleRate   = engine.sampleRate() ? engine.sampleRate() : requestedRate;
  st.bufferFrames = requestedBuffer;
  st.hasConfig    = true;
  st.config       = cfg;
  std::string err;
  db.saveEngineState(st, err);
  stateDirty_ = false;
}

void ConsoleState::ensureSelectionsValid() {
  if (channelIndexById(selectedChannelId) < 0) {
    selectedChannelId = cfg.channels.empty() ? std::string() : cfg.channels[0].id;
  }
  if (!preampPinnedTo.empty() && channelIndexById(preampPinnedTo) < 0) {
    preampPinnedTo.clear();
  }
  if (geqIndexById(selectedGeqId) < 0) {
    selectedGeqId = cfg.geqInstances.empty() ? std::string() : cfg.geqInstances[0].id;
  }
}

void ConsoleState::commitChannel(size_t index) {
  if (index >= cfg.channels.size()) return;
  std::string err;
  if (!engine.applyChannelStruct(cfg.channels[index].id, cfg.channels[index], err)) {
    statusBanner = "Channel apply error: " + err;
  }
  scheduleStateSave();
}

void ConsoleState::commitChannelById(const std::string& id) {
  const int idx = channelIndexById(id);
  if (idx >= 0) commitChannel(static_cast<size_t>(idx));
}

void ConsoleState::commitBus(size_t index) {
  if (index >= cfg.buses.size()) return;
  std::string err;
  if (!engine.applyBusStruct(cfg.buses[index].id, cfg.buses[index], err)) {
    statusBanner = "Bus apply error: " + err;
  }
  scheduleStateSave();
}

void ConsoleState::commitMaster() {
  std::string err;
  if (!engine.applyMasterStruct(cfg.master, err)) {
    statusBanner = "Master apply error: " + err;
  }
  scheduleStateSave();
}

void ConsoleState::commitGeq(size_t index) {
  if (index >= cfg.geqInstances.size()) return;
  std::string err;
  if (!engine.applyGeqStruct(cfg.geqInstances[index].id, cfg.geqInstances[index], err)) {
    statusBanner = "GEQ apply error: " + err;
  }
  scheduleStateSave();
}

void ConsoleState::commitFullConfig() {
  ensureSelectionsValid();
  std::string err;
  if (!engine.applyConfigStruct(cfg, err)) {
    statusBanner = "Config apply error: " + err;
  }
  scheduleStateSave();
}

void ConsoleState::addChannel() {
  if (cfg.channels.size() >= 32) {
    statusBanner = "Maximum 32 input channels reached";
    return;
  }
  size_t num = cfg.channels.size() + 1;
  while (channelIndexById("ch" + std::to_string(num)) >= 0) ++num;
  ChannelParams ch = makeStarterChannel(num - 1);
  ch.id = "ch" + std::to_string(num);
  ch.name = "INPUT " + std::to_string(num);
  cfg.channels.push_back(ch);
  selectedChannelId = ch.id;
  commitFullConfig();
  statusBanner = "Added " + ch.name;
}

void ConsoleState::removeChannel(const std::string& id) {
  const int idx = channelIndexById(id);
  if (idx < 0) return;
  cfg.channels.erase(cfg.channels.begin() + idx);
  std::string err;
  engine.removeChannel(id, err);
  ensureSelectionsValid();
  scheduleStateSave();
  statusBanner = "Removed channel " + id;
}

void ConsoleState::refreshDevices() {
  devices = udac::enumerateAllDevices();
}

bool ConsoleState::startEngine(const std::string& deviceId, uint32_t sampleRate, uint32_t bufferFrames) {
  std::string err;
  if (engine.isRunning()) engine.stop();
  selectedDeviceId = deviceId;
  requestedRate    = sampleRate;
  requestedBuffer  = bufferFrames;
  if (!engine.start(deviceId, sampleRate, bufferFrames, err)) {
    statusBanner = "Audio start failed (" + deviceId + "): " + err;
    return false;
  }
  statusBanner = "Engine running on " + engine.activeDeviceId();
  flushStateSave();
  pollTelemetry(lastNowSec_, true);
  return true;
}

void ConsoleState::stopEngine() {
  if (engine.isRecording()) engine.recordStop();
  engine.stop();
  statusBanner = "Audio engine stopped";
  pollTelemetry(lastNowSec_, true);
}

void ConsoleState::toggleEngine() {
  if (engine.isRunning()) {
    stopEngine();
  } else {
    startEngine(selectedDeviceId.empty() ? "virtual" : selectedDeviceId, requestedRate, requestedBuffer);
  }
}

void ConsoleState::toggleRecording() {
  if (engine.isRecording()) {
    engine.recordStop();
    statusBanner = "Saved recording: " + lastRecordingPath;
  } else {
    const auto recPath = db.makeRecordingPath();
    std::string err;
    if (engine.recordStart(recPath.string(), err)) {
      lastRecordingPath = recPath.string();
      statusBanner = "Recording to " + recPath.filename().string();
    } else {
      statusBanner = "Record start failed: " + err;
    }
  }
}

void ConsoleState::muteAll(bool on) {
  allMuted = on;
  for (size_t i = 0; i < cfg.channels.size(); ++i) {
    cfg.channels[i].mute = on;
    commitChannel(i);
  }
  statusBanner = on ? "All channels muted" : "All channels unmuted";
}

void ConsoleState::clearSolo() {
  bool any = false;
  for (size_t i = 0; i < cfg.channels.size(); ++i) {
    if (cfg.channels[i].solo) {
      cfg.channels[i].solo = false;
      any = true;
    }
  }
  if (any) {
    for (size_t i = 0; i < cfg.channels.size(); ++i) commitChannel(i);
    statusBanner = "Cleared all channel solos";
  }
}

void ConsoleState::flatMainEq() {
  const int idx = geqIndexById(cfg.master.masterGeqId);
  if (idx >= 0) {
    cfg.geqInstances[static_cast<size_t>(idx)].bands.fill(0.0);
    commitGeq(static_cast<size_t>(idx));
    statusBanner = "Main 31-Band GEQ flattened";
  }
}

void ConsoleState::toggleMonitorMute() {
  const bool next = !engine.monitorMuted();
  engine.setMonitorMuted(next);
  statusBanner = next ? "Monitor muted" : "Monitor live";
}

void ConsoleState::setMonitorSource(const std::string& src) {
  cfg.master.monitorSource = src;
  std::string err;
  engine.setMonitorSource(src, err);
  scheduleStateSave();
}

bool ConsoleState::loadWavIntoChannel(const std::string& chId, const std::string& filePath) {
  const int idx = channelIndexById(chId);
  if (idx < 0) return false;
  std::string err;
  if (!engine.loadFile(chId, filePath, err)) {
    statusBanner = "WAV load failed: " + err;
    return false;
  }
  cfg.channels[static_cast<size_t>(idx)].source = SourceType::File;
  cfg.channels[static_cast<size_t>(idx)].hasFile = true;
  commitChannel(static_cast<size_t>(idx));
  statusBanner = "Loaded WAV into " + cfg.channels[static_cast<size_t>(idx)].name;
  return true;
}

void ConsoleState::refreshDbCaches() {
  scenes    = db.listScenes();
  eqPresets = db.listEqPresets();
}

bool ConsoleState::saveCurrentScene(const std::string& name, const std::string& desc) {
  cfg.activeSceneName = name;
  const std::string dataJson = udac::serializeConsoleConfig(cfg).dump();
  std::string id, err;
  if (!db.saveScene(name, desc, dataJson, id, err)) {
    statusBanner = "Scene save failed: " + err;
    return false;
  }
  refreshDbCaches();
  statusBanner = "Saved scene: " + name;
  return true;
}

bool ConsoleState::recallScene(const SceneRecord& rec) {
  udac::Json j;
  std::string err;
  if (!udac::Json::parse(rec.dataJson, j, err)) {
    statusBanner = "Scene parse failed: " + err;
    return false;
  }
  ConsoleConfig next;
  if (!udac::parseConsoleConfig(j, next, err)) {
    statusBanner = "Scene load failed: " + err;
    return false;
  }
  next.activeSceneName = rec.name;
  cfg = std::move(next);
  commitFullConfig();
  statusBanner = "Recalled scene: " + rec.name;
  return true;
}

bool ConsoleState::deleteScene(const std::string& id) {
  std::string err;
  if (!db.deleteScene(id, err)) {
    statusBanner = "Delete scene failed: " + err;
    return false;
  }
  refreshDbCaches();
  statusBanner = "Deleted scene";
  return true;
}

bool ConsoleState::saveCurrentGeqPreset(const std::string& name, const std::string& desc) {
  GeqCfg* g = selectedGeq();
  if (!g) return false;
  std::string id, err;
  if (!db.saveEqPreset(name, desc, g->range, g->bands, id, err)) {
    statusBanner = "EQ preset save failed: " + err;
    return false;
  }
  refreshDbCaches();
  statusBanner = "Saved EQ preset: " + name;
  return true;
}

void ConsoleState::applyEqPreset(const EqPresetRecord& preset) {
  const int idx = geqIndexById(selectedGeqId);
  if (idx < 0) return;
  auto& g = cfg.geqInstances[static_cast<size_t>(idx)];
  g.range = preset.range;
  g.bands = preset.bands;
  commitGeq(static_cast<size_t>(idx));
  statusBanner = "Applied EQ preset: " + preset.name;
}

ChannelParams* ConsoleState::selectedChannel() {
  const int idx = channelIndexById(selectedChannelId);
  return idx >= 0 ? &cfg.channels[static_cast<size_t>(idx)] : nullptr;
}

ChannelParams* ConsoleState::boundPreampChannel() {
  if (!preampPinnedTo.empty()) {
    const int p = channelIndexById(preampPinnedTo);
    if (p >= 0) return &cfg.channels[static_cast<size_t>(p)];
  }
  return selectedChannel();
}

int ConsoleState::channelIndexById(const std::string& id) const {
  for (size_t i = 0; i < cfg.channels.size(); ++i) {
    if (cfg.channels[i].id == id) return static_cast<int>(i);
  }
  return -1;
}

GeqCfg* ConsoleState::selectedGeq() {
  const int idx = geqIndexById(selectedGeqId);
  return idx >= 0 ? &cfg.geqInstances[static_cast<size_t>(idx)] : nullptr;
}

int ConsoleState::geqIndexById(const std::string& id) const {
  for (size_t i = 0; i < cfg.geqInstances.size(); ++i) {
    if (cfg.geqInstances[i].id == id) return static_cast<int>(i);
  }
  return -1;
}

}  // namespace udac::ui
