// TDF2 biquad with double-precision RBJ coefficient design and double-precision
// delay state (superior low-frequency numerical accuracy and modulation stability;
// ADR-0005). Coefficients are refreshed per render quantum by the caller.
#pragma once

#include <vector>

#include "../audio_core/essentials.h"

namespace udac {

enum class FilterType {
  Peaking,
  Lowpass,
  Highpass,
  Lowshelf,
  Highshelf,
  Notch,
  Allpass,
  Bandpass,
};

struct BiquadCoeffs {
  double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;  // normalized (a0 = 1)
  static BiquadCoeffs identity() { return BiquadCoeffs{}; }
};

// RBJ Audio-EQ-Cookbook design. freq [Hz] clamped to (1, sr/2 - 1); q floored
// at 0.01; gainDb only used by peaking/shelf types.
BiquadCoeffs designBiquad(FilterType type, double freq, double q, double gainDb, double sr);

class Biquad {
 public:
  void setCoeffs(const BiquadCoeffs& c) { c_ = c; }
  void reset() { s1_ = s2_ = 0.0; }
  BiquadCoeffs coeffs() const { return c_; }

  // Transposed Direct Form II (double-precision state).
  inline float process(float xf) {
    const double x = static_cast<double>(xf);
    const double y = c_.b0 * x + s1_;
    s1_ = c_.b1 * x - c_.a1 * y + s2_;
    s2_ = c_.b2 * x - c_.a2 * y;
    return static_cast<float>(y);
  }

 private:
  BiquadCoeffs c_;
  double s1_ = 0.0, s2_ = 0.0;
};

// Two-channel biquad (stereo strips / buses).
class BiquadStereo {
 public:
  void setCoeffs(const BiquadCoeffs& c) { l_.setCoeffs(c); r_.setCoeffs(c); }
  void reset() { l_.reset(); r_.reset(); }
  inline void process(float& xL, float& xR) {
    xL = l_.process(xL);
    xR = r_.process(xR);
  }
  inline float processL(float x) { return l_.process(x); }
  inline float processR(float x) { return r_.process(x); }

 private:
  Biquad l_, r_;
};

// Linkwitz-Riley cascade helper.
// slope 12 -> LR2: 1 section Q=0.5.
// slope 24 -> LR4: 2 sections Q=1/sqrt(2).
// slope 48 -> LR8: two cascaded true 4th-order Butterworths, i.e. sections
//        with Q = {0.5412, 1.3066, 1.3066, 0.5412} (BW4 pole Qs, each twice).
//        The legacy web engine used 4 identical Q=1/sqrt(2) sections, which
//        is (LR4)^2 and sums to -6 dB at the corner - documented fix #4.
struct LrSpec {
  int sections = 0;
  double q[4] = {0.5, 0.5, 0.5, 0.5};
};
LrSpec lrSpecForSlopeDb(int slopeDb);

// Magnitude response |H(e^{jw})| for reference tests (double precision).
double biquadMagnitudeAt(const BiquadCoeffs& c, double freq, double sr);

}  // namespace udac
