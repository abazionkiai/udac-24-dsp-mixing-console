// W3C Web Audio DynamicsCompressorNode, ported to C++ (ADR-0005).
// - Peak-follower detector per channel, channels linked (worst case drives gain).
// - Quadratic soft knee, one-pole gain smoothing (attack deeper, release back).
// - Chromium-compatible fixed 6 ms lookahead delay in the wet path.
// - reduction() readback returns the smoothed gain in dB (<= 0), like Chromium.
#pragma once

#include <atomic>

#include "../audio_core/essentials.h"
#include "../audio_core/param_smoother.h"

namespace udac {

struct CompParams {
  double thresholdDb = -24.0;
  double kneeDb = 30.0;
  double ratio = 12.0;
  double attack = 0.003;   // seconds
  double release = 0.25;   // seconds
};

class DynamicsCompressor {
 public:
  DynamicsCompressor() = default;
  DynamicsCompressor(DynamicsCompressor&& o) noexcept
      : sr_(o.sr_),
        p_(o.p_),
        atkCoef_(o.atkCoef_),
        relCoef_(o.relCoef_),
        kneeLowLin_(o.kneeLowLin_),
        detector_{o.detector_[0], o.detector_[1]},
        smoothedGainDb_(o.smoothedGainDb_),
        reductionDbAtom_(o.reductionDbAtom_.load(std::memory_order_relaxed)),
        delay_{std::move(o.delay_[0]), std::move(o.delay_[1])},
        delayMask_(o.delayMask_),
        delayPos_(o.delayPos_),
        latencyFrames_(o.latencyFrames_) {}
  DynamicsCompressor& operator=(DynamicsCompressor&& o) noexcept {
    sr_ = o.sr_;
    p_ = o.p_;
    atkCoef_ = o.atkCoef_;
    relCoef_ = o.relCoef_;
    kneeLowLin_ = o.kneeLowLin_;
    detector_[0] = o.detector_[0];
    detector_[1] = o.detector_[1];
    smoothedGainDb_ = o.smoothedGainDb_;
    reductionDbAtom_.store(o.reductionDbAtom_.load(std::memory_order_relaxed),
                           std::memory_order_relaxed);
    delay_[0] = std::move(o.delay_[0]);
    delay_[1] = std::move(o.delay_[1]);
    delayMask_ = o.delayMask_;
    delayPos_ = o.delayPos_;
    latencyFrames_ = o.latencyFrames_;
    return *this;
  }
  void prepare(double sampleRate, uint32_t maxChannels);
  void setParams(const CompParams& p);   // control side (recomputes coefficients)
  // Reset detector/gain state (e.g. after bypass period).
  void reset();

  // Process a block of deinterleaved planar data in-place. nch in {1,2}.
  // Uses the fixed 6 ms lookahead on the audio path.
  void process(float** ch, uint32_t nch, uint32_t frames);

  double reductionDb() const { return reductionDbAtom_.load(std::memory_order_relaxed); }

  // Static gain computer (for tests): desired output dB for an input dB.
  static double gainComputerDb(double inDb, const CompParams& p);

 private:
  double sr_ = 48000.0;
  CompParams p_{};
  double atkCoef_ = 0.0, relCoef_ = 0.0;
  double kneeLowLin_ = 0.0;  // 10^((thresholdDb - kneeDb/2) / 20)
  double detector_[2] = {0.0, 0.0};
  double smoothedGainDb_ = 0.0;
  std::atomic<double> reductionDbAtom_{0.0};
  // Lookahead delay ring (6 ms), per channel.
  std::vector<float> delay_[2];
  size_t delayMask_ = 0, delayPos_ = 0;
  size_t latencyFrames_ = 0;
  float* delayPtr(uint32_t ch) { return delay_[ch].data(); }
};

}  // namespace udac
