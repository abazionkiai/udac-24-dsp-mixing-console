#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <string>

#include "state/console_state.h"
#include "state/persistence.h"

#define CHECK(cond, msg)                                                      \
  do {                                                                        \
    if (!(cond)) {                                                            \
      std::fprintf(stderr, "FAIL [%s:%d]: %s\n", __FILE__, __LINE__, (msg));  \
      std::exit(1);                                                           \
    }                                                                         \
  } while (0)

int main() {
  using namespace udac::ui;
  namespace fs = std::filesystem;

  const fs::path tmpRoot = fs::temp_directory_path() / "udac_native_ui_test_persist";
  std::error_code ec;
  fs::remove_all(tmpRoot, ec);

  // 1. Fresh DB creation + 10 factory EQ presets + CRUD round-trip
  {
    PersistenceStore store;
    std::string err;
    CHECK(store.open(tmpRoot, err), ("open fresh DB: " + err).c_str());

    const auto presets = store.listEqPresets();
    CHECK(presets.size() == 10, "seeded exactly 10 factory EqPresets");

    // Factory preset deletion must be refused
    CHECK(!store.deleteEqPreset(presets[0].id, err), "cannot delete factory EqPreset");

    // User EQ preset CRUD
    std::array<double, 31> customBands{};
    customBands[10] = 4.5;
    customBands[20] = -3.0;
    std::string pid;
    CHECK(store.saveEqPreset("My Vocal Curve", "Test", 15, customBands, pid, err),
          ("saveEqPreset: " + err).c_str());
    const auto presets2 = store.listEqPresets();
    CHECK(presets2.size() == 11, "11 presets after user save");
    CHECK(store.deleteEqPreset(pid, err), "delete user EqPreset");
    CHECK(store.listEqPresets().size() == 10, "back to 10 presets");

    // Scene CRUD
    const auto cfg = ConsoleState::makeDefaultConfig();
    const std::string dataJson = udac::serializeConsoleConfig(cfg).dump();
    std::string sid;
    CHECK(store.saveScene("Sunday Service", "Sanctuary mix", dataJson, sid, err),
          ("saveScene: " + err).c_str());
    const auto scenes = store.listScenes();
    CHECK(scenes.size() == 1 && scenes[0].name == "Sunday Service", "scene persisted");
    CHECK(store.deleteScene(sid, err), "delete user scene");
    CHECK(store.listScenes().empty(), "scene deleted");

    // EngineSession upsert
    CHECK(store.saveSession("Main Session", dataJson, err), ("saveSession: " + err).c_str());
    std::string loadedSession;
    CHECK(store.loadSession(loadedSession) && loadedSession == dataJson, "session round-trip");

    // state.json v2 atomic write & reload
    PersistedEngineState stOut;
    stOut.deviceId = "virtual";
    stOut.sampleRate = 48000;
    stOut.bufferFrames = 256;
    stOut.hasConfig = true;
    stOut.config = cfg;
    stOut.config.master.outGain = -4.25;
    CHECK(store.saveEngineState(stOut, err), ("saveEngineState: " + err).c_str());

    PersistedEngineState stIn;
    CHECK(store.loadEngineState(stIn) && stIn.hasConfig, "loadEngineState v2");
    CHECK(stIn.deviceId == "virtual" && stIn.sampleRate == 48000 && stIn.bufferFrames == 256,
          "state.json metadata intact");
    CHECK(std::abs(stIn.config.master.outGain - (-4.25)) < 1e-6, "state.json config intact");
  }

  // 2. Verify reopen idempotency (does not duplicate factory presets)
  {
    PersistenceStore store2;
    std::string err;
    CHECK(store2.open(tmpRoot, err), "reopen existing DB");
    CHECK(store2.listEqPresets().size() == 10, "factory presets remain exactly 10 on reopen");
  }

  fs::remove_all(tmpRoot, ec);
  std::printf("test_ui_persistence: ALL CHECKS PASSED\n");
  return 0;
}
