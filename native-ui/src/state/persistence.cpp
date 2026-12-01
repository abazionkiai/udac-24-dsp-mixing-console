#include "state/persistence.h"

#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <fstream>
#include <random>
#include <sstream>

#include "audio_core/json.h"
#include "sqlite3.h"
#include "state/audio_math.h"

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <shlobj.h>
#endif

namespace udac::ui {

std::filesystem::path GetUdacUserDataRoot() {
  if (const char* overrideDir = std::getenv("UDAC_USER_DATA_DIR"); overrideDir && overrideDir[0]) {
    return std::filesystem::path(overrideDir);
  }
#if defined(_WIN32)
  PWSTR path = nullptr;
  if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_RoamingAppData, 0, nullptr, &path)) && path) {
    std::filesystem::path out(path);
    CoTaskMemFree(path);
    return out / "UDAC";
  }
  if (const char* appData = std::getenv("APPDATA"); appData && appData[0]) {
    return std::filesystem::path(appData) / "UDAC";
  }
  return std::filesystem::current_path() / "udac_data";
#else
  if (const char* xdg = std::getenv("XDG_DATA_HOME"); xdg && xdg[0]) {
    return std::filesystem::path(xdg) / "udac";
  }
  if (const char* home = std::getenv("HOME"); home && home[0]) {
    return std::filesystem::path(home) / ".local" / "share" / "udac";
  }
  return std::filesystem::current_path() / "udac_data";
#endif
}

PersistenceStore::~PersistenceStore() { close(); }

bool PersistenceStore::open(const std::filesystem::path& userDataRoot, std::string& err) {
  close();
  rootDir_       = userDataRoot;
  dbPath_        = rootDir_ / "db" / "udac.db";
  stateJsonPath_ = rootDir_ / "engine" / "state.json";
  recordingsDir_ = rootDir_ / "recordings";

  std::error_code ec;
  std::filesystem::create_directories(dbPath_.parent_path(), ec);
  std::filesystem::create_directories(stateJsonPath_.parent_path(), ec);
  std::filesystem::create_directories(recordingsDir_, ec);
  if (ec) {
    err = "Failed to create user data directories: " + ec.message();
    return false;
  }

  const std::string utf8Path = dbPath_.u8string().empty()
                                   ? dbPath_.string()
                                   : std::string(reinterpret_cast<const char*>(dbPath_.u8string().c_str()));
  if (sqlite3_open_v2(utf8Path.c_str(), &db_,
                      SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX,
                      nullptr) != SQLITE_OK) {
    err = db_ ? sqlite3_errmsg(db_) : "sqlite3_open_v2 failed";
    close();
    return false;
  }

  sqlite3_busy_timeout(db_, 3000);
  sqlite3_exec(db_, "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;", nullptr, nullptr, nullptr);

  if (!ensureSchema(err)) {
    close();
    return false;
  }
  ensureSeedData();
  return true;
}

void PersistenceStore::close() {
  if (db_) {
    sqlite3_exec(db_, "PRAGMA wal_checkpoint(TRUNCATE);", nullptr, nullptr, nullptr);
    sqlite3_close(db_);
    db_ = nullptr;
  }
}

bool PersistenceStore::ensureSchema(std::string& err) {
  // Exact column parity with prisma/schema.prisma so DB files interoperate seamlessly.
  const char* kDdl = R"SQL(
CREATE TABLE IF NOT EXISTS "Scene" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "category" TEXT NOT NULL DEFAULT 'user',
  "isLocked" BOOLEAN NOT NULL DEFAULT false,
  "graphRevision" INTEGER NOT NULL DEFAULT 1,
  "data" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS "EqPreset" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "category" TEXT NOT NULL DEFAULT 'user',
  "description" TEXT,
  "range" INTEGER NOT NULL DEFAULT 12,
  "bands" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS "EngineSession" (
  "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'main',
  "name" TEXT NOT NULL DEFAULT 'Default Session',
  "state" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS "SystemEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "level" TEXT NOT NULL DEFAULT 'info',
  "source" TEXT NOT NULL DEFAULT 'engine',
  "message" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
)SQL";
  char* msg = nullptr;
  if (sqlite3_exec(db_, kDdl, nullptr, nullptr, &msg) != SQLITE_OK) {
    err = msg ? msg : "Failed to initialize SQLite schema";
    if (msg) sqlite3_free(msg);
    return false;
  }
  return true;
}

void PersistenceStore::ensureSeedData() {
  int count = 0;
  sqlite3_stmt* st = nullptr;
  if (sqlite3_prepare_v2(db_, "SELECT COUNT(*) FROM \"EqPreset\" WHERE \"category\"='factory';",
                         -1, &st, nullptr) == SQLITE_OK) {
    if (sqlite3_step(st) == SQLITE_ROW) count = sqlite3_column_int(st, 0);
    sqlite3_finalize(st);
  }
  if (count > 0) return;

  sqlite3_exec(db_, "BEGIN IMMEDIATE;", nullptr, nullptr, nullptr);
  const char* ins =
      "INSERT INTO \"EqPreset\" (\"id\",\"name\",\"category\",\"description\",\"range\",\"bands\",\"createdAt\",\"updatedAt\") "
      "VALUES (?1,?2,'factory',?3,?4,?5,?6,?6);";
  if (sqlite3_prepare_v2(db_, ins, -1, &st, nullptr) == SQLITE_OK) {
    const std::string ts = nowIsoUtc();
    for (const auto& def : FactoryEqPresets()) {
      udac::Json arr = udac::Json::makeArr();
      for (double b : def.bands) arr.push(udac::Json::makeNum(b));
      const std::string bandsStr = arr.dump();
      const std::string id = makeId("eqf");
      sqlite3_reset(st);
      sqlite3_bind_text(st, 1, id.c_str(), -1, SQLITE_TRANSIENT);
      sqlite3_bind_text(st, 2, def.name, -1, SQLITE_TRANSIENT);
      sqlite3_bind_text(st, 3, def.description, -1, SQLITE_TRANSIENT);
      sqlite3_bind_int(st, 4, def.range);
      sqlite3_bind_text(st, 5, bandsStr.c_str(), -1, SQLITE_TRANSIENT);
      sqlite3_bind_text(st, 6, ts.c_str(), -1, SQLITE_TRANSIENT);
      sqlite3_step(st);
    }
    sqlite3_finalize(st);
  }
  sqlite3_exec(db_, "COMMIT;", nullptr, nullptr, nullptr);
  logSystemEvent("info", "system", "Console database initialized");
}

std::vector<SceneRecord> PersistenceStore::listScenes() {
  std::vector<SceneRecord> out;
  if (!db_) return out;
  const char* q =
      "SELECT \"id\",\"name\",COALESCE(\"description\",''),\"category\",\"isLocked\","
      "\"graphRevision\",\"data\",COALESCE(CAST(\"updatedAt\" AS TEXT),'') "
      "FROM \"Scene\" ORDER BY \"updatedAt\" DESC;";
  sqlite3_stmt* st = nullptr;
  if (sqlite3_prepare_v2(db_, q, -1, &st, nullptr) == SQLITE_OK) {
    while (sqlite3_step(st) == SQLITE_ROW) {
      SceneRecord r;
      auto txt = [&](int c) -> std::string {
        const auto* p = reinterpret_cast<const char*>(sqlite3_column_text(st, c));
        return p ? std::string(p) : std::string();
      };
      r.id            = txt(0);
      r.name          = txt(1);
      r.description   = txt(2);
      r.category      = txt(3);
      r.isLocked      = sqlite3_column_int(st, 4) != 0;
      r.graphRevision = sqlite3_column_int(st, 5);
      r.dataJson      = txt(6);
      r.updatedAt     = txt(7);
      out.push_back(std::move(r));
    }
    sqlite3_finalize(st);
  }
  return out;
}

bool PersistenceStore::saveScene(const std::string& name, const std::string& description,
                                 const std::string& dataJson, std::string& outId, std::string& err) {
  if (!db_) { err = "database not open"; return false; }
  if (name.empty() || name.size() > 80) { err = "scene name must be 1..80 chars"; return false; }
  outId = makeId("scn");
  const std::string ts = nowIsoUtc();
  const char* q =
      "INSERT INTO \"Scene\" (\"id\",\"name\",\"description\",\"category\",\"isLocked\",\"graphRevision\",\"data\",\"createdAt\",\"updatedAt\") "
      "VALUES (?1,?2,?3,'user',0,1,?4,?5,?5);";
  sqlite3_stmt* st = nullptr;
  if (sqlite3_prepare_v2(db_, q, -1, &st, nullptr) != SQLITE_OK) {
    err = sqlite3_errmsg(db_);
    return false;
  }
  sqlite3_bind_text(st, 1, outId.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(st, 2, name.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(st, 3, description.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(st, 4, dataJson.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(st, 5, ts.c_str(), -1, SQLITE_TRANSIENT);
  const int rc = sqlite3_step(st);
  sqlite3_finalize(st);
  if (rc != SQLITE_DONE) {
    err = sqlite3_errmsg(db_);
    return false;
  }
  return true;
}

bool PersistenceStore::deleteScene(const std::string& id, std::string& err) {
  if (!db_) { err = "database not open"; return false; }
  const char* q = "DELETE FROM \"Scene\" WHERE \"id\"=?1 AND \"isLocked\"=0 AND \"category\"!='factory';";
  sqlite3_stmt* st = nullptr;
  if (sqlite3_prepare_v2(db_, q, -1, &st, nullptr) != SQLITE_OK) {
    err = sqlite3_errmsg(db_);
    return false;
  }
  sqlite3_bind_text(st, 1, id.c_str(), -1, SQLITE_TRANSIENT);
  const int rc = sqlite3_step(st);
  sqlite3_finalize(st);
  if (rc != SQLITE_DONE) { err = sqlite3_errmsg(db_); return false; }
  if (sqlite3_changes(db_) == 0) { err = "scene not found or locked"; return false; }
  return true;
}

std::vector<EqPresetRecord> PersistenceStore::listEqPresets() {
  std::vector<EqPresetRecord> out;
  if (!db_) return out;
  const char* q =
      "SELECT \"id\",\"name\",\"category\",COALESCE(\"description\",''),\"range\",\"bands\" "
      "FROM \"EqPreset\" ORDER BY \"category\" ASC, \"name\" ASC;";
  sqlite3_stmt* st = nullptr;
  if (sqlite3_prepare_v2(db_, q, -1, &st, nullptr) == SQLITE_OK) {
    while (sqlite3_step(st) == SQLITE_ROW) {
      EqPresetRecord r;
      auto txt = [&](int c) -> std::string {
        const auto* p = reinterpret_cast<const char*>(sqlite3_column_text(st, c));
        return p ? std::string(p) : std::string();
      };
      r.id          = txt(0);
      r.name        = txt(1);
      r.category    = txt(2);
      r.description = txt(3);
      r.range       = sqlite3_column_int(st, 4) == 15 ? 15 : 12;
      const std::string bandsJson = txt(5);
      udac::Json j;
      std::string jerr;
      if (udac::Json::parse(bandsJson, j, jerr) && j.isArr()) {
        for (size_t i = 0; i < 31 && i < j.arr.size(); ++i) {
          r.bands[i] = j.arr[i].isNum() ? j.arr[i].number : 0.0;
        }
      }
      out.push_back(std::move(r));
    }
    sqlite3_finalize(st);
  }
  return out;
}

bool PersistenceStore::saveEqPreset(const std::string& name, const std::string& description,
                                    int range, const std::array<double, 31>& bands,
                                    std::string& outId, std::string& err) {
  if (!db_) { err = "database not open"; return false; }
  if (name.empty() || name.size() > 80) { err = "preset name must be 1..80 chars"; return false; }
  outId = makeId("eqp");
  const std::string ts = nowIsoUtc();
  udac::Json arr = udac::Json::makeArr();
  for (double b : bands) arr.push(udac::Json::makeNum(b));
  const std::string bandsStr = arr.dump();
  const char* q =
      "INSERT INTO \"EqPreset\" (\"id\",\"name\",\"category\",\"description\",\"range\",\"bands\",\"createdAt\",\"updatedAt\") "
      "VALUES (?1,?2,'user',?3,?4,?5,?6,?6);";
  sqlite3_stmt* st = nullptr;
  if (sqlite3_prepare_v2(db_, q, -1, &st, nullptr) != SQLITE_OK) {
    err = sqlite3_errmsg(db_);
    return false;
  }
  sqlite3_bind_text(st, 1, outId.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(st, 2, name.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(st, 3, description.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_int(st, 4, range == 15 ? 15 : 12);
  sqlite3_bind_text(st, 5, bandsStr.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(st, 6, ts.c_str(), -1, SQLITE_TRANSIENT);
  const int rc = sqlite3_step(st);
  sqlite3_finalize(st);
  if (rc != SQLITE_DONE) { err = sqlite3_errmsg(db_); return false; }
  return true;
}

bool PersistenceStore::deleteEqPreset(const std::string& id, std::string& err) {
  if (!db_) { err = "database not open"; return false; }
  const char* q = "DELETE FROM \"EqPreset\" WHERE \"id\"=?1 AND \"category\"!='factory';";
  sqlite3_stmt* st = nullptr;
  if (sqlite3_prepare_v2(db_, q, -1, &st, nullptr) != SQLITE_OK) {
    err = sqlite3_errmsg(db_);
    return false;
  }
  sqlite3_bind_text(st, 1, id.c_str(), -1, SQLITE_TRANSIENT);
  const int rc = sqlite3_step(st);
  sqlite3_finalize(st);
  if (rc != SQLITE_DONE) { err = sqlite3_errmsg(db_); return false; }
  if (sqlite3_changes(db_) == 0) { err = "preset not found or factory locked"; return false; }
  return true;
}

bool PersistenceStore::saveSession(const std::string& name, const std::string& stateJson,
                                   std::string& err) {
  if (!db_) { err = "database not open"; return false; }
  const std::string ts = nowIsoUtc();
  const char* q =
      "INSERT INTO \"EngineSession\" (\"id\",\"name\",\"state\",\"revision\",\"createdAt\",\"updatedAt\") "
      "VALUES ('main',?1,?2,1,?3,?3) "
      "ON CONFLICT(\"id\") DO UPDATE SET \"name\"=excluded.\"name\",\"state\"=excluded.\"state\","
      "\"revision\"=\"EngineSession\".\"revision\"+1,\"updatedAt\"=excluded.\"updatedAt\";";
  sqlite3_stmt* st = nullptr;
  if (sqlite3_prepare_v2(db_, q, -1, &st, nullptr) != SQLITE_OK) {
    err = sqlite3_errmsg(db_);
    return false;
  }
  sqlite3_bind_text(st, 1, name.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(st, 2, stateJson.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(st, 3, ts.c_str(), -1, SQLITE_TRANSIENT);
  const int rc = sqlite3_step(st);
  sqlite3_finalize(st);
  if (rc != SQLITE_DONE) { err = sqlite3_errmsg(db_); return false; }
  return true;
}

bool PersistenceStore::loadSession(std::string& outStateJson) {
  if (!db_) return false;
  sqlite3_stmt* st = nullptr;
  if (sqlite3_prepare_v2(db_, "SELECT \"state\" FROM \"EngineSession\" WHERE \"id\"='main';",
                         -1, &st, nullptr) != SQLITE_OK) return false;
  bool found = false;
  if (sqlite3_step(st) == SQLITE_ROW) {
    const auto* p = reinterpret_cast<const char*>(sqlite3_column_text(st, 0));
    if (p) { outStateJson = p; found = true; }
  }
  sqlite3_finalize(st);
  return found;
}

void PersistenceStore::logSystemEvent(const std::string& level, const std::string& source,
                                      const std::string& message) {
  if (!db_) return;
  const std::string id = makeId("evt");
  const std::string ts = nowIsoUtc();
  const char* q =
      "INSERT INTO \"SystemEvent\" (\"id\",\"level\",\"source\",\"message\",\"createdAt\") "
      "VALUES (?1,?2,?3,?4,?5);";
  sqlite3_stmt* st = nullptr;
  if (sqlite3_prepare_v2(db_, q, -1, &st, nullptr) == SQLITE_OK) {
    sqlite3_bind_text(st, 1, id.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(st, 2, level.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(st, 3, source.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(st, 4, message.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(st, 5, ts.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_step(st);
    sqlite3_finalize(st);
  }
}

bool PersistenceStore::loadEngineState(PersistedEngineState& out) {
  std::ifstream ifs(stateJsonPath_, std::ios::binary);
  if (!ifs.is_open()) return false;
  std::ostringstream ss;
  ss << ifs.rdbuf();
  udac::Json j;
  std::string err;
  if (!udac::Json::parse(ss.str(), j, err) || !j.isObj()) return false;

  if (const udac::Json* cfgJ = j.get("config"); cfgJ && cfgJ->isObj()) {
    // v2 schema: { device, sampleRate, bufferFrames, config }
    if (const udac::Json* d = j.get("device"); d && d->isStr()) out.deviceId = d->str;
    if (const udac::Json* r = j.get("sampleRate"); r && r->isNum()) out.sampleRate = static_cast<uint32_t>(r->number);
    if (const udac::Json* b = j.get("bufferFrames"); b && b->isNum()) out.bufferFrames = static_cast<uint32_t>(b->number);
    out.hasConfig = udac::parseConsoleConfig(*cfgJ, out.config, err);
    return out.hasConfig;
  }
  // v1 fallback: bare ConsoleConfig
  out.hasConfig = udac::parseConsoleConfig(j, out.config, err);
  return out.hasConfig;
}

bool PersistenceStore::saveEngineState(const PersistedEngineState& st, std::string& err) {
  udac::Json root = udac::Json::makeObj();
  root.set("device", udac::Json::makeStr(st.deviceId));
  root.set("sampleRate", udac::Json::makeNum(static_cast<double>(st.sampleRate)));
  root.set("bufferFrames", udac::Json::makeNum(static_cast<double>(st.bufferFrames)));
  root.set("config", udac::serializeConsoleConfig(st.config));

  const auto tmpPath = stateJsonPath_.string() + ".tmp";
  {
    std::ofstream ofs(tmpPath, std::ios::binary | std::ios::trunc);
    if (!ofs.is_open()) { err = "unable to open state.json.tmp for write"; return false; }
    const std::string serialized = root.dump();
    ofs.write(serialized.data(), static_cast<std::streamsize>(serialized.size()));
    if (!ofs.good()) { err = "failed writing state.json.tmp"; return false; }
  }
  std::error_code ec;
  std::filesystem::rename(tmpPath, stateJsonPath_, ec);
  if (ec) {
    // Windows rename fails if target exists; remove then rename.
    std::filesystem::remove(stateJsonPath_, ec);
    ec.clear();
    std::filesystem::rename(tmpPath, stateJsonPath_, ec);
    if (ec) { err = "failed replacing state.json: " + ec.message(); return false; }
  }
  return true;
}

std::filesystem::path PersistenceStore::makeRecordingPath() const {
  auto now = std::chrono::system_clock::now();
  std::time_t tt = std::chrono::system_clock::to_time_t(now);
  std::tm tm{};
#if defined(_WIN32)
  gmtime_s(&tm, &tt);
#else
  gmtime_r(&tt, &tm);
#endif
  char buf[64];
  std::snprintf(buf, sizeof(buf), "udac-%04d-%02d-%02dT%02d-%02d-%02dZ.wav",
                tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday,
                tm.tm_hour, tm.tm_min, tm.tm_sec);
  return recordingsDir_ / buf;
}

std::string PersistenceStore::makeId(const char* prefix) {
  static std::atomic<uint64_t> counter{1};
  static thread_local std::mt19937_64 rng{std::random_device{}()};
  const uint64_t c = counter.fetch_add(1, std::memory_order_relaxed);
  const uint64_t r = rng();
  char buf[64];
  std::snprintf(buf, sizeof(buf), "%s_%llx_%llx", prefix,
                static_cast<unsigned long long>(c),
                static_cast<unsigned long long>(r & 0xFFFFFFFFull));
  return buf;
}

std::string PersistenceStore::nowIsoUtc() {
  auto now = std::chrono::system_clock::now();
  std::time_t tt = std::chrono::system_clock::to_time_t(now);
  std::tm tm{};
#if defined(_WIN32)
  gmtime_s(&tm, &tt);
#else
  gmtime_r(&tt, &tm);
#endif
  char buf[32];
  std::snprintf(buf, sizeof(buf), "%04d-%02d-%02dT%02d:%02d:%02dZ",
                tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday,
                tm.tm_hour, tm.tm_min, tm.tm_sec);
  return buf;
}

}  // namespace udac::ui
