#pragma once

#include <array>
#include <cstdint>
#include <filesystem>
#include <string>
#include <vector>

#include "routing/snapshot.h"

struct sqlite3;

namespace udac::ui {

struct SceneRecord {
  std::string id;
  std::string name;
  std::string description;
  std::string category = "user";
  bool isLocked = false;
  int graphRevision = 1;
  std::string dataJson;
  std::string updatedAt;
};

struct EqPresetRecord {
  std::string id;
  std::string name;
  std::string category = "user";
  std::string description;
  int range = 12;
  std::array<double, 31> bands{};
};

struct PersistedEngineState {
  std::string deviceId;
  uint32_t sampleRate = 48000;
  uint32_t bufferFrames = 256;
  bool hasConfig = false;
  udac::ConsoleConfig config;
};

std::filesystem::path GetUdacUserDataRoot();

// Native SQLite3 persistence 100% compatible with Prisma's Scene/EqPreset/EngineSession/SystemEvent schema,
// plus engined-compatible state.json v2 boot auto-restore.
class PersistenceStore {
 public:
  PersistenceStore() = default;
  ~PersistenceStore();
  PersistenceStore(const PersistenceStore&) = delete;
  PersistenceStore& operator=(const PersistenceStore&) = delete;

  bool open(const std::filesystem::path& userDataRoot, std::string& err);
  void close();
  bool isOpen() const { return db_ != nullptr; }

  const std::filesystem::path& dbPath() const { return dbPath_; }
  const std::filesystem::path& stateJsonPath() const { return stateJsonPath_; }
  const std::filesystem::path& recordingsDir() const { return recordingsDir_; }

  // Scenes
  std::vector<SceneRecord> listScenes();
  bool saveScene(const std::string& name, const std::string& description,
                 const std::string& dataJson, std::string& outId, std::string& err);
  bool deleteScene(const std::string& id, std::string& err);

  // 31-Band EQ Presets
  std::vector<EqPresetRecord> listEqPresets();
  bool saveEqPreset(const std::string& name, const std::string& description,
                    int range, const std::array<double, 31>& bands,
                    std::string& outId, std::string& err);
  bool deleteEqPreset(const std::string& id, std::string& err);

  // Session autosave (EngineSession id="main")
  bool saveSession(const std::string& name, const std::string& stateJson, std::string& err);
  bool loadSession(std::string& outStateJson);

  // SystemEvent audit log
  void logSystemEvent(const std::string& level, const std::string& source,
                      const std::string& message);

  // Engine v2 state.json persistence (compatible with engined)
  bool loadEngineState(PersistedEngineState& out);
  bool saveEngineState(const PersistedEngineState& st, std::string& err);

  // Timestamped recording path under recordingsDir()
  std::filesystem::path makeRecordingPath() const;

 private:
  bool ensureSchema(std::string& err);
  void ensureSeedData();
  static std::string makeId(const char* prefix);
  static std::string nowIsoUtc();

  sqlite3* db_ = nullptr;
  std::filesystem::path rootDir_;
  std::filesystem::path dbPath_;
  std::filesystem::path stateJsonPath_;
  std::filesystem::path recordingsDir_;
};

}  // namespace udac::ui
