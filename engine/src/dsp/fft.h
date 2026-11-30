// Radix-2 complex FFT (double) plus the AnalyserNode emulation used by the
// spectrum displays: Blackman window, power-domain exponential smoothing
// (smoothingTimeConstant), float dB and byte ([−100,−30] dB -> 0..255) reads.
#pragma once

#include <complex>
#include <vector>

#include "../audio_core/essentials.h"

namespace udac {

class Fft {
 public:
  // size must be a power of two. Returns false (no-op) otherwise.
  static bool forward(std::vector<std::complex<double>>& a);

  // Windowed magnitude spectrum of a real signal. n MUST be a power of two;
  // returns false (and leaves `out` untouched) otherwise - callers must not
  // silently treat time data as spectrum.
  static bool magnitudeSpectrum(const float* x, size_t n, std::vector<double>& out);

 private:
  struct Tables {
    size_t n = 0;
    std::vector<size_t> rev;
    std::vector<std::complex<double>> twiddle;
  };
  static Tables& tables(size_t n);
};

// AnalyserNode-equivalent for spectrum taps (measurement thread only).
class SpectrumAnalyser {
 public:
  void init(uint32_t fftSize, double smoothing);
  void reset();
  // Feed audio (any block size; internally buffered).
  void push(const float* x, uint32_t frames);
  // Recompute the smoothed spectrum from the newest fftSize samples.
  void compute();
  void floatFftDataDb(std::vector<double>& out) const;      // dB, size fftSize/2
  void byteFftData(std::vector<uint8_t>& out) const;         // 0..255, [−100,−30] dB
  uint32_t binCount() const { return fftSize_ / 2; }
  double binHz() const { return binHz_; }
  void setSampleRate(double sr) { binHz_ = sr / static_cast<double>(fftSize_); }

 private:
  uint32_t fftSize_ = 2048;
  double smoothing_ = 0.55;
  double binHz_ = 48000.0 / 2048.0;
  std::vector<float> time_;      // fftSize
  size_t write_ = 0;
  std::vector<double> magSq_;    // smoothed power spectrum
  std::vector<double> lastDb_;   // last computed dB spectrum
  bool fresh_ = false;
};

}  // namespace udac
