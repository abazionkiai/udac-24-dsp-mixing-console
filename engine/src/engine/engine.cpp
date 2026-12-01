#include "engine.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <cstring>

#include "../audio_core/denormal.h"
#include "../audio_core/rt_guard.h"
#include "../audio_core/wav.h"
#include "../device_backends/virtual_device.h"

namespace udac {

namespace {
double pickupRForDcImpl(Pickup p) {
  switch (p) {
    case Pickup::Humbucker: return 8000.0;
    case Pickup::Bass: return 10000.0;
    case Pickup::Active: return 500.0;
    default: return 6000.0;  // single / flat
  }
}
}  // namespace

// ============================================================================
// Construction / lifecycle
// ============================================================================

Engine::Engine() {
  cfg_.crossover = CrossoverParams{};
  levelers_.resize(kMaxChannels);
  // Command + graveyard rings exist from construction so applyConfig can be
  // called BEFORE start() (cold config staging): the staged commands are
  // consumed by the first audio callbacks. Previously the uninitialized ring
  // silently dropped every initial parameter (and leaked payload pointers).
  // 8192 commands absorbs a worst-case full-graph param burst (64 channels
  // x ~26 commands + buses/outputs) several times over; the graveyard is
  // strictly larger than the command ring (full-burst invariant: every
  // payload command can retire at most one graveyard entry).
  cmds_.init(8192);
  graveyard_.init(16384);
}

Engine::~Engine() { stop(); }

void Engine::log(const std::string& level, const std::string& msg) {
  std::lock_guard<std::mutex> lock(eventsMutex_);
  events_.push_back({nowMillisWall(), level, msg});
  while (events_.size() > 200) events_.pop_front();
}

uint64_t Engine::retireDeadline() const {
  // Grace period must comfortably exceed the analysis thread (30 ms),
  // supervisor thread (40 ms), and worst-case audio callback jitter.
  constexpr uint64_t kMinGraceNs = 250000000ull;  // 250 ms
  return nowNanos() + std::max<uint64_t>(3 * periodNs_, kMinGraceNs);
}

void Engine::retireNode(std::function<void()> fn) {
  if (!running_.load(std::memory_order_acquire)) {
    reclaimer_.retire(0, 0, 0, 0, std::move(fn));
    return;
  }
  const uint64_t needA = audioEpoch_.load(std::memory_order_seq_cst) + 2;
  const uint64_t needB = bgEpoch_.load(std::memory_order_seq_cst) + 2;
  const uint64_t needS = supEpoch_.load(std::memory_order_seq_cst) + 2;
  reclaimer_.retire(retireDeadline(), needA, needB, needS, std::move(fn));
}

void Engine::tickReclaimer() {
  if (!running_.load(std::memory_order_acquire)) {
    reclaimer_.flushAll();
    return;
  }
  const uint64_t curA = audioEpoch_.load(std::memory_order_acquire);
  const uint64_t curB = bgEpoch_.load(std::memory_order_acquire);
  const uint64_t curS = supEpoch_.load(std::memory_order_acquire);
  reclaimer_.tick(nowNanos(), curA, curB, curS);
}

bool Engine::start(const std::string& deviceId, uint32_t sampleRate, uint32_t bufferFrames,
                   std::string& err) {
  std::lock_guard<std::mutex> lifeLock(lifecycleMutex_);
  // Stop any existing stream and join background threads BEFORE locking
  // apiMutex_, avoiding self-deadlock with supervisorThread_::intelTick().
  if (running_.load(std::memory_order_acquire) || device_) stopInternal();

  std::lock_guard<std::mutex> lock(apiMutex_);
  enableFtzDaz();

  // Reset per-run telemetry so restarting doesn't carry stale timestamps/xruns.
  cbCount_.store(0, std::memory_order_relaxed);
  cbXruns_.store(0, std::memory_order_relaxed);
  cbTotal_.store(0, std::memory_order_relaxed);
  lastDurNs_.store(0, std::memory_order_relaxed);
  maxDurNs_.store(0, std::memory_order_relaxed);
  sumDurNs_.store(0, std::memory_order_relaxed);
  lastArrivalNs_.store(0, std::memory_order_relaxed);
  scrubbedSamples_.store(0, std::memory_order_relaxed);
  lastDeviceError_.clear();

  // ---- Device ----
  StreamConfig sc;
  sc.sampleRate = sampleRate ? sampleRate : kDefaultRate;
  sc.bufferFrames = bufferFrames ? bufferFrames : 256;
  sc.inChannels = 2;
  sc.outChannels = 8;
  // Empty device id = the platform default output (spec: `start` "defaults
  // to the default output"): first backend device flagged default+output,
  // falling back to the always-present virtual device.
  std::string resolvedDevice = deviceId;
  if (resolvedDevice.empty()) {
    for (const auto& d : enumerateAllDevices()) {
      if (d.isDefault && d.isOutput && !d.loopback) {
        resolvedDevice = d.id;
        break;
      }
    }
  }
  auto backends = createBackends();
  for (auto& b : backends) {
    for (const auto& info : b->enumerate()) {
      if (!resolvedDevice.empty() && info.id == resolvedDevice) {
        device_ = b->open(info.id, sc, err);
        if (!device_) return false;
        activeDeviceId_ = info.id;
        break;
      }
    }
    if (device_) break;
  }
  if (!device_) {
    if (!resolvedDevice.empty()) {
      // Explicit device requested but not openable/found: surface it, then
      // fall back to the virtual device (logged, per ADR-0004).
      log("warn", "requested device not openable: " + resolvedDevice +
                      (err.empty() ? "" : " (" + err + ")") +
                      "; fell back to virtual device");
    } else {
      log("info", "no platform default output device; using virtual device");
    }
    VirtualDevice* v = new VirtualDevice();
    if (!v->open(sc, err)) {
      delete v;
      return false;
    }
    device_.reset(v);
    activeDeviceId_ = "virtual";
  }
  deviceInfo_ = device_->info();
  periodNs_ = static_cast<uint64_t>(1e9 * static_cast<double>(deviceInfo_.bufferFrames) /
                                    static_cast<double>(deviceInfo_.sampleRate));

  // ---- Graph ----
  graph_.sampleRate = deviceInfo_.sampleRate;
  graph_.test = &test_;
  test_.buffers.build(deviceInfo_.sampleRate, 0x9E3779B97F4A7C15ull);
  auto mk = [&](const std::vector<float>& v) {
    return std::make_shared<const std::vector<float>>(v);
  };
  test_.pink = mk(test_.buffers.pink);
  test_.white = mk(test_.buffers.white);
  test_.sweep = mk(test_.buffers.sweep);
  test_.hum50 = mk(test_.buffers.hum50);
  test_.hum60 = mk(test_.buffers.hum60);
  ctx_.init();

  // Curves, slots and initial params.
  {
    std::lock_guard<std::mutex> il(intelMutex_);
    levelers_.assign(kMaxChannels, LevelerState{});
    master_ = MasterIntel{};
    suggestions_.clear();
  }
  syncGeqCurves();
  rebuildAll();
  applyAllInitialParams();
  tickReclaimer();

  roomLoud_.prepare(deviceInfo_.sampleRate, 2);
  streamLoud_.prepare(deviceInfo_.sampleRate, 2);
  analysis_.init(deviceInfo_.sampleRate, &graph_, &roomLoud_, &streamLoud_);
  analysis_.reset();
  if (!obsRing_.init(1u << 17)) {  // ~1.4 s stereo at 48k
    obsRing_.init(1u << 16);
  }
  recorder_.stop();

  // ---- Device stream ----
  if (!device_->start([this](const float* const* in, float** out, uint32_t frames) {
        audioCallback(in, out, frames);
      }, err)) {
    device_.reset();
    deviceInfo_ = StreamInfo{};
    return false;
  }

  // ---- Threads ----
  threadsRun_.store(true, std::memory_order_release);
  running_.store(true, std::memory_order_release);
  analysisThread_ = std::thread([this] {
    uint64_t last = nowNanos();
    while (threadsRun_.load(std::memory_order_relaxed)) {
      std::this_thread::sleep_for(std::chrono::milliseconds(30));
      const uint64_t now = nowNanos();
      analysis_.tick(now);
      bgEpoch_.fetch_add(1, std::memory_order_release);
      tickReclaimer();
      drainGraveyard();
      // Surface mid-stream device failures (pulled endpoint, invalidated
      // exclusive session) into the event log exactly once.
      if (device_) {
        const std::string de = device_->lastError();
        if (!de.empty() && de != lastDeviceError_) {
          lastDeviceError_ = de;
          log("error", de);
        }
      }
      last = now;
      (void)last;
    }
  });
  supervisorThread_ = std::thread([this] {
    const auto start = std::chrono::steady_clock::now();
    while (threadsRun_.load(std::memory_order_relaxed)) {
      std::this_thread::sleep_for(std::chrono::milliseconds(40));
      const auto now = std::chrono::steady_clock::now();
      const double dt = 0.04;
      (void)now;
      intelTick(dt, nowNanos());
      supEpoch_.fetch_add(1, std::memory_order_release);
      (void)start;
    }
  });

  log("info", "engine started: " + activeDeviceId_ + " @" +
                  std::to_string(deviceInfo_.sampleRate) + " Hz, " +
                  std::to_string(deviceInfo_.bufferFrames) + " frames, " +
                  std::to_string(deviceInfo_.outChannels) + " outs");
  return true;
}

void Engine::stop() {
  std::lock_guard<std::mutex> lifeLock(lifecycleMutex_);
  stopInternal();
}

void Engine::stopInternal() {
  // Phase 1: stop device and join background threads WITHOUT holding apiMutex_
  // so supervisorThread_ / analysisThread_ can exit without deadlocking.
  threadsRun_.store(false, std::memory_order_release);
  running_.store(false, std::memory_order_release);
  if (device_) device_->stop();
  if (analysisThread_.joinable()) analysisThread_.join();
  if (supervisorThread_.joinable()) supervisorThread_.join();
  recorder_.stop();

  // Phase 2: all background/audio threads are joined — safe to tear down graph.
  std::lock_guard<std::mutex> lock(apiMutex_);
  {
    Cmd c;
    while (cmds_.pop(c)) disposeCmdPayload(c);
    drainGraveyard();
    reclaimer_.flushAll();
  }
  if (device_) {
    device_.reset();
    deviceInfo_ = StreamInfo{};
  }
  for (uint32_t i = 0; i < kMaxChannels; ++i) {
    ChannelRt* c = graph_.channels[i].load(std::memory_order_relaxed);
    graph_.channels[i].store(nullptr, std::memory_order_relaxed);
    delete c;
  }
  for (uint32_t i = 0; i < kMaxBuses; ++i) {
    BusRt* b = graph_.buses[i].load(std::memory_order_relaxed);
    graph_.buses[i].store(nullptr, std::memory_order_relaxed);
    delete b;
  }
  MasterRt* m = graph_.master.exchange(nullptr, std::memory_order_relaxed);
  delete m;
  CrossoverRt* x = graph_.crossover.exchange(nullptr, std::memory_order_relaxed);
  delete x;
  for (uint32_t i = 0; i < kMaxOutputs; ++i) {
    OutputRt* o = graph_.outputs[i].load(std::memory_order_relaxed);
    graph_.outputs[i].store(nullptr, std::memory_order_relaxed);
    delete o;
  }
  BroadcastRt* bc = graph_.broadcast.exchange(nullptr, std::memory_order_relaxed);
  delete bc;
  graph_.curves.clear();
  log("info", "engine stopped");
}

// ============================================================================
// Audio callback
// ============================================================================

void Engine::audioCallback(const float* const* in, float** out, uint32_t frames) {
  thread_local bool ftzEnabled = false;
  if (!ftzEnabled) {
    enableFtzDaz();
    ftzEnabled = true;
  }
  rt::RtScope scope;
  const uint64_t t0 = nowNanos();
  const uint64_t now = t0;
  // CPU-probe-parity xrun detection: inter-arrival > 1.75x period.
  const uint64_t prev = lastArrivalNs_.exchange(now, std::memory_order_relaxed);
  if (prev != 0) {
    cbTotal_.fetch_add(1, std::memory_order_relaxed);
    if (now - prev > periodNs_ + periodNs_ / 2 + periodNs_ / 4) {  // 1.75x
      cbXruns_.fetch_add(1, std::memory_order_relaxed);
    }
  }

  drainCmds();
  if (out) {
    for (uint32_t i = 0; i < deviceInfo_.outChannels; ++i) {
      if (out[i]) std::memset(out[i], 0, frames * sizeof(float));
    }
  }
  for (uint32_t i = 0; i < deviceInfo_.inChannels; ++i) {
    ctx_.in[i] = in ? in[i] : nullptr;
  }

  float tmpObs[kQuantum * 2];
  uint32_t off = 0;
  while (off < frames) {
    const uint32_t n = std::min<uint32_t>(kQuantum, frames - off);
    for (uint32_t i = 0; i < deviceInfo_.inChannels; ++i) {
      ctx_.in[i] = in && in[i] ? in[i] + off : nullptr;
    }
    for (uint32_t i = 0; i < deviceInfo_.outChannels; ++i) {
      ctx_.out[i] = out && out[i] ? out[i] + off : nullptr;
    }
    processQuantum(graph_, ctx_, n);
    // NaN/Inf scrubbing at master/stream boundaries (ADR-0003).
    const size_t bad = scrubBlock(ctx_.mainOut[0], n) + scrubBlock(ctx_.mainOut[1], n) +
                       scrubBlock(ctx_.streamOut[0], n) + scrubBlock(ctx_.streamOut[1], n) +
                       scrubBlock(ctx_.monOut[0], n) + scrubBlock(ctx_.monOut[1], n);
    if (bad > 0) scrubbedSamples_.fetch_add(bad, std::memory_order_relaxed);
    roomLoud_.process(ctx_.mainOut, 2, n);
    streamLoud_.process(ctx_.streamOut, 2, n);
    if (recorder_.active()) recorder_.push(ctx_.mainOut[0], ctx_.mainOut[1], n);
    if (obsTapOn_.load(std::memory_order_relaxed)) {
      for (uint32_t i = 0; i < n; ++i) {
        tmpObs[i * 2] = ctx_.streamOut[0][i];
        tmpObs[i * 2 + 1] = ctx_.streamOut[1][i];
      }
      obsRing_.push(tmpObs, n * 2);
    }
    // Monitor to device channels 0/1.
    MasterRt* m = graph_.master.load(std::memory_order_acquire);
    if (m && ctx_.out[0] && ctx_.out[1]) {
      for (uint32_t i = 0; i < n; ++i) {
        ctx_.out[0][i] += ctx_.monOut[0][i];
        ctx_.out[1][i] += ctx_.monOut[1][i];
      }
    }
    off += n;
  }

  const uint64_t dur = nowNanos() - t0;
  lastDurNs_.store(dur, std::memory_order_relaxed);
  sumDurNs_.fetch_add(dur, std::memory_order_relaxed);
  if (dur > maxDurNs_.load(std::memory_order_relaxed)) maxDurNs_.store(dur, std::memory_order_relaxed);
  cbCount_.fetch_add(1, std::memory_order_relaxed);
  audioEpoch_.fetch_add(1, std::memory_order_release);
}

void Engine::drainCmds() {
  Cmd c;
  while (cmds_.pop(c)) applyCmdToGraph(graph_, graveyard_, c);
}

void Engine::drainGraveyard() {
  Cmd c;
  while (graveyard_.pop(c)) disposeCmdPayload(c);
}

void Engine::enqueueCmd(const Cmd& c) {
  // Control-thread enqueue with a bounded wait. While the audio thread runs
  // it drains the entire queue every callback (>= 187 drains/s), so a short
  // wait absorbs bursts larger than the ring; if the engine is stopped or
  // the wait expires, the documented drop policy applies (count + dispose).
  for (int attempt = 0; attempt < 50; ++attempt) {
    if (cmds_.push(c)) return;
    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  cmdDrops_.fetch_add(1, std::memory_order_relaxed);
  // Overflow policy: the command is dropped, so its payload (if any) never
  // reaches the audio thread. Free it here (control thread).
  disposeCmdPayload(c);
}

// ============================================================================
// Reconciliation
// ============================================================================

GeqCurveHolder* Engine::curveById(const std::string& id) {
  for (auto& h : graph_.curves) if (h->id == id) return h.get();
  return nullptr;
}

void Engine::syncGeqCurves() {
  // Reconcile graph_.curves with cfg_.geqInstances: create missing holders,
  // refresh programmed curves on existing ones through the atomic snap swap,
  // and retire holders whose instance was removed. Live strips borrow holders
  // as raw pointers, so removal is deferred through the Reclaimer (epoch + grace)
  // while the rebuild that follows re-points every strip.
  std::vector<std::string> keep;
  keep.reserve(cfg_.geqInstances.size());
  for (const auto& gi : cfg_.geqInstances) {
    keep.push_back(gi.id);
    GeqCurveHolder* h = curveById(gi.id);
    if (!h) {
      auto holder = std::make_unique<GeqCurveHolder>();
      holder->id = gi.id;
      auto* snap = new GeqCurveSnap();
      snap->programmed = gi.bands;
      snap->tau = 0.015;
      snap->bypass = gi.bypass;
      holder->snap.store(snap, std::memory_order_release);
      holder->bypass.store(gi.bypass, std::memory_order_release);
      graph_.curves.push_back(std::move(holder));
    } else {
      h->bypass.store(gi.bypass, std::memory_order_release);
      // Guard cuts reset to zero on a config apply (parity with the legacy
      // rebuild); the supervisor re-applies them within a tick if stress
      // persists.
      publishCurve(gi.id, gi.bands, {}, 0.015, false);
    }
  }
  std::vector<std::unique_ptr<GeqCurveHolder>> alive;
  alive.reserve(graph_.curves.size());
  for (auto& h : graph_.curves) {
    if (std::find(keep.begin(), keep.end(), h->id) != keep.end()) {
      alive.push_back(std::move(h));
    } else {
      GeqCurveHolder* raw = h.release();
      retireNode([raw] { delete raw; });
    }
  }
  graph_.curves = std::move(alive);
}

void Engine::publishCurve(const std::string& id, const std::array<double, kGeqBands>& programmed,
                          const std::array<double, kGeqBands>& guard, double tau, bool) {
  GeqCurveHolder* h = curveById(id);
  if (!h) return;
  auto* snap = new GeqCurveSnap();
  snap->programmed = programmed;
  snap->guardCuts = guard;
  snap->tau = tau;
  snap->bypass = h->bypass.load(std::memory_order_relaxed);
  const GeqCurveSnap* old = h->snap.exchange(snap, std::memory_order_seq_cst);
  if (old) retireNode([old] { delete old; });
}

void Engine::publishMasterGuardCurve(double tau) {
  if (cfg_.master.masterGeqId.empty()) return;
  for (auto& g : cfg_.geqInstances) {
    if (g.id == cfg_.master.masterGeqId) {
      publishCurve(g.id, g.bands, master_.guardCuts, tau, false);
      return;
    }
  }
}

bool Engine::soloActive() const {
  for (const auto& c : cfg_.channels) if (c.solo) return true;
  return false;
}

int Engine::channelSlot(const std::string& id) const {
  for (size_t i = 0; i < cfg_.channels.size(); ++i) if (cfg_.channels[i].id == id) return static_cast<int>(i);
  return -1;
}

void Engine::rebuildAll() {
  rebuildBuses();
  rebuildChannels();
  rebuildMaster();
  rebuildCrossover();
  rebuildOutputs();
  rebuildBroadcast();
}

void Engine::rebuildBuses() {
  // Retire all.
  for (uint32_t i = 0; i < kMaxBuses; ++i) {
    BusRt* b = graph_.buses[i].exchange(nullptr, std::memory_order_seq_cst);
    if (b) retireNode([b] { delete b; });
  }
  for (uint32_t i = 0; i < cfg_.buses.size() && i < kMaxBuses; ++i) {
    const BusParams& bp = cfg_.buses[i];
    GeqCurveHolder* curve = bp.geqInstanceId.empty() ? nullptr : curveById(bp.geqInstanceId);
    BusRt* b = buildBus(bp, {graph_.sampleRate, &test_, &graph_, &reclaimer_, &cfg_.buses},
                        curve);
    graph_.buses[i].store(b, std::memory_order_release);
  }
}

void Engine::rebuildChannels() {
  for (uint32_t i = 0; i < kMaxChannels; ++i) {
    ChannelRt* c = graph_.channels[i].exchange(nullptr, std::memory_order_seq_cst);
    if (c) retireNode([c] { delete c; });
  }
  BuildEnv env{graph_.sampleRate, &test_, &graph_, &reclaimer_, &cfg_.buses};
  for (uint32_t i = 0; i < cfg_.channels.size() && i < kMaxChannels; ++i) {
    const ChannelParams& p = cfg_.channels[i];
    GeqCurveHolder* curve = p.geqInstanceId.empty() ? nullptr : curveById(p.geqInstanceId);
    ChannelRt* ch = buildChannel(p, env, i, curve);
    // Attach any loaded WAV buffer cleanly before publishing the channel pointer
    // (preserves loaded files across config applies without racing audio thread).
    if (auto it = loadedFiles_.find(p.id); it != loadedFiles_.end() && it->second) {
      ch->file = it->second;
      ch->filePos = 0;
      ch->stereoFile = p.source == SourceType::File && it->second->channels == 2;
    }
    // Live endpoint resolution: "<activeDeviceId>:in<N>".
    ch->liveEndpoint = -1;
    if (p.source == SourceType::Live && !p.inputDeviceId.empty()) {
      if (p.inputDeviceId.rfind(activeDeviceId_ + ":in", 0) == 0) {
        const int idx = std::atoi(p.inputDeviceId.c_str() + activeDeviceId_.size() + 3);
        if (idx >= 0 && idx < static_cast<int>(deviceInfo_.inChannels)) ch->liveEndpoint = idx;
      }
    }
    // Sends (post-fader -> bus slots).
    for (const auto& sv : p.sends) {
      for (uint32_t s = 0; s < cfg_.buses.size() && s < kMaxBuses; ++s) {
        if (cfg_.buses[s].id == sv.first && sv.first != "MAIN") {
          ChannelRt::Send send;
          send.busSlot = s;
          const bool on = [&] {
            for (const auto& o : p.sendOns) if (o.first == sv.first) return o.second;
            return true;
          }();
          send.gain.init(on ? dbToGain(clampv(sv.second, -60.0, 10.0)) : 0.0);
          send.gain.setTau(graph_.sampleRate, 0.02);
          ch->sends.push_back(std::move(send));
        }
      }
    }
    graph_.channels[i].store(ch, std::memory_order_release);
  }
}

void Engine::rebuildMaster() {
  MasterRt* old = graph_.master.exchange(nullptr, std::memory_order_seq_cst);
  if (old) retireNode([old] { delete old; });
  GeqCurveHolder* curve = cfg_.master.masterGeqId.empty() ? nullptr
                                                          : curveById(cfg_.master.masterGeqId);
  MasterRt* m = buildMaster(cfg_.master, {graph_.sampleRate, &test_, &graph_, &reclaimer_, &cfg_.buses},
                            curve, cfg_.intelligence.softCeilingOn);
  if (ceilSoft_.empty()) {
    ceilSoft_ = makeSoftCeilingCurve(kCeilingCurveN);
    ceilIdentity_.resize(kCeilingCurveN);
    for (size_t i = 0; i < kCeilingCurveN; ++i) {
      ceilIdentity_[i] = static_cast<float>(-1.0 + 2.0 * static_cast<double>(i) /
                                                     static_cast<double>(kCeilingCurveN - 1));
    }
  }
  m->ceilingCurve.store(cfg_.intelligence.enabled && cfg_.intelligence.softCeilingOn
                            ? &ceilSoft_
                            : &ceilIdentity_,
                        std::memory_order_release);
  m->monitorLevelTarget = dbToGain(monitorLevelDb_);
  m->monitorMuted.store(monitorMuted_, std::memory_order_relaxed);
  m->monitorGain.init(monitorMuted_ ? 0.0 : m->monitorLevelTarget);
  graph_.master.store(m, std::memory_order_release);
}

void Engine::rebuildCrossover() {
  CrossoverRt* old = graph_.crossover.exchange(nullptr, std::memory_order_seq_cst);
  if (old) retireNode([old] { delete old; });
  CrossoverRt* x = buildCrossover(cfg_.crossover,
                                  {graph_.sampleRate, &test_, &graph_, &reclaimer_, &cfg_.buses});
  if (!cfg_.crossover.inputEqId.empty()) {
    x->inputEqCurve = curveById(cfg_.crossover.inputEqId);
    x->inputEq.prepare(graph_.sampleRate, x->inputEqCurve);
  }
  graph_.crossover.store(x, std::memory_order_release);
}

void Engine::rebuildOutputs() {
  for (uint32_t i = 0; i < kMaxOutputs; ++i) {
    OutputRt* o = graph_.outputs[i].exchange(nullptr, std::memory_order_seq_cst);
    if (o) retireNode([o] { delete o; });
  }
  BuildEnv env{graph_.sampleRate, &test_, &graph_, &reclaimer_, &cfg_.buses};
  uint32_t nextHw = 2;  // 0/1 = monitor pair
  for (uint32_t i = 0; i < cfg_.outputs.size() && i < kMaxOutputs; ++i) {
    const OutputCfg& o = cfg_.outputs[i];
    OutputRt* rt = buildOutput(o, env, graph_.curves);
    // Source index resolution.
    if (rt->src.kind == SourceRef::Kind::Bus) {
      for (uint32_t s = 0; s < cfg_.buses.size() && s < kMaxBuses; ++s) {
        if (cfg_.buses[s].id == o.source) { rt->src.index = s; break; }
      }
    } else if (rt->src.kind == SourceRef::Kind::Thru || rt->src.kind == SourceRef::Kind::Pfl) {
      rt->src.index = channelSlot(o.source.substr(o.source.find(':') + 1));
    }
    // Hardware assignment: single clock domain (ADR-0004).
    rt->hwChannel = -1;
    if (!o.hwDeviceId.empty() && o.hwDeviceId == activeDeviceId_ &&
        nextHw + 1 < deviceInfo_.outChannels) {
      rt->hwChannel = static_cast<int>(nextHw);
      nextHw += 2;
    }
    graph_.outputs[i].store(rt, std::memory_order_release);
  }
}

void Engine::rebuildBroadcast() {
  BroadcastRt* old = graph_.broadcast.exchange(nullptr, std::memory_order_seq_cst);
  if (old) retireNode([old] { delete old; });
  BroadcastRt* b = buildBroadcast(cfg_.broadcastDsp,
                                  {graph_.sampleRate, &test_, &graph_, &reclaimer_, &cfg_.buses});
  b->lowCutF.init(cfg_.broadcastDsp.lowCutHz);
  b->lowCutF.setTau(graph_.sampleRate, 0.02);
  b->presenceG.init(cfg_.broadcastDsp.presenceBoostDb);
  b->presenceG.setTau(graph_.sampleRate, 0.02);
  b->avDelay.setTarget(std::max(0.0, cfg_.broadcastDsp.avSyncOffsetMs) / 1000.0);
  graph_.broadcast.store(b, std::memory_order_release);
}

void Engine::applyChannelParams(const ChannelParams& p, uint32_t slot) {
  const double sr = graph_.sampleRate;
  const bool soloA = soloActive();
  const bool muted = p.mute || (soloA && !p.solo);
  const bool inactive = p.source == SourceType::Open ||
                        (p.source == SourceType::File && !p.hasFile) ||
                        (p.source == SourceType::Live && p.inputDeviceId.empty());
  ChannelRt* ch = slot < kMaxChannels ? graph_.channels[slot].load(std::memory_order_relaxed) : nullptr;
  const bool liveOk = ch && ch->liveEndpoint >= 0;
  const double gain = (p.source == SourceType::Open || (p.source == SourceType::File && !p.hasFile) ||
                       (p.source == SourceType::Live && !liveOk))
                          ? 0.0
                          : dbToGain(p.sourceLevel + (p.pad ? -20.0 : 0.0));
  (void)inactive;
  enqueueCmd({Cmd::K::ChGain, slot, 0, gain, 0, 0, nullptr});
  // Input class / RLC load model.
  {
    const double effZ = p.diOn ? kDiInputZ[p.diType == DiType::Active ? 1 : 0] : p.instZ;
    double f, q, makeup;
    if (p.inputClass != InputClass::Di) {
      f = p.inputClass == InputClass::Mic ? kClassLoadHzMic : kClassLoadHzLine;
      q = 0.707;
      makeup = 0.0;
    } else {
      const InstLoad il = computeInstLoad(p.instPickup, p.instCablePf, effZ);
      f = il.f0;
      q = il.q;
      makeup = il.makeupDb;
    }
    enqueueCmd({Cmd::K::ChClassLoad, slot, 0, f, q, makeup, nullptr});
  }
  // DI.
  {
    const double zs = pickupRForDcImpl(p.instPickup);
    const double dc = p.diOn ? (p.diType == DiType::Passive
                                    ? clampv(zs / (2.0 * kPi * kDiPrimaryL), 2.0, 12.0)
                                    : 20.0)
                             : 2.0;
    const double notchDb = p.diOn ? kDiNotchDb[p.diType == DiType::Active ? 1 : 0]
                                         [p.diLift ? 1 : 0]
                                  : 0.0;
    enqueueCmd({Cmd::K::ChDi, slot, 0, p.diOn ? dbToGain(-p.diPadDb) : 1.0, dc, notchDb, nullptr});
    const bool diWet = p.diOn && p.diType == DiType::Passive;
    enqueueCmd({Cmd::K::ChDiSat, slot, 0, diWet ? 1.0 : 0.0, diWet ? 0.0 : 1.0, 0, nullptr});
    enqueueCmd({Cmd::K::ChThru, slot, 0, (p.diOn && p.diThruOn) ? 1.0 : 0.0, 0, 0, nullptr});
    enqueueCmd({Cmd::K::ChHum, slot, 0, p.diHumTest ? 1.0 : 0.0, 0, 0, nullptr});
  }
  // Saturation curve (fresh immutable curve; old retired by the caller path).
  enqueueCmd({Cmd::K::ChSatCurve, slot, 0, 0, 0, 0,
              new std::vector<float>(makeSaturationCurve(
                  p.driveChar == DriveChar::Tape   ? "tape"
                  : p.driveChar == DriveChar::Trans ? "trans"
                                                    : "tube",
                  p.driveDb, kSatCurveN))});
  enqueueCmd({Cmd::K::ChSatWetDry, slot, 0, p.driveDb > 0 ? 1.0 : 0.0,
              p.driveDb > 0 ? 0.0 : 1.0, 0, nullptr});
  enqueueCmd({Cmd::K::ChTrim, slot, 0, dbToGain(p.trim), 0, 0, nullptr});
  enqueueCmd({Cmd::K::ChPol, slot, 0, p.polarity ? -1.0 : 1.0, 0, 0, nullptr});
  enqueueCmd({Cmd::K::ChClipWetDry, slot, 0, p.clipGuard ? 1.0 : 0.0, p.clipGuard ? 0.0 : 1.0, 0,
              nullptr});
  // Compressor.
  {
    auto* pod = new CompParamsPod();
    pod->params = {p.comp.threshold, p.comp.knee, p.comp.ratio, p.comp.attack, p.comp.release};
    enqueueCmd({Cmd::K::ChCompParams, slot, 0, 0, 0, 0, pod});
    enqueueCmd({Cmd::K::ChCompWetDry, slot, 0, p.compOn ? 1.0 : 0.0, p.compOn ? 0.0 : 1.0, 0, nullptr});
    enqueueCmd({Cmd::K::ChCompMakeup, slot, 0, dbToGain(p.compOn ? p.comp.makeup : 0.0), 0, 0, nullptr});
  }
  // Fader (mute/solo composed; -59.5 dB floor).
  const double faderDb = muted ? -120.0 : p.fader;
  enqueueCmd({Cmd::K::ChFader, slot, 0,
              faderDb <= -59.5 ? 0.0 : dbToGain(faderDb), 0, 0, nullptr});
  enqueueCmd({Cmd::K::ChPan, slot, 0, clampv(p.pan, -1.0, 1.0), 0, 0, nullptr});
  enqueueCmd({Cmd::K::ChMain, slot, 0, p.mainOn ? 1.0 : 0.0, 0, 0, nullptr});
  // Sends (params only; the send SET is structural).
  for (const auto& sv : p.sends) {
    for (uint32_t s = 0; s < cfg_.buses.size() && s < kMaxBuses; ++s) {
      if (cfg_.buses[s].id == sv.first && sv.first != "MAIN") {
        bool on = true;
        for (const auto& o : p.sendOns) if (o.first == sv.first) on = o.second;
        enqueueCmd({Cmd::K::ChSend, slot, s, on ? dbToGain(clampv(sv.second, -60.0, 10.0)) : 0.0,
                    0, 0, nullptr});
      }
    }
  }
  enqueueCmd({Cmd::K::ChDelay, slot, 0, clampv(p.delayMs, 0.0, 500.0) / 1000.0, 0, 0, nullptr});
  enqueueCmd({Cmd::K::ChHpf, slot, 0, p.hpfOn ? p.hpfFreq : 5.0, 0, 0, nullptr});
  enqueueCmd({Cmd::K::ChLpf, slot, 0, p.lpfOn ? p.lpfFreq : 21000.0, 0, 0, nullptr});
  for (uint32_t b = 0; b < kMaxPeqBands; ++b) {
    const PeqBand& band = p.peqBands[b];
    // Gainless types (notch/HP/LP/BP/AP) are active whenever enabled; the
    // gain-carrying types (peaking/shelves/tilt) are transparent at gain 0.
    const bool gainless = band.type == PeqType::Notch || band.type == PeqType::LowPass ||
                          band.type == PeqType::HighPass || band.type == PeqType::Bandpass ||
                          band.type == PeqType::Allpass;
    const bool transparent = !p.peqOn || !band.on || (!gainless && band.gain == 0.0);
    const uint32_t typeCode = transparent ? 0u : static_cast<uint32_t>(band.type);
    enqueueCmd({Cmd::K::ChPeq, slot, b | (typeCode << 8),
                transparent ? 100.0 : clampv(band.freq, 10.0, 21000.0),
                transparent ? 1.0 : std::max(0.1, band.q), transparent ? 0.0 : band.gain, nullptr});
  }
  enqueueCmd({Cmd::K::ChSine, slot, 0, p.sineFreq, 0, 0, nullptr});
  (void)sr;
}

void Engine::applyAllInitialParams() {
  for (uint32_t i = 0; i < cfg_.channels.size() && i < kMaxChannels; ++i) {
    applyChannelParams(cfg_.channels[i], i);
  }
  for (uint32_t i = 0; i < cfg_.buses.size() && i < kMaxBuses; ++i) {
    const BusParams& b = cfg_.buses[i];
    enqueueCmd({Cmd::K::BusFader, i, 0, b.mute ? 0.0 : dbToGain(b.fader), 0, 0, nullptr});
  }
  {
    auto* pod = new CompParamsPod();
    pod->params = {cfg_.master.limiterCeiling - 2.0, 0.0, 20.0, 0.002, 0.2};
    enqueueCmd({Cmd::K::MstLimiter, 0, 0, cfg_.master.limiterOn ? 1.0 : 0.0,
                cfg_.master.limiterOn ? 0.0 : 1.0, 0, pod});
    enqueueCmd({Cmd::K::MstOut, 0, 0, dbToGain(cfg_.master.outGain), 0, 0, nullptr});
    // Preserve operator monitor mute/level safety state across config applies.
    enqueueCmd({Cmd::K::MonGain, 0, 0, dbToGain(monitorLevelDb_), 0, 0, nullptr});
    enqueueCmd({Cmd::K::MonMute, 0, 0, monitorMuted_ ? 1.0 : 0.0, 0, 0, nullptr});
  }
  // Monitor source.
  setMonitorSourceInternal(cfg_.master.monitorSource);
  // Crossover params.
  {
    const CrossoverParams& x = cfg_.crossover;
    for (int i = 0; i < x.ways; ++i) {
      enqueueCmd({Cmd::K::XbGain, static_cast<uint32_t>(i), 0,
                  dbToGain(i < static_cast<int>(x.bandGains.size()) ? x.bandGains[i] : 0.0), 0, 0,
                  nullptr});
      enqueueCmd({Cmd::K::XbPol, static_cast<uint32_t>(i), 0,
                  (i < static_cast<int>(x.bandPolarity.size()) && x.bandPolarity[i]) ? -1.0 : 1.0,
                  0, 0, nullptr});
      enqueueCmd({Cmd::K::XbDelay, static_cast<uint32_t>(i), 0,
                  (i < static_cast<int>(x.bandDelays.size()) ? x.bandDelays[i] : 0.0) / 1000.0, 0,
                  0, nullptr});
    }
    const SubParams& s = x.sub;
    enqueueCmd({Cmd::K::SubGain, 0, 0, dbToGain(s.gain), 0, 0, nullptr});
    enqueueCmd({Cmd::K::SubPol, 0, 0, s.polarity ? -1.0 : 1.0, 0, 0, nullptr});
    enqueueCmd({Cmd::K::SubDelay, 0, 0, s.delayMs / 1000.0, 0, 0, nullptr});
    enqueueCmd({Cmd::K::SubLimThresh, 0, 0, s.limiterOn ? s.limiterDb : 0.0, 0, 0, nullptr});
  }
  // Broadcast.
  {
    auto* pod = new BroadcastPod();
    pod->p = cfg_.broadcastDsp;
    enqueueCmd({Cmd::K::BcParams, 0, 0, 0, 0, 0, pod});
    enqueueCmd({Cmd::K::BcAvDelay, 0, 0, std::max(0.0, cfg_.broadcastDsp.avSyncOffsetMs) / 1000.0,
                0, 0, nullptr});
  }
  // Outputs.
  for (uint32_t i = 0; i < cfg_.outputs.size() && i < kMaxOutputs; ++i) {
    const OutputCfg& o = cfg_.outputs[i];
    enqueueCmd({Cmd::K::OutStage, i, 0, o.mute ? 0.0 : dbToGain(o.gain), o.delayMs / 1000.0,
                o.invert ? -1.0 : 1.0, nullptr});
    for (uint32_t mi = 0; mi < o.chain.size(); ++mi) {
      const PatchModule& m = o.chain[mi];
      auto* pod = new ModulePod();
      pod->gainDb = m.gainDb;
      pod->delaySec = m.delayMs / 1000.0;
      pod->thresholdDb = m.thresholdDb;
      pod->bypass = m.bypass;
      enqueueCmd({Cmd::K::OutModule, i, mi, 0, 0, 0, pod});
    }
  }
  // Intelligence ceiling curve.
  {
    MasterRt* m = graph_.master.load(std::memory_order_relaxed);
    if (m) {
      m->ceilingCurve.store(cfg_.intelligence.enabled && cfg_.intelligence.softCeilingOn
                                ? &ceilSoft_
                                : &ceilIdentity_,
                            std::memory_order_release);
    }
  }
}

// ============================================================================
// Control API
// ============================================================================

bool Engine::applyConfig(const Json& j, std::string& err) {
  std::lock_guard<std::mutex> lock(apiMutex_);
  ConsoleConfig next;
  if (!parseConsoleConfig(j, next, err)) return false;
  // Documented partial-apply contract (udac_engine.h): sections absent from
  // the payload keep their CURRENT values. Merge absent sections BEFORE
  // cross-section validation so partial payloads referencing existing GEQs
  // or buses validate cleanly against the merged config.
  if (configLoaded_ && j.isObj()) {
    if (j.get("channels") == nullptr) next.channels = cfg_.channels;
    if (j.get("buses") == nullptr) next.buses = cfg_.buses;
    if (j.get("geqInstances") == nullptr) next.geqInstances = cfg_.geqInstances;
    if (j.get("crossover") == nullptr) next.crossover = cfg_.crossover;
    if (j.get("master") == nullptr) next.master = cfg_.master;
    if (j.get("outputs") == nullptr) next.outputs = cfg_.outputs;
    if (j.get("intelligence") == nullptr) next.intelligence = cfg_.intelligence;
    if (j.get("broadcastDsp") == nullptr) next.broadcastDsp = cfg_.broadcastDsp;
    if (j.get("activeSceneName") == nullptr) next.activeSceneName = cfg_.activeSceneName;
    // Store-parity fallback re-run post-merge: the parser resolves
    // master.masterGeqId against the payload's own geqInstances, which a
    // partial payload may not carry (snapshot.cpp does this at parse time).
    if (next.master.masterGeqId.empty() && !next.geqInstances.empty()) {
      next.master.masterGeqId = next.geqInstances[0].id;
    }
  }
  const std::string verr = validateConfig(next);
  if (!verr.empty()) { err = verr; return false; }
  cfg_ = std::move(next);
  configLoaded_ = true;
  syncGeqCurves();
  rebuildAll();
  applyAllInitialParams();
  tickReclaimer();
  return true;
}

bool Engine::applyConfigStruct(const ConsoleConfig& cfg, std::string& err) {
  std::lock_guard<std::mutex> lock(apiMutex_);
  ConsoleConfig next = cfg;
  if (next.master.masterGeqId.empty() && !next.geqInstances.empty()) {
    next.master.masterGeqId = next.geqInstances[0].id;
  }
  const std::string verr = validateConfig(next);
  if (!verr.empty()) { err = verr; return false; }
  cfg_ = std::move(next);
  configLoaded_ = true;
  syncGeqCurves();
  rebuildAll();
  applyAllInitialParams();
  tickReclaimer();
  return true;
}

bool Engine::applyChannelStruct(const std::string& id, const ChannelParams& pIn, std::string& err) {
  std::lock_guard<std::mutex> lock(apiMutex_);
  if (pIn.id != id) { err = "id mismatch"; return false; }
  const int slot = channelSlot(id);
  if (slot < 0) { err = "unknown channel " + id; return false; }
  const ChannelParams& oldP = cfg_.channels[static_cast<size_t>(slot)];
  const bool soloChanged = oldP.solo != pIn.solo;
  const bool structural = oldP.source != pIn.source || oldP.hasFile != pIn.hasFile ||
                          oldP.inputDeviceId != pIn.inputDeviceId ||
                          oldP.geqInstanceId != pIn.geqInstanceId ||
                          oldP.diMainsHz != pIn.diMainsHz ||
                          oldP.sends.size() != pIn.sends.size();
  cfg_.channels[static_cast<size_t>(slot)] = pIn;
  if (structural) {
    rebuildChannels();
    for (uint32_t i = 0; i < cfg_.channels.size() && i < kMaxChannels; ++i) {
      applyChannelParams(cfg_.channels[i], i);
    }
  } else if (soloChanged) {
    for (uint32_t i = 0; i < cfg_.channels.size() && i < kMaxChannels; ++i) {
      applyChannelParams(cfg_.channels[i], i);
    }
  } else {
    applyChannelParams(pIn, static_cast<uint32_t>(slot));
  }
  tickReclaimer();
  return true;
}

bool Engine::applyBusStruct(const std::string& id, const BusParams& bIn, std::string& err) {
  std::lock_guard<std::mutex> lock(apiMutex_);
  int slot = -1;
  for (size_t i = 0; i < cfg_.buses.size() && i < kMaxBuses; ++i) {
    if (cfg_.buses[i].id == id) { slot = static_cast<int>(i); break; }
  }
  if (slot < 0) { err = "unknown bus " + id; return false; }
  BusParams b = bIn;
  b.id = id;
  b.fader = clampv(b.fader, -60.0, 10.0);
  if (!b.geqInstanceId.empty() && !curveById(b.geqInstanceId)) {
    err = "unknown geqInstanceId " + b.geqInstanceId;
    return false;
  }
  const bool structural = cfg_.buses[static_cast<size_t>(slot)].geqInstanceId != b.geqInstanceId;
  cfg_.buses[static_cast<size_t>(slot)] = b;
  if (structural) {
    rebuildBuses();
    for (uint32_t i = 0; i < cfg_.buses.size() && i < kMaxBuses; ++i) {
      const BusParams& bp = cfg_.buses[i];
      enqueueCmd({Cmd::K::BusFader, i, 0, bp.mute ? 0.0 : dbToGain(bp.fader), 0, 0, nullptr});
    }
  } else {
    enqueueCmd({Cmd::K::BusFader, static_cast<uint32_t>(slot), 0,
                b.mute ? 0.0 : dbToGain(b.fader), 0, 0, nullptr});
  }
  tickReclaimer();
  return true;
}

bool Engine::applyMasterStruct(const MasterParams& mIn, std::string& err) {
  std::lock_guard<std::mutex> lock(apiMutex_);
  MasterParams m = mIn;
  m.outGain = clampv(m.outGain, -40.0, 6.0);
  m.limiterCeiling = clampv(m.limiterCeiling, -12.0, 0.0);
  if (!m.masterGeqId.empty() && !curveById(m.masterGeqId)) {
    err = "unknown masterGeqId " + m.masterGeqId;
    return false;
  }
  const bool structural = cfg_.master.masterGeqId != m.masterGeqId;
  cfg_.master = m;
  if (structural) {
    rebuildMaster();
  }
  auto* pod = new CompParamsPod();
  pod->params = {cfg_.master.limiterCeiling - 2.0, 0.0, 20.0, 0.002, 0.2};
  enqueueCmd({Cmd::K::MstLimiter, 0, 0, cfg_.master.limiterOn ? 1.0 : 0.0,
              cfg_.master.limiterOn ? 0.0 : 1.0, 0, pod});
  enqueueCmd({Cmd::K::MstOut, 0, 0, dbToGain(cfg_.master.outGain), 0, 0, nullptr});
  setMonitorSourceInternal(cfg_.master.monitorSource);
  tickReclaimer();
  return true;
}

bool Engine::applyGeqStruct(const std::string& id, const GeqCfg& gIn, std::string& err) {
  std::lock_guard<std::mutex> lock(apiMutex_);
  int idx = -1;
  for (size_t i = 0; i < cfg_.geqInstances.size(); ++i) {
    if (cfg_.geqInstances[i].id == id) { idx = static_cast<int>(i); break; }
  }
  if (idx < 0) { err = "unknown geq " + id; return false; }
  GeqCfg g = gIn;
  g.id = id;
  g.range = (g.range == 15) ? 15 : 12;
  const double lim = static_cast<double>(g.range);
  for (double& v : g.bands) v = clampv(v, -lim, lim);
  cfg_.geqInstances[static_cast<size_t>(idx)] = g;
  GeqCurveHolder* h = curveById(id);
  if (h) {
    h->bypass.store(g.bypass, std::memory_order_release);
    std::array<double, kGeqBands> guard{};
    if (id == cfg_.master.masterGeqId) {
      std::lock_guard<std::mutex> il(intelMutex_);
      guard = master_.guardCuts;
    }
    publishCurve(g.id, g.bands, guard, 0.015, false);
  }
  tickReclaimer();
  return true;
}

ConsoleConfig Engine::readConfigSnapshot() {
  std::lock_guard<std::mutex> lock(apiMutex_);
  return cfg_;
}

bool Engine::applyChannel(const std::string& id, const Json& j, std::string& err) {
  std::lock_guard<std::mutex> lock(apiMutex_);
  // Removal semantics (protocol v1): a null channel payload removes the
  // channel from the config and rebuilds (the client's removeChannel path).
  if (j.isNull()) return removeChannelLocked(id, err);
  ChannelParams p;
  if (!parseChannelParams(j, p, err)) return false;
  if (p.id != id) { err = "id mismatch"; return false; }
  const int slot = channelSlot(id);
  if (slot < 0) { err = "unknown channel " + id; return false; }
  const ChannelParams& oldP = cfg_.channels[static_cast<size_t>(slot)];
  const bool soloChanged = oldP.solo != p.solo;
  const bool structural = oldP.source != p.source || oldP.hasFile != p.hasFile ||
                          oldP.inputDeviceId != p.inputDeviceId ||
                          oldP.geqInstanceId != p.geqInstanceId ||
                          oldP.diMainsHz != p.diMainsHz ||
                          oldP.sends.size() != p.sends.size();
  cfg_.channels[static_cast<size_t>(slot)] = p;
  if (structural) {
    rebuildChannels();
    for (uint32_t i = 0; i < cfg_.channels.size() && i < kMaxChannels; ++i) {
      applyChannelParams(cfg_.channels[i], i);
    }
  } else if (soloChanged) {
    // Solo changes affect mute composition on every other channel strip.
    for (uint32_t i = 0; i < cfg_.channels.size() && i < kMaxChannels; ++i) {
      applyChannelParams(cfg_.channels[i], i);
    }
  } else {
    applyChannelParams(p, static_cast<uint32_t>(slot));
  }
  tickReclaimer();
  return true;
}

bool Engine::removeChannel(const std::string& id, std::string& err) {
  std::lock_guard<std::mutex> lock(apiMutex_);
  return removeChannelLocked(id, err);
}

bool Engine::removeChannelLocked(const std::string& id, std::string& err) {
  const int slot = channelSlot(id);
  if (slot < 0) { err = "unknown channel " + id; return false; }
  cfg_.channels.erase(cfg_.channels.begin() + slot);
  loadedFiles_.erase(id);
  // Slot indices shift: rebuild the channel array, then refresh every
  // fader (solo composition) and the leveler table sizing.
  rebuildChannels();
  for (uint32_t i = 0; i < cfg_.channels.size() && i < kMaxChannels; ++i) {
    applyChannelParams(cfg_.channels[i], i);
  }
  {
    std::lock_guard<std::mutex> il(intelMutex_);
    levelers_.assign(kMaxChannels, LevelerState{});
  }
  tickReclaimer();
  log("info", "channel removed: " + id);
  return true;
}

std::string Engine::snapshotJson() {
  std::lock_guard<std::mutex> lock(apiMutex_);
  return serializeConsoleConfig(cfg_).dump();
}

bool Engine::assignInput(const std::string& chId, const std::string& endpointId, std::string& err) {
  std::lock_guard<std::mutex> lock(apiMutex_);
  const int slot = channelSlot(chId);
  if (slot < 0) { err = "unknown channel"; return false; }
  ChannelParams& p = cfg_.channels[static_cast<size_t>(slot)];
  p.inputDeviceId = endpointId;
  p.source = endpointId.empty() ? SourceType::Open : SourceType::Live;
  p.hasFile = false;
  rebuildChannels();
  for (uint32_t i = 0; i < cfg_.channels.size() && i < kMaxChannels; ++i) {
    applyChannelParams(cfg_.channels[i], i);
  }
  return true;
}

bool Engine::closeInput(const std::string& chId, std::string& err) {
  return assignInput(chId, "", err);
}

bool Engine::loadFile(const std::string& chId, const std::string& path, std::string& err) {
  std::lock_guard<std::mutex> lock(apiMutex_);
  const int slot = channelSlot(chId);
  if (slot < 0) { err = "unknown channel"; return false; }
  WavData data;
  if (!wavReadFile(path, data, err)) return false;
  if (data.frames() < 8) { err = "empty wav"; return false; }
  auto wav = std::make_shared<const WavData>(std::move(data));
  ChannelParams& p = cfg_.channels[static_cast<size_t>(slot)];
  p.hasFile = true;
  p.source = SourceType::File;
  // Store file on the control-side map and rebuild channels cleanly via
  // atomic pointer swap + Reclaimer (never mutate live ChannelRt::file!).
  loadedFiles_[chId] = std::move(wav);
  rebuildChannels();
  for (uint32_t i = 0; i < cfg_.channels.size() && i < kMaxChannels; ++i) {
    applyChannelParams(cfg_.channels[i], i);
  }
  tickReclaimer();
  return true;
}

std::string Engine::devicesJson() {
  std::lock_guard<std::mutex> lock(apiMutex_);
  Json arr = Json::makeArr();
  for (auto& b : createBackends()) {
    for (auto& d : b->enumerate()) {
      Json dj = Json::makeObj();
      dj.set("id", Json::makeStr(d.id));
      dj.set("name", Json::makeStr(d.name));
      dj.set("backend", Json::makeStr(d.backend));
      dj.set("isInput", Json::makeBool(d.isInput));
      dj.set("isOutput", Json::makeBool(d.isOutput));
      dj.set("inChannels", Json::makeNum(d.inChannels));
      dj.set("outChannels", Json::makeNum(d.outChannels));
      dj.set("defaultRate", Json::makeNum(d.defaultRate));
      dj.set("isDefault", Json::makeBool(d.isDefault));
      dj.set("loopback", Json::makeBool(d.loopback));
      Json rates = Json::makeArr();
      for (uint32_t r : d.sampleRates) rates.push(Json::makeNum(r));
      dj.set("sampleRates", std::move(rates));
      arr.push(std::move(dj));
    }
  }
  return arr.dump();
}

bool Engine::setMonitorSink(const std::string& deviceId, std::string& err) {
  std::lock_guard<std::mutex> lock(apiMutex_);
  if (!running_.load(std::memory_order_relaxed)) { err = "engine not running"; return false; }
  // Single clock domain (ADR-0004): the monitor uses the active device's
  // channel pair; a different deviceId is rejected with an explicit error.
  if (!deviceId.empty() && deviceId != activeDeviceId_) {
    err = "cross-device monitor sinks are not supported in v1 (single device stream; ADR-0004)";
    return false;
  }
  return true;
}

void Engine::setMonitorSourceInternal(const std::string& sourceId) {
  if (sourceId.rfind("PFL:", 0) == 0) {
    const int s = channelSlot(sourceId.substr(4));
    if (s >= 0) enqueueCmd({Cmd::K::MonSrc, 0, 0, static_cast<double>(SourceRef::Kind::Pfl),
                            static_cast<double>(s), 0, nullptr});
    return;
  }
  if (sourceId == "MAIN") {
    enqueueCmd({Cmd::K::MonSrc, 0, 0, static_cast<double>(SourceRef::Kind::Main), 0, 0, nullptr});
    return;
  }
  if (sourceId == "SUB") {
    enqueueCmd({Cmd::K::MonSrc, 0, 0, static_cast<double>(SourceRef::Kind::Sub), 0, 0, nullptr});
    return;
  }
  if (sourceId.rfind("BAND:", 0) == 0) {
    enqueueCmd({Cmd::K::MonSrc, 0, 0, static_cast<double>(SourceRef::Kind::Band),
                static_cast<double>(clampv(std::atoi(sourceId.c_str() + 5), 0, 3)), 0, nullptr});
    return;
  }
  for (uint32_t s = 0; s < cfg_.buses.size() && s < kMaxBuses; ++s) {
    if (cfg_.buses[s].id == sourceId) {
      enqueueCmd({Cmd::K::MonSrc, 0, 0, static_cast<double>(SourceRef::Kind::Bus),
                  static_cast<double>(s), 0, nullptr});
      return;
    }
  }
}

bool Engine::setMonitorSource(const std::string& sourceId, std::string& err) {
  std::lock_guard<std::mutex> lock(apiMutex_);
  if (sourceId.rfind("PFL:", 0) == 0) {
    if (channelSlot(sourceId.substr(4)) < 0) { err = "unknown PFL channel"; return false; }
  } else if (sourceId != "MAIN" && sourceId != "SUB" && sourceId.rfind("BAND:", 0) != 0) {
    bool ok = false;
    for (const auto& b : cfg_.buses) if (b.id == sourceId) ok = true;
    if (!ok) { err = "unknown monitor source"; return false; }
  }
  cfg_.master.monitorSource = sourceId;
  setMonitorSourceInternal(sourceId);
  return true;
}

bool Engine::setMonitorMuted(bool muted) {
  std::lock_guard<std::mutex> lock(apiMutex_);
  monitorMuted_ = muted;
  enqueueCmd({Cmd::K::MonMute, 0, 0, muted ? 1.0 : 0.0, 0, 0, nullptr});
  return true;
}

bool Engine::setMonitorLevelDb(double db) {
  std::lock_guard<std::mutex> lock(apiMutex_);
  monitorLevelDb_ = clampv(db, -60.0, 6.0);
  enqueueCmd({Cmd::K::MonGain, 0, 0, dbToGain(monitorLevelDb_), 0, 0, nullptr});
  return true;
}

bool Engine::setObsTap(bool on) {
  obsTapOn_.store(on, std::memory_order_relaxed);
  return true;
}

bool Engine::recordStart(const std::string& path, std::string& err) {
  if (!running_.load(std::memory_order_relaxed)) { err = "engine not running"; return false; }
  return recorder_.start(path, static_cast<uint32_t>(graph_.sampleRate), err);
}

void Engine::recordStop() { recorder_.stop(); }

bool Engine::readSpectrum(int target, std::vector<uint8_t>& bytes, double& binHz) {
  SpectrumPod sp;
  if (!analysis_.loadSpectrum(sp)) return false;
  if (target == 0) {
    bytes.assign(sp.post, sp.post + sp.postBins);
    binHz = sp.postBinHz;
  } else {
    bytes.assign(sp.pre, sp.pre + sp.preBins);
    binHz = sp.preBinHz;
  }
  return true;
}

}  // namespace udac

namespace udac {
namespace {
constexpr double kGateDb = -55.0;
constexpr double kGateHoldMs = 2000.0;
constexpr double kGateDecayDbps = 1.0;
constexpr double kSettleTolDb = 0.75;
constexpr double kCapMarginDb = 1.0;
constexpr double kRecoverTau = 1.2;
const char* sourceNameFor(SourceType t) {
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
}  // namespace

// ============================================================================
// Intelligence supervisor (legacy 40 ms loop, faithful port)
// ============================================================================

void Engine::levelerStep(LevelerState& st, const IntelligenceCfg& ic, double rmsDb, double peakDb,
                         double manualDb, bool autoMode, bool isMaster) {
  const double dt = 0.04;
  const bool slow = ic.agcResponse == "slow";
  const bool fast = ic.agcResponse == "fast";
  const double riseTau = isMaster ? 0.5 : (slow ? 0.7 : fast ? 0.35 : 0.5);
  const double dDown = 1.0 - std::exp(-dt / 0.15);
  const double dUp = 1.0 - std::exp(-dt / riseTau);
  st.rmsDb = clampv(rmsDb, -120.0, 12.0);
  st.peakDb = clampv(peakDb, -120.0, 12.0);
  const double dA = rmsDb < st.slowDb ? dDown : dUp;
  st.slowDb += (rmsDb - st.slowDb) * dA;
  st.fastPeakDb = std::max(peakDb, st.fastPeakDb - dt * 6.0);
  st.slowPeakDb += (peakDb - st.slowPeakDb) * (1.0 - std::exp(-dt / 0.6));

  const double attackRate = isMaster ? 3.0 : (slow ? 6.0 : fast ? 16.0 : 10.0);
  const double rel0 = isMaster ? 1.5 : (slow ? 4.0 : fast ? 12.0 : 8.0);
  const double rel1 = isMaster ? 1.5 : (slow ? 3.0 : fast ? 9.0 : 6.0);
  const double rel2 = isMaster ? 1.5 : (slow ? 2.0 : fast ? 6.0 : 4.0);
  const double dwellMs = isMaster ? 1500.0 : (slow ? 500.0 : fast ? 150.0 : 300.0);
  const double deadband = isMaster ? std::max(2.5, ic.agcDeadbandDb) : ic.agcDeadbandDb;

  if (!st.engaged) {
    if (st.gainDb > 0.001) st.gainDb = std::max(0.0, st.gainDb - 6.0 * dt);
    else if (st.gainDb < -0.001) st.gainDb = std::min(0.0, st.gainDb + 6.0 * dt);
    else st.gainDb = 0.0;
    st.phase = "idle";
    st.belowSince = st.gateSince = 0.0;
    return;
  }
  if (!autoMode) {
    st.gainDb = clampv(manualDb, -ic.agcMaxCutDb, ic.agcMaxBoostDb);
    st.phase = "manual";
    st.suggestedDb = clampv(ic.agcTargetDb - st.slowDb, -ic.agcMaxCutDb, ic.agcMaxBoostDb);
    return;
  }
  // Silence gate.
  if (st.slowDb < kGateDb) {
    st.gateSince += dt * 1000.0;
    st.belowSince = 0.0;
    if (st.gateSince >= kGateHoldMs) {
      if (st.gainDb > 0.001) st.gainDb = std::max(0.0, st.gainDb - kGateDecayDbps * dt);
      st.phase = "gated";
      return;
    }
  } else {
    st.gateSince = 0.0;
  }
  // Staging cap.
  const double ceilingCap =
      st.slowPeakDb <= -100.0 ? ic.agcMaxBoostDb
                              : std::min(ic.agcCeilingDb - st.slowPeakDb, ic.agcMaxBoostDb);
  if (st.gainDb > ceilingCap + kCapMarginDb) {
    st.gainDb = std::max(ceilingCap, st.gainDb - attackRate * dt);
    st.phase = "trim";
  }
  // Ride.
  const double error = ic.agcTargetDb - st.slowDb;
  const double desired = clampv(error, -ic.agcMaxCutDb, ic.agcMaxBoostDb);
  const bool settled = std::fabs(desired - st.gainDb) < kSettleTolDb;
  const bool wantMove = std::fabs(error) > deadband || !settled;
  if (!wantMove) {
    st.belowSince = 0.0;
    st.phase = "hold";
    return;
  }
  double move = desired;
  if (move > st.gainDb + 0.05 && error > deadband) {
    if (st.belowSince * 1000.0 < dwellMs) move = desired;  // dwell not met: hold below
    if (st.belowSince * 1000.0 < dwellMs) {
      st.belowSince += dt;
      st.phase = "hold";
      return;
    }
  } else {
    st.belowSince = 0.0;
  }
  if (move > st.gainDb + 0.01) {
    const double rate = error > 8.0 ? rel0 : (error > 3.0 ? rel1 : rel2);
    st.gainDb = std::min(std::min(move, ceilingCap), st.gainDb + rate * dt);
    st.phase = "boost";
  } else if (move < st.gainDb - 0.01) {
    st.gainDb = std::max(move, st.gainDb - attackRate * dt);
    st.phase = "trim";
  } else {
    st.phase = "hold";
  }
  st.gainDb = clampv(st.gainDb, -ic.agcMaxCutDb, ic.agcMaxBoostDb);
}

void Engine::intelTick(double dt, uint64_t nowNs) {
  (void)nowNs;
  if (!running_.load(std::memory_order_acquire)) return;
  // Global lock order: apiMutex_ -> intelMutex_. Take a snapshot of config
  // values under apiMutex_ first, run DSP math under intelMutex_, then if the
  // master guard curve changed publish it under apiMutex_ -> intelMutex_.
  IntelligenceCfg ic;
  std::vector<std::string> chIds;
  std::array<double, kGeqBands> masterProgBands{};
  {
    std::lock_guard<std::mutex> lock(apiMutex_);
    if (!running_.load(std::memory_order_relaxed)) return;
    ic = cfg_.intelligence;
    for (const auto& c : cfg_.channels) chIds.push_back(c.id);
    for (const auto& g : cfg_.geqInstances) {
      if (g.id == cfg_.master.masterGeqId) {
        masterProgBands = g.bands;
        break;
      }
    }
  }
  const double wall = static_cast<double>(nowMillisWall()) / 1000.0;
  MeterFrame mf;
  const bool haveMf = readMeters(mf);
  GuardPod gp{};
  analysis_.loadGuard(gp);

  double publishGuardTau = 0.0;
  {
    std::lock_guard<std::mutex> lock(intelMutex_);
    const bool intelOn = ic.enabled;
    const bool autoMode = ic.mode != "manual";

    // ---- Per-channel levelers ----
    for (uint32_t s = 0; s < kMaxChannels; ++s) {
      LevelerState& st = levelers_[s];
      ChannelRt* ch = graph_.channels[s].load(std::memory_order_acquire);
      const bool present = s < chIds.size() && ch;
      const bool excluded = present && std::find(ic.agcExcluded.begin(), ic.agcExcluded.end(),
                                                 chIds[s]) != ic.agcExcluded.end();
      const bool hasSignal = present && ch->source != SourceType::Open;
      st.engaged = intelOn && ic.agcOn && present && !excluded && hasSignal;
      if (!present) {
        st = LevelerState{};
        continue;
      }
      double rmsDb = -120.0, peakDb = -120.0;
      if (haveMf && s < mf.nCh) {
        rmsDb = mf.chDrive[s][1] > 1e-6 ? 20.0 * std::log10(mf.chDrive[s][1]) : -120.0;
        peakDb = mf.chDrive[s][0] > 1e-6 ? 20.0 * std::log10(mf.chDrive[s][0]) : -120.0;
      }
      double manualDb = 0.0;
      for (const auto& mg : ic.manualChannelGain) {
        if (mg.first == chIds[s]) manualDb = mg.second;
      }
      levelerStep(st, ic, rmsDb, peakDb, manualDb, autoMode, false);
      // Hot channel detection + clip latch (post-panner window).
      double outPeak = haveMf && s < mf.nCh ? mf.chOut[s][0] : 0.0;
      if (outPeak >= 0.995) st.clipUntil = wall + 1.5;
      st.clip = wall < st.clipUntil;
      if (outPeak >= 0.9) {
        if (st.hotSince <= 0) st.hotSince = wall;
        if (wall - st.hotSince > 0.8 && wall - lastPhaseLog_ > 4.0) {
          lastPhaseLog_ = wall;
          if (autoMode) {
            log("warn", "channel " + chIds[s] + " running hot (peak >= -1 dBFS)");
          } else {
            IntelSuggestion sg;
            sg.id = nextSuggestionId_++;
            sg.kind = "channel";
            sg.channelId = chIds[s];
            sg.cutDb = -ic.guardStepDb;
            sg.ts = static_cast<uint64_t>(wall * 1000.0);
            suggestions_.push_back(std::move(sg));
          }
        }
      } else {
        st.hotSince = 0.0;
      }
      ch->agcTargetDb.store(st.gainDb, std::memory_order_relaxed);
    }

    // ---- Master metering + guard ----
    MasterIntel& m = master_;
    {
      double rmsDb = -120.0, peakDb = -120.0;
      if (haveMf) {
        rmsDb = mf.masterLv[1] > 1e-6 ? 20.0 * std::log10(mf.masterLv[1]) : -120.0;
        peakDb = mf.masterLv[0] > 1e-6 ? 20.0 * std::log10(mf.masterLv[0]) : -120.0;
      }
      m.slowDb += (rmsDb - m.slowDb) * (1.0 - std::exp(-dt / 0.3));
      m.fastPeakDb = std::max(peakDb, m.fastPeakDb - dt * 6.0);
      const double gr = haveMf ? mf.masterGr : 0.0;
      m.limiterGrDb += (gr - m.limiterGrDb) * (1.0 - std::exp(-dt / 0.25));
      const bool stressed = m.limiterGrDb <= -ic.guardStressDb || peakDb >= -0.3;
      if (stressed) {
        if (m.stressSince <= 0) m.stressSince = wall;
        const bool first = !m.stressActive && (wall - m.stressSince) > 0.6;
        const bool restrike = m.stressActive && (wall - m.lastStrikeTs) > 1.5;
        if (first || restrike) {
          m.stressActive = true;
          m.lastEventTs = wall;
          m.lastStrikeTs = wall;
          m.recentEvents.push_back(wall);
          while (m.recentEvents.size() > 40) m.recentEvents.erase(m.recentEvents.begin());
          log("warn", "master stress event (limiter GR " +
                          std::to_string(static_cast<int>(m.limiterGrDb)) + " dB)");
          if (ic.guardOn) {
            if (autoMode) {
              // handleClipEvent (band attribution)
              double loudest = -120.0;
              for (double e : gp.bandEnergyDb) loudest = std::max(loudest, e);
              if (loudest > -80.0) {
                std::vector<uint32_t> candidates;
                for (uint32_t i = 0; i < kGeqBands; ++i) {
                  if (gp.bandEnergyDb[i] >= loudest - 10.0) candidates.push_back(i);
                }
                bool struck = false;
                if (candidates.size() <= 3) {
                  std::sort(candidates.begin(), candidates.end(), [&](uint32_t a, uint32_t b) {
                    if (masterProgBands[a] != masterProgBands[b])
                      return masterProgBands[a] > masterProgBands[b];
                    return gp.bandEnergyDb[a] > gp.bandEnergyDb[b];
                  });
                  for (uint32_t k = 0; k < candidates.size() && k < 3; ++k) {
                    const uint32_t i = candidates[k];
                    if (m.guardCuts[i] > -ic.guardMaxCutDb + 0.01) {
                      m.guardCuts[i] = std::max(m.guardCuts[i] - ic.guardStepDb, -ic.guardMaxCutDb);
                      m.strikes[i]++;
                      struck = true;
                    }
                  }
                }
                if (struck) {
                  publishGuardTau = 0.06;
                } else if (m.guardTrimDb > -ic.guardMaxCutDb + 0.01) {
                  m.guardTrimDb = std::max(m.guardTrimDb - ic.guardStepDb, -ic.guardMaxCutDb);
                  MasterRt* mr = graph_.master.load(std::memory_order_acquire);
                  if (mr) {
                    mr->guardTrimTargetDb.store(m.guardTrimDb, std::memory_order_relaxed);
                    mr->guardTrimTau.store(0.06, std::memory_order_relaxed);
                  }
                }
              }
            } else {
              // MANUAL: queue a suggestion (dedup by kind+band, max 4, 20 s expiry)
              double loudest = -120.0;
              for (double e : gp.bandEnergyDb) loudest = std::max(loudest, e);
              if (loudest > -80.0) {
                std::vector<uint32_t> candidates;
                for (uint32_t i = 0; i < kGeqBands; ++i) {
                  if (gp.bandEnergyDb[i] >= loudest - 10.0) candidates.push_back(i);
                }
                suggestions_.erase(std::remove_if(suggestions_.begin(), suggestions_.end(),
                                                  [&](const IntelSuggestion& sg) {
                                                    return wall * 1000.0 - static_cast<double>(sg.ts) > 20000.0;
                                                  }),
                                   suggestions_.end());
                if (suggestions_.size() < 4) {
                  IntelSuggestion sg;
                  sg.id = nextSuggestionId_++;
                  sg.ts = static_cast<uint64_t>(wall * 1000.0);
                  if (candidates.size() <= 3) {
                    sg.kind = "band";
                    sg.bands = candidates;
                    sg.cutDb = -ic.guardStepDb;
                    bool dup = false;
                    for (const auto& e : suggestions_) {
                      if (e.kind == "band" && e.bands == sg.bands) dup = true;
                    }
                    if (!dup) suggestions_.push_back(std::move(sg));
                  } else {
                    sg.kind = "broadband";
                    sg.cutDb = -ic.guardStepDb;
                    bool dup = false;
                    for (const auto& e : suggestions_) if (e.kind == "broadband") dup = true;
                    if (!dup) suggestions_.push_back(std::move(sg));
                  }
                }
              }
            }
          }
        }
      } else {
        m.stressSince = 0.0;
        m.stressActive = false;
      }
      m.clip = m.stressActive || (wall - m.lastEventTs < 1.2 && m.lastEventTs > 0);
      m.recentEvents.erase(std::remove_if(m.recentEvents.begin(), m.recentEvents.end(),
                                          [&](double t) { return wall - t > 10.0; }),
                           m.recentEvents.end());
      m.clipEvents10s = static_cast<uint32_t>(m.recentEvents.size());
      // Guard recovery.
      if (ic.guardOn && m.lastEventTs > 0 && (wall - m.lastEventTs) * 1000.0 > ic.guardReleaseMs) {
        bool any = false;
        for (uint32_t i = 0; i < kGeqBands; ++i) {
          const double cut = m.guardCuts[i];
          if (cut < -0.05) {
            m.guardCuts[i] = std::min(0.0, cut + (0.0 - cut) * (1.0 - std::exp(-dt / kRecoverTau)));
            any = true;
          } else if (cut < -0.001) {
            m.guardCuts[i] = 0.0;
            any = true;
          }
        }
        if (any && publishGuardTau <= 0.0) publishGuardTau = 0.25;
        if (m.guardTrimDb < -0.001) {
          m.guardTrimDb = std::min(0.0, m.guardTrimDb + (0.0 - m.guardTrimDb) *
                                                          (1.0 - std::exp(-dt / kRecoverTau)));
          MasterRt* mr = graph_.master.load(std::memory_order_acquire);
          if (mr) {
            mr->guardTrimTargetDb.store(m.guardTrimDb, std::memory_order_relaxed);
            mr->guardTrimTau.store(0.25, std::memory_order_relaxed);
          }
        }
      }
    }

    // ---- Optional slow bus trim (masterAgcOn) ----
    {
      LevelerState& st = masterAgcState_;
      st.engaged = intelOn && ic.masterAgcOn;
      double rmsDb = -120.0, peakDb = -120.0;
      MasterRt* mr = graph_.master.load(std::memory_order_acquire);
      if (mr) {
        // Drive measured post master-GEQ (guard ring, 8192 window).
        agcWin_.resize(8192);
        mr->guard.copyLastN(agcWin_.data(), 8192);
        LevelSample lv;
        analysePcmBlock(agcWin_.data(), 8192, lv);
        rmsDb = lv.rms > 1e-6 ? 20.0 * std::log10(lv.rms) : -120.0;
        peakDb = lv.peak > 1e-6 ? 20.0 * std::log10(lv.peak) : -120.0;
      }
      levelerStep(st, ic, rmsDb, peakDb, 0.0, true, true);
      m.agcDb = st.gainDb;
      m.agcPhase = st.phase;
      m.driveSlowDb = st.slowDb;
      m.driveQuasiPeakDb = st.slowPeakDb;
      m.suggestedMasterDb = clampv(std::min(0.0, ic.agcTargetDb - st.slowDb), -ic.agcMaxCutDb, 0.0);
      if (mr) mr->masterAgcTargetDb.store(st.gainDb, std::memory_order_relaxed);
    }
  }
  if (publishGuardTau > 0.0) {
    std::lock_guard<std::mutex> apiLock(apiMutex_);
    std::lock_guard<std::mutex> il(intelMutex_);
    publishMasterGuardCurve(publishGuardTau);
  }
}

// ============================================================================
// Suggestions / guard
// ============================================================================

bool Engine::applySuggestion(uint64_t id) {
  std::lock_guard<std::mutex> apiLock(apiMutex_);
  std::lock_guard<std::mutex> il(intelMutex_);
  const IntelligenceCfg& ic = cfg_.intelligence;
  for (auto it = suggestions_.begin(); it != suggestions_.end(); ++it) {
    if (it->id != id) continue;
    if (it->kind == "band") {
      for (uint32_t b : it->bands) {
        if (b < kGeqBands) {
          master_.guardCuts[b] = std::max(master_.guardCuts[b] + it->cutDb, -ic.guardMaxCutDb);
          master_.strikes[b]++;
        }
      }
      publishMasterGuardCurve(0.12);
    } else if (it->kind == "broadband") {
      master_.guardTrimDb = std::max(master_.guardTrimDb + it->cutDb, -ic.guardMaxCutDb);
      MasterRt* mr = graph_.master.load(std::memory_order_acquire);
      if (mr) {
        mr->guardTrimTargetDb.store(master_.guardTrimDb, std::memory_order_relaxed);
        mr->guardTrimTau.store(0.12, std::memory_order_relaxed);
      }
    } else if (it->kind == "channel") {
      // Channel suggestions are applied by the store via manualChannelGain.
    }
    suggestions_.erase(it);
    return true;
  }
  return false;
}

void Engine::dismissSuggestion(uint64_t id) {
  std::lock_guard<std::mutex> il(intelMutex_);
  suggestions_.erase(std::remove_if(suggestions_.begin(), suggestions_.end(),
                                    [&](const IntelSuggestion& s) { return s.id == id; }),
                     suggestions_.end());
}

void Engine::resetGuard() {
  std::lock_guard<std::mutex> apiLock(apiMutex_);
  std::lock_guard<std::mutex> il(intelMutex_);
  master_.guardCuts.fill(0.0);
  master_.strikes.fill(0);
  master_.guardTrimDb = 0.0;
  suggestions_.clear();
  publishMasterGuardCurve(0.12);
  MasterRt* mr = graph_.master.load(std::memory_order_acquire);
  if (mr) {
    mr->guardTrimTargetDb.store(0.0, std::memory_order_relaxed);
    mr->guardTrimTau.store(0.05, std::memory_order_relaxed);
  }
}

// ============================================================================
// Readouts
// ============================================================================

EngineStatsSnap Engine::readStats() {
  std::lock_guard<std::mutex> lock(apiMutex_);
  EngineStatsSnap s;
  const bool run = running_.load(std::memory_order_relaxed);
  const uint64_t total = cbTotal_.load(std::memory_order_relaxed);
  const uint64_t xruns = cbXruns_.load(std::memory_order_relaxed);
  s.sampleRate = run ? deviceInfo_.sampleRate : 0;
  s.baseLatencyMs = deviceInfo_.inputLatencyMs;
  s.outputLatencyMs = deviceInfo_.outputLatencyMs;
  s.state = run ? "running" : "closed";
  size_t nodes = 0;
  for (uint32_t i = 0; i < kMaxChannels; ++i) nodes += graph_.channels[i].load(std::memory_order_acquire) ? 30 : 0;
  for (uint32_t i = 0; i < kMaxBuses; ++i) nodes += graph_.buses[i].load(std::memory_order_acquire) ? 34 : 0;
  nodes += graph_.master.load(std::memory_order_acquire) ? 40 : 0;
  if (const CrossoverRt* x = graph_.crossover.load(std::memory_order_acquire)) {
    nodes += 10 + x->bands.size() * 6 + (x->subEnabled ? 8 : 0);
  }
  for (uint32_t i = 0; i < kMaxOutputs; ++i) {
    if (const OutputRt* o = graph_.outputs[i].load(std::memory_order_acquire)) {
      nodes += 5 + o->chain.size() * 4;
    }
  }
  nodes += graph_.broadcast.load(std::memory_order_acquire) ? 13 : 0;
  s.nodeCount = static_cast<uint32_t>(nodes);
  s.xruns = xruns;
  s.callbackTotal = total;
  s.stabilityPct = total > 200 ? (1.0 - static_cast<double>(xruns) / static_cast<double>(total)) * 100.0 : -1.0;
  return s;
}

EngineHealthSnap Engine::readHealth() {
  std::lock_guard<std::mutex> lock(apiMutex_);
  EngineHealthSnap h;
  const uint64_t count = cbCount_.load(std::memory_order_relaxed);
  const uint64_t sum = sumDurNs_.load(std::memory_order_relaxed);
  const uint64_t maxD = maxDurNs_.load(std::memory_order_relaxed);
  h.running = running_.load(std::memory_order_relaxed);
  h.device = activeDeviceId_;
  h.cbCount = count;
  h.cbLastMs = static_cast<double>(lastDurNs_.load(std::memory_order_relaxed)) / 1e6;
  h.cbAvgMs = count ? static_cast<double>(sum) / static_cast<double>(count) / 1e6 : 0.0;
  h.cbMaxMs = static_cast<double>(maxD) / 1e6;
  h.cbDeadlineMs = static_cast<double>(periodNs_) / 1e6;
  h.pctOfDeadlineMax = periodNs_ ? static_cast<double>(maxD) / static_cast<double>(periodNs_) * 100.0 : 0.0;
  h.xruns = cbXruns_.load(std::memory_order_relaxed);
  h.cmdDrops = cmdDrops_.load(std::memory_order_relaxed);
  h.recorderDrops = recorder_.droppedFrames();
  h.rtViolations = rt::violationCount();
  h.scrubbedSamples = scrubbedSamples_.load(std::memory_order_relaxed);
  h.roomIntegratedLufs = analysis_.roomIntegratedLufs();
  h.streamIntegratedLufs = analysis_.streamIntegratedLufs();
  GuardPod gp;
  if (analysis_.loadGuard(gp)) {
    h.feedbackPeakHz = gp.feedbackPeakHz;
    h.feedbackPeakRisk = gp.feedbackPeakRisk;
  }
  return h;
}

IntelStatusSnap Engine::readIntelStatus() {
  std::lock_guard<std::mutex> apiLock(apiMutex_);
  std::lock_guard<std::mutex> il(intelMutex_);
  IntelStatusSnap out;
  if (levelers_.size() < kMaxChannels) levelers_.resize(kMaxChannels);
  const IntelligenceCfg& ic = cfg_.intelligence;
  out.running = ic.enabled && running_.load(std::memory_order_relaxed);
  out.lastEventTs = master_.lastEventTs > 0.0 ? master_.lastEventTs * 1000.0 : 0.0;
  out.cfg = ic;
  out.channels.reserve(cfg_.channels.size());
  for (uint32_t s = 0; s < cfg_.channels.size() && s < kMaxChannels; ++s) {
    if (!graph_.channels[s].load(std::memory_order_relaxed)) continue;
    const LevelerState& st = levelers_[s];
    ChannelIntelSnap cs;
    cs.id = cfg_.channels[s].id;
    cs.name = cfg_.channels[s].name;
    cs.phase = st.phase;
    cs.engaged = st.engaged;
    cs.clip = st.clip;
    cs.gainDb = st.gainDb;
    cs.suggestedDb = st.suggestedDb;
    cs.rmsDb = st.rmsDb;
    cs.peakDb = st.peakDb;
    out.channels.push_back(std::move(cs));
  }
  out.masterSlowDb = master_.slowDb;
  out.masterFastPeakDb = master_.fastPeakDb;
  out.masterLimiterGrDb = master_.limiterGrDb;
  out.masterAgcDb = master_.agcDb;
  out.masterAgcPhase = master_.agcPhase;
  out.driveSlowDb = master_.driveSlowDb;
  out.driveQuasiPeakDb = master_.driveQuasiPeakDb;
  out.stress = master_.stress;
  out.stressActive = master_.stressActive;
  out.clip = master_.clip;
  out.clipEvents10s = master_.clipEvents10s;
  out.guardTrimDb = master_.guardTrimDb;
  out.suggestedMasterDb = master_.suggestedMasterDb;
  GuardPod gp;
  if (analysis_.loadGuard(gp)) {
    for (size_t i = 0; i < kGeqBands; ++i) out.bandEnergyDb[i] = gp.bandEnergyDb[i];
  } else {
    out.bandEnergyDb.fill(-120.0);
  }
  out.guardCuts = master_.guardCuts;
  out.strikes = master_.strikes;
  out.suggestions = suggestions_;
  for (auto& sg : out.suggestions) {
    if (!sg.channelId.empty() && sg.channelName.empty()) {
      for (const auto& c : cfg_.channels) {
        if (c.id == sg.channelId) { sg.channelName = c.name; break; }
      }
    }
  }
  return out;
}

std::vector<EngineEvent> Engine::readEvents(uint32_t limit) {
  std::lock_guard<std::mutex> lock(eventsMutex_);
  const size_t n = std::min<size_t>(events_.size(), limit ? limit : 50);
  std::vector<EngineEvent> out;
  out.reserve(n);
  for (size_t i = events_.size() - n; i < events_.size(); ++i) {
    out.push_back(events_[i]);
  }
  return out;
}

std::string Engine::activeDeviceId() {
  std::lock_guard<std::mutex> lock(apiMutex_);
  return activeDeviceId_;
}

bool Engine::monitorMuted() {
  std::lock_guard<std::mutex> lock(apiMutex_);
  return monitorMuted_;
}

double Engine::monitorLevelDb() {
  std::lock_guard<std::mutex> lock(apiMutex_);
  return monitorLevelDb_;
}

std::string Engine::statsJson() {
  std::lock_guard<std::mutex> lock(apiMutex_);
  const uint64_t total = cbTotal_.load(std::memory_order_relaxed);
  const uint64_t xruns = cbXruns_.load(std::memory_order_relaxed);
  Json j = Json::makeObj();
  j.set("sampleRate", Json::makeNum(running_.load(std::memory_order_relaxed) ? deviceInfo_.sampleRate : 0));
  j.set("baseLatencyMs", Json::makeNum(deviceInfo_.inputLatencyMs));
  j.set("outputLatencyMs", Json::makeNum(deviceInfo_.outputLatencyMs));
  j.set("state", Json::makeStr(running_.load(std::memory_order_relaxed) ? "running" : "closed"));
  size_t nodes = 0;
  for (uint32_t i = 0; i < kMaxChannels; ++i) nodes += graph_.channels[i].load(std::memory_order_acquire) ? 30 : 0;
  for (uint32_t i = 0; i < kMaxBuses; ++i) nodes += graph_.buses[i].load(std::memory_order_acquire) ? 34 : 0;
  nodes += graph_.master.load(std::memory_order_acquire) ? 40 : 0;
  if (const CrossoverRt* x = graph_.crossover.load(std::memory_order_acquire)) {
    nodes += 10 + x->bands.size() * 6 + (x->subEnabled ? 8 : 0);
  }
  for (uint32_t i = 0; i < kMaxOutputs; ++i) {
    if (const OutputRt* o = graph_.outputs[i].load(std::memory_order_acquire)) {
      nodes += 5 + o->chain.size() * 4;
    }
  }
  nodes += graph_.broadcast.load(std::memory_order_acquire) ? 13 : 0;
  j.set("nodeCount", Json::makeNum(static_cast<double>(nodes)));
  j.set("xruns", Json::makeNum(static_cast<double>(xruns)));
  j.set("callbackTotal", Json::makeNum(static_cast<double>(total)));
  j.set("stabilityPct", Json::makeNum(total > 200 ? (1.0 - static_cast<double>(xruns) / static_cast<double>(total)) * 100.0 : -1.0));
  return j.dump();
}

std::string Engine::healthJson() {
  std::lock_guard<std::mutex> lock(apiMutex_);
  const uint64_t count = cbCount_.load(std::memory_order_relaxed);
  const uint64_t sum = sumDurNs_.load(std::memory_order_relaxed);
  const uint64_t maxD = maxDurNs_.load(std::memory_order_relaxed);
  Json j = Json::makeObj();
  j.set("engine", Json::makeStr(engineVersionString()));
  j.set("running", Json::makeBool(running_.load(std::memory_order_relaxed)));
  j.set("device", Json::makeStr(activeDeviceId_));
  Json cb = Json::makeObj();
  cb.set("count", Json::makeNum(static_cast<double>(count)));
  cb.set("lastMs", Json::makeNum(static_cast<double>(lastDurNs_.load(std::memory_order_relaxed)) / 1e6));
  cb.set("avgMs", Json::makeNum(count ? static_cast<double>(sum) / static_cast<double>(count) / 1e6 : 0.0));
  cb.set("maxMs", Json::makeNum(static_cast<double>(maxD) / 1e6));
  cb.set("deadlineMs", Json::makeNum(static_cast<double>(periodNs_) / 1e6));
  cb.set("pctOfDeadlineMax", Json::makeNum(periodNs_ ? static_cast<double>(maxD) / static_cast<double>(periodNs_) * 100.0 : 0.0));
  j.set("callback", std::move(cb));
  j.set("xruns", Json::makeNum(static_cast<double>(cbXruns_.load(std::memory_order_relaxed))));
  j.set("cmdDrops", Json::makeNum(static_cast<double>(cmdDrops_.load(std::memory_order_relaxed))));
  j.set("recorderDrops", Json::makeNum(static_cast<double>(recorder_.droppedFrames())));
  j.set("rtViolations", Json::makeNum(static_cast<double>(rt::violationCount())));
  j.set("scrubbedSamples", Json::makeNum(static_cast<double>(scrubbedSamples_.load(std::memory_order_relaxed))));
  j.set("roomIntegratedLufs", Json::makeNum(analysis_.roomIntegratedLufs()));
  j.set("streamIntegratedLufs", Json::makeNum(analysis_.streamIntegratedLufs()));
  GuardPod gp;
  if (analysis_.loadGuard(gp)) {
    j.set("feedbackPeakHz", Json::makeNum(gp.feedbackPeakHz));
    j.set("feedbackPeakRisk", Json::makeNum(gp.feedbackPeakRisk));
  }
  return j.dump();
}

std::string Engine::intelStatusJson() {
  std::lock_guard<std::mutex> apiLock(apiMutex_);
  std::lock_guard<std::mutex> il(intelMutex_);
  std::vector<std::string> chIds;
  std::vector<std::string> chNames;
  chIds.reserve(cfg_.channels.size());
  chNames.reserve(cfg_.channels.size());
  for (const auto& c : cfg_.channels) {
    chIds.push_back(c.id);
    chNames.push_back(c.name);
  }
  chIdCount_.store(chIds.size(), std::memory_order_relaxed);
  const auto chIdBySlot = [&](uint32_t s) -> std::string {
    return s < chIds.size() ? chIds[s] : std::string("?");
  };
  const auto chNameById = [&](const std::string& id) -> std::string {
    for (size_t i = 0; i < chIds.size(); ++i) {
      if (chIds[i] == id) return chNames[i];
    }
    return "";
  };
  if (levelers_.size() < kMaxChannels) levelers_.resize(kMaxChannels);
  const IntelligenceCfg& ic = cfg_.intelligence;
  Json j = Json::makeObj();
  j.set("running", Json::makeBool(ic.enabled && running_.load(std::memory_order_relaxed)));
  // intelMutex_ is held: master_ is stable here.
  j.set("lastEventTs", master_.lastEventTs > 0.0 ? Json::makeNum(master_.lastEventTs * 1000.0)
                                                 : Json::null());
  Json cfgJ = Json::makeObj();
  cfgJ.set("enabled", Json::makeBool(ic.enabled));
  cfgJ.set("mode", Json::makeStr(ic.mode));
  cfgJ.set("agcOn", Json::makeBool(ic.agcOn));
  cfgJ.set("agcTargetDb", Json::makeNum(ic.agcTargetDb));
  cfgJ.set("agcCeilingDb", Json::makeNum(ic.agcCeilingDb));
  cfgJ.set("agcDeadbandDb", Json::makeNum(ic.agcDeadbandDb));
  cfgJ.set("agcResponse", Json::makeStr(ic.agcResponse));
  cfgJ.set("agcMaxBoostDb", Json::makeNum(ic.agcMaxBoostDb));
  cfgJ.set("agcMaxCutDb", Json::makeNum(ic.agcMaxCutDb));
  cfgJ.set("masterAgcOn", Json::makeBool(ic.masterAgcOn));
  cfgJ.set("guardOn", Json::makeBool(ic.guardOn));
  cfgJ.set("guardStressDb", Json::makeNum(ic.guardStressDb));
  cfgJ.set("guardStepDb", Json::makeNum(ic.guardStepDb));
  cfgJ.set("guardMaxCutDb", Json::makeNum(ic.guardMaxCutDb));
  cfgJ.set("guardReleaseMs", Json::makeNum(ic.guardReleaseMs));
  cfgJ.set("softCeilingOn", Json::makeBool(ic.softCeilingOn));
  j.set("cfg", std::move(cfgJ));

  Json channels = Json::makeArr();
  for (uint32_t s = 0; s < kMaxChannels; ++s) {
    const LevelerState& st = levelers_[s];
    if (s >= chIdCount_ || !graph_.channels[s].load(std::memory_order_relaxed)) continue;
    Json cj = Json::makeObj();
    cj.set("id", Json::makeStr(chIdBySlot(s)));
    cj.set("active", Json::makeBool(true));
    cj.set("engaged", Json::makeBool(st.engaged));
    cj.set("rmsDb", Json::makeNum(st.rmsDb));
    cj.set("peakDb", Json::makeNum(st.peakDb));
    cj.set("gainDb", Json::makeNum(st.gainDb));
    cj.set("suggestedDb", Json::makeNum(st.suggestedDb));
    cj.set("phase", Json::makeStr(st.phase));
    cj.set("clip", Json::makeBool(st.clip));
    channels.push(std::move(cj));
  }
  j.set("channels", std::move(channels));

  const MasterIntel& m = master_;
  Json mj = Json::makeObj();
  mj.set("rmsDb", Json::makeNum(m.slowDb));
  mj.set("peakDb", Json::makeNum(m.fastPeakDb));
  mj.set("agcDb", Json::makeNum(m.agcDb));
  mj.set("agcPhase", Json::makeStr(m.agcPhase));
  mj.set("limiterGrDb", Json::makeNum(m.limiterGrDb));
  mj.set("stress", Json::makeBool(m.stressActive));
  mj.set("guardTrimDb", Json::makeNum(m.guardTrimDb));
  mj.set("clip", Json::makeBool(m.clip));
  mj.set("clipEvents10s", Json::makeNum(m.clipEvents10s));
  Json be = Json::makeArr();
  GuardPod gp;
  if (analysis_.loadGuard(gp)) {
    for (double e : gp.bandEnergyDb) be.push(Json::makeNum(e));
  } else {
    for (int i = 0; i < 31; ++i) be.push(Json::makeNum(-120.0));
  }
  mj.set("bandEnergyDb", std::move(be));
  Json gc = Json::makeArr();
  for (double c : m.guardCuts) gc.push(Json::makeNum(c));
  mj.set("guardCuts", std::move(gc));
  Json st = Json::makeArr();
  for (uint32_t s2 : m.strikes) st.push(Json::makeNum(s2));
  mj.set("strikes", std::move(st));
  Json sugg = Json::makeArr();
  for (const auto& sg : suggestions_) {
    Json sj = Json::makeObj();
    sj.set("id", Json::makeNum(static_cast<double>(sg.id)));
    sj.set("kind", Json::makeStr(sg.kind));
    if (!sg.bands.empty()) {
      Json b = Json::makeArr();
      for (uint32_t x : sg.bands) b.push(Json::makeNum(x));
      sj.set("bands", std::move(b));
    }
    if (!sg.channelId.empty()) {
      sj.set("channelId", Json::makeStr(sg.channelId));
      const std::string nm = chNameById(sg.channelId);
      if (!nm.empty()) sj.set("channelName", Json::makeStr(nm));
    }
    sj.set("cutDb", Json::makeNum(sg.cutDb));
    sj.set("ts", Json::makeNum(static_cast<double>(sg.ts)));
    sugg.push(std::move(sj));
  }
  mj.set("suggestions", std::move(sugg));
  mj.set("suggestedMasterDb", Json::makeNum(m.suggestedMasterDb));
  j.set("master", std::move(mj));
  return j.dump();
}

std::string Engine::eventsJson(uint32_t limit) {
  std::lock_guard<std::mutex> lock(eventsMutex_);
  Json arr = Json::makeArr();
  const size_t n = std::min<size_t>(events_.size(), limit ? limit : 50);
  for (size_t i = events_.size() - n; i < events_.size(); ++i) {
    Json e = Json::makeObj();
    e.set("ts", Json::makeNum(static_cast<double>(events_[i].ts)));
    e.set("level", Json::makeStr(events_[i].level));
    e.set("message", Json::makeStr(events_[i].msg));
    arr.push(std::move(e));
  }
  return arr.dump();
}

std::string Engine::traceJson(const std::string& chId) {
  std::lock_guard<std::mutex> lock(apiMutex_);
  const int slot = channelSlot(chId);
  if (slot < 0) return "{\"error\":\"unknown channel\"}";
  const ChannelParams& p = cfg_.channels[static_cast<size_t>(slot)];
  Json j = Json::makeObj();
  j.set("channel", Json::makeStr(chId));
  Json stages = Json::makeArr();
  auto stage = [&](const std::string& name, Json detail) {
    Json s = Json::makeObj();
    s.set("stage", Json::makeStr(name));
    s.set("detail", std::move(detail));
    stages.push(std::move(s));
  };
  {
    Json d = Json::makeObj();
    d.set("source", Json::makeStr(sourceNameFor(p.source)));
    d.set("levelDb", Json::makeNum(p.sourceLevel));
    stage("source", std::move(d));
  }
  {
    Json d = Json::makeObj();
    d.set("inputClass", Json::makeStr(p.inputClass == InputClass::Mic ? "mic" : p.inputClass == InputClass::Line ? "line" : "di"));
    d.set("pad", Json::makeBool(p.pad));
    d.set("driveDb", Json::makeNum(p.driveDb));
    d.set("polarity", Json::makeBool(p.polarity));
    stage("preamp", std::move(d));
  }
  {
    Json d = Json::makeObj();
    d.set("on", Json::makeBool(p.diOn));
    d.set("type", Json::makeStr(p.diType == DiType::Active ? "active" : "passive"));
    d.set("padDb", Json::makeNum(p.diPadDb));
    d.set("lift", Json::makeBool(p.diLift));
    stage("di", std::move(d));
  }
  {
    Json d = Json::makeObj();
    d.set("on", Json::makeBool(p.hpfOn));
    d.set("freq", Json::makeNum(p.hpfOn ? p.hpfFreq : 5.0));
    d.set("lpfFreq", Json::makeNum(p.lpfOn ? p.lpfFreq : 21000.0));
    d.set("delayMs", Json::makeNum(p.delayMs));
    stage("filters", std::move(d));
  }
  stage("geq", Json::makeObj().set("instanceId", Json::makeStr(p.geqInstanceId.empty() ? "(none)" : p.geqInstanceId)));
  {
    Json d = Json::makeObj();
    d.set("on", Json::makeBool(p.peqOn));
    Json bands = Json::makeArr();
    for (const auto& b : p.peqBands) {
      Json bj = Json::makeObj();
      bj.set("on", Json::makeBool(b.on));
      bj.set("type", Json::makeStr(peqBandTypeName(b.type)));
      bj.set("freq", Json::makeNum(b.freq));
      bj.set("q", Json::makeNum(b.q));
      bj.set("gainDb", Json::makeNum(b.gain));
      bands.push(std::move(bj));
    }
    d.set("bands", std::move(bands));
    stage("peq", std::move(d));
  }
  {
    Json d = Json::makeObj();
    d.set("on", Json::makeBool(p.compOn));
    d.set("thresholdDb", Json::makeNum(p.comp.threshold));
    d.set("ratio", Json::makeNum(p.comp.ratio));
    d.set("makeupDb", Json::makeNum(p.comp.makeup));
    d.set("latencyMs", Json::makeNum(p.compOn ? 6.0 : 0.0));
    stage("dynamics", std::move(d));
  }
  {
    Json d = Json::makeObj();
    d.set("faderDb", Json::makeNum(p.fader));
    d.set("mute", Json::makeBool(p.mute));
    d.set("solo", Json::makeBool(p.solo));
    d.set("pan", Json::makeNum(p.pan));
    d.set("mainOn", Json::makeBool(p.mainOn));
    stage("fader", std::move(d));
  }
  {
    Json d = Json::makeObj();
    for (const auto& sv : p.sends) d.set(sv.first, Json::makeNum(sv.second));
    stage("sends", std::move(d));
  }
  {
    Json d = Json::makeObj();
    d.set("destination", Json::makeStr("MAIN -> master chain -> limiter/ceiling -> monitor/crossover/outputs/broadcast"));
    d.set("limiterLatencyMs", Json::makeNum(6.0));
    stage("routing", std::move(d));
  }
  j.set("stages", std::move(stages));
  return j.dump();
}

size_t Engine::obsDrain(float* dst, size_t maxFrames) {
  return obsRing_.pop(dst, maxFrames * 2) / 2;
}

// ============================================================================
// Offline deterministic render (CLI/tests)
// ============================================================================

bool Engine::offlineRender(double seconds, const std::string& outWavPath, std::string& err) {
  ConsoleConfig cfgCopy;
  {
    std::lock_guard<std::mutex> lock(apiMutex_);
    cfgCopy = cfg_;
  }
  const uint32_t sr = kDefaultRate;
  ConsoleGraph g;
  g.sampleRate = sr;
  TestSources test;
  test.buffers.build(sr, 0x9E3779B97F4A7C15ull);
  auto mk = [](const std::vector<float>& v) { return std::make_shared<const std::vector<float>>(v); };
  test.pink = mk(test.buffers.pink);
  test.white = mk(test.buffers.white);
  test.sweep = mk(test.buffers.sweep);
  test.hum50 = mk(test.buffers.hum50);
  test.hum60 = mk(test.buffers.hum60);
  g.test = &test;
  RenderCtx ctx;
  ctx.init();

  // Build a private graph from the config.
  Reclaimer rec;
  for (const auto& gi : cfgCopy.geqInstances) {
    auto holder = std::make_unique<GeqCurveHolder>();
    holder->id = gi.id;
    auto* snap = new GeqCurveSnap();
    snap->programmed = gi.bands;
    snap->tau = 0.015;
    snap->bypass = gi.bypass;
    holder->snap.store(snap, std::memory_order_release);
    holder->bypass.store(gi.bypass, std::memory_order_release);
    g.curves.push_back(std::move(holder));
  }
  BuildEnv env{sr, &test, &g, &rec, &cfgCopy.buses};
  const auto curveOf = [&](const std::string& id) -> GeqCurveHolder* {
    if (id.empty()) return nullptr;
    for (auto& h : g.curves) if (h->id == id) return h.get();
    return nullptr;
  };
  for (uint32_t i = 0; i < cfgCopy.buses.size() && i < kMaxBuses; ++i) {
    g.buses[i].store(buildBus(cfgCopy.buses[i], env, curveOf(cfgCopy.buses[i].geqInstanceId)),
                     std::memory_order_release);
  }
  for (uint32_t i = 0; i < cfgCopy.channels.size() && i < kMaxChannels; ++i) {
    const ChannelParams& p = cfgCopy.channels[i];
    ChannelRt* ch = buildChannel(p, env, i, curveOf(p.geqInstanceId));
    for (const auto& sv : p.sends) {
      for (uint32_t s = 0; s < cfgCopy.buses.size() && s < kMaxBuses; ++s) {
        if (cfgCopy.buses[s].id == sv.first && sv.first != "MAIN") {
          ChannelRt::Send send;
          send.busSlot = s;
          bool on = true;
          for (const auto& o : p.sendOns) if (o.first == sv.first) on = o.second;
          send.gain.init(on ? dbToGain(sv.second) : 0.0);
          send.gain.setTau(sr, 0.02);
          ch->sends.push_back(std::move(send));
        }
      }
    }
    g.channels[i].store(ch, std::memory_order_release);
  }
  // Local curve storage (thread-safe, lifetime spans the offline render).
  std::vector<float> offSoft = makeSoftCeilingCurve(kCeilingCurveN);
  std::vector<float> offIdent(kCeilingCurveN);
  for (size_t i = 0; i < kCeilingCurveN; ++i) {
    offIdent[i] = static_cast<float>(-1.0 + 2.0 * static_cast<double>(i) /
                                                static_cast<double>(kCeilingCurveN - 1));
  }
  struct OfflineGraphGuard {
    ConsoleGraph& g;
    ~OfflineGraphGuard() {
      for (uint32_t i = 0; i < kMaxChannels; ++i) {
        delete g.channels[i].exchange(nullptr, std::memory_order_relaxed);
      }
      for (uint32_t i = 0; i < kMaxBuses; ++i) {
        delete g.buses[i].exchange(nullptr, std::memory_order_relaxed);
      }
      delete g.master.exchange(nullptr, std::memory_order_relaxed);
      delete g.crossover.exchange(nullptr, std::memory_order_relaxed);
      for (uint32_t i = 0; i < kMaxOutputs; ++i) {
        delete g.outputs[i].exchange(nullptr, std::memory_order_relaxed);
      }
      delete g.broadcast.exchange(nullptr, std::memory_order_relaxed);
    }
  } graphGuard{g};

  {
    MasterRt* m = buildMaster(cfgCopy.master, env, curveOf(cfgCopy.master.masterGeqId),
                              cfgCopy.intelligence.softCeilingOn);
    m->ceilingCurve.store(cfgCopy.intelligence.enabled && cfgCopy.intelligence.softCeilingOn
                              ? &offSoft
                              : &offIdent,
                          std::memory_order_release);
    g.master.store(m, std::memory_order_release);
  }
  {
    CrossoverRt* x = buildCrossover(cfgCopy.crossover, env);
    if (!cfgCopy.crossover.inputEqId.empty()) {
      x->inputEqCurve = curveOf(cfgCopy.crossover.inputEqId);
      x->inputEq.prepare(sr, x->inputEqCurve);
    }
    g.crossover.store(x, std::memory_order_release);
  }
  for (uint32_t i = 0; i < cfgCopy.outputs.size() && i < kMaxOutputs; ++i) {
    OutputRt* o = buildOutput(cfgCopy.outputs[i], env, g.curves);
    if (o->src.kind == SourceRef::Kind::Bus) {
      for (uint32_t s = 0; s < cfgCopy.buses.size() && s < kMaxBuses; ++s) {
        if (cfgCopy.buses[s].id == cfgCopy.outputs[i].source) o->src.index = s;
      }
    }
    o->hwChannel = -1;
    g.outputs[i].store(o, std::memory_order_release);
  }
  g.broadcast.store(buildBroadcast(cfgCopy.broadcastDsp, env), std::memory_order_release);

  // Initial params: enqueue then drain synchronously.
  {
    // Reuse the live engine's param composer against the private graph by
    // issuing direct smoother targets (offline: no concurrency).
    for (uint32_t i = 0; i < cfgCopy.channels.size() && i < kMaxChannels; ++i) {
      const ChannelParams& p = cfgCopy.channels[i];
      ChannelRt* ch = g.channels[i].load(std::memory_order_relaxed);
      if (!ch) continue;
      ch->srcGain.init(p.source == SourceType::Open ? 0.0
                                                    : dbToGain(p.sourceLevel + (p.pad ? -20.0 : 0.0)));
      ch->trimGain.init(dbToGain(p.trim));
      ch->polGain.init(p.polarity ? -1.0 : 1.0);
      ch->hpfF.init(p.hpfOn ? p.hpfFreq : 5.0);
      ch->lpfF.init(p.lpfOn ? p.lpfFreq : 21000.0);
      ch->delay.setTarget(p.delayMs / 1000.0);
      ch->satCurve.store(new std::vector<float>(makeSaturationCurve(
          p.driveChar == DriveChar::Tape ? "tape" : p.driveChar == DriveChar::Trans ? "trans" : "tube",
          p.driveDb, kSatCurveN)), std::memory_order_release);
      ch->satWet.init(p.driveDb > 0 ? 1.0 : 0.0);
      ch->satDry.init(p.driveDb > 0 ? 0.0 : 1.0);
      ch->clipWet.init(p.clipGuard ? 1.0 : 0.0);
      ch->clipDry.init(p.clipGuard ? 0.0 : 1.0);
      ch->compWet.init(p.compOn ? 1.0 : 0.0);
      ch->compDry.init(p.compOn ? 0.0 : 1.0);
      ch->compMakeup.init(dbToGain(p.compOn ? p.comp.makeup : 0.0));
      ch->comp.setParams({p.comp.threshold, p.comp.knee, p.comp.ratio, p.comp.attack, p.comp.release});
      ch->fader.init(p.fader <= -59.5 || p.mute ? 0.0 : dbToGain(p.fader));
      ch->panner.setPan(p.pan);
      ch->mainGain.init(p.mainOn ? 1.0 : 0.0);
      ch->diPadGain.init(p.diOn ? dbToGain(-p.diPadDb) : 1.0);
      for (uint32_t b = 0; b < kMaxPeqBands; ++b) {
        const PeqBand& band = p.peqBands[b];
        // Mirror the command encoder's transparency rule exactly
        // (applyChannelParams) so offline renders match live behaviour.
        const bool gainless = band.type == PeqType::Notch || band.type == PeqType::LowPass ||
                              band.type == PeqType::HighPass || band.type == PeqType::Bandpass ||
                              band.type == PeqType::Allpass;
        const bool transparent = !p.peqOn || !band.on || (!gainless && band.gain == 0.0);
        ch->peqCode[b] = transparent ? 0u : static_cast<uint32_t>(band.type);
        ch->peqF[b].init(transparent ? 100.0 : clampv(band.freq, 10.0, 21000.0));
        ch->peqQ[b].init(transparent ? 1.0 : std::max(0.1, band.q));
        ch->peqG[b].init(transparent ? 0.0 : band.gain);
      }
      if (p.source == SourceType::Sine) ch->sine.setFreq(p.sineFreq);
    }
    for (uint32_t i = 0; i < cfgCopy.buses.size() && i < kMaxBuses; ++i) {
      BusRt* b = g.buses[i].load(std::memory_order_relaxed);
      if (b) b->fader.init(cfgCopy.buses[i].mute ? 0.0 : dbToGain(cfgCopy.buses[i].fader));
    }
    MasterRt* m = g.master.load(std::memory_order_relaxed);
    if (m) {
      m->limWet.init(cfgCopy.master.limiterOn ? 1.0 : 0.0);
      m->limDry.init(cfgCopy.master.limiterOn ? 0.0 : 1.0);
      m->limiter.setParams({cfgCopy.master.limiterCeiling - 2.0, 0.0, 20.0, 0.002, 0.2});
      m->outGain.init(dbToGain(cfgCopy.master.outGain));
    }
  }

  // Render.
  auto* writer = WavWriter::create(outWavPath, sr, 2, err);
  if (!writer) return false;
  const uint64_t totalQuanta =
      static_cast<uint64_t>(std::max(1.0, seconds) * sr / kQuantum) + 1;
  std::vector<float> inter(kQuantum * 2);
  for (uint64_t q = 0; q < totalQuanta; ++q) {
    for (uint32_t i = 0; i < 64; ++i) ctx.in[i] = nullptr;
    for (uint32_t i = 0; i < 32; ++i) ctx.out[i] = nullptr;
    processQuantum(g, ctx, kQuantum);
    for (uint32_t i = 0; i < kQuantum; ++i) {
      inter[i * 2] = ctx.mainOut[0][i];
      inter[i * 2 + 1] = ctx.mainOut[1][i];
    }
    if (!writer->write(inter.data(), kQuantum)) {
      err = "wav write failed";
      writer->close();
      return false;
    }
  }
  writer->close();
  return true;
}

std::string Engine::enumerateDevicesStatic() {
  Json arr = Json::makeArr();
  for (auto& b : createBackends()) {
    for (auto& d : b->enumerate()) {
      Json dj = Json::makeObj();
      dj.set("id", Json::makeStr(d.id));
      dj.set("name", Json::makeStr(d.name));
      dj.set("backend", Json::makeStr(d.backend));
      dj.set("isInput", Json::makeBool(d.isInput));
      dj.set("isOutput", Json::makeBool(d.isOutput));
      dj.set("inChannels", Json::makeNum(d.inChannels));
      dj.set("outChannels", Json::makeNum(d.outChannels));
      dj.set("defaultRate", Json::makeNum(d.defaultRate));
      dj.set("isDefault", Json::makeBool(d.isDefault));
      dj.set("loopback", Json::makeBool(d.loopback));
      Json rates = Json::makeArr();
      for (uint32_t r : d.sampleRates) rates.push(Json::makeNum(r));
      dj.set("sampleRates", std::move(rates));
      arr.push(std::move(dj));
    }
  }
  return arr.dump();
}

}  // namespace udac
