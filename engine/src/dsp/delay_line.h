// Fractional delay line with smoothed delay time (legacy DelayNode semantics:
// delayTime rides setTargetAtTime; ranges clamped per stage by the caller).
#pragma once

#include <vector>

#include "../audio_core/param_smoother.h"

namespace udac {

class DelayLine {
 public:
  // maxSeconds: hard capacity (channel/band/sub 0.5, output 0.6, av/chain 1.0).
  void init(double maxSeconds, double sr, double tauSeconds) {
    sr_ = sr;
    maxSec_ = maxSeconds;
    size_t cap = 64;
    const size_t need = static_cast<size_t>(maxSeconds * sr) + 8;
    while (cap < need) cap <<= 1;
    buf_.assign(cap, 0.0f);
    mask_ = cap - 1;
    wpos_ = 0;
    time_.init(0.0);
    time_.setTau(sr, tauSeconds);
  }
  void setTarget(double seconds) { time_.setTarget(seconds); }
  double current() const { return time_.current(); }
  double target() const { return time_.target(); }
  void clear() {
    std::fill(buf_.begin(), buf_.end(), 0.0f);
    wpos_ = 0;
    time_.setInstant(0.0);
  }
  void stepQuantum() { time_.stepN(kQuantum); }

  inline float process(float x) {
    buf_[wpos_ & mask_] = x;
    const double dSamples = clampv(time_.current(), 0.0, maxSec_) * sr_;
    double rp = static_cast<double>(wpos_ & mask_) - dSamples;
    const double sz = static_cast<double>(buf_.size());
    while (rp < 0) rp += sz;
    size_t i0 = static_cast<size_t>(rp);
    if (i0 >= buf_.size()) i0 -= buf_.size();
    const size_t i1 = (i0 + 1) & mask_;
    const float frac = static_cast<float>(rp - static_cast<double>(i0));
    const float y = buf_[i0] + (buf_[i1] - buf_[i0]) * frac;
    ++wpos_;
    return y;
  }

 private:
  std::vector<float> buf_;
  size_t mask_ = 0, wpos_ = 0;
  Smoother time_;
  double sr_ = 48000.0, maxSec_ = 0.5;
};

// Stereo pair with independent delay state (a single DelayLine would
// interleave L/R samples through one ring).
class StereoDelayLine {
 public:
  void init(double maxSeconds, double sr, double tauSeconds) {
    l_.init(maxSeconds, sr, tauSeconds);
    r_.init(maxSeconds, sr, tauSeconds);
  }
  void setTarget(double seconds) { l_.setTarget(seconds); r_.setTarget(seconds); }
  double current() const { return l_.current(); }
  double target() const { return l_.target(); }
  void clear() { l_.clear(); r_.clear(); }
  void stepQuantum() { l_.stepQuantum(); r_.stepQuantum(); }
  inline void process(float& L, float& R) {
    L = l_.process(L);
    R = r_.process(R);
  }

 private:
  DelayLine l_, r_;
};

}  // namespace udac
