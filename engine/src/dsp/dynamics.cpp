#include "dynamics.h"

#include <cmath>

namespace udac {

void DynamicsCompressor::prepare(double sampleRate, uint32_t maxChannels) {
  sr_ = sampleRate;
  (void)maxChannels;
  // Fixed 6 ms lookahead (Chromium behaviour), power-of-two ring.
  latencyFrames_ = static_cast<size_t>(std::lround(0.006 * sr_));
  size_t cap = 64;
  while (cap < latencyFrames_ + 8) cap <<= 1;
  for (uint32_t c = 0; c < 2; ++c) delay_[c].assign(cap, 0.0f);
  delayMask_ = cap - 1;
  delayPos_ = 0;
  reset();
}

void DynamicsCompressor::setParams(const CompParams& p) {
  p_ = p;
  atkCoef_ = std::exp(-1.0 / (sr_ * std::max(p_.attack, 1e-6)));
  relCoef_ = std::exp(-1.0 / (sr_ * std::max(p_.release, 1e-6)));
}

void DynamicsCompressor::reset() {
  detector_[0] = detector_[1] = 0.0;
  smoothedGainDb_ = 0.0;
  for (auto& d : delay_) std::fill(d.begin(), d.end(), 0.0f);
  delayPos_ = 0;
}

double DynamicsCompressor::gainComputerDb(double inDb, const CompParams& p) {
  const double knee = std::max(p.kneeDb, 0.0);
  const double slope = 1.0 / std::max(p.ratio, 1.0);
  const double xmu = inDb - p.thresholdDb;
  if (2.0 * xmu < -knee) return inDb;                       // below knee: linear
  if (2.0 * xmu > knee) return p.thresholdDb + slope * xmu;  // above knee: ratio
  if (knee > 0.0) {
    const double t = xmu + knee / 2.0;
    return inDb + (slope - 1.0) * t * t / (2.0 * knee);      // quadratic soft knee
  }
  return p.thresholdDb + slope * xmu;
}

void DynamicsCompressor::process(float** ch, uint32_t nch, uint32_t frames) {
  const bool stereo = nch >= 2;
  for (uint32_t i = 0; i < frames; ++i) {
    // Per-channel peak detector; the worst (highest) detector drives the gain.
    double worstTarget = 1e9;
    for (uint32_t c = 0; c < nch; ++c) {
      const double ax = std::fabs(static_cast<double>(ch[c][i]));
      double& det = detector_[c];
      if (ax > det) det = atkCoef_ * (det - ax) + ax;   // attack (rise)
      else          det = relCoef_ * (det - ax) + ax;   // release (fall)
      const double xdB = 20.0 * std::log10(std::max(det, 1e-9));
      const double ydB = gainComputerDb(xdB, p_);
      const double target = ydB - xdB;  // desired gain in dB (<= ~0)
      if (target < worstTarget) worstTarget = target;
    }
    // Linked gain smoothing.
    if (worstTarget < smoothedGainDb_) {
      smoothedGainDb_ = atkCoef_ * (smoothedGainDb_ - worstTarget) + worstTarget;
    } else {
      smoothedGainDb_ = relCoef_ * (smoothedGainDb_ - worstTarget) + worstTarget;
    }
    const double g = std::pow(10.0, smoothedGainDb_ / 20.0);

    // Audio path runs through the lookahead ring; gain computed from the
    // undelayed signal => genuine lookahead.
    const float wet0 = ch[0][i];
    const float wet1 = stereo ? ch[1][i] : wet0;
    delay_[0][delayPos_ & delayMask_] = wet0;
    delay_[1][delayPos_ & delayMask_] = wet1;
    const size_t read = (delayPos_ - latencyFrames_) & delayMask_;
    ++delayPos_;
    ch[0][i] = static_cast<float>(static_cast<double>(delay_[0][read]) * g);
    if (stereo) ch[1][i] = static_cast<float>(static_cast<double>(delay_[1][read]) * g);
  }
}

}  // namespace udac
