#pragma once

#include <array>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

#include "app/frame_scheduler.h"
#include "app/theme.h"
#include "engine/engine.h"
#include "imgui.h"
#include "state/persistence.h"

namespace udac::ui {

enum class WorkspaceId : uint8_t {
  Overview = 0,
  Console,
  Channel,
  Geq,
  Dynamics,
  Intelligence,
  Restore,
  Routing,
  Crossover,
  Analyzer,
  Outputs,
  Devices,
  Obs,
  Scenes,
  Hardware,
  Count
};

struct WorkspaceMeta {
  WorkspaceId id;
  const char* shortLabel;
  const char* fullTitle;
  const char* badge;
  bool phase1Ready;
};

const std::array<WorkspaceMeta, static_cast<size_t>(WorkspaceId::Count)>& AllWorkspaces();

// Central single-process console state holding the in-process C++20 Engine,
// native SQLite3 persistence, lock-free telemetry snapshots, and UI state.
class ConsoleState {
 public:
  ConsoleState();
  ~ConsoleState();

  bool initialize(const std::filesystem::path& userDataRoot, bool autoStartAudio, std::string& err);
  void shutdown();

  // Called once per frame / wake probe on main thread
  void pollTelemetry(double nowSec, bool fullRefresh);
  void tickPersistence(double nowSec);

  // Maximum instantaneous linear level across active meters (feeds Zero-Heat scheduler)
  double maxMeterLinear() const { return maxMeterLinear_; }

  // Direct zero-JSON engine mutations
  void commitChannel(size_t index);
  void commitChannelById(const std::string& id);
  void commitBus(size_t index);
  void commitMaster();
  void commitGeq(size_t index);
  void commitFullConfig();

  // Console operations
  void addChannel();
  void removeChannel(const std::string& id);
  void refreshDevices();
  bool startEngine(const std::string& deviceId, uint32_t sampleRate, uint32_t bufferFrames);
  void stopEngine();
  void toggleEngine();
  void toggleRecording();
  void muteAll(bool on);
  void clearSolo();
  void flatMainEq();
  void toggleMonitorMute();
  void setMonitorSource(const std::string& src);
  bool loadWavIntoChannel(const std::string& chId, const std::string& filePath);

  // SQLite Scenes & EQ Presets
  void refreshDbCaches();
  bool saveCurrentScene(const std::string& name, const std::string& desc = "");
  bool recallScene(const SceneRecord& rec);
  bool deleteScene(const std::string& id);
  bool saveCurrentGeqPreset(const std::string& name, const std::string& desc = "");
  void applyEqPreset(const EqPresetRecord& preset);

  // Convenience lookups
  ChannelParams* selectedChannel();
  ChannelParams* boundPreampChannel();  // pinnedTo if valid, else selectedChannel
  int channelIndexById(const std::string& id) const;
  GeqCfg* selectedGeq();
  int geqIndexById(const std::string& id) const;

  static ConsoleConfig makeDefaultConfig();

  // Owned engine & persistence
  udac::Engine engine;
  PersistenceStore db;
  FrameScheduler scheduler;
  FontSet fonts;

  // Canonical config & UI selection
  udac::ConsoleConfig cfg;
  WorkspaceId activeWorkspace = WorkspaceId::Overview;
  std::string selectedChannelId;
  std::string preampPinnedTo;
  std::string selectedGeqId;
  std::string selectedDeviceId;
  uint32_t requestedRate = 48000;
  uint32_t requestedBuffer = 256;
  bool allMuted = false;

  // Live hardware & lock-free telemetry snapshots
  std::vector<udac::DeviceInfo> devices;
  udac::MeterFrame meters{};
  udac::SpectrumPod spectrum{};
  udac::GuardPod guard{};
  bool hasMeters = false;
  bool hasSpectrum = false;
  bool hasGuard = false;
  udac::EngineStatsSnap stats{};
  udac::EngineHealthSnap health{};
  udac::IntelStatusSnap intel{};
  std::vector<udac::EngineEvent> events;

  // Rolling latency history for Overview sparkline
  std::array<float, 64> latencyHistory{};
  size_t latencyHistPos = 0;

  // Cached DB lists
  std::vector<SceneRecord> scenes;
  std::vector<EqPresetRecord> eqPresets;

  // Status feedback
  std::string statusBanner;
  std::string lastRecordingPath;
  std::string gpuBackendName = "Direct3D 11";

  // Platform callbacks wired by main.cpp (keeps core decoupled & unit-testable)
  std::function<ImTextureID(uint32_t slot, int w, int h, const uint8_t* rgba)> uploadTexture;
  std::function<void(const std::string& chId)> requestOpenWavFile;
  std::function<void(const std::string& folderPath)> requestOpenFolder;

 private:
  void scheduleStateSave();
  void flushStateSave();
  void ensureSelectionsValid();

  double lastSlowPollSec_ = -10.0;
  double maxMeterLinear_  = 0.0;
  bool stateDirty_        = false;
  double stateDirtyAtSec_ = 0.0;
  double lastNowSec_      = 0.0;
};

}  // namespace udac::ui
