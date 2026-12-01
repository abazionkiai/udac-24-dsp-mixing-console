#include "analysis.h"

#include <cmath>

namespace udac {

void AnalysisEngine::init(double sr, ConsoleGraph* graph, LoudnessMeter* room, LoudnessMeter* stream) {
  sr_ = sr;
  graph_ = graph;
  room_ = room;
  stream_ = stream;
  post_.init(8192, 0.55);
  post_.setSampleRate(sr);
  pre_.init(4096, 0.55);
  pre_.setSampleRate(sr);
  roomReader_.reset();
  streamReader_.reset();
  tmp_.resize(8192);
  tmp2_.resize(8192);
  fb_.assign(kGeqBands, FeedbackBand{});
  lastTickS_ = 0.0;
  reset();
}

void AnalysisEngine::reset() {
  post_.reset();
  pre_.reset();
  fb_.assign(kGeqBands, FeedbackBand{});
  postSilentTicks_ = 100;
  preSilentTicks_ = 100;
  spectrumSilentPublished_ = false;
}

void AnalysisEngine::tick(uint64_t nowNs) {
  const double nowS = static_cast<double>(nowNs) * 1e-9;
  const double dt = nowS > lastTickS_ ? nowS - lastTickS_ : 0.03;
  lastTickS_ = nowS;

  MeterFrame mf{};
  mf.tNanos = nowNs;

  // ---- Channels ----
  uint32_t nCh = 0;
  for (uint32_t s = 0; s < kMaxChannels; ++s) {
    ChannelRt* ch = graph_->channels[s].load(std::memory_order_acquire);
    if (!ch) continue;
    LevelSample lv;
    ch->winIn.copyLastN(tmp_.data(), 512);
    analysePcmBlock(tmp_.data(), 512, lv);
    mf.chIn[s][0] = lv.peak; mf.chIn[s][1] = lv.rms;
    ch->winOut.copyLastN(tmp_.data(), 512);
    analysePcmBlock(tmp_.data(), 512, lv);
    mf.chOut[s][0] = lv.peak; mf.chOut[s][1] = lv.rms;
    ch->winDrive.copyLastN(tmp_.data(), 2048);
    analysePcmBlock(tmp_.data(), 2048, lv);
    mf.chDrive[s][0] = lv.peak; mf.chDrive[s][1] = lv.rms;
    mf.chGr[s] = ch->comp.reductionDb();
    mf.chClip[s] = (mf.chIn[s][0] >= 0.995 || mf.chOut[s][0] >= 0.995) ? 1.0 : 0.0;
    nCh = s + 1;
  }
  mf.nCh = nCh;

  // ---- Buses ----
  uint32_t nBus = 0;
  for (uint32_t s = 0; s < kMaxBuses; ++s) {
    BusRt* bus = graph_->buses[s].load(std::memory_order_acquire);
    if (!bus) continue;
    LevelSample lv;
    bus->win.copyLastN(tmp_.data(), 1024);
    analysePcmBlock(tmp_.data(), 1024, lv);
    mf.busLv[s][0] = lv.peak; mf.busLv[s][1] = lv.rms;
    nBus = s + 1;
  }
  mf.nBus = nBus;

  // ---- Master ----
  MasterRt* m = graph_->master.load(std::memory_order_acquire);
  if (m) {
    LevelSample lv;
    m->master.copyLastN(tmp_.data(), 2048);
    analysePcmBlock(tmp_.data(), 2048, lv);
    mf.masterLv[0] = lv.peak; mf.masterLv[1] = lv.rms;
    m->masterL.copyLastN(tmp_.data(), 1024);
    analysePcmBlock(tmp_.data(), 1024, lv);
    mf.masterLR[0][0] = lv.peak; mf.masterLR[0][1] = lv.rms;
    m->masterR.copyLastN(tmp_.data(), 1024);
    analysePcmBlock(tmp_.data(), 1024, lv);
    mf.masterLR[1][0] = lv.peak; mf.masterLR[1][1] = lv.rms;
    mf.masterGr = m->limiter.reductionDb();
    // Spectrums (AnalyserNode emulation): skip full 8192/4096-pt FFTs once
    // master audio is digitally silent and smoothing decay has reached floor.
    m->master.copyLastN(tmp_.data(), 8192);
    float postMax = 0.0f;
    for (size_t i = 0; i < 8192; ++i) {
      const float a = std::fabs(tmp_[i]);
      if (a > postMax) postMax = a;
    }
    if (postMax > 1e-7f) {
      postSilentTicks_ = 0;
      post_.push(tmp_.data(), 8192);
      post_.compute();
    } else if (postSilentTicks_ < 20) {
      ++postSilentTicks_;
      post_.push(tmp_.data(), 8192);
      post_.compute();
    }

    m->preEq.copyLastN(tmp2_.data(), 4096);
    float preMax = 0.0f;
    for (size_t i = 0; i < 4096; ++i) {
      const float a = std::fabs(tmp2_[i]);
      if (a > preMax) preMax = a;
    }
    if (preMax > 1e-7f) {
      preSilentTicks_ = 0;
      pre_.push(tmp2_.data(), 4096);
      pre_.compute();
    } else if (preSilentTicks_ < 20) {
      ++preSilentTicks_;
      pre_.push(tmp2_.data(), 4096);
      pre_.compute();
    }
  }

  // ---- Crossover / sub ----
  CrossoverRt* x = graph_->crossover.load(std::memory_order_acquire);
  if (x) {
    LevelSample lv;
    mf.nBands = static_cast<uint32_t>(x->bands.size());
    for (size_t b = 0; b < x->bands.size() && b < kMaxCrossoverWays; ++b) {
      x->bands[b].win.copyLastN(tmp_.data(), 1024);
      analysePcmBlock(tmp_.data(), 1024, lv);
      mf.bandLv[b][0] = lv.peak; mf.bandLv[b][1] = lv.rms;
    }
    if (x->subEnabled) {
      x->sub.win.copyLastN(tmp_.data(), 1024);
      analysePcmBlock(tmp_.data(), 1024, lv);
      mf.subLv[0] = lv.peak; mf.subLv[1] = lv.rms;
      mf.subGr = x->sub.grDb.load(std::memory_order_relaxed);
    }
  }

  // ---- Outputs / stream ----
  uint32_t nOut = 0;
  for (uint32_t s = 0; s < kMaxOutputs; ++s) {
    OutputRt* o = graph_->outputs[s].load(std::memory_order_acquire);
    if (!o) continue;
    LevelSample lv;
    o->win.copyLastN(tmp_.data(), 1024);
    analysePcmBlock(tmp_.data(), 1024, lv);
    mf.outLv[s][0] = lv.peak; mf.outLv[s][1] = lv.rms;
    nOut = s + 1;
  }
  mf.nOut = nOut;
  BroadcastRt* bc = graph_->broadcast.load(std::memory_order_acquire);
  if (bc && bc->built) {
    LevelSample lv;
    bc->streamWin.copyLastN(tmp_.data(), 1024);
    analysePcmBlock(tmp_.data(), 1024, lv);
    mf.streamLv[0] = lv.peak; mf.streamLv[1] = lv.rms;
  }

  // ---- LUFS readback ----
  double z;
  while (room_ && room_->popBlockPower(z)) roomReader_.pushBlock(z);
  while (stream_ && stream_->popBlockPower(z)) streamReader_.pushBlock(z);
  mf.roomLufs = roomReader_.momentaryLufs();
  mf.streamLufs = streamReader_.momentaryLufs();
  const double rtp = room_ ? room_->truePeakLinear() : 0.0;
  const double stp = stream_ ? stream_->truePeakLinear() : 0.0;
  mf.roomTp = rtp > 1e-9 ? 20.0 * std::log10(rtp) : -120.0;
  mf.streamTp = stp > 1e-9 ? 20.0 * std::log10(stp) : -120.0;

  meterPub_.publish(mf);

  // ---- Spectrum publication (skip redundant 6 KB atomic seqlock copies when silent) ----
  const bool specIdle = (postSilentTicks_ >= 20 && preSilentTicks_ >= 20);
  if (!specIdle || !spectrumSilentPublished_) {
    SpectrumPod sp;
    sp.postBins = post_.binCount();
    sp.preBins = pre_.binCount();
    sp.postBinHz = post_.binHz();
    sp.preBinHz = pre_.binHz();
    post_.byteFftData(tmpBytesPost_);
    pre_.byteFftData(tmpBytesPre_);
    const size_t np = std::min<size_t>(sp.postBins, sizeof(sp.post));
    std::memcpy(sp.post, tmpBytesPost_.data(), np);
    const size_t nq = std::min<size_t>(sp.preBins, sizeof(sp.pre));
    std::memcpy(sp.pre, tmpBytesPre_.data(), nq);
    spectrumPub_.publish(sp);
    spectrumSilentPublished_ = specIdle;
  }

  // ---- Guard band energy + feedback risk ----
  GuardPod gp{};
  if (m) {
    computeBandEnergy(m->guard, gp);
    // Feedback-risk scoring: EMA with fast attack / slow release, growth rate,
    // persistence above floor. Risk in 0..1; suggestions are manual-apply.
    const double atk = std::exp(-dt / 0.10);
    const double rel = std::exp(-dt / 1.50);
    double peakRisk = 0.0, peakHz = 0.0;
    for (size_t i = 0; i < kGeqBands; ++i) {
      FeedbackBand& f = fb_[i];
      const double db = gp.bandEnergyDb[i];
      const double a = db > f.emaDb ? atk : rel;
      const double prev = f.emaDb;
      f.emaDb = prev + (db - prev) * (1.0 - a);
      f.growthDbPerS = dt > 1e-3 ? (f.emaDb - prev) / dt : f.growthDbPerS;
      if (db > -60.0) {
        f.aboveFloorSince += dt;
      } else {
        f.aboveFloorSince = 0.0;
      }
      // Narrowband growth sustained over time => rising risk.
      double risk = 0.0;
      if (f.aboveFloorSince > 0.4 && f.emaDb > -40.0) {
        const double growth = clampv(f.growthDbPerS / 12.0, 0.0, 1.0);   // 12 dB/s = saturated
        const double persist = clampv((f.aboveFloorSince - 0.4) / 2.0, 0.0, 1.0);
        risk = clampv(0.6 * growth + 0.4 * persist, 0.0, 1.0);
      }
      f.risk += (risk - f.risk) * (1.0 - std::exp(-dt / 0.25));
      gp.feedbackRisk[i] = f.risk;
      if (f.risk > peakRisk) { peakRisk = f.risk; peakHz = kGeqBandFreqs[i]; }
    }
    gp.feedbackPeakHz = peakHz;
    gp.feedbackPeakRisk = peakRisk;
    guardPub_.publish(gp);
  }
}

void AnalysisEngine::computeBandEnergy(const TapRing& ring, GuardPod& out) {
  // Spec port: 8192-sample guard window, geometric band edges, power sum.
  ring.copyLastN(tmp_.data(), 8192);
  float maxA = 0.0f;
  for (size_t i = 0; i < 8192; ++i) {
    const float a = std::fabs(tmp_[i]);
    if (a > maxA) maxA = a;
  }
  if (maxA <= 1e-7f) {
    for (size_t i = 0; i < kGeqBands; ++i) out.bandEnergyDb[i] = -120.0;
    return;
  }
  Fft::magnitudeSpectrum(tmp_.data(), 8192, fftMag_);
  const double binHz = sr_ / 8192.0;
  const size_t binCount = 4096;
  // Single-sided coherent-gain normalization for 8192-pt Blackman window.
  const double scale = 2.0 / (0.42 * 8192.0);
  for (size_t i = 0; i < kGeqBands; ++i) {
    const double lo = i == 0 ? 8.0 : std::sqrt(kGeqBandFreqs[i - 1] * kGeqBandFreqs[i]);
    const double hi = i == kGeqBands - 1 ? sr_ / 2.0 : std::sqrt(kGeqBandFreqs[i] * kGeqBandFreqs[i + 1]);
    const size_t k0 = static_cast<size_t>(std::max(0.0, std::floor(lo / binHz)));
    const size_t k1 = std::min(binCount - 1, static_cast<size_t>(std::ceil(hi / binHz)));
    double energy = 0.0;
    for (size_t k = k0; k <= k1 && k < fftMag_.size(); ++k) {
      const double a = fftMag_[k] * scale;
      energy += clampv(a * a, 1e-16, 1.0);
    }
    out.bandEnergyDb[i] = energy > 0.0 ? clampv(10.0 * std::log10(energy), -120.0, 12.0) : -120.0;
  }
}

}  // namespace udac
