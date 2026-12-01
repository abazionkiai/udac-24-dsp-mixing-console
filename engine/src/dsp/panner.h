// W3C StereoPannerNode port. Mono input: equal-power law (the dominant path:
// generators, live inputs, most files). Stereo input: the rotation form noted
// in ADR-0005. Pan gains are refreshed per render quantum (implementation
// granularity, matching Chromium).
#pragma once

#include "../audio_core/essentials.h"
#include "../audio_core/param_smoother.h"

namespace udac {

class StereoPanner {
 public:
  void prepare(double sr) {
    pan_.init(0.0);
    pan_.setTau(sr, 0.02);
    stepQuantum();
  }
  void setPan(double p) { pan_.setTarget(clampv(p, -1.0, 1.0)); }
  void stepQuantum() {
    pan_.stepN(kQuantum);
    const double p = clampv(pan_.current(), -1.0, 1.0);
    panVal_ = p;
    const double theta = (p + 1.0) * 0.5 * (kPi / 2.0);
    cos_ = std::cos(theta);
    sin_ = std::sin(theta);
    // W3C Web Audio StereoPannerNode stereo angles.
    const double x = (p <= 0.0 ? (p + 1.0) : p) * (kPi / 2.0);
    stCos_ = std::cos(x);
    stSin_ = std::sin(x);
  }
  inline void mono(float x, float& outL, float& outR) const {
    outL = static_cast<float>(static_cast<double>(x) * cos_);
    outR = static_cast<float>(static_cast<double>(x) * sin_);
  }
  inline void stereo(float inL, float inR, float& outL, float& outR) const {
    if (panVal_ <= 0.0) {
      outL = static_cast<float>(static_cast<double>(inL) + static_cast<double>(inR) * stCos_);
      outR = static_cast<float>(static_cast<double>(inR) * stSin_);
    } else {
      outL = static_cast<float>(static_cast<double>(inL) * stCos_);
      outR = static_cast<float>(static_cast<double>(inR) + static_cast<double>(inL) * stSin_);
    }
  }

 private:
  Smoother pan_;
  double panVal_ = 0.0;
  double cos_ = 1.0, sin_ = 0.0;
  double stCos_ = 0.0, stSin_ = 1.0;
};

}  // namespace udac
