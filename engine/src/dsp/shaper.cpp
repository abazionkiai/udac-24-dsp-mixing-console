#include "shaper.h"

#include <cmath>

namespace udac {

namespace {

double kaiserWindow(double n, double center, double len, double beta) {
  const double r = (n - center) / (len / 2.0);
  if (std::fabs(r) >= 1.0) return 0.0;
  // Approximate I0(beta) ratio with a polynomial-free series (few terms).
  const double x = 1.0 - r * r;
  const double i0x = 1.0 + (x * beta * beta / 4.0) * (1.0 + (x * beta * beta / 4.0) / 4.0);
  double i0b = 1.0;
  double term = 1.0;
  const double hb = beta / 2.0;
  for (int k = 1; k < 8; ++k) {
    term *= (hb * hb) / static_cast<double>(k * k);
    i0b += term;
  }
  return i0x / i0b;
}

}  // namespace

void Polyphase2x::init() {
  // Prototype: 16-tap lowpass, cutoff 0.25 cycles/sample (original Nyquist
  // in the 2x domain), Kaiser beta 7. Each polyphase branch is normalized to
  // unity DC gain (interpolation); the decimator applies the 0.5 total gain.
  constexpr int kL = 2 * kP;
  const double center = (kL - 1) / 2.0;
  double h[kL];
  for (int n = 0; n < kL; ++n) {
    const double x = 0.5 * (n - center);
    const double sinc = (std::fabs(x) < 1e-12) ? 1.0 : std::sin(kPi * x) / (kPi * x);
    h[n] = 0.5 * sinc * kaiserWindow(static_cast<double>(n), center, static_cast<double>(kL), 7.0);
  }
  double sumE = 0.0, sumO = 0.0;
  for (int m = 0; m < kP; ++m) {
    sumE += h[2 * m];
    sumO += h[2 * m + 1];
  }
  for (int m = 0; m < kP; ++m) {
    pe_[m] = sumE != 0.0 ? h[2 * m] / sumE : (m == kP / 2 ? 1.0 : 0.0);
    po_[m] = sumO != 0.0 ? h[2 * m + 1] / sumO : (m == kP / 2 ? 1.0 : 0.0);
  }
  reset();
}

void Polyphase2x::reset() {
  for (int i = 0; i < kP; ++i) { xu_[i] = 0.0f; xa_[i] = 0.0f; xb_[i] = 0.0f; }
}

void WaveShaper::prepare(uint32_t factor) {
  factor_ = factor == 4 ? 4 : (factor == 2 ? 2 : 1);
  if (factor_ >= 2) { p2a_.init(); p2b_.init(); }
  if (factor_ == 4) { p4a_.init(); p4b_.init(); p4c_.init(); p4d_.init(); }
  reset();
}

void WaveShaper::reset() {
  p2a_.reset(); p2b_.reset();
  p4a_.reset(); p4b_.reset(); p4c_.reset(); p4d_.reset();
}

std::vector<float> makeSoftCeilingCurve(size_t points) {
  const double knee = 0.6;
  std::vector<float> curve(points);
  for (size_t i = 0; i < points; ++i) {
    const double x = -1.0 + 2.0 * static_cast<double>(i) / static_cast<double>(points - 1);
    const double a = std::fabs(x);
    double y;
    if (a < knee) {
      y = a;
    } else {
      y = knee + (1.0 - knee) * std::tanh((a - knee) / (1.0 - knee));
    }
    curve[i] = static_cast<float>(std::copysign(std::min(y, 1.0), x));
  }
  return curve;
}

std::vector<float> makeSaturationCurve(const std::string& character, double driveDb, size_t points) {
  const double k = std::max(1.0, std::pow(10.0, std::max(0.0, driveDb) / 20.0));
  std::vector<float> curve(points);
  for (size_t i = 0; i < points; ++i) {
    const double x = -1.0 + 2.0 * static_cast<double>(i) / static_cast<double>(points - 1);
    double y;
    if (character == "tape") {
      y = x / (1.0 + (k - 1.0) * std::fabs(x));
    } else if (character == "trans") {
      const double a = 1.0 - 1.0 / k;
      y = x - a * x * x * x;
    } else {  // tube (default)
      y = std::tanh(k * x) / k;
    }
    curve[i] = static_cast<float>(y);
  }
  return curve;
}

std::vector<float> makeDiSatCurve(size_t points) {
  std::vector<float> curve(points);
  for (size_t i = 0; i < points; ++i) {
    const double x = -1.0 + 2.0 * static_cast<double>(i) / static_cast<double>(points - 1);
    curve[i] = static_cast<float>(x - 0.25 * x * x * x);
  }
  return curve;
}

}  // namespace udac
