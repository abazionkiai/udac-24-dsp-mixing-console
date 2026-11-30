#include "generators.h"

#include <cmath>
#include <random>

namespace udac {

void TestBuffers::build(double sr, uint64_t seed) {
  std::mt19937_64 rng(seed == 0 ? 0x9E3779B97F4A7C15ull : seed);
  std::uniform_real_distribution<double> white01(0.0, 1.0);

  // ---- Pink (Paul Kellet refined filter, dsp.ts L259-276), 4 s -------------
  {
    const size_t len = static_cast<size_t>(std::floor(sr * 4.0));
    pink.resize(len);
    double b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (size_t i = 0; i < len; ++i) {
      const double w = white01(rng) * 2.0 - 1.0;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.153852;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      const double out = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
      pink[i] = static_cast<float>(out);
    }
  }

  // ---- White, 4 s, amplitude 0.5 -------------------------------------------
  {
    const size_t len = static_cast<size_t>(std::floor(sr * 4.0));
    white.resize(len);
    for (size_t i = 0; i < len; ++i) {
      white[i] = static_cast<float>((white01(rng) * 2.0 - 1.0) * 0.5);
    }
  }

  // ---- Sweep, 5 s: 80% log sweep 20 Hz..min(20k, sr/2-2k), 10/50 ms fades --
  {
    const size_t len = static_cast<size_t>(std::floor(sr * 5.0));
    const size_t sweepLen = static_cast<size_t>(std::floor(static_cast<double>(len) * 0.8));
    sweep.assign(len, 0.0f);
    const double f0 = 20.0;
    const double f1 = std::min(20000.0, sr / 2.0 - 2000.0);
    const double k = std::log(f1 / f0);
    double phase = 0.0;
    for (size_t i = 0; i < sweepLen; ++i) {
      const double t = static_cast<double>(i) / static_cast<double>(sweepLen);
      const double f = f0 * std::exp(k * t);
      phase += 2.0 * kPi * f / sr;
      const double fadeIn = static_cast<double>(i) / (sr * 0.01);
      const double fadeOut = static_cast<double>(sweepLen - i) / (sr * 0.05);
      const double fade = std::min(1.0, std::min(fadeIn, fadeOut));
      sweep[i] = static_cast<float>(std::sin(phase) * 0.5 * fade);
    }
  }

  // ---- Hum stacks, 2 s phase-locked loop (engine.ts L1088-1113) -----------
  const auto buildHum = [&](std::vector<float>& buf, double mainsHz) {
    constexpr double kH0 = 0.045;
    const size_t n = static_cast<size_t>(std::round(2.0 * sr));
    buf.assign(n, 0.0f);
    for (size_t i = 0; i < n; ++i) {
      const double t = static_cast<double>(i) / sr;
      double v = 0.0;
      for (int h = 1; h <= 7; ++h) {
        v += kH0 * std::pow(10.0, -6.0 * static_cast<double>(h - 1) / 20.0) *
             std::sin(2.0 * kPi * mainsHz * static_cast<double>(h) * t);
      }
      v *= 1.0 + 0.1 * std::sin(2.0 * kPi * 0.5 * t);
      buf[i] = static_cast<float>(v);
    }
    buf[n - 1] = buf[0];  // phase-locked wrap
  };
  buildHum(hum50, 50.0);
  buildHum(hum60, 60.0);
}

}  // namespace udac
