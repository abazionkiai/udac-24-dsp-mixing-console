// One-pole parameter smoother - the exact equivalent of Web Audio's
// AudioParam.setTargetAtTime(v, t, tau):  v(t) = target + (v0-target)*e^(-t/tau)
// Per-sample for gains; per-quantum (stepN) for filter design parameters, which
// matches Web Audio's render-quantum coefficient refresh granularity (ADR-0005).
#pragma once

#include "essentials.h"

namespace udac {

class Smoother {
 public:
  void init(double v) { value_ = target_ = v; }
  void setTarget(double t) { target_ = t; }
  void setInstant(double t) { value_ = target_ = t; }

  // tau in seconds; sr in Hz. tau == 0 -> instant.
  void setTau(double sr, double tau) {
    coef_ = (tau > 0.0 && sr > 0.0) ? 1.0 - std::exp(-1.0 / (sr * tau)) : 1.0;
  }

  // Per-sample step (a-rate params: gains, pan, ...).
  inline double next() {
    value_ += (target_ - value_) * coef_;
    return value_;
  }

  // Advance n samples in closed form (k-rate evaluation at quantum boundaries).
  // Returns true if value_ changed (enables callers to skip redundant filter redesigns).
  bool stepN(uint32_t n) {
    if (value_ == target_) return false;
    if (coef_ >= 1.0 || std::fabs(target_ - value_) <= 1e-12) {
      value_ = target_;
      return true;
    }
    const double keep = std::pow(1.0 - coef_, static_cast<double>(n));
    value_ = target_ + (value_ - target_) * keep;
    if (std::fabs(target_ - value_) <= 1e-12) value_ = target_;
    return true;
  }

  double current() const { return value_; }
  double target() const { return target_; }

 private:
  double value_ = 0.0;
  double target_ = 0.0;
  double coef_ = 1.0;
};

}  // namespace udac
