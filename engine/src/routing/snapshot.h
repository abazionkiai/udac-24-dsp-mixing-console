// The serializable console configuration - an exact mirror of the web store's
// ConsoleConfig (camelCase JSON contract, ADR-0002/0005). Parsing applies the
// LEGACY ENGINE clamp set; the store sanitizer remains the stricter outer
// layer, exactly as before.
#pragma once

#include <array>
#include <optional>
#include <string>
#include <vector>

#include "../audio_core/essentials.h"
#include "../audio_core/json.h"
#include "../dsp/biquad.h"

namespace udac {

enum class SourceType { Open, Live, Pink, White, Sine, Sweep, File };
enum class InputClass { Mic, Line, Di };
enum class Pickup { Single, Humbucker, Bass, Active, Flat };
enum class DriveChar { Tube, Tape, Trans };
enum class DiType { Passive, Active };
// Wire-stable PEQ type order (codes == enum values; the graph's command
// encoder and decoder both rely on this order — see console_graph.h).
enum class PeqType { Peaking, LowShelf, HighShelf, Notch, LowPass, HighPass, Bandpass, Allpass, Tilt };
enum class AgcResponse { Slow, Standard, Fast };
enum class PatchKind { Eq, Delay, Gain, Limiter };

struct PeqBand {
  bool on = false;
  PeqType type = PeqType::Peaking;
  double freq = 100.0, gain = 0.0, q = 1.0;
};
struct CompState {
  bool on = false;
  double threshold = -18.0, ratio = 3.0, attack = 0.01, release = 0.18, knee = 6.0, makeup = 0.0;
};

struct ChannelParams {
  std::string id, name;
  SourceType source = SourceType::Open;
  double sourceLevel = -12.0;
  double sineFreq = 1000.0;
  bool hasFile = false;
  std::string inputDeviceId;  // native capture endpoint id ("" = none)
  bool pad = false, phantom48 = false;
  double driveDb = 0.0;
  InputClass inputClass = InputClass::Mic;
  double instZ = 1000000.0;
  Pickup instPickup = Pickup::Single;
  double instCablePf = 300.0;
  bool diOn = false;
  DiType diType = DiType::Passive;
  double diPadDb = 0.0;
  bool diLift = true;
  double diMainsHz = 50.0;
  bool diThruOn = false, diHumTest = false;
  DriveChar driveChar = DriveChar::Tube;
  bool clipGuard = false;
  double trim = 0.0;
  bool polarity = false;
  double delayMs = 0.0;
  bool hpfOn = false; double hpfFreq = 100.0;
  bool lpfOn = false; double lpfFreq = 16000.0;
  bool peqOn = true;
  std::array<PeqBand, kMaxPeqBands> peqBands{};
  bool compOn = false;
  CompState comp;
  std::string geqInstanceId;  // "" = no insert
  double fader = 0.0, pan = 0.0;
  bool mute = false, solo = false;
  std::vector<std::pair<std::string, double>> sends;      // busId -> dB
  std::vector<std::pair<std::string, bool>> sendOns;      // busId -> on
  bool mainOn = true;
  std::string color;
};

struct BusParams {
  std::string id = "MAIN", name;
  double fader = 0.0;
  bool mute = false;
  std::string geqInstanceId;  // "" = no insert
};

struct GeqCfg {
  std::string id, name;
  std::array<double, 31> bands{};  // programmed dB
  int range = 12;
  bool bypass = false;
};

struct SubParams {
  bool enabled = false;
  double freq = 80.0;
  int slope = 24;
  double gain = 0.0;
  bool polarity = false;
  double delayMs = 0.0;
  bool rumbleOn = true;
  double rumbleHz = 25.0;
  bool redirect = false;
  bool limiterOn = true;
  double limiterDb = -6.0;
};

struct CrossoverParams {
  bool enabled = false;
  int ways = 3;
  std::vector<double> points{110.0, 1200.0};
  int slope = 24;
  std::vector<double> bandGains;      // per band dB
  std::vector<bool> bandPolarity;     // per band
  std::vector<double> bandDelays;     // per band ms
  SubParams sub;
  std::string inputEqId;  // "" = direct feed
};

struct MasterParams {
  std::string monitorSource = "MAIN";
  bool limiterOn = true;
  double limiterCeiling = -2.0;
  double outGain = -6.0;
  std::string masterGeqId;
};

struct PatchModule {
  std::string id, kind = "gain", eqId;  // kind: eq|delay|gain|limiter
  double gainDb = 0.0, delayMs = 0.0, thresholdDb = -6.0;
  bool bypass = false;
};

struct OutputCfg {
  std::string id, name, source = "MAIN";
  std::vector<PatchModule> chain;
  double gain = 0.0;
  bool mute = false;
  double delayMs = 0.0;
  bool invert = false;
  std::string hwDeviceId;  // "" = meters only
};

struct IntelligenceCfg {
  bool enabled = true;
  std::string mode = "auto";  // auto | manual
  bool agcOn = true;
  double agcTargetDb = -18.0, agcCeilingDb = -6.0, agcDeadbandDb = 2.0;
  std::string agcResponse = "standard";
  double agcMaxBoostDb = 24.0, agcMaxCutDb = 12.0;
  std::vector<std::string> agcExcluded;
  bool masterAgcOn = false;
  bool guardOn = true;
  double guardStressDb = 5.0, guardStepDb = 3.0, guardMaxCutDb = 18.0, guardReleaseMs = 3000.0;
  bool softCeilingOn = true;
  std::vector<std::pair<std::string, double>> manualChannelGain;
};

struct BroadcastDspParams {
  bool enabled = true;
  double targetLufs = -14.0;
  double speechCompThresholdDb = -20.0, speechCompRatio = 2.5;
  double limiterCeilingDb = -1.0;
  double lowCutHz = 90.0, presenceBoostDb = 1.5;
  bool monoSum = false;
  double avSyncOffsetMs = 0.0;
};

struct ConsoleConfig {
  std::vector<ChannelParams> channels;
  std::vector<BusParams> buses;
  std::vector<GeqCfg> geqInstances;
  CrossoverParams crossover;
  MasterParams master;
  std::vector<OutputCfg> outputs;
  IntelligenceCfg intelligence;
  BroadcastDspParams broadcastDsp;
  std::string activeSceneName;
};

// JSON codec. Parse fills defaults for missing members and clamps to the
// legacy engine ranges; unknown fields are ignored (forward compatibility).
bool parseConsoleConfig(const Json& j, ConsoleConfig& out, std::string& err);
Json serializeConsoleConfig(const ConsoleConfig& c);

// Wire names for PEQ band types ("peaking", "lowshelf", ..., "tilt").
const char* peqBandTypeName(PeqType t);

// Single-channel apply (the hot path): parses a ChannelParams JSON object.
bool parseChannelParams(const Json& j, ChannelParams& out, std::string& err);
Json serializeChannelParams(const ChannelParams& c);

}  // namespace udac
