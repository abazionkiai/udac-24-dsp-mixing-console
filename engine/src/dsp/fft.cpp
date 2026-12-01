#include "fft.h"

#include <cmath>
#include <memory>
#include <mutex>
#include <unordered_map>

namespace udac {

namespace {
std::mutex g_fftMutex;
}

Fft::Tables& Fft::tables(size_t n) {
  static std::unordered_map<size_t, std::unique_ptr<Tables>> cache;
  auto it = cache.find(n);
  if (it != cache.end()) return *it->second;
  auto t = std::make_unique<Tables>();
  t->n = n;
  t->rev.assign(n, 0);
  size_t lg = 0;
  while ((size_t{1} << lg) < n) ++lg;
  for (size_t i = 0; i < n; ++i) {
    size_t r = 0;
    for (size_t b = 0; b < lg; ++b)
      if (i & (size_t{1} << b)) r |= size_t{1} << (lg - 1 - b);
    t->rev[i] = r;
  }
  t->twiddle.resize(n / 2);
  for (size_t i = 0; i < n / 2; ++i) {
    t->twiddle[i] = std::exp(std::complex<double>(0.0, -2.0 * kPi * static_cast<double>(i) /
                                                  static_cast<double>(n)));
  }
  Tables& ref = *t;
  cache.emplace(n, std::move(t));
  return ref;
}

bool Fft::forward(std::vector<std::complex<double>>& a) {
  const size_t n = a.size();
  if (n == 0 || (n & (n - 1)) != 0) return false;
  std::lock_guard<std::mutex> lock(g_fftMutex);
  Tables& t = tables(n);
  for (size_t i = 0; i < n; ++i) {
    const size_t j = t.rev[i];
    if (j > i) std::swap(a[i], a[j]);
  }
  for (size_t len = 2; len <= n; len <<= 1) {
    const size_t step = n / len;
    for (size_t i = 0; i < n; i += len) {
      for (size_t j = 0; j < len / 2; ++j) {
        const auto w = t.twiddle[j * step];
        const auto u = a[i + j];
        const auto v = a[i + j + len / 2] * w;
        a[i + j] = u + v;
        a[i + j + len / 2] = u - v;
      }
    }
  }
  return true;
}

bool Fft::magnitudeSpectrum(const float* x, size_t n, std::vector<double>& out) {
  if (n == 0 || (n & (n - 1)) != 0) return false;
  std::vector<std::complex<double>> a(n);
  for (size_t i = 0; i < n; ++i) {
    // Blackman window (AnalyserNode spec).
    const double wn = (n > 1) ? static_cast<double>(i) / static_cast<double>(n - 1) : 0.0;
    const double w = 0.42 - 0.5 * std::cos(2.0 * kPi * wn) + 0.08 * std::cos(4.0 * kPi * wn);
    a[i] = std::complex<double>(static_cast<double>(x[i]) * w, 0.0);
  }
  if (!forward(a)) return false;
  out.resize(n / 2);
  for (size_t k = 0; k < n / 2; ++k) out[k] = std::abs(a[k]);
  return true;
}

void SpectrumAnalyser::init(uint32_t fftSize, double smoothing) {
  fftSize_ = fftSize;
  smoothing_ = clampv(smoothing, 0.0, 1.0);
  time_.assign(fftSize, 0.0f);
  magSq_.assign(fftSize / 2, 0.0);
  lastDb_.assign(fftSize / 2, -200.0);
  write_ = 0;
  fresh_ = false;
}

void SpectrumAnalyser::reset() {
  std::fill(time_.begin(), time_.end(), 0.0f);
  std::fill(magSq_.begin(), magSq_.end(), 0.0);
  std::fill(lastDb_.begin(), lastDb_.end(), -200.0);
  write_ = 0;
  fresh_ = false;
}

void SpectrumAnalyser::push(const float* x, uint32_t frames) {
  for (uint32_t i = 0; i < frames; ++i) {
    time_[write_] = x[i];
    write_ = (write_ + 1) % fftSize_;
  }
  fresh_ = true;
}

void SpectrumAnalyser::compute() {
  if (!fresh_) return;
  fresh_ = false;
  // Linearize the ring buffer.
  std::vector<float> lin(fftSize_);
  for (uint32_t i = 0; i < fftSize_; ++i) lin[i] = time_[(write_ + i) % fftSize_];
  std::vector<double> mag;
  Fft::magnitudeSpectrum(lin.data(), fftSize_, mag);
  // Single-sided coherent-gain normalization for Blackman window (mean = 0.42):
  // a full-scale 0 dBFS sine peaks at 0.0 dB.
  const double scale = 2.0 / (0.42 * static_cast<double>(fftSize_));
  const double s = smoothing_;
  for (size_t k = 0; k < magSq_.size(); ++k) {
    const double a = mag[k] * scale;
    const double p = a * a;
    magSq_[k] = s * magSq_[k] + (1.0 - s) * p;
    lastDb_[k] = 10.0 * std::log10(std::max(magSq_[k], 1e-30));
  }
}

void SpectrumAnalyser::floatFftDataDb(std::vector<double>& out) const {
  out = lastDb_;
}

void SpectrumAnalyser::byteFftData(std::vector<uint8_t>& out) const {
  out.resize(lastDb_.size());
  for (size_t k = 0; k < lastDb_.size(); ++k) {
    // Protocol v1 contract: [-100, 0] dB -> [0, 255].
    const double norm = (lastDb_[k] + 100.0) / 100.0;
    const int v = static_cast<int>(std::lround(clampv(norm, 0.0, 1.0) * 255.0));
    out[k] = static_cast<uint8_t>(v);
  }
}

}  // namespace udac
