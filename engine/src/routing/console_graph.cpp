#include "console_graph.h"

#include <cmath>
#include <cstring>
#include <type_traits>
#include <unordered_map>

namespace udac {

// ============================================================================
// GEQ insert
// ============================================================================

void GeqInsert::prepare(double sr, const GeqCurveHolder* curve) {
  for (int i = 0; i < static_cast<int>(kGeqBands); ++i) {
    gains[i].init(0.0);
    gains[i].setTau(sr, 0.015);
    stateL_[i] = {0.0, 0.0};
    stateR_[i] = {0.0, 0.0};
    bandCoeffs_[i] = designBiquad(FilterType::Peaking, kGeqBandFreqs[i], kGeqQ, 0.0, sr);
  }
  bypassGain.init(0.0);
  bypassGain.setTau(sr, 0.01);
  lastTau = -1.0;
  (void)curve;
}

void GeqInsert::stepQuantum(double sr, const GeqCurveHolder* curve) {
  if (!curve) return;
  const GeqCurveSnap* s = curve->snap.load(std::memory_order_acquire);
  if (!s) return;
  if (s->tau != lastTau) {
    for (auto& g : gains) g.setTau(sr, s->tau);
    lastTau = s->tau;
  }
  uint32_t mask = 0;
  for (int i = 0; i < static_cast<int>(kGeqBands); ++i) {
    const double composed = clampv(s->programmed[i] + s->guardCuts[i], -45.0, 15.0);
    gains[i].setTarget(composed);
    if (gains[i].stepN(kQuantum)) {
      bandCoeffs_[i] = designBiquad(FilterType::Peaking, kGeqBandFreqs[i], kGeqQ, gains[i].current(), sr);
    }
    const bool nonFlat = std::fabs(gains[i].current()) > 1e-6 || std::fabs(gains[i].target()) > 1e-6;
    const bool hasTail = std::fabs(stateL_[i].first) > 1e-12 || std::fabs(stateL_[i].second) > 1e-12 ||
                         std::fabs(stateR_[i].first) > 1e-12 || std::fabs(stateR_[i].second) > 1e-12;
    if (nonFlat || hasTail) {
      mask |= (1u << static_cast<uint32_t>(i));
    }
  }
  activeMask_ = mask;
  bypassGain.setTarget(curve->bypass.load(std::memory_order_acquire) ? 1.0 : 0.0);
  bypassGain.stepN(kQuantum);
}

// ============================================================================
// RLC pickup solver (engine.ts computeInstLoad, physics-exact port)
// ============================================================================

namespace {
struct PickupModel { double r, l; };
PickupModel pickupModel(Pickup p) {
  switch (p) {
    case Pickup::Humbucker: return {8000.0, 4.0};
    case Pickup::Bass: return {10000.0, 3.0};
    case Pickup::Active: return {500.0, 0.05};
    case Pickup::Flat: return {0.0, 0.0};
    default: return {6000.0, 2.2};  // single
  }
}
}  // namespace

InstLoad computeInstLoad(Pickup pickup, double cablePf, double zIn) {
  InstLoad out;
  const PickupModel m = pickupModel(pickup);
  const double rIn = zIn > 0 ? zIn : 1000000.0;
  const double c = clampv(cablePf, 0.0, 1500.0) * 1e-12;
  if (m.l <= 0.0 || c < 20e-12) return out;  // flat: 28000 Hz, Q 0.7071
  const double a0 = m.r + rIn;
  const double a1 = m.r * rIn * c + m.l;
  const double a2 = m.l * rIn * c;
  const double f0 = std::sqrt(a0 / a2) / (2.0 * kPi);
  double q = std::sqrt(a0 * a2) / a1;
  if (!std::isfinite(f0) || !std::isfinite(q) || f0 < 100.0 || f0 > 18000.0) return out;
  q = clampv(q, 0.5, 8.0);
  out.f0 = f0;
  out.q = q;
  out.makeupDb = 20.0 * std::log10(rIn / a0);  // <= 0
  out.peakDb = q > 0.7071 ? 20.0 * std::log10(q / 0.7071) : 0.0;
  return out;
}

// ---- PEQ band design (wire-code level) ---------------------------------------

int peqSectionCount(uint32_t code) {
  if (code >= kPeqTypeCount) return 0;
  return code == static_cast<uint32_t>(PeqType::Tilt) ? 2 : 1;
}

int designPeqSections(uint32_t code, double freq, double q, double gainDb, double sr,
                      BiquadCoeffs out[2]) {
  if (code >= kPeqTypeCount) return 0;
  switch (static_cast<PeqType>(code)) {
    // Wire-code order (snapshot.h PeqType) -> dsp FilterType.
    case PeqType::Peaking: out[0] = designBiquad(FilterType::Peaking, freq, q, gainDb, sr); return 1;
    case PeqType::LowShelf: out[0] = designBiquad(FilterType::Lowshelf, freq, q, gainDb, sr); return 1;
    case PeqType::HighShelf: out[0] = designBiquad(FilterType::Highshelf, freq, q, gainDb, sr); return 1;
    case PeqType::Notch: out[0] = designBiquad(FilterType::Notch, freq, q, 0.0, sr); return 1;
    case PeqType::LowPass: out[0] = designBiquad(FilterType::Lowpass, freq, q, 0.0, sr); return 1;
    case PeqType::HighPass: out[0] = designBiquad(FilterType::Highpass, freq, q, 0.0, sr); return 1;
    case PeqType::Bandpass: out[0] = designBiquad(FilterType::Bandpass, freq, q, 0.0, sr); return 1;
    case PeqType::Allpass: out[0] = designBiquad(FilterType::Allpass, freq, q, 0.0, sr); return 1;
    case PeqType::Tilt:
      // lowshelf(-g/2) + highshelf(+g/2) at the pivot: flat at the pivot,
      // +/- g/2 dB at the extremes — exactly g dB of broadband tilt.
      out[0] = designBiquad(FilterType::Lowshelf, freq, q, -gainDb / 2.0, sr);
      out[1] = designBiquad(FilterType::Highshelf, freq, q, gainDb / 2.0, sr);
      return 2;
  }
  return 0;  // unreachable (code < kPeqTypeCount)
}

// ============================================================================
// Builders (control thread)
// ============================================================================

namespace {

void initChannelCommon(ChannelRt* ch, const ChannelParams& p, const BuildEnv& env, uint32_t slot) {
  const double sr = env.sr;
  ch->id = p.id;
  ch->slot = slot;
  ch->source = p.source;
  ch->stereoFile = p.source == SourceType::File && ch->file && ch->file->channels == 2;

  ch->classLoadF.init(28000.0); ch->classLoadF.setTau(sr, 0.03);
  ch->classLoadQ.init(0.7071); ch->classLoadQ.setTau(sr, 0.03);
  ch->instMakeup.init(1.0); ch->instMakeup.setTau(sr, 0.03);
  ch->diPadGain.init(1.0); ch->diPadGain.setTau(sr, 0.01);
  ch->diDcF.init(2.0); ch->diDcF.setTau(sr, 0.02);
  ch->diSat[0].prepare(2);
  ch->diSat[1].prepare(2);
  ch->diSatCurve = std::make_shared<const std::vector<float>>(makeDiSatCurve(kSatCurveN));
  ch->diSatWet.init(0.0); ch->diSatWet.setTau(sr, 0.01);
  ch->diSatDry.init(1.0); ch->diSatDry.setTau(sr, 0.01);
  for (int i = 0; i < kDiNotchCount; ++i) {
    ch->diNotchFreq[i] = p.diMainsHz * static_cast<double>(i + 1);
    ch->diNotch[i].setCoeffs(designBiquad(FilterType::Peaking, ch->diNotchFreq[i], kDiNotchQ, 0.0, sr));
  }
  ch->diNotchGain.init(0.0); ch->diNotchGain.setTau(sr, 0.05);
  ch->thruGain.init(0.0); ch->thruGain.setTau(sr, 0.02);
  ch->humGain.init(0.0); ch->humGain.setTau(sr, 0.05);
  ch->srcGain.init(0.0); ch->srcGain.setTau(sr, 0.02);
  ch->trimGain.init(1.0); ch->trimGain.setTau(sr, 0.02);
  ch->sat[0].prepare(2);
  ch->sat[1].prepare(2);
  ch->satWet.init(0.0); ch->satWet.setTau(sr, 0.01);
  ch->satDry.init(1.0); ch->satDry.setTau(sr, 0.01);
  ch->polGain.init(1.0); ch->polGain.setTau(sr, 0.02);
  ch->clip.prepare(sr, 2);
  ch->clip.setParams({-1.0, 0.0, 20.0, 0.001, 0.08});  // fixed preamp safety
  ch->clipWet.init(0.0); ch->clipWet.setTau(sr, 0.01);
  ch->clipDry.init(1.0); ch->clipDry.setTau(sr, 0.01);
  ch->delay.init(0.5, sr, 0.05);
  ch->hpfF.init(5.0); ch->hpfF.setTau(sr, 0.03);
  ch->lpfF.init(21000.0); ch->lpfF.setTau(sr, 0.03);
  ch->agcTargetDb.store(0.0, std::memory_order_relaxed);
  ch->agcGain.init(1.0); ch->agcGain.setTau(sr, 0.08);
  ch->geq.prepare(sr, nullptr);
  for (uint32_t b = 0; b < kMaxPeqBands; ++b) {
    ch->peqF[b].init(100.0); ch->peqF[b].setTau(sr, 0.02);
    ch->peqQ[b].init(1.0); ch->peqQ[b].setTau(sr, 0.02);
    ch->peqG[b].init(0.0); ch->peqG[b].setTau(sr, 0.02);
    ch->peqCode[b] = 0u;  // peaking @ gain 0 = identity
  }
  ch->comp.prepare(sr, 2);
  ch->compWet.init(0.0); ch->compWet.setTau(sr, 0.01);
  ch->compDry.init(1.0); ch->compDry.setTau(sr, 0.01);
  ch->compMakeup.init(1.0); ch->compMakeup.setTau(sr, 0.02);
  ch->fader.init(0.0); ch->fader.setTau(sr, 0.015);
  ch->panner.prepare(sr);
  ch->mainGain.init(1.0); ch->mainGain.setTau(sr, 0.015);
  ch->winIn.init(512);
  ch->winOut.init(512);
  ch->winDrive.init(2048);

  // Sources.
  switch (p.source) {
    case SourceType::Pink: ch->loopBuf = env.test->pink; ch->loop.attach(ch->loopBuf.get()); break;
    case SourceType::White: ch->loopBuf = env.test->white; ch->loop.attach(ch->loopBuf.get()); break;
    case SourceType::Sweep: ch->loopBuf = env.test->sweep; ch->loop.attach(ch->loopBuf.get()); break;
    case SourceType::Sine: ch->sine.prepare(sr, p.sineFreq); break;
    case SourceType::File: ch->filePos = 0; break;
    default: break;
  }
  ch->humBuf = p.diMainsHz == 60.0 ? env.test->hum60.get() : env.test->hum50.get();
  ch->humOn = p.diHumTest;
}

}  // namespace

ChannelRt* buildChannel(const ChannelParams& p, const BuildEnv& env, uint32_t slot,
                        const GeqCurveHolder* curve) {
  ChannelRt* ch = new ChannelRt();
  ch->geqCurve = curve;
  initChannelCommon(ch, p, env, slot);
  return ch;
}

BusRt* buildBus(const BusParams& p, const BuildEnv& env, const GeqCurveHolder* curve) {
  BusRt* b = new BusRt();
  b->id = p.id;
  b->name = p.name;
  b->geqCurve = curve;
  b->fader.init(p.mute ? 0.0 : dbToGain(p.fader));
  b->fader.setTau(env.sr, 0.02);
  b->win.init(1024);
  b->geq.prepare(env.sr, curve);
  return b;
}

MasterRt* buildMaster(const MasterParams& p, const BuildEnv& env, const GeqCurveHolder* curve,
                      bool softCeiling) {
  const double sr = env.sr;
  MasterRt* m = new MasterRt();
  m->geqCurve = curve;
  m->masterAgc.init(1.0); m->masterAgc.setTau(sr, 0.08);
  m->guardTrim.init(1.0); m->guardTrim.setTau(sr, 0.06);
  m->limiter.prepare(sr, 2);
  m->limiter.setParams({p.limiterCeiling - 2.0, 0.0, 20.0, 0.002, 0.2});
  m->limWet.init(1.0); m->limWet.setTau(sr, 0.01);
  m->limDry.init(0.0); m->limDry.setTau(sr, 0.01);
  m->ceiling[0].prepare(4);
  m->ceiling[1].prepare(4);
  m->outGain.init(dbToGain(p.outGain)); m->outGain.setTau(sr, 0.02);
  m->monitorGain.init(dbToGain(-0.92)); m->monitorGain.setTau(sr, 0.02);
  m->monitorMuted.store(false, std::memory_order_relaxed);
  m->monitor.kind = SourceRef::Kind::Main;
  m->preEq.init(4096);
  m->guard.init(8192);
  m->master.init(8192);
  m->masterL.init(1024);
  m->masterR.init(1024);
  m->geq.prepare(sr, curve);
  (void)softCeiling;  // the curve itself is swapped atomically (MstCeiling)
  return m;
}

CrossoverRt* buildCrossover(const CrossoverParams& x, const BuildEnv& env) {
  const double sr = env.sr;
  CrossoverRt* c = new CrossoverRt();
  c->enabled = x.enabled;
  c->subEnabled = x.sub.enabled;
  const LrSpec spec = lrSpecForSlopeDb(x.slope);

  if (x.enabled) {
    c->bands.resize(static_cast<size_t>(x.ways));
    for (int i = 0; i < x.ways; ++i) {
      BandRt& b = c->bands[i];
      // HP cascade at loEdge (redirect makes the LOW band HP at the sub freq).
      const double loEdge = (i == 0)
          ? ((x.sub.enabled && x.sub.redirect) ? x.sub.freq : 0.0)
          : x.points[static_cast<size_t>(i) - 1];
      const double hiEdge = (i < x.ways - 1) ? x.points[i] : 0.0;
      if (loEdge > 0) {
        b.hp.resize(static_cast<size_t>(spec.sections));
        for (size_t k = 0; k < b.hp.size(); ++k) {
          b.hp[k].setCoeffs(designBiquad(FilterType::Highpass, loEdge, spec.q[k], 0.0, sr));
        }
      }
      if (hiEdge > 0) {
        b.lp.resize(static_cast<size_t>(spec.sections));
        for (size_t k = 0; k < b.lp.size(); ++k) {
          b.lp[k].setCoeffs(designBiquad(FilterType::Lowpass, hiEdge, spec.q[k], 0.0, sr));
        }
      }
      b.gain.init(dbToGain(x.bandGains[static_cast<size_t>(i)]));
      b.gain.setTau(sr, 0.02);
      b.pol.init(x.bandPolarity[static_cast<size_t>(i)] ? -1.0 : 1.0);
      b.pol.setTau(sr, 0.02);
      b.delay.init(0.5, sr, 0.05);
      b.delay.setTarget(x.bandDelays[static_cast<size_t>(i)] / 1000.0);
      b.win.init(1024);
    }
  }

  if (x.sub.enabled) {
    SubRt& s = c->sub;
    const LrSpec ss = lrSpecForSlopeDb(x.sub.slope);
    if (x.sub.rumbleOn) {
      s.rumble.resize(static_cast<size_t>(ss.sections));
      for (size_t k = 0; k < s.rumble.size(); ++k) {
        s.rumble[k].setCoeffs(designBiquad(FilterType::Highpass, x.sub.rumbleHz, ss.q[k], 0.0, sr));
      }
    }
    s.lpf.resize(static_cast<size_t>(ss.sections));
    for (size_t k = 0; k < s.lpf.size(); ++k) {
      s.lpf[k].setCoeffs(designBiquad(FilterType::Lowpass, x.sub.freq, ss.q[k], 0.0, sr));
    }
    s.limiter.prepare(sr, 2);
    s.limiter.setParams({x.sub.limiterOn ? x.sub.limiterDb : 0.0, 6.0, 4.0, 0.01, 0.25});
    s.gain.init(dbToGain(x.sub.gain)); s.gain.setTau(sr, 0.02);
    s.pol.init(x.sub.polarity ? -1.0 : 1.0); s.pol.setTau(sr, 0.02);
    s.delay.init(0.5, sr, 0.05);
    s.delay.setTarget(x.sub.delayMs / 1000.0);
    s.win.init(1024);
  }
  return c;
}

OutputRt* buildOutput(const OutputCfg& o, const BuildEnv& env,
                      const std::vector<std::unique_ptr<GeqCurveHolder>>& curves) {
  const double sr = env.sr;
  OutputRt* rt = new OutputRt();
  rt->id = o.id;
  rt->name = o.name;
  // Resolve source grammar.
  if (o.source == "MAIN") rt->src.kind = SourceRef::Kind::Main;
  else if (o.source == "SUB") rt->src.kind = SourceRef::Kind::Sub;
  else if (o.source.rfind("BAND:", 0) == 0) {
    rt->src.kind = SourceRef::Kind::Band;
    rt->src.index = static_cast<uint32_t>(clampv(std::atoi(o.source.c_str() + 5), 0, 3));
  } else if (o.source.rfind("THRU:", 0) == 0) {
    rt->src.kind = SourceRef::Kind::Thru;
    rt->src.index = 0;  // resolved by the engine (channel slot map)
  } else if (o.source.rfind("PFL:", 0) == 0) {
    rt->src.kind = SourceRef::Kind::Pfl;
    rt->src.index = 0;
  } else {
    rt->src.kind = SourceRef::Kind::Bus;
    // resolved by the engine against bus slots (AUXn)
  }
  rt->srcRaw = o.source;
  rt->gain.init(o.mute ? 0.0 : dbToGain(o.gain)); rt->gain.setTau(sr, 0.02);
  rt->pol.init(o.invert ? -1.0 : 1.0); rt->pol.setTau(sr, 0.02);
  rt->delay.init(0.6, sr, 0.05);
  rt->delay.setTarget(o.delayMs / 1000.0);
  rt->win.init(1024);
  for (const auto& m : o.chain) {
    PatchRt pr;
    pr.kind = m.kind;
    if (m.kind == "eq") {
      for (const auto& h : curves) {
        if (h->id == m.eqId) { pr.eqCurve = h.get(); break; }
      }
      if (!pr.eqCurve) continue;  // invalid module (missing instance) - skipped
      pr.eq.prepare(sr, pr.eqCurve);
    } else if (m.kind == "delay") {
      pr.delay.init(1.0, sr, 0.05);
      pr.delay.setTarget(m.delayMs / 1000.0);
    } else if (m.kind == "gain") {
      pr.gain.init(dbToGain(m.gainDb)); pr.gain.setTau(sr, 0.02);
    } else {  // limiter
      pr.limiter.prepare(sr, 2);
      pr.limiter.setParams({m.thresholdDb, 0.0, 20.0, 0.002, 0.15});
    }
    pr.wet.init(m.bypass ? 0.0 : 1.0); pr.wet.setTau(sr, 0.01);
    pr.dry.init(m.bypass ? 1.0 : 0.0); pr.dry.setTau(sr, 0.01);
    rt->chain.push_back(std::move(pr));
  }
  return rt;
}

BroadcastRt* buildBroadcast(const BroadcastDspParams& p, const BuildEnv& env) {
  const double sr = env.sr;
  BroadcastRt* b = new BroadcastRt();
  b->built = true;
  b->lowCut.setCoeffs(designBiquad(FilterType::Highpass, 90.0, 0.707, 0.0, sr));
  b->presence.setCoeffs(designBiquad(FilterType::Peaking, 2800.0, 0.9, 0.0, sr));
  b->comp.prepare(sr, 2);
  b->comp.setParams({-20.0, 6.0, 2.5, 0.01, 0.25});
  b->limiter.prepare(sr, 2);
  b->limiter.setParams({-1.0, 0.0, 20.0, 0.001, 0.12});
  b->avDelay.init(1.0, sr, 0.05);
  // Documented fix #2: initialize the wet/dry from config (legacy started
  // with both legs at unity, +6 dB, until the first apply).
  b->dry.init(p.enabled ? 0.0 : 1.0); b->dry.setTau(sr, 0.01);
  b->wet.init(p.enabled ? 1.0 : 0.0); b->wet.setTau(sr, 0.01);
  b->stereo.init(p.monoSum ? 0.0 : 1.0); b->stereo.setTau(sr, 0.01);
  b->mono.init(p.monoSum ? 1.0 : 0.0); b->mono.setTau(sr, 0.01);
  b->streamWin.init(1024);
  return b;
}

// ============================================================================
// Render context
// ============================================================================

void RenderCtx::init() {
  const size_t Q = kQuantum;
  // All scratch pointers alias one pool. The pool is sized exactly once and
  // then carved without further reallocation: resizing per allocation would
  // move the backing buffer and invalidate every pointer already handed out
  // (heap-use-after-free, caught by the ASan suite on testCapacity).
  const size_t nBus = static_cast<size_t>(kMaxBuses) * 2 * 2;  // busAcc + busOut
  const size_t nBand = static_cast<size_t>(kMaxCrossoverWays) * 2;
  const size_t nPfl = static_cast<size_t>(kMaxChannels) * 2;
  const size_t nThru = kMaxChannels;
  const size_t total = (nBus + nBand + nPfl + nThru + 2 /*main*/ + 2 /*xoverFeed*/ +
                        2 /*sub*/ + 2 /*mon*/ + 2 /*stream*/ + 8 /*chScratch*/ +
                        2 /*tmpA/tmpB*/) * Q;
  scratchPool.assign(total, 0.0f);
  float* p = scratchPool.data();
  auto alloc = [Q, &p](size_t n) {
    float* r = p;
    p += n;
    return r;
  };
  for (uint32_t s = 0; s < kMaxBuses; ++s) {
    for (int c = 0; c < 2; ++c) {
      busAcc[s][c] = alloc(Q);
      busOut[s][c] = alloc(Q);
    }
  }
  mainOut[0] = alloc(Q); mainOut[1] = alloc(Q);
  xoverFeed[0] = alloc(Q); xoverFeed[1] = alloc(Q);
  subOut[0] = alloc(Q); subOut[1] = alloc(Q);
  monOut[0] = alloc(Q); monOut[1] = alloc(Q);
  streamOut[0] = alloc(Q); streamOut[1] = alloc(Q);
  for (uint32_t b = 0; b < kMaxCrossoverWays; ++b) { bandOut[b][0] = alloc(Q); bandOut[b][1] = alloc(Q); }
  for (uint32_t c = 0; c < kMaxChannels; ++c) {
    pfl[c][0] = alloc(Q); pfl[c][1] = alloc(Q);
    thru[c] = alloc(Q);
  }
  for (int i = 0; i < 8; ++i) chScratch[i] = alloc(Q);
  tmpA = alloc(Q);
  tmpB = alloc(Q);
}

// ============================================================================
// Audio path
// ============================================================================

namespace {

// Per-quantum filter refresh + per-sample processing of one channel strip.
// chScratch layout: [0]=srcL [1]=srcR [2]=wetL [3]=wetR [4]=dryL [5]=dryR
//                   [6]=stripL [7]=stripR
inline void processChannel(ChannelRt& ch, ConsoleGraph& g, RenderCtx& ctx, uint32_t n) {
  const double sr = g.sampleRate;
  float* srcL = ctx.chScratch[0];
  float* srcR = ctx.chScratch[1];
  float* wetL = ctx.chScratch[2];
  float* wetR = ctx.chScratch[3];
  float* dryL = ctx.chScratch[4];
  float* dryR = ctx.chScratch[5];
  float* outL = ctx.chScratch[6];
  float* outR = ctx.chScratch[7];

  // ---- Source render ----
  const uint32_t nch = ch.stereoFile ? 2u : 1u;
  switch (ch.source) {
    case SourceType::Pink:
    case SourceType::White:
    case SourceType::Sweep:
      ch.loop.process(srcL, n);
      break;
    case SourceType::Sine:
      ch.sine.stepQuantum();
      ch.sine.process(srcL, n);
      break;
    case SourceType::File:
      if (ch.file && !ch.file->samples.empty()) {
        const size_t frames = ch.file->frames();
        const uint16_t fc = ch.file->channels;
        for (uint32_t i = 0; i < n; ++i) {
          const size_t f = ch.filePos % frames;
          srcL[i] = ch.file->samples[f * fc];
          srcR[i] = fc > 1 ? ch.file->samples[f * fc + 1] : 0.0f;
          ++ch.filePos;
        }
      } else {
        std::fill(srcL, srcL + n, 0.0f);
        std::fill(srcR, srcR + n, 0.0f);
      }
      break;
    case SourceType::Live:
      if (ch.liveEndpoint >= 0 && ctx.in[static_cast<uint32_t>(ch.liveEndpoint)]) {
        std::memcpy(srcL, ctx.in[static_cast<uint32_t>(ch.liveEndpoint)], n * sizeof(float));
      } else {
        std::fill(srcL, srcL + n, 0.0f);
      }
      break;
    default:
      std::fill(srcL, srcL + n, 0.0f);
      break;
  }
  if (nch == 1 && ch.source != SourceType::File) std::fill(srcR, srcR + n, 0.0f);

  // Hum test sums ahead of the load stage (gated with tau 0.05).
  if (ch.humOn && ch.humBuf && !ch.humBuf->empty()) {
    const size_t hn = ch.humBuf->size();
    for (uint32_t i = 0; i < n; ++i) {
      srcL[i] += (*ch.humBuf)[ch.humPos] * static_cast<float>(ch.humGain.next());
      ch.humPos = (ch.humPos + 1) % hn;
    }
  }

  // Lossless silence fast-path: if input is digitally silent long enough for
  // filters/delays/compressors to settle completely, step smoothers in O(1)
  // and skip per-sample biquads & waveshapers (zero sonic difference).
  bool inputSilent = true;
  for (uint32_t i = 0; i < n; ++i) {
    if (std::fabs(srcL[i]) > 1e-8f || (nch == 2 && std::fabs(srcR[i]) > 1e-8f)) {
      inputSilent = false;
      break;
    }
  }
  if (inputSilent) {
    if (ch.silentQuanta < 1000000u) ++ch.silentQuanta;
  } else {
    ch.silentQuanta = 0;
  }
  const uint32_t settleQuanta = (ch.delay.target() > 1e-5 || ch.delay.current() > 1e-5) ? 256u : 32u;
  if (inputSilent && ch.filtersInit && ch.silentQuanta >= settleQuanta &&
      ch.comp.reductionDb() == 0.0 && ch.clip.reductionDb() == 0.0) {
    ch.instMakeup.stepN(n); ch.thruGain.stepN(n); ch.diPadGain.stepN(n);
    ch.diSatWet.stepN(n); ch.diSatDry.stepN(n); ch.srcGain.stepN(n);
    ch.trimGain.stepN(n); ch.satWet.stepN(n); ch.satDry.stepN(n);
    ch.polGain.stepN(n); ch.clipWet.stepN(n); ch.clipDry.stepN(n);
    ch.agcGain.stepN(n); ch.compWet.stepN(n); ch.compDry.stepN(n);
    ch.compMakeup.stepN(n); ch.fader.stepN(n); ch.mainGain.stepN(n);
    for (auto& s : ch.sends) s.gain.stepN(n);
    std::memset(ctx.thru[ch.slot], 0, n * sizeof(float));
    std::memset(ctx.pfl[ch.slot][0], 0, n * sizeof(float));
    std::memset(ctx.pfl[ch.slot][1], 0, n * sizeof(float));
    if (ch.silentQuanta <= settleQuanta + 20u) {
      std::memset(ctx.tmpA, 0, n * sizeof(float));
      ch.winIn.push(ctx.tmpA, n);
      ch.winDrive.push(ctx.tmpA, n);
      ch.winOut.push(ctx.tmpA, n);
    }
    return;
  }

  // ---- Per-quantum coefficient refresh (block-rate, matching Web Audio's
  // render-quantum granularity; only redesign when parameters moved or on init).
  const bool initF = !ch.filtersInit;
  ch.filtersInit = true;
  if ((ch.classLoadF.stepN(n) | ch.classLoadQ.stepN(n)) || initF) {
    ch.classLoad.setCoeffs(
        designBiquad(FilterType::Lowpass, ch.classLoadF.current(), ch.classLoadQ.current(), 0.0, sr));
  }
  if (ch.diDcF.stepN(n) || initF) {
    ch.diDc.setCoeffs(designBiquad(FilterType::Highpass, ch.diDcF.current(), 0.707, 0.0, sr));
  }
  const bool diNotchMoved = ch.diNotchGain.stepN(n);
  const bool runDiNotch =
      std::fabs(ch.diNotchGain.current()) > 1e-6 || std::fabs(ch.diNotchGain.target()) > 1e-6;
  if (runDiNotch && (diNotchMoved || initF)) {
    for (int i = 0; i < kDiNotchCount; ++i) {
      ch.diNotch[i].setCoeffs(designBiquad(FilterType::Peaking, ch.diNotchFreq[i], kDiNotchQ,
                                           ch.diNotchGain.current(), sr));
    }
  }
  if (ch.hpfF.stepN(n) || initF) {
    ch.hpf.setCoeffs(designBiquad(FilterType::Highpass, ch.hpfF.current(), 0.707, 0.0, sr));
  }
  if (ch.lpfF.stepN(n) || initF) {
    ch.lpf.setCoeffs(designBiquad(FilterType::Lowpass, ch.lpfF.current(), 0.707, 0.0, sr));
  }
  uint32_t peqMask = 0;
  for (uint32_t b = 0; b < kMaxPeqBands; ++b) {
    const bool moved = (ch.peqF[b].stepN(n) | ch.peqQ[b].stepN(n) | ch.peqG[b].stepN(n)) != 0;
    if (moved || ch.peqDirty[b] || initF) {
      ch.peqDirty[b] = false;
      BiquadCoeffs cs[2];
      const int secs = designPeqSections(ch.peqCode[b], ch.peqF[b].current(),
                                         ch.peqQ[b].current(), ch.peqG[b].current(), sr, cs);
      for (int s = 0; s < secs; ++s) ch.peq[b * 2 + s].setCoeffs(cs[s]);
    }
    const bool gainless = ch.peqCode[b] >= 3 && ch.peqCode[b] <= 7;
    if (gainless || std::fabs(ch.peqG[b].current()) > 1e-6 || std::fabs(ch.peqG[b].target()) > 1e-6) {
      peqMask |= (1u << b);
    }
  }
  ch.peqActiveMask = peqMask;
  ch.agcGain.setTarget(dbToGain(ch.agcTargetDb.load(std::memory_order_relaxed)));
  ch.delay.stepQuantum();
  ch.geq.stepQuantum(sr, ch.geqCurve);

  const std::vector<float>* satCurve = ch.satCurve.load(std::memory_order_acquire);
  const std::vector<float>* diCurve = ch.diSatCurve.get();
  const bool runDiSat = ch.diSatWet.current() > 1e-7 || ch.diSatWet.target() > 1e-7;
  const bool runSat = ch.satWet.current() > 1e-7 || ch.satWet.target() > 1e-7;
  const bool runClip = ch.clipWet.current() > 1e-7 || ch.clipWet.target() > 1e-7;

  // ---- Pass 1: preamp/DI/saturation/polarity into clip wet/dry legs ----
  // Step each smoother exactly once per sample so stereo files aren't stepped 2x.
  for (uint32_t i = 0; i < n; ++i) {
    const float gInst = static_cast<float>(ch.instMakeup.next());
    const float gThru = static_cast<float>(ch.thruGain.next());
    const float gDiPad = static_cast<float>(ch.diPadGain.next());
    const float gDiW = static_cast<float>(ch.diSatWet.next());
    const float gDiD = static_cast<float>(ch.diSatDry.next());
    const float gSrc = static_cast<float>(ch.srcGain.next());
    const float gTrim = static_cast<float>(ch.trimGain.next());
    const float gSatW = static_cast<float>(ch.satWet.next());
    const float gSatD = static_cast<float>(ch.satDry.next());
    const float gPol = static_cast<float>(ch.polGain.next());
    const float gClipW = static_cast<float>(ch.clipWet.next());
    const float gClipD = static_cast<float>(ch.clipDry.next());
    for (uint32_t c = 0; c < nch; ++c) {
      float x = c == 0 ? srcL[i] : srcR[i];
      x = c == 0 ? ch.classLoad.processL(x) : ch.classLoad.processR(x);
      x *= gInst;
      if (c == 0) ctx.thru[ch.slot][i] = x * gThru;
      x *= gDiPad;
      x = c == 0 ? ch.diDc.processL(x) : ch.diDc.processR(x);
      if (runDiSat) {
        const float diShaped = ch.diSat[c].process(x, diCurve);
        x = diShaped * gDiW + x * gDiD;
      } else {
        x *= gDiD;
      }
      if (runDiNotch) {
        for (int k = 0; k < kDiNotchCount; ++k) {
          x = c == 0 ? ch.diNotch[k].processL(x) : ch.diNotch[k].processR(x);
        }
      }
      x *= gSrc;
      x *= gTrim;
      if (runSat) {
        const float sat = ch.sat[c].process(x, satCurve);
        x = sat * gSatW + x * gSatD;
      } else {
        x *= gSatD;
      }
      x *= gPol;
      (c == 0 ? wetL : wetR)[i] = x * gClipW;
      (c == 0 ? dryL : dryR)[i] = x * gClipD;
    }
    if (nch == 1) { wetR[i] = wetL[i]; dryR[i] = dryL[i]; }
  }

  // ---- Clip-guard compressor on the wet leg ----
  if (runClip) {
    float* legs[2] = {wetL, wetR};
    ch.clip.process(legs, nch, n);
  } else if (ch.clip.reductionDb() != 0.0) {
    ch.clip.reset();
  }

  // ---- Pass 2: delay, filters, AGC, taps ----
  for (uint32_t i = 0; i < n; ++i) {
    float l = wetL[i] + dryL[i];
    float r = nch == 2 ? (wetR[i] + dryR[i]) : l;
    ctx.tmpA[i] = (l + r) * 0.5f;  // input tap (post GAIN+PAD+TRIM+DRIVE+Ø)
    ch.delay.process(l, r);
    l = ch.hpf.processL(l); r = ch.hpf.processR(r);
    l = ch.lpf.processL(l); r = ch.lpf.processR(r);
    ctx.tmpB[i] = (l + r) * 0.5f;  // drive tap (post filters, pre-AGC)
    const float ag = static_cast<float>(ch.agcGain.next());
    l *= ag; r *= ag;
    outL[i] = l; outR[i] = r;
  }
  ch.winIn.push(ctx.tmpA, n);
  ch.winDrive.push(ctx.tmpB, n);

  // ---- GEQ insert ----
  if (ch.geqCurve) {
    for (uint32_t i = 0; i < n; ++i) ch.geq.process(outL[i], outR[i]);
  }
  // ---- PEQ (skip completely transparent bands) ----
  for (uint32_t b = 0; b < kMaxPeqBands; ++b) {
    if ((ch.peqActiveMask & (1u << b)) == 0) continue;
    const int secs = peqSectionCount(ch.peqCode[b]);
    for (int s = 0; s < secs; ++s) {
      for (uint32_t i = 0; i < n; ++i) ch.peq[b * 2 + s].process(outL[i], outR[i]);
    }
  }
  // ---- Channel compressor (wet/dry crossfade + makeup) ----
  {
    const bool runComp = ch.compWet.current() > 1e-7 || ch.compWet.target() > 1e-7;
    if (runComp) {
      for (uint32_t i = 0; i < n; ++i) {
        const float w = static_cast<float>(ch.compWet.next());
        const float d = static_cast<float>(ch.compDry.next());
        wetL[i] = outL[i] * w; wetR[i] = outR[i] * w;
        dryL[i] = outL[i] * d; dryR[i] = outR[i] * d;
      }
      float* legs[2] = {wetL, wetR};
      ch.comp.process(legs, 2, n);
      for (uint32_t i = 0; i < n; ++i) {
        const float mk = static_cast<float>(ch.compMakeup.next());
        outL[i] = (wetL[i] + dryL[i]) * mk;
        outR[i] = (wetR[i] + dryR[i]) * mk;
      }
    } else {
      if (ch.comp.reductionDb() != 0.0) ch.comp.reset();
      for (uint32_t i = 0; i < n; ++i) {
        (void)ch.compWet.next();
        const float d = static_cast<float>(ch.compDry.next());
        const float mk = static_cast<float>(ch.compMakeup.next());
        outL[i] *= d * mk;
        outR[i] *= d * mk;
      }
    }
  }
  // ---- PFL tap (post makeup, pre fader) ----
  for (uint32_t i = 0; i < n; ++i) {
    ctx.pfl[ch.slot][0][i] = outL[i];
    ctx.pfl[ch.slot][1][i] = outR[i];
  }

  // ---- Fader / sends / pan / MAIN ----
  ch.panner.stepQuantum();
  for (uint32_t i = 0; i < n; ++i) {
    const float f = static_cast<float>(ch.fader.next());
    const float fl = outL[i] * f;
    const float fr = outR[i] * f;
    for (auto& s : ch.sends) {
      const float sg = static_cast<float>(s.gain.next());
      ctx.busAcc[s.busSlot][0][i] += fl * sg;
      ctx.busAcc[s.busSlot][1][i] += nch == 2 ? fr * sg : fl * sg;
    }
    float pl, pr;
    if (nch == 1) ch.panner.mono(fl, pl, pr);
    else ch.panner.stereo(fl, fr, pl, pr);
    const float mg = static_cast<float>(ch.mainGain.next());
    ctx.busAcc[0][0][i] += pl * mg;
    ctx.busAcc[0][1][i] += pr * mg;
    ctx.tmpA[i] = (pl + pr) * 0.5f;  // post-panner meter tap
  }
  ch.winOut.push(ctx.tmpA, n);
}

}  // namespace

void processQuantum(ConsoleGraph& g, RenderCtx& ctx, uint32_t n) {
  const double sr = g.sampleRate;
  (void)sr;

  // Clear only active bus accumulators (avoids 65 KB/quantum cache thrash for empty slots).
  for (uint32_t s = 0; s < kMaxBuses; ++s) {
    if (s == 0 || g.buses[s].load(std::memory_order_relaxed) != nullptr) {
      std::memset(ctx.busAcc[s][0], 0, n * sizeof(float));
      std::memset(ctx.busAcc[s][1], 0, n * sizeof(float));
    }
  }
  if (const CrossoverRt* xchk = g.crossover.load(std::memory_order_relaxed); xchk && (xchk->enabled || xchk->subEnabled)) {
    for (uint32_t b = 0; b < kMaxCrossoverWays; ++b) {
      std::memset(ctx.bandOut[b][0], 0, n * sizeof(float));
      std::memset(ctx.bandOut[b][1], 0, n * sizeof(float));
    }
    std::memset(ctx.subOut[0], 0, n * sizeof(float));
    std::memset(ctx.subOut[1], 0, n * sizeof(float));
  }
  std::memset(ctx.streamOut[0], 0, n * sizeof(float));
  std::memset(ctx.streamOut[1], 0, n * sizeof(float));

  // ---- Channels ----
  for (uint32_t s = 0; s < kMaxChannels; ++s) {
    ChannelRt* ch = g.channels[s].load(std::memory_order_acquire);
    if (ch) processChannel(*ch, g, ctx, n);
  }

  // ---- Buses ----
  for (uint32_t s = 0; s < kMaxBuses; ++s) {
    BusRt* bus = g.buses[s].load(std::memory_order_acquire);
    if (!bus) continue;
    if (bus->geqCurve) bus->geq.stepQuantum(sr, bus->geqCurve);
    for (uint32_t i = 0; i < n; ++i) {
      float l = ctx.busAcc[s][0][i], r = ctx.busAcc[s][1][i];
      if (bus->geqCurve) bus->geq.process(l, r);
      const float f = static_cast<float>(bus->fader.next());
      ctx.busOut[s][0][i] = l * f;
      ctx.busOut[s][1][i] = r * f;
      ctx.tmpA[i] = (l + r) * 0.5f;
    }
    bus->win.push(ctx.tmpA, n);
  }

  // ---- Master chain ----
  MasterRt* m = g.master.load(std::memory_order_acquire);
  if (m) {
    if (m->geqCurve) m->geq.stepQuantum(sr, m->geqCurve);
    // Fold supervisor-owned master AGC and broadband guard-trim targets.
    m->masterAgc.setTarget(dbToGain(m->masterAgcTargetDb.load(std::memory_order_relaxed)));
    const double gtTau = m->guardTrimTau.load(std::memory_order_relaxed);
    if (gtTau > 0.0) m->guardTrim.setTau(sr, gtTau);
    m->guardTrim.setTarget(dbToGain(m->guardTrimTargetDb.load(std::memory_order_relaxed)));
    const std::vector<float>* ceilCurve = m->ceilingCurve.load(std::memory_order_acquire);
    m->monitorGain.setTarget(m->monitorMuted.load(std::memory_order_relaxed) ? 0.0 : m->monitorLevelTarget);

    bool mainInSilent = true;
    for (uint32_t i = 0; i < n; ++i) {
      if (std::fabs(ctx.busOut[0][0][i]) > 1e-8f || std::fabs(ctx.busOut[0][1][i]) > 1e-8f) {
        mainInSilent = false;
        break;
      }
    }
    if (mainInSilent) {
      if (m->silentQuanta < 1000000u) ++m->silentQuanta;
    } else {
      m->silentQuanta = 0;
    }
    if (mainInSilent && m->silentQuanta >= 32u && m->limiter.reductionDb() == 0.0) {
      m->masterAgc.stepN(n); m->guardTrim.stepN(n);
      m->limWet.stepN(n); m->limDry.stepN(n); m->outGain.stepN(n);
      std::memset(ctx.mainOut[0], 0, n * sizeof(float));
      std::memset(ctx.mainOut[1], 0, n * sizeof(float));
      if (m->silentQuanta <= 104u) {
        std::memset(ctx.tmpA, 0, n * sizeof(float));
        m->preEq.push(ctx.tmpA, n);
        m->guard.push(ctx.tmpA, n);
        m->master.push(ctx.tmpA, n);
        m->masterL.push(ctx.tmpA, n);
        m->masterR.push(ctx.tmpA, n);
      }
    } else {
      for (uint32_t i = 0; i < n; ++i) {
        float l = ctx.busOut[0][0][i], r = ctx.busOut[0][1][i];
        ctx.tmpA[i] = (l + r) * 0.5f;  // pre master-GEQ tap
        if (m->geqCurve) m->geq.process(l, r);
        ctx.chScratch[7][i] = (l + r) * 0.5f;  // post-GEQ (guard) tap
        const float agc = static_cast<float>(m->masterAgc.next());
        const float gt = static_cast<float>(m->guardTrim.next());
        l *= agc * gt;
        r *= agc * gt;
        const float lw = static_cast<float>(m->limWet.next());
        const float ld = static_cast<float>(m->limDry.next());
        ctx.chScratch[2][i] = l * lw;
        ctx.chScratch[3][i] = r * lw;
        ctx.chScratch[4][i] = l * ld;
        ctx.chScratch[5][i] = r * ld;
      }
      m->preEq.push(ctx.tmpA, n);
      m->guard.push(ctx.chScratch[7], n);
      {
        float* legs[2] = {ctx.chScratch[2], ctx.chScratch[3]};
        m->limiter.process(legs, 2, n);  // documented fix #1: true bypass crossfade
      }
      for (uint32_t i = 0; i < n; ++i) {
        float l = ctx.chScratch[2][i] + ctx.chScratch[4][i];
        float r = ctx.chScratch[3][i] + ctx.chScratch[5][i];
        l = m->ceiling[0].process(l, ceilCurve);
        r = m->ceiling[1].process(r, ceilCurve);
        const float og = static_cast<float>(m->outGain.next());
        ctx.mainOut[0][i] = l * og;
        ctx.mainOut[1][i] = r * og;
        ctx.tmpA[i] = (l + r) * 0.5f;
      }
      m->master.push(ctx.tmpA, n);
      m->masterL.push(ctx.mainOut[0], n);
      m->masterR.push(ctx.mainOut[1], n);
    }
  }

  // ---- Crossover ----
  CrossoverRt* x = g.crossover.load(std::memory_order_acquire);
  if (x) {
    if (x->inputEqCurve) x->inputEq.stepQuantum(sr, x->inputEqCurve);
    for (uint32_t i = 0; i < n; ++i) {
      float l = ctx.mainOut[0][i], r = ctx.mainOut[1][i];
      if (x->inputEqCurve) x->inputEq.process(l, r);
      ctx.xoverFeed[0][i] = l;
      ctx.xoverFeed[1][i] = r;
    }
    if (x->enabled) {
      for (size_t b = 0; b < x->bands.size(); ++b) {
        BandRt& br = x->bands[b];
        br.delay.stepQuantum();
        for (uint32_t i = 0; i < n; ++i) {
          float l = ctx.xoverFeed[0][i], r = ctx.xoverFeed[1][i];
          for (auto& f : br.hp) { l = f.processL(l); r = f.processR(r); }
          for (auto& f : br.lp) { l = f.processL(l); r = f.processR(r); }
          l *= static_cast<float>(br.gain.next()); r *= static_cast<float>(br.gain.current());
          l *= static_cast<float>(br.pol.next()); r *= static_cast<float>(br.pol.current());
          br.delay.process(l, r);
          ctx.bandOut[b][0][i] = l;
          ctx.bandOut[b][1][i] = r;
          ctx.tmpA[i] = (l + r) * 0.5f;
        }
        br.win.push(ctx.tmpA, n);
      }
    }
    if (x->subEnabled) {
      SubRt& s = x->sub;
      s.delay.stepQuantum();
      for (uint32_t i = 0; i < n; ++i) {
        float v = (ctx.xoverFeed[0][i] + ctx.xoverFeed[1][i]) * 0.5f;
        for (auto& f : s.rumble) v = f.processL(v);
        for (auto& f : s.lpf) v = f.processL(v);
        ctx.chScratch[2][i] = v;
      }
      float* legs[1] = {ctx.chScratch[2]};
      s.limiter.process(legs, 1, n);
      for (uint32_t i = 0; i < n; ++i) {
        float v = ctx.chScratch[2][i];
        v *= static_cast<float>(s.gain.next()) * static_cast<float>(s.pol.next());
        v = s.delay.process(v);
        ctx.subOut[0][i] = v;
        ctx.subOut[1][i] = v;
        ctx.tmpA[i] = v;
      }
      s.win.push(ctx.tmpA, n);
      s.grDb.store(s.limiter.reductionDb(), std::memory_order_relaxed);
    }
  }

  // ---- Outputs ----
  for (uint32_t s = 0; s < kMaxOutputs; ++s) {
    OutputRt* o = g.outputs[s].load(std::memory_order_acquire);
    if (!o) continue;
    const float* sl = nullptr;
    const float* srp = nullptr;
    switch (o->src.kind) {
      case SourceRef::Kind::Main: sl = ctx.mainOut[0]; srp = ctx.mainOut[1]; break;
      case SourceRef::Kind::Bus: {
        const uint32_t bs = o->src.index < kMaxBuses ? o->src.index : 0;
        sl = ctx.busOut[bs][0]; srp = ctx.busOut[bs][1];
        break;
      }
      case SourceRef::Kind::Band: {
        const uint32_t bi = o->src.index < kMaxCrossoverWays ? o->src.index : 0;
        sl = ctx.bandOut[bi][0]; srp = ctx.bandOut[bi][1];
        break;
      }
      case SourceRef::Kind::Sub: sl = ctx.subOut[0]; srp = ctx.subOut[1]; break;
      case SourceRef::Kind::Thru: {
        const uint32_t cs = o->src.index < kMaxChannels ? o->src.index : 0;
        sl = ctx.thru[cs]; srp = ctx.thru[cs];
        break;
      }
      case SourceRef::Kind::Pfl: {
        const uint32_t cs = o->src.index < kMaxChannels ? o->src.index : 0;
        sl = ctx.pfl[cs][0]; srp = ctx.pfl[cs][1];
        break;
      }
      default: break;
    }
    if (!sl) continue;
    // Per-quantum module refresh (outside the sample loop).
    for (auto& mod : o->chain) {
      if (mod.kind == "eq" && mod.eqCurve) mod.eq.stepQuantum(sr, mod.eqCurve);
      else if (mod.kind == "delay") mod.delay.stepQuantum();
    }
    o->delay.stepQuantum();
    for (uint32_t i = 0; i < n; ++i) {
      float l = sl[i], r = srp[i];
      // Patch chain (every module honors wet/dry bypass crossfade).
      for (auto& mod : o->chain) {
        const float w = static_cast<float>(mod.wet.next());
        const float d = static_cast<float>(mod.dry.next());
        if (mod.kind == "eq" && mod.eqCurve) {
          float wl = l, wr = r;
          mod.eq.process(wl, wr);
          l = wl * w + l * d;
          r = wr * w + r * d;
        } else if (mod.kind == "delay") {
          float wl = l, wr = r;
          mod.delay.process(wl, wr);
          l = wl * w + l * d;
          r = wr * w + r * d;
        } else if (mod.kind == "gain") {
          const float gg = static_cast<float>(mod.gain.next());
          l = (l * gg) * w + l * d;
          r = (r * gg) * w + r * d;
        } else if (mod.kind == "limiter") {
          float legBuf[2] = {l * w, r * w};
          float* legPtr[2] = {&legBuf[0], &legBuf[1]};
          mod.limiter.process(legPtr, 2, 1);
          l = legBuf[0] + l * d;
          r = legBuf[1] + r * d;
        }
      }
      const float og = static_cast<float>(o->gain.next());
      l *= og; r *= og;
      o->delay.process(l, r);
      const float pp = static_cast<float>(o->pol.next());
      l *= pp; r *= pp;
      ctx.chScratch[6][i] = l;
      ctx.chScratch[7][i] = r;
      ctx.tmpA[i] = (l + r) * 0.5f;
    }
    o->win.push(ctx.tmpA, n);
    if (o->hwChannel >= 0) {
      const uint32_t c0 = static_cast<uint32_t>(o->hwChannel);
      if (c0 + 1 < kMaxOutputs && ctx.out[c0] && ctx.out[c0 + 1]) {
        for (uint32_t i = 0; i < n; ++i) {
          ctx.out[c0][i] += ctx.chScratch[6][i];
          ctx.out[c0 + 1][i] += ctx.chScratch[7][i];
        }
      }
    }
  }

  // ---- Broadcast leg ----
  BroadcastRt* b = g.broadcast.load(std::memory_order_acquire);
  if (b && b->built) {
    const bool lcMoved = b->lowCutF.stepN(n);
    const bool prMoved = b->presenceG.stepN(n);
    if (lcMoved || !b->filtersInit) {
      b->lowCut.setCoeffs(designBiquad(FilterType::Highpass, b->lowCutF.current(), 0.707, 0.0, sr));
    }
    if (prMoved || !b->filtersInit) {
      b->presence.setCoeffs(
          designBiquad(FilterType::Peaking, 2800.0, 0.9, b->presenceG.current(), sr));
    }
    b->filtersInit = true;
    b->avDelay.stepQuantum();

    bool bcSilent = true;
    for (uint32_t i = 0; i < n; ++i) {
      if (std::fabs(ctx.mainOut[0][i]) > 1e-8f || std::fabs(ctx.mainOut[1][i]) > 1e-8f) {
        bcSilent = false;
        break;
      }
    }
    if (bcSilent) {
      if (b->silentQuanta < 1000000u) ++b->silentQuanta;
    } else {
      b->silentQuanta = 0;
    }
    const uint32_t bcSettle = (b->avDelay.target() > 1e-5 || b->avDelay.current() > 1e-5) ? 256u : 32u;
    if (bcSilent && b->silentQuanta >= bcSettle && b->comp.reductionDb() == 0.0 && b->limiter.reductionDb() == 0.0) {
      b->dry.stepN(n); b->wet.stepN(n); b->stereo.stepN(n); b->mono.stepN(n);
      std::memset(ctx.streamOut[0], 0, n * sizeof(float));
      std::memset(ctx.streamOut[1], 0, n * sizeof(float));
      if (b->silentQuanta <= bcSettle + 16u) {
        std::memset(ctx.tmpA, 0, n * sizeof(float));
        b->streamWin.push(ctx.tmpA, n);
      }
      b->grDb.store(0.0, std::memory_order_relaxed);
    } else {
      for (uint32_t i = 0; i < n; ++i) {
        const float d = static_cast<float>(b->dry.next());
        const float w = static_cast<float>(b->wet.next());
        ctx.chScratch[4][i] = ctx.mainOut[0][i] * d;
        ctx.chScratch[5][i] = ctx.mainOut[1][i] * d;
        float wl = ctx.mainOut[0][i] * w, wr = ctx.mainOut[1][i] * w;
        wl = b->lowCut.processL(wl); wr = b->lowCut.processR(wr);
        wl = b->presence.processL(wl); wr = b->presence.processR(wr);
        ctx.chScratch[2][i] = wl;
        ctx.chScratch[3][i] = wr;
      }
      float* legs[2] = {ctx.chScratch[2], ctx.chScratch[3]};
      b->comp.process(legs, 2, n);
      b->limiter.process(legs, 2, n);
      for (uint32_t i = 0; i < n; ++i) {
        float l = ctx.chScratch[2][i] + ctx.chScratch[4][i];
        float r = ctx.chScratch[3][i] + ctx.chScratch[5][i];
        b->avDelay.process(l, r);
        const float st = static_cast<float>(b->stereo.next());
        const float mo = static_cast<float>(b->mono.next());
        const float mono = (l + r) * 0.5f;
        ctx.streamOut[0][i] = l * st + mono * mo;
        ctx.streamOut[1][i] = r * st + mono * mo;
        ctx.tmpA[i] = (ctx.streamOut[0][i] + ctx.streamOut[1][i]) * 0.5f;
      }
      b->streamWin.push(ctx.tmpA, n);
      b->grDb.store(b->limiter.reductionDb(), std::memory_order_relaxed);
    }
  }

  // ---- Monitor ----
  if (m) {
    const float* ml = nullptr;
    const float* mr = nullptr;
    switch (m->monitor.kind) {
      case SourceRef::Kind::Main: ml = ctx.mainOut[0]; mr = ctx.mainOut[1]; break;
      case SourceRef::Kind::Bus: {
        const uint32_t bs = m->monitor.index < kMaxBuses ? m->monitor.index : 0;
        ml = ctx.busOut[bs][0]; mr = ctx.busOut[bs][1];
        break;
      }
      case SourceRef::Kind::Band: {
        const uint32_t bi = m->monitor.index < kMaxCrossoverWays ? m->monitor.index : 0;
        ml = ctx.bandOut[bi][0]; mr = ctx.bandOut[bi][1];
        break;
      }
      case SourceRef::Kind::Sub: ml = ctx.subOut[0]; mr = ctx.subOut[1]; break;
      case SourceRef::Kind::Pfl: {
        const uint32_t cs = m->monitor.index < kMaxChannels ? m->monitor.index : 0;
        ml = ctx.pfl[cs][0]; mr = ctx.pfl[cs][1];
        break;
      }
      default: break;
    }
    if (ml) {
      for (uint32_t i = 0; i < n; ++i) {
        const float mg = static_cast<float>(m->monitorGain.next());
        ctx.monOut[0][i] = ml[i] * mg;
        ctx.monOut[1][i] = mr[i] * mg;
      }
    } else {
      std::fill(ctx.monOut[0], ctx.monOut[0] + n, 0.0f);
      std::fill(ctx.monOut[1], ctx.monOut[1] + n, 0.0f);
    }
  }
}

// ============================================================================
// Command application (audio thread; also the offline renderer)
// ============================================================================

// ============================================================================
// Payload lifecycle (ADR-0003): the audio thread never frees. Retired or
// orphaned payloads travel to a control-side thread through a graveyard ring.
// ============================================================================

ChannelRt::~ChannelRt() { delete satCurve.load(std::memory_order_relaxed); }

void disposeCmdPayload(const Cmd& c) {
  switch (c.k) {
    case Cmd::K::ChSatCurve:
      delete static_cast<const std::vector<float>*>(c.p);
      break;
    case Cmd::K::ChCompParams:
    case Cmd::K::MstLimiter:
      delete static_cast<const CompParamsPod*>(c.p);
      break;
    case Cmd::K::BcParams:
      delete static_cast<const BroadcastPod*>(c.p);
      break;
    case Cmd::K::OutModule:
      delete static_cast<const ModulePod*>(c.p);
      break;
    default: break;  // remaining kinds carry no owned payload
  }
}

void applyCmdToGraph(ConsoleGraph& g, SpscRing<Cmd>& graveyard, const Cmd& c) {
  auto ch = [&](uint32_t i) -> ChannelRt* {
    return i < kMaxChannels ? g.channels[i].load(std::memory_order_acquire) : nullptr;
  };
  auto bus = [&](uint32_t i) -> BusRt* {
    return i < kMaxBuses ? g.buses[i].load(std::memory_order_acquire) : nullptr;
  };
  switch (c.k) {
    case Cmd::K::ChGain: {
      ChannelRt* q = ch(c.a);
      if (q) q->srcGain.setTarget(c.x);
      break;
    }
    case Cmd::K::ChClassLoad: {
      ChannelRt* q = ch(c.a);
      if (q) {
        q->classLoadF.setTarget(c.x);
        q->classLoadQ.setTarget(c.y);
        q->instMakeup.setTarget(dbToGain(c.z));
      }
      break;
    }
    case Cmd::K::ChDi: {
      ChannelRt* q = ch(c.a);
      if (q) {
        q->diPadGain.setTarget(c.x);
        q->diDcF.setTarget(c.y);
        q->diNotchGain.setTarget(c.z);
      }
      break;
    }
    case Cmd::K::ChDiSat: {
      ChannelRt* q = ch(c.a);
      if (q) {
        q->diSatWet.setTarget(c.x);
        q->diSatDry.setTarget(c.y);
      }
      break;
    }
    case Cmd::K::ChThru: {
      ChannelRt* q = ch(c.a);
      if (q) q->thruGain.setTarget(c.x);
      break;
    }
    case Cmd::K::ChHum: {
      ChannelRt* q = ch(c.a);
      if (q) {
        q->humOn = c.x > 0.0;
        q->humGain.setTarget(c.x);
      }
      break;
    }
    case Cmd::K::ChSatWetDry: {
      ChannelRt* q = ch(c.a);
      if (q) {
        q->satWet.setTarget(c.x);
        q->satDry.setTarget(c.y);
      }
      break;
    }
    case Cmd::K::ChSatCurve: {
      ChannelRt* q = ch(c.a);
      if (q && c.p) {
        const std::vector<float>* old = q->satCurve.exchange(
            static_cast<const std::vector<float>*>(c.p), std::memory_order_acq_rel);
        if (old) graveyard.push(Cmd{c.k, 0, 0, 0, 0, 0, old});
      } else {
        graveyard.push(c);  // strip rebuilt away: retire the fresh curve
      }
      break;
    }
    case Cmd::K::ChTrim: {
      ChannelRt* q = ch(c.a);
      if (q) q->trimGain.setTarget(c.x);
      break;
    }
    case Cmd::K::ChPol: {
      ChannelRt* q = ch(c.a);
      if (q) q->polGain.setTarget(c.x);
      break;
    }
    case Cmd::K::ChClipWetDry: {
      ChannelRt* q = ch(c.a);
      if (q) {
        q->clipWet.setTarget(c.x);
        q->clipDry.setTarget(c.y);
      }
      break;
    }
    case Cmd::K::ChCompParams: {
      ChannelRt* q = ch(c.a);
      if (q && c.p) {
        q->comp.setParams(static_cast<const CompParamsPod*>(c.p)->params);
      }
      graveyard.push(c);  // pod consumed (or orphaned); freed off-thread
      break;
    }
    case Cmd::K::ChCompWetDry: {
      ChannelRt* q = ch(c.a);
      if (q) {
        q->compWet.setTarget(c.x);
        q->compDry.setTarget(c.y);
      }
      break;
    }
    case Cmd::K::ChCompMakeup: {
      ChannelRt* q = ch(c.a);
      if (q) q->compMakeup.setTarget(c.x);
      break;
    }
    case Cmd::K::ChFader: {
      ChannelRt* q = ch(c.a);
      if (q) q->fader.setTarget(c.x);
      break;
    }
    case Cmd::K::ChPan: {
      ChannelRt* q = ch(c.a);
      if (q) q->panner.setPan(c.x);
      break;
    }
    case Cmd::K::ChMain: {
      ChannelRt* q = ch(c.a);
      if (q) q->mainGain.setTarget(c.x);
      break;
    }
    case Cmd::K::ChSend: {
      ChannelRt* q = ch(c.a);
      if (q) {
        for (auto& s : q->sends) {
          if (s.busSlot == c.b) { s.gain.setTarget(c.x); break; }
        }
      }
      break;
    }
    case Cmd::K::ChDelay: {
      ChannelRt* q = ch(c.a);
      if (q) q->delay.setTarget(c.x);
      break;
    }
    case Cmd::K::ChHpf: {
      ChannelRt* q = ch(c.a);
      if (q) q->hpfF.setTarget(c.x);
      break;
    }
    case Cmd::K::ChLpf: {
      ChannelRt* q = ch(c.a);
      if (q) q->lpfF.setTarget(c.x);
      break;
    }
    case Cmd::K::ChPeq: {
      ChannelRt* p = ch(c.a);
      if (p) {
        const uint32_t band = c.b & 0xFF;
        const uint32_t typeCode = (c.b >> 8) & 0xFF;
        if (band < kMaxPeqBands) {
          if (typeCode < kPeqTypeCount && p->peqCode[band] != typeCode) {
            p->peqCode[band] = typeCode;
            p->peqDirty[band] = true;
          }
          p->peqF[band].setTarget(c.x);
          p->peqQ[band].setTarget(c.y);
          p->peqG[band].setTarget(c.z);
        }
      }
      break;
    }
    case Cmd::K::ChSine: {
      ChannelRt* q = ch(c.a);
      if (q) q->sine.setFreq(c.x);
      break;
    }
    case Cmd::K::BusFader: {
      BusRt* q = bus(c.a);
      if (q) q->fader.setTarget(c.x);
      break;
    }
    case Cmd::K::MstLimiter: {
      MasterRt* m = g.master.load(std::memory_order_acquire);
      if (m) {
        if (c.p) m->limiter.setParams(static_cast<const CompParamsPod*>(c.p)->params);
        m->limWet.setTarget(c.x);
        m->limDry.setTarget(c.y);
      }
      graveyard.push(c);  // pod consumed (or orphaned); freed off-thread
      break;
    }
    case Cmd::K::MstOut: {
      MasterRt* m = g.master.load(std::memory_order_acquire);
      if (m) m->outGain.setTarget(c.x);
      break;
    }
    case Cmd::K::MonGain: {
      MasterRt* m = g.master.load(std::memory_order_acquire);
      if (m) m->monitorLevelTarget = c.x;
      break;
    }
    case Cmd::K::MonMute: {
      MasterRt* m = g.master.load(std::memory_order_acquire);
      if (m) m->monitorMuted.store(c.x != 0.0, std::memory_order_relaxed);
      break;
    }
    case Cmd::K::MonSrc: {
      MasterRt* m = g.master.load(std::memory_order_acquire);
      if (m) {
        m->monitor.kind = static_cast<SourceRef::Kind>(
            static_cast<std::underlying_type<SourceRef::Kind>::type>(c.x));
        m->monitor.index = static_cast<uint32_t>(c.y);
      }
      break;
    }
    case Cmd::K::XbGain: {
      CrossoverRt* x = g.crossover.load(std::memory_order_acquire);
      if (x && c.a < x->bands.size()) x->bands[c.a].gain.setTarget(c.x);
      break;
    }
    case Cmd::K::XbPol: {
      CrossoverRt* x = g.crossover.load(std::memory_order_acquire);
      if (x && c.a < x->bands.size()) x->bands[c.a].pol.setTarget(c.x);
      break;
    }
    case Cmd::K::XbDelay: {
      CrossoverRt* x = g.crossover.load(std::memory_order_acquire);
      if (x && c.a < x->bands.size()) x->bands[c.a].delay.setTarget(c.x);
      break;
    }
    case Cmd::K::SubGain: {
      CrossoverRt* x = g.crossover.load(std::memory_order_acquire);
      if (x) x->sub.gain.setTarget(c.x);
      break;
    }
    case Cmd::K::SubPol: {
      CrossoverRt* x = g.crossover.load(std::memory_order_acquire);
      if (x) x->sub.pol.setTarget(c.x);
      break;
    }
    case Cmd::K::SubDelay: {
      CrossoverRt* x = g.crossover.load(std::memory_order_acquire);
      if (x) x->sub.delay.setTarget(c.x);
      break;
    }
    case Cmd::K::SubLimThresh: {
      CrossoverRt* x = g.crossover.load(std::memory_order_acquire);
      if (x) x->sub.limiter.setParams({c.x, 6.0, 4.0, 0.01, 0.25});
      break;
    }
    case Cmd::K::BcParams: {
      BroadcastRt* b = g.broadcast.load(std::memory_order_acquire);
      if (b && c.p) {
        const BroadcastDspParams& p = static_cast<const BroadcastPod*>(c.p)->p;
        b->lowCutF.setTarget(p.lowCutHz);
        b->presenceG.setTarget(p.presenceBoostDb);
        b->comp.setParams({p.speechCompThresholdDb, 6.0, std::max(1.0, p.speechCompRatio), 0.01, 0.25});
        b->limiter.setParams({p.limiterCeilingDb, 0.0, 20.0, 0.001, 0.12});
        b->dry.setTarget(p.enabled ? 0.0 : 1.0);
        b->wet.setTarget(p.enabled ? 1.0 : 0.0);
        b->stereo.setTarget(p.monoSum ? 0.0 : 1.0);
        b->mono.setTarget(p.monoSum ? 1.0 : 0.0);
      }
      graveyard.push(c);  // pod consumed (or orphaned); freed off-thread
      break;
    }
    case Cmd::K::BcAvDelay: {
      BroadcastRt* b = g.broadcast.load(std::memory_order_acquire);
      if (b) b->avDelay.setTarget(c.x);
      break;
    }
    case Cmd::K::OutStage: {
      OutputRt* o = c.a < kMaxOutputs ? g.outputs[c.a].load(std::memory_order_acquire) : nullptr;
      if (o) {
        o->gain.setTarget(c.x);
        o->delay.setTarget(c.y);
        o->pol.setTarget(c.z);
      }
      break;
    }
    case Cmd::K::OutModule: {
      OutputRt* o = c.a < kMaxOutputs ? g.outputs[c.a].load(std::memory_order_acquire) : nullptr;
      if (o && c.b < o->chain.size() && c.p) {
        const ModulePod& mp = *static_cast<const ModulePod*>(c.p);
        PatchRt& pr = o->chain[c.b];
        if (pr.kind == "delay") pr.delay.setTarget(mp.delaySec);
        else if (pr.kind == "gain") pr.gain.setTarget(dbToGain(mp.gainDb));
        else if (pr.kind == "limiter") pr.limiter.setParams({mp.thresholdDb, 0.0, 20.0, 0.002, 0.15});
        pr.wet.setTarget(mp.bypass ? 0.0 : 1.0);
        pr.dry.setTarget(mp.bypass ? 1.0 : 0.0);
      }
      graveyard.push(c);  // pod consumed (or orphaned); freed off-thread
      break;
    }
    default: break;  // no owned payload
  }
}

// ============================================================================
// Validation
// ============================================================================

std::string validateConfig(const ConsoleConfig& c) {
  if (c.channels.size() > kMaxChannels) return "too many channels";
  if (c.buses.empty()) return "no buses";
  if (c.buses.size() > kMaxBuses) return "too many buses";
  if (c.buses.empty() || c.buses[0].id != "MAIN") return "first bus must be MAIN";
  std::unordered_map<std::string, int> ids;
  for (const auto& ch : c.channels) {
    if (ids.count(ch.id)) return "duplicate channel id " + ch.id;
    ids[ch.id] = 1;
  }
  for (const auto& bus : c.buses) {
    if (ids.count(bus.id)) return "duplicate bus id " + bus.id;
    ids[bus.id] = 1;
  }
  for (const auto& g : c.geqInstances) {
    if (ids.count("geq:" + g.id)) return "duplicate geq id " + g.id;
    ids["geq:" + g.id] = 1;
  }
  const auto geqExists = [&](const std::string& id) {
    for (const auto& g : c.geqInstances) if (g.id == id) return true;
    return false;
  };
  for (const auto& ch : c.channels) {
    if (!ch.geqInstanceId.empty() && !geqExists(ch.geqInstanceId))
      return "channel " + ch.id + " references missing GEQ " + ch.geqInstanceId;
  }
  for (const auto& bus : c.buses) {
    if (!bus.geqInstanceId.empty() && !geqExists(bus.geqInstanceId))
      return "bus " + bus.id + " references missing GEQ " + bus.geqInstanceId;
  }
  if (!c.crossover.inputEqId.empty() && !geqExists(c.crossover.inputEqId))
    return "crossover references missing GEQ " + c.crossover.inputEqId;
  if (c.crossover.ways < 2 || c.crossover.ways > 4) return "crossover ways out of range";
  if (static_cast<int>(c.crossover.points.size()) != c.crossover.ways - 1)
    return "crossover point count mismatch";
  for (size_t i = 0; i < c.crossover.points.size(); ++i) {
    if (i > 0 && c.crossover.points[i] <= c.crossover.points[i - 1])
      return "crossover points must be ascending";
  }
  for (const auto& o : c.outputs) {
    for (const auto& mod : o.chain) {
      if (mod.kind == "eq" && !mod.eqId.empty() && !geqExists(mod.eqId))
        return "output " + o.id + " chain references missing GEQ " + mod.eqId;
    }
  }
  return "";
}

}  // namespace udac
