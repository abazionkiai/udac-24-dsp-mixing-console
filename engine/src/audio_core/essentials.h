// UDAC native engine - shared essentials.
// Types, math, limits. No dependencies outside the standard library.
#pragma once

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

namespace udac {

using f32 = float;
using f64 = double;

// ---- Product capacity (ADR/prompt: configuration-driven expansion caps) ----
inline constexpr uint32_t kMaxChannels = 64;    // logical input channels
inline constexpr uint32_t kMaxBuses = 64;       // logical buses (incl. MAIN)
inline constexpr uint32_t kMaxOutputs = 32;     // logical outputs
inline constexpr uint32_t kMaxCrossoverWays = 4;
inline constexpr uint32_t kMaxPeqBands = 8;
inline constexpr uint32_t kGeqBands = 31;
inline constexpr uint32_t kQuantum = 128;       // internal render quantum (Web Audio parity)
inline constexpr uint32_t kDefaultRate = 48000;
inline constexpr uint32_t kBusCh = 2;           // buses / master / outputs are stereo

inline constexpr double kPi = 3.14159265358979323846;

// ---- Math helpers ------------------------------------------------------------
template <typename T>
inline constexpr T clampv(T v, T lo, T hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

inline double dbToGain(double db) { return std::pow(10.0, db / 20.0); }
inline double gainToDb(double g) { return 20.0 * std::log10(std::max(g, 1e-9)); } // -180 dB floor
inline double meterDbToNorm(double db) { return clampv((db + 60.0) / 60.0, 0.0, 1.0); }

inline uint64_t nowNanos() {
  return static_cast<uint64_t>(
      std::chrono::duration_cast<std::chrono::nanoseconds>(
          std::chrono::steady_clock::now().time_since_epoch())
          .count());
}

inline uint64_t nowMillisWall() {
  return static_cast<uint64_t>(
      std::chrono::duration_cast<std::chrono::milliseconds>(
          std::chrono::system_clock::now().time_since_epoch())
          .count());
}

// ---- Level sample (raw instantaneous pair; renderer owns ballistics) ---------
struct LevelSample {
  double peak = 0.0;
  double rms = 0.0;
};

// Analyse a PCM block the way the legacy analyser taps did.
inline void analysePcmBlock(const f32* p, size_t n, LevelSample& out) {
  double peak = 0.0, sum = 0.0;
  for (size_t i = 0; i < n; ++i) {
    const double a = std::fabs(static_cast<double>(p[i]));
    if (a > peak) peak = a;
    sum += static_cast<double>(p[i]) * static_cast<double>(p[i]);
  }
  out.peak = peak;
  out.rms = n > 0 ? std::sqrt(sum / static_cast<double>(n)) : 0.0;
}

inline const char* engineVersionString() { return "1.0.0"; }

}  // namespace udac
