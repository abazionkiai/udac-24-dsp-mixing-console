// WaveShaper port: N-point curve over x in [-1,1], piecewise-linear
// interpolation, clamped inputs - plus 2x/4x oversampling via a polyphase
// Kaiser-windowed lowpass (deviation from Chromium's internal resampler is
// documented in ADR-0005; both are anti-aliasing measures).
#pragma once

#include <string>
#include <vector>

#include "../audio_core/essentials.h"

namespace udac {

// Fixed 2x polyphase stage (Kaiser-windowed prototype, 8 taps per phase).
class Polyphase2x {
 public:
  void init();  // designs the kernel once
  void reset();
  // Upsample by 2: given the next input sample, emit (even, odd) outputs.
  inline void upsample(float x, float out[2]) {
    for (int k = kP - 1; k > 0; --k) xu_[k] = xu_[k - 1];
    xu_[0] = x;
    double e = 0.0, o = 0.0;
    for (int k = 0; k < kP; ++k) {
      e += pe_[k] * static_cast<double>(xu_[k]);
      o += po_[k] * static_cast<double>(xu_[k]);
    }
    out[0] = static_cast<float>(e);
    out[1] = static_cast<float>(o);
  }
  // Downsample by 2: a = x2[2i], b = x2[2i+1]; returns y[i]. Per-phase unity
  // kernels sum to 2 at DC; the 0.5 factor restores decimator unity gain.
  inline float downsample(float a, float b) {
    for (int k = kP - 1; k > 0; --k) xa_[k] = xa_[k - 1];
    for (int k = kP - 1; k > 0; --k) xb_[k] = xb_[k - 1];
    xa_[0] = a;
    xb_[0] = b;
    double acc = 0.0;
    for (int k = 0; k < kP; ++k) {
      acc += pe_[k] * static_cast<double>(xa_[k]) + po_[k] * static_cast<double>(xb_[k]);
    }
    return static_cast<float>(acc * 0.5);
  }

 private:
  static constexpr int kP = 8;
  double pe_[kP] = {}, po_[kP] = {};
  float xu_[kP] = {}, xa_[kP] = {}, xb_[kP] = {};
};

class WaveShaper {
 public:
  void prepare(uint32_t factor);  // 1, 2 or 4
  void reset();

  // Curve is passed per call: control threads swap an immutable curve via an
  // atomic pointer and retire the old one (no RT allocation, no copy).
  static inline float evalCurve(const std::vector<float>* curve, double x) {
    if (!curve || curve->empty()) return static_cast<float>(x);
    if (x <= -1.0) return curve->front();
    if (x >= 1.0) return curve->back();
    const double pos = (x + 1.0) * 0.5 * static_cast<double>(curve->size() - 1);
    const size_t i = static_cast<size_t>(pos);
    const double frac = pos - static_cast<double>(i);
    const double a = static_cast<double>((*curve)[i]);
    const double b = static_cast<double>((*curve)[i + 1 < curve->size() ? i + 1 : i]);
    return static_cast<float>(a + (b - a) * frac);
  }

  inline float process(float x, const std::vector<float>* curve) {
    if (factor_ == 1 || !curve || curve->empty()) return evalCurve(curve, x);
    if (factor_ == 2) {
      float up[2];
      p2a_.upsample(x, up);
      const float a = evalCurve(curve, up[0]);
      const float b = evalCurve(curve, up[1]);
      return p2b_.downsample(a, b);
    }
    // 4x: up through two stages, curve all four, down through two stages.
    float up1[2], u2a[2], u2b[2];
    p4a_.upsample(x, up1);
    p4b_.upsample(up1[0], u2a);
    p4b_.upsample(up1[1], u2b);
    const float s0 = evalCurve(curve, u2a[0]);
    const float s1 = evalCurve(curve, u2a[1]);
    const float s2 = evalCurve(curve, u2b[0]);
    const float s3 = evalCurve(curve, u2b[1]);
    const float m1 = p4c_.downsample(s0, s1);
    const float m2 = p4c_.downsample(s2, s3);
    return p4d_.downsample(m1, m2);
  }

 private:
  uint32_t factor_ = 1;
  Polyphase2x p2a_, p2b_;
  Polyphase2x p4a_, p4b_, p4c_, p4d_;
};

// Curves from the legacy engine (engine.ts):
std::vector<float> makeSoftCeilingCurve(size_t points);  // knee 0.6, tanh shoulder
std::vector<float> makeSaturationCurve(const std::string& character, double driveDb, size_t points);
std::vector<float> makeDiSatCurve(size_t points);        // y = x - 0.25 x^3

}  // namespace udac
