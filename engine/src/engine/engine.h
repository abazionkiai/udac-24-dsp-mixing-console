// The engine: device ownership, graph lifecycle, control API, intelligence
// supervisor (legacy 40 ms loop), analysis + supervisor threads, recording,
// OBS tap, health telemetry. See ADR-0003 for the concurrency contract.
#pragma once

#include <atomic>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#include "../audio_core/json.h"
#include "../audio_core/reclaimer.h"
#include "../audio_core/spsc_ring.h"
#include "../device_backends/device.h"
#include "../dsp/kweight.h"
#include "../measurement/analysis.h"
#include "../recording/recorder.h"
#include "../routing/console_graph.h"
#include "../routing/snapshot.h"

namespace udac {

struct EngineEvent {
  uint64_t ts = 0;
  std::string level;  // info | warn | error
  std::string msg;
};

struct IntelSuggestion {
  uint64_t id = 0;
  std::string kind;  // band | broadband | channel
  std::vector<uint32_t> bands;
  std::string channelId, channelName;
  double cutDb = 0.0;
  uint64_t ts = 0;
};

struct EngineStatsSnap {
  uint32_t sampleRate = 0;
  double baseLatencyMs = 0.0;
  double outputLatencyMs = 0.0;
  std::string state;
  uint32_t nodeCount = 0;
  uint64_t xruns = 0;
  uint64_t callbackTotal = 0;
  double stabilityPct = -1.0;
};

struct EngineHealthSnap {
  bool running = false;
  std::string device;
  uint64_t cbCount = 0;
  double cbLastMs = 0.0;
  double cbAvgMs = 0.0;
  double cbMaxMs = 0.0;
  double cbDeadlineMs = 0.0;
  double pctOfDeadlineMax = 0.0;
  uint64_t xruns = 0;
  uint64_t cmdDrops = 0;
  uint64_t recorderDrops = 0;
  uint64_t rtViolations = 0;
  uint64_t scrubbedSamples = 0;
  double roomIntegratedLufs = -120.0;
  double streamIntegratedLufs = -120.0;
  double feedbackPeakHz = 0.0;
  double feedbackPeakRisk = 0.0;
};

struct ChannelIntelSnap {
  std::string id;
  std::string name;
  std::string phase;
  bool engaged = false;
  bool clip = false;
  double gainDb = 0.0;
  double suggestedDb = 0.0;
  double rmsDb = -120.0;
  double peakDb = -120.0;
};

struct IntelStatusSnap {
  bool running = false;
  double lastEventTs = 0.0;
  IntelligenceCfg cfg;
  std::vector<ChannelIntelSnap> channels;
  double masterSlowDb = -120.0;
  double masterFastPeakDb = -120.0;
  double masterLimiterGrDb = 0.0;
  double masterAgcDb = 0.0;
  std::string masterAgcPhase;
  double driveSlowDb = -120.0;
  double driveQuasiPeakDb = -120.0;
  bool stress = false;
  bool stressActive = false;
  bool clip = false;
  uint32_t clipEvents10s = 0;
  double guardTrimDb = 0.0;
  double suggestedMasterDb = 0.0;
  std::array<double, kGeqBands> bandEnergyDb{};
  std::array<double, kGeqBands> guardCuts{};
  std::array<uint32_t, kGeqBands> strikes{};
  std::vector<IntelSuggestion> suggestions;
};

class Engine {
 public:
  Engine();
  ~Engine();
  Engine(const Engine&) = delete;
  Engine& operator=(const Engine&) = delete;

  // ---- Lifecycle ----
  bool start(const std::string& deviceId, uint32_t sampleRate, uint32_t bufferFrames,
             std::string& err);
  void stop();
  bool isRunning() const { return running_.load(std::memory_order_relaxed); }

  // ---- Control (all from the daemon/FFI/native-UI thread; serialized by apiMutex) ----
  bool applyConfig(const Json& j, std::string& err);
  bool applyChannel(const std::string& id, const Json& j, std::string& err);
  // Zero-JSON typed C++ control API for in-process native UI.
  bool applyConfigStruct(const ConsoleConfig& cfg, std::string& err);
  bool applyChannelStruct(const std::string& id, const ChannelParams& p, std::string& err);
  bool applyBusStruct(const std::string& id, const BusParams& b, std::string& err);
  bool applyMasterStruct(const MasterParams& m, std::string& err);
  bool applyGeqStruct(const std::string& id, const GeqCfg& g, std::string& err);
  ConsoleConfig readConfigSnapshot();
  // Channel removal (protocol v1 applyChannel with a null payload).
  bool removeChannel(const std::string& id, std::string& err);
  std::string snapshotJson();
  bool assignInput(const std::string& chId, const std::string& endpointId, std::string& err);
  bool closeInput(const std::string& chId, std::string& err);
  bool loadFile(const std::string& chId, const std::string& path, std::string& err);
  std::string devicesJson();
  bool setMonitorSink(const std::string& deviceId, std::string& err);
  bool setMonitorSource(const std::string& sourceId, std::string& err);
  bool setMonitorMuted(bool muted);
  bool setMonitorLevelDb(double db);
  bool setObsTap(bool on);
  bool recordStart(const std::string& path, std::string& err);
  void recordStop();
  bool isRecording() const { return recorder_.active(); }
  bool applySuggestion(uint64_t id);
  void dismissSuggestion(uint64_t id);
  void resetGuard();

  // ---- Reads ----
  bool readMeters(MeterFrame& out) { return analysis_.meterPub().load(out); }
  bool readSpectrumPod(SpectrumPod& out) const { return analysis_.loadSpectrum(out); }
  bool readGuardPod(GuardPod& out) const { return analysis_.loadGuard(out); }
  bool readSpectrum(int target, std::vector<uint8_t>& bytes, double& binHz);
  EngineStatsSnap readStats();
  EngineHealthSnap readHealth();
  IntelStatusSnap readIntelStatus();
  std::vector<EngineEvent> readEvents(uint32_t limit = 50);
  std::string activeDeviceId();
  bool monitorMuted();
  double monitorLevelDb();
  std::string statsJson();
  std::string healthJson();
  std::string intelStatusJson();
  std::string eventsJson(uint32_t limit);
  std::string traceJson(const std::string& chId);
  size_t obsDrain(float* dst, size_t maxFrames);
  uint32_t sampleRate() const { return deviceInfo_.sampleRate; }

  // ---- Offline deterministic render (CLI/tests; no device thread) ----
  bool offlineRender(double seconds, const std::string& outWavPath, std::string& err);

  // Test/bench access.
  ConsoleGraph& graph() { return graph_; }
  const ConsoleConfig& config() const { return cfg_; }
  Recorder& recorder() { return recorder_; }

  void log(const std::string& level, const std::string& msg);
  static std::string enumerateDevicesStatic();

 private:
  struct LevelerState {
    bool engaged = false;
    double gainDb = 0.0, slowDb = -120.0, fastPeakDb = -120.0, slowPeakDb = -120.0;
    double belowSince = 0.0, gateSince = 0.0, clipUntil = 0.0, hotSince = 0.0;
    std::string phase = "idle";
    bool clip = false;
    double suggestedDb = 0.0;
    double rmsDb = -120.0, peakDb = -120.0;
  };
  struct MasterIntel {
    double slowDb = -120.0, fastPeakDb = -120.0, limiterGrDb = 0.0;
    double agcDb = 0.0;
    std::string agcPhase = "idle";
    double driveSlowDb = -120.0, driveQuasiPeakDb = -120.0;
    bool stress = false, stressActive = false, clip = false;
    double stressSince = 0.0, lastEventTs = 0.0, lastStrikeTs = 0.0;
    uint32_t clipEvents10s = 0;
    double guardTrimDb = 0.0;
    double suggestedMasterDb = 0.0;
    std::vector<double> recentEvents;  // wall seconds of events
    std::array<double, kGeqBands> guardCuts{};
    std::array<uint32_t, kGeqBands> strikes{};
  };

  void audioCallback(const float* const* in, float** out, uint32_t frames);
  void setMonitorSourceInternal(const std::string& sourceId);
  void intelTick(double dt, uint64_t nowNs);
  void enqueueCmd(const Cmd& c);
  void drainGraveyard();
  void syncGeqCurves();
  void rebuildAll();
  void rebuildBuses();
  void rebuildChannels();
  void rebuildMaster();
  void rebuildCrossover();
  void rebuildOutputs();
  void rebuildBroadcast();
  void applyChannelParams(const ChannelParams& p, uint32_t slot);
  void diffChannel(const ChannelParams& oldP, const ChannelParams& newP, uint32_t slot);
  bool removeChannelLocked(const std::string& id, std::string& err);
  void applyAllInitialParams();
  GeqCurveHolder* curveById(const std::string& id);
  void publishCurve(const std::string& id, const std::array<double, kGeqBands>& programmed,
                    const std::array<double, kGeqBands>& guard, double tau, bool structuralNote);
  void publishMasterGuardCurve(double tau);
  bool soloActive() const;
  int channelSlot(const std::string& id) const;
  void levelerStep(LevelerState& st, const IntelligenceCfg& ic, double rmsDb, double peakDb,
                   double manualDb, bool autoMode, bool isMaster);
  void drainCmds();
  void stopInternal();
  uint64_t retireDeadline() const;
  void retireNode(std::function<void()> fn);
  void tickReclaimer();
  std::string activeDeviceId_;
  std::mutex lifecycleMutex_;  // outer lock for start/stop thread teardown
  std::mutex apiMutex_;        // global lock order: lifecycleMutex_ -> apiMutex_ -> intelMutex_
  bool configLoaded_ = false;  // first applyConfig uses parse defaults as baseline
  bool monitorMuted_ = false;
  double monitorLevelDb_ = -0.92;
  std::unordered_map<std::string, std::shared_ptr<const WavData>> loadedFiles_;

  ConsoleGraph graph_;
  ConsoleConfig cfg_;
  std::unique_ptr<IDevice> device_;
  StreamInfo deviceInfo_;
  RenderCtx ctx_;
  TestSources test_;
  SpscRing<Cmd> cmds_;
  // Retired command payloads (audio-thread producer, control consumer).
  // Capacity is strictly larger than cmds_ so a full command-queue burst of
  // payload-carrying commands can never overflow it while the consumer runs.
  SpscRing<Cmd> graveyard_;
  Reclaimer reclaimer_;
  Recorder recorder_;
  AnalysisEngine analysis_;
  LoudnessMeter roomLoud_, streamLoud_;
  SpscFloatRing obsRing_;
  std::atomic<bool> obsTapOn_{false};

  std::thread supervisorThread_, analysisThread_;
  std::atomic<bool> running_{false};
  std::atomic<bool> threadsRun_{false};
  std::string lastDeviceError_;  // analysis-thread only (dedup for event log)

  // Telemetry & RCU quiescent-state epochs (reader threads release, reclaimer acquires).
  std::atomic<uint64_t> cbCount_{0}, cbXruns_{0}, cbTotal_{0};
  std::atomic<uint64_t> audioEpoch_{0}, bgEpoch_{0}, supEpoch_{0};
  std::atomic<uint64_t> lastDurNs_{0}, maxDurNs_{0}, sumDurNs_{0};
  std::atomic<uint64_t> cmdDrops_{0};
  std::atomic<uint64_t> lastArrivalNs_{0};
  std::atomic<uint64_t> scrubbedSamples_{0};
  uint64_t periodNs_ = 0;

  // Events.
  std::mutex eventsMutex_;
  std::deque<EngineEvent> events_;

  // Intelligence supervisor state.
  std::mutex intelMutex_;
  std::vector<LevelerState> levelers_;
  LevelerState masterAgcState_;
  std::vector<float> agcWin_;
  std::atomic<size_t> chIdCount_{0};
  MasterIntel master_;
  std::vector<IntelSuggestion> suggestions_;
  uint64_t nextSuggestionId_ = 1;
  double lastPhaseLog_ = 0.0;

  // Sat/ceiling curve cache (control side).
  std::string satChar_;
  double satDriveDb_ = -1.0;
  std::vector<float> satCurve_, ceilSoft_, ceilIdentity_;
};

}  // namespace udac
