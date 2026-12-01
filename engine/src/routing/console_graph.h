// The console signal graph: faithful port of the legacy Web Audio topology
// (ADR-0005) on native RT rules (ADR-0003).
//
// Concurrency model:
//  - The audio thread owns all DSP state mutation. Parameter changes travel
//    through a wait-free SPSC command queue (Cmd) and are applied at quantum
//    boundaries.
//  - Structural changes (add/remove/rebuild of channels, crossover, outputs,
//    patch chains) build fresh objects on the control thread and swap atomic
//    slot pointers; retired objects are freed by the Reclaimer after a grace
//    period. No live object is ever mutated off-thread; no live object is
//    cloned (rebuilds reset DSP state, exactly like the legacy rebuilds).
//  - Cross-thread scalars (AGC targets, GR readbacks) are atomics.
#pragma once

#include <array>
#include <atomic>
#include <memory>
#include <vector>

#include "../audio_core/atomic_snapshot.h"
#include "../audio_core/essentials.h"
#include "../audio_core/param_smoother.h"
#include "../audio_core/reclaimer.h"
#include "../audio_core/spsc_ring.h"
#include "../audio_core/wav.h"
#include "../dsp/biquad.h"
#include "../dsp/delay_line.h"
#include "../dsp/dynamics.h"
#include "../dsp/generators.h"
#include "../dsp/kweight.h"
#include "../dsp/panner.h"
#include "../dsp/shaper.h"
#include "snapshot.h"

namespace udac {

// ---- Constants (verbatim from engine.ts) -------------------------------------
inline constexpr double kClassLoadHzMic = 28000.0;
inline constexpr double kClassLoadHzLine = 32000.0;
inline constexpr double kClassLoadHzDi = 15000.0;
inline constexpr double kDiPrimaryL = 260.0;   // henries
inline constexpr double kDiSatA = 0.25;
inline constexpr int kDiNotchCount = 7;
inline constexpr double kDiNotchQ = 12.0;
// passive: gnd -18 / lift -30 ; active: gnd -6 / lift -24 (dB)
inline constexpr double kDiNotchDb[2][2] = {{-18.0, -30.0}, {-6.0, -24.0}};
inline constexpr double kDiInputZ[2] = {140000.0, 1000000.0};  // passive, active
inline constexpr double kCeilingKnee = 0.6;
inline constexpr size_t kSatCurveN = 1024;
inline constexpr size_t kCeilingCurveN = 4096;
inline constexpr int kCompLookaheadMs = 6;

// GEQ ISO 1/3-octave centres.
inline constexpr double kGeqBandFreqs[kGeqBands] = {
    20,    25,    31.5,  40,    50,    63,    80,    100,   125,   160,
    200,   250,   315,   400,   500,   630,   800,   1000,  1250,  1600,
    2000,  2500,  3150,  4000,  5000,  6300,  8000,  10000, 12500, 16000, 20000};
inline constexpr double kGeqQ = 4.318;

// ---- Tap ring (AnalyserNode-style window, audio-writer / analysis-reader) ----
// Elements are std::atomic<float> accessed with relaxed ordering so concurrent
// analysis reads and audio overwrites are 100% C++20 data-race-free (TSan-clean)
// with zero extra instructions on x86-64/ARM64.
struct TapRing {
  std::unique_ptr<std::atomic<float>[]> buf;
  size_t cap = 0;
  std::atomic<size_t> pos{0};
  TapRing() = default;
  TapRing(TapRing&& o) noexcept
      : buf(std::move(o.buf)), cap(o.cap), pos(o.pos.load(std::memory_order_relaxed)) {
    o.cap = 0;
  }
  TapRing& operator=(TapRing&& o) noexcept {
    buf = std::move(o.buf);
    cap = o.cap;
    o.cap = 0;
    pos.store(o.pos.load(std::memory_order_relaxed), std::memory_order_relaxed);
    return *this;
  }
  void init(size_t n) {
    cap = n;
    buf = n > 0 ? std::make_unique<std::atomic<float>[]>(n) : nullptr;
    for (size_t i = 0; i < n; ++i) buf[i].store(0.0f, std::memory_order_relaxed);
    pos.store(0, std::memory_order_relaxed);
  }
  inline void push(const float* x, uint32_t n) {
    const size_t N = cap;
    if (N == 0 || !buf) return;
    size_t p = pos.load(std::memory_order_relaxed);
    for (uint32_t i = 0; i < n; ++i) {
      buf[p].store(x[i], std::memory_order_relaxed);
      p = (p + 1) % N;
    }
    pos.store(p, std::memory_order_release);
  }
  // Copy the most recent n samples (n <= N) in chronological order.
  void copyLastN(float* dst, size_t n) const {
    const size_t N = cap;
    if (N == 0 || n == 0 || !buf) return;
    if (n > N) n = N;
    const size_t p = pos.load(std::memory_order_acquire);
    const size_t start = (p + N - n) % N;
    for (size_t i = 0; i < n; ++i) {
      dst[i] = buf[(start + i) % N].load(std::memory_order_relaxed);
    }
  }
  size_t size() const { return cap; }
};

// ---- GEQ ---------------------------------------------------------------------
// Curve snapshot: programmed bands + guard cuts + the smoothing tau for this
// change. Immutable, atomically swapped, retired via Reclaimer.
struct GeqCurveSnap {
  std::array<double, kGeqBands> programmed{};
  std::array<double, kGeqBands> guardCuts{};
  double tau = 0.015;
  bool bypass = false;
};

// Shared curve holder: one per rack instance; every insert of the instance
// reads the current snapshot (legacy shared-instance semantics, without the
// multi-destination signal-summing bug - each insert has private DSP state).
struct GeqCurveHolder {
  std::string id;
  std::atomic<const GeqCurveSnap*> snap{nullptr};
  std::atomic<bool> bypass{false};
  ~GeqCurveHolder() { delete snap.load(std::memory_order_relaxed); }
};

// One GEQ insert (private DSP state, shared curve).
struct GeqInsert {
  std::array<Smoother, kGeqBands> gains;
  Smoother bypassGain;
  double lastTau = -1.0;
  void prepare(double sr, const GeqCurveHolder* curve);
  // Process one sample pair: 31 series peaking bands + true bypass crossfade.
  // (Legacy summed wet+dry on bypass, doubling the level; the native engine
  // implements the intended hard bypass crossfade - documented fix #3.)
  inline void process(float& l, float& r) {
    const float bp = static_cast<float>(bypassGain.next());
    const uint32_t mask = activeMask_;
    if (mask == 0 || bp >= 0.99999f) return;
    const float inL = l, inR = r;
    float wl = l, wr = r;
    for (uint32_t m = mask; m != 0; m &= (m - 1)) {
      // Clear lowest set bit; only evaluate active/settling bands (0..30).
      uint32_t i = 0;
      uint32_t bit = m & (~m + 1u);
      while ((bit >>= 1) != 0) ++i;
      wl = runBiquad(bandCoeffs_[i], stateL_[i], wl);
      wr = runBiquad(bandCoeffs_[i], stateR_[i], wr);
    }
    l = wl * (1.0f - bp) + inL * bp;
    r = wr * (1.0f - bp) + inR * bp;
  }
  // Coefficients are recomputed per quantum from the smoothed gain values.
  uint32_t activeMask_ = 0;
  std::array<BiquadCoeffs, kGeqBands> bandCoeffs_{};
  std::array<std::pair<double, double>, kGeqBands> stateL_{}, stateR_{};  // TDF2 s1,s2
  static inline float runBiquad(const BiquadCoeffs& c, std::pair<double, double>& s, float xf) {
    const double x = static_cast<double>(xf);
    const double y = c.b0 * x + s.first;
    s.first = c.b1 * x - c.a1 * y + s.second;
    s.second = c.b2 * x - c.a2 * y;
    return static_cast<float>(y);
  }
  void stepQuantum(double sr, const GeqCurveHolder* curve);
};

// ---- Sources -----------------------------------------------------------------
struct SourceRef {
  enum class Kind { None, Main, Bus, Band, Sub, Thru, Pfl } kind = Kind::None;
  uint32_t index = 0;  // bus slot / band index / channel slot
};

// ---- Channel strip -----------------------------------------------------------
struct ChannelRt {
  std::string id;
  uint32_t slot = 0;
  SourceType source = SourceType::Open;
  int liveEndpoint = -1;                      // device input channel, -1 none
  std::shared_ptr<const std::vector<float>> loopBuf;  // pink/white/sweep
  LoopSource loop;
  SineSource sine;
  std::shared_ptr<const WavData> file;        // decoded file (looped)
  size_t filePos = 0;
  bool humOn = false;
  const std::vector<float>* humBuf = nullptr;  // borrowed from TestBuffers
  size_t humPos = 0;

  // Preamp / DI (per channel of a possibly-stereo strip).
  BiquadStereo classLoad;
  Smoother classLoadF, classLoadQ;
  Smoother instMakeup;
  Smoother diPadGain;
  BiquadStereo diDc;
  Smoother diDcF;
  WaveShaper diSat[2];
  std::shared_ptr<const std::vector<float>> diSatCurve;  // constant x - 0.25x^3
  Smoother diSatWet, diSatDry;
  std::array<BiquadStereo, kDiNotchCount> diNotch;
  Smoother diNotchGain;
  double diNotchFreq[kDiNotchCount] = {};
  Smoother thruGain, humGain;
  Smoother srcGain, trimGain;
  WaveShaper sat[2];
  std::atomic<const std::vector<float>*> satCurve{nullptr};
  Smoother satWet, satDry;
  Smoother polGain;
  DynamicsCompressor clip;
  Smoother clipWet, clipDry;

  DelayLine delayMono;      // (reserved)
  StereoDelayLine delay;
  BiquadStereo hpf, lpf;
  Smoother hpfF, lpfF;
  Smoother agcGain;                           // level-harmonizer gain (τ 0.08)
  std::atomic<double> agcTargetDb{0.0};

  GeqInsert geq;                              // channel insert (bypassed without curve)
  const GeqCurveHolder* geqCurve = nullptr;   // borrowed

  // PEQ: 8 bands, 1-2 cascaded biquad sections each (tilt = shelf pair).
  // peqCode carries the wire-stable type code (PeqType order, snapshot.h).
  std::array<BiquadStereo, kMaxPeqBands * 2> peq;
  std::array<Smoother, kMaxPeqBands> peqF, peqQ, peqG;
  std::array<uint32_t, kMaxPeqBands> peqCode{};
  std::array<bool, kMaxPeqBands> peqDirty{true, true, true, true, true, true, true, true};
  uint32_t peqActiveMask = 0;
  uint32_t silentQuanta = 0;
  bool filtersInit = false;

  DynamicsCompressor comp;
  Smoother compWet, compDry, compMakeup;
  Smoother fader;
  StereoPanner panner;
  Smoother mainGain;

  struct Send {
    uint32_t busSlot = 0;
    Smoother gain;
  };
  std::vector<Send> sends;  // built at build time (structural)

  TapRing winIn, winOut, winDrive;
  bool stereoFile = false;
  // satCurve is the only owned heap object on the strip: it is swapped in
  // from the command queue and must be freed when the strip is destroyed
  // (control thread, via the Reclaimer or Engine::stop).
  ~ChannelRt();
};

// ---- Bus / master / crossover / outputs / broadcast ---------------------------
struct BusRt {
  std::string id, name;
  GeqInsert geq;
  const GeqCurveHolder* geqCurve = nullptr;
  Smoother fader;
  TapRing win;
};

struct MasterRt {
  GeqInsert geq;
  const GeqCurveHolder* geqCurve = nullptr;
  Smoother masterAgc, guardTrim;
  DynamicsCompressor limiter;
  Smoother limWet, limDry;
  WaveShaper ceiling[2];
  std::atomic<const std::vector<float>*> ceilingCurve{nullptr};
  Smoother outGain;
  SourceRef monitor;
  Smoother monitorGain;
  double monitorLevelTarget = 0.902;  // dbToGain(-0.92 dB), audio-owned
  std::atomic<bool> monitorMuted{false};
  // Supervisor-driven live targets (control writes, audio folds per quantum).
  std::atomic<double> masterAgcTargetDb{0.0};
  std::atomic<double> guardTrimTargetDb{0.0};
  std::atomic<double> guardTrimTau{0.06};
  TapRing preEq, guard, master, masterL, masterR;
  uint32_t silentQuanta = 0;
};

struct BandRt {
  std::vector<BiquadStereo> hp, lp;  // LR cascades
  Smoother gain, pol;
  StereoDelayLine delay;
  TapRing win;
};
struct SubRt {
  std::vector<BiquadStereo> rumble, lpf;
  DynamicsCompressor limiter;  // excursion
  Smoother gain, pol;
  DelayLine delay;
  TapRing win;
  std::atomic<double> grDb{0.0};
};
struct CrossoverRt {
  bool enabled = false;
  std::vector<BandRt> bands;
  bool subEnabled = false;
  SubRt sub;
  GeqInsert inputEq;
  const GeqCurveHolder* inputEqCurve = nullptr;
};

struct PatchRt {
  std::string kind;  // eq | delay | gain | limiter
  GeqInsert eq;
  const GeqCurveHolder* eqCurve = nullptr;
  StereoDelayLine delay;
  Smoother gain;
  DynamicsCompressor limiter;
  Smoother wet, dry;
};
struct OutputRt {
  std::string id, name, srcRaw;
  SourceRef src;
  std::vector<PatchRt> chain;
  Smoother gain, pol;
  StereoDelayLine delay;
  TapRing win;
  int hwChannel = -1;  // device output pair start; -1 = meters only
};

struct BroadcastRt {
  BiquadStereo lowCut, presence;
  Smoother lowCutF, presenceG;  // per-quantum coefficient refresh
  DynamicsCompressor comp, limiter;
  StereoDelayLine avDelay;
  Smoother dry, wet, stereo, mono;
  TapRing streamWin;
  std::atomic<double> grDb{0.0};
  bool built = false;
  bool filtersInit = false;
  uint32_t silentQuanta = 0;
};

// ---- Graph --------------------------------------------------------------------
struct TestSources {
  TestBuffers buffers;
  std::shared_ptr<const std::vector<float>> pink, white, sweep, hum50, hum60;
};

struct ConsoleGraph {
  double sampleRate = 48000.0;
  TestSources* test = nullptr;                       // fixed at start
  std::atomic<ChannelRt*> channels[kMaxChannels]{};
  std::atomic<BusRt*> buses[kMaxBuses]{};
  std::atomic<MasterRt*> master{nullptr};
  std::atomic<CrossoverRt*> crossover{nullptr};
  std::atomic<OutputRt*> outputs[kMaxOutputs]{};
  std::atomic<BroadcastRt*> broadcast{nullptr};
  // rack curve holders, indexed by config order (control side owns the vector)
  std::vector<std::unique_ptr<GeqCurveHolder>> curves;
};

// ---- Render context (per-callback scratch, preallocated) ----------------------
struct RenderCtx {
  std::vector<float> scratchPool;
  const float* in[kMaxChannels] = {};  // device input planar (borrowed)
  float* out[kMaxOutputs] = {};    // device output planar (borrowed)
  float* busAcc[kMaxBuses][2] = {};
  float* busOut[kMaxBuses][2] = {};
  float* mainOut[2] = {};
  float* xoverFeed[2] = {};
  float* bandOut[kMaxCrossoverWays][2] = {};
  float* subOut[2] = {};
  float* monOut[2] = {};
  float* streamOut[2] = {};
  float* pfl[kMaxChannels][2] = {};
  float* thru[kMaxChannels] = {};
  float* chScratch[8] = {};        // strip working buffers
  float* tmpA = nullptr;           // generic scratch
  float* tmpB = nullptr;
  void init();
};

// ---- Command queue -------------------------------------------------------------
struct Cmd {
  enum class K : uint8_t {
    // Channel params (a = channel slot, b = aux index)
    ChGain,        // srcGain composed target (level+pad, 0 when inactive)
    ChClassLoad,   // x=freqTarget y=qTarget z=makeupTarget
    ChDi,          // x=padTarget y=dcFreqTarget z=notchGainDbTarget
    ChDiSat,       // x=wet y=dry
    ChThru,        // x=target
    ChHum,         // x=on(0/1)
    ChSatWetDry,   // x=wet y=dry
    ChSatCurve,    // p=curve ptr
    ChTrim,        // x=target(gain)
    ChPol,         // x=target(±1)
    ChClipWetDry,  // x=wet y=dry
    ChCompParams,  // p=CompParams pod
    ChCompWetDry,  // x=wet y=dry
    ChCompMakeup,  // x=target
    ChFader,       // x=gain target (mute/solo applied)
    ChPan,         // x=pan
    ChMain,        // x=mainGain target
    ChSend,        // b=busSlot x=gain target
    ChDelay,       // x=seconds target
    ChHpf,         // x=freq target
    ChLpf,         // x=freq target
    ChPeq,         // b=band | typeCode<<8, x=freq y=q z=gain
    ChSine,        // x=freq Hz
    // (Supervisor AGC/guard targets cross as atomics on the RT objects,
    // not commands - see MasterRt/ChannelRt fields.)
    // Bus
    BusFader,      // a=busSlot x=gain
    // Master
    MstLimiter,    // p=CompParams pod, x=wet y=dry
    MstOut,        // x=gain
    MonGain,       // x=target
    MonMute,       // x=0/1
    MonSrc,        // x=kind enum, y=index
    // Crossover params
    XbGain,        // a=band x=target
    XbPol,         // a=band x=±1
    XbDelay,       // a=band x=sec
    SubGain,       // x=target
    SubPol,        // x=±1
    SubDelay,      // x=sec
    SubLimThresh,  // x=db
    // Broadcast
    BcParams,      // p=BroadcastPod
    BcAvDelay,     // x=sec
    // Outputs (a=output slot)
    OutStage,      // x=gain y=delaySec z=pol
    OutModule,     // b=module index; p=ModulePod (delay/gain/limiter params)
    // Structural swaps happen through direct atomic slot stores on the
    // control thread with Reclaimer retirement (rebuild* paths), not through
    // the command queue.
  };
  K k = K::ChGain;
  uint32_t a = 0, b = 0;
  double x = 0, y = 0, z = 0;
  const void* p = nullptr;
};

// Payload ownership (ADR-0003):
//  - ChSatCurve / ChCompParams / MstLimiter / BcParams / OutModule carry a
//    heap payload allocated by the control thread. The audio thread applies
//    (or swaps) it and hands the retired pointer to the graveyard ring; a
//    control-side thread deletes it. If the command is dropped because the
//    command queue is full, the control thread deletes the payload inline.
//  - All other kinds carry no owned payload (p == nullptr or borrowed).
// disposeCmdPayload frees a payload by command kind. Control/analysis
// thread ONLY (never the audio thread).
void disposeCmdPayload(const Cmd& c);

// Pods carried by pointer (control-allocated, Reclaimer-freed).
struct CompParamsPod {
  CompParams params;
};
struct BroadcastPod {
  BroadcastDspParams p;
};
struct ModulePod {
  double gainDb = 0, delaySec = 0, thresholdDb = -6;
  bool bypass = false;
};

// ---- Builders (control side) ---------------------------------------------------
struct BuildEnv {
  double sr;
  const TestSources* test;
  ConsoleGraph* graph;
  Reclaimer* reclaimer;
  const std::vector<BusParams>* buses;
};

ChannelRt* buildChannel(const ChannelParams& p, const BuildEnv& env, uint32_t slot,
                        const GeqCurveHolder* curve);
BusRt* buildBus(const BusParams& p, const BuildEnv& env, const GeqCurveHolder* curve);
MasterRt* buildMaster(const MasterParams& p, const BuildEnv& env, const GeqCurveHolder* curve,
                      bool softCeiling);
CrossoverRt* buildCrossover(const CrossoverParams& x, const BuildEnv& env);
OutputRt* buildOutput(const OutputCfg& o, const BuildEnv& env,
                      const std::vector<std::unique_ptr<GeqCurveHolder>>& curves);
BroadcastRt* buildBroadcast(const BroadcastDspParams& b, const BuildEnv& env);

// RLC pickup solver (physics-exact port of engine.ts computeInstLoad).
struct InstLoad {
  double f0 = 28000.0, q = 0.7071, peakDb = 0.0, makeupDb = 0.0;
};
InstLoad computeInstLoad(Pickup pickup, double cablePf, double zIn);

// ---- PEQ band design (wire-code level) ----------------------------------------
// Number of valid wire type codes (== PeqType count in snapshot.h).
inline constexpr uint32_t kPeqTypeCount = 9;
// Section count for a wire type code (0 = unknown code; 2 = tilt shelf pair).
int peqSectionCount(uint32_t code);
// Designs the 1-2 biquad sections for a band from its wire type code and
// smoothed parameters. Writes up to 2 coefficient sets; returns the count.
// Tilt = lowshelf(-g/2) + highshelf(+g/2) at the pivot frequency: flat at
// the pivot, +/- g/2 dB at the extremes, exactly g dB total tilt.
int designPeqSections(uint32_t code, double freq, double q, double gainDb, double sr,
                      BiquadCoeffs out[2]);

// Apply one command to a graph (audio thread at block boundary; also used
// by the offline renderer without concurrency).
// Audio-thread command application. Retired payloads (and payloads that could
// not be applied because their target was rebuilt away) are pushed onto the
// graveyard ring; a control-side thread drains it with disposeCmdPayload.
// The graveyard must be strictly larger than the command ring so a full
// command-queue burst can never overflow it.
void applyCmdToGraph(ConsoleGraph& g, SpscRing<Cmd>& graveyard, const Cmd& c);

// Audio-side quantum processing.
void processQuantum(ConsoleGraph& g, RenderCtx& ctx, uint32_t frames);

// Meter frame published to control/analysis.
struct MeterFrame {
  uint64_t tNanos = 0;
  uint32_t nCh = 0, nBus = 0, nBands = 0, nOut = 0;
  double chIn[kMaxChannels][2] = {};
  double chOut[kMaxChannels][2] = {};
  double chDrive[kMaxChannels][2] = {};
  double chGr[kMaxChannels] = {};
  double chClip[kMaxChannels] = {};
  double busLv[kMaxBuses][2] = {};
  double bandLv[kMaxCrossoverWays][2] = {};
  double subLv[2] = {};
  double subGr = 0.0;
  double masterLv[2] = {};
  double masterLR[2][2] = {};  // L, R
  double outLv[kMaxOutputs][2] = {};
  double streamLv[2] = {};
  double roomLufs = -120.0, streamLufs = -120.0;
  double roomTp = -120.0, streamTp = -120.0;
  double masterGr = 0.0;
};

// Config validation (defense in depth beyond the store sanitizer).
std::string validateConfig(const ConsoleConfig& c);

}  // namespace udac
