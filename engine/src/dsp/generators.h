// Test signal generators, ported verbatim from dsp.ts/engine.ts (ADR-0005):
// Paul Kellet pink noise, white noise, logarithmic sweep (10/50 ms fades),
// mains hum stacks (7 harmonics, -6 dB/oct, 0.5 Hz +/-10% wobble), sine osc.
#pragma once

#include <vector>

#include "../audio_core/param_smoother.h"

namespace udac {

struct TestBuffers {
  std::vector<float> pink;    // 4 s loop
  std::vector<float> white;   // 4 s loop
  std::vector<float> sweep;   // 5 s loop (80% sweep + silence tail)
  std::vector<float> hum50;   // 2 s phase-locked loop
  std::vector<float> hum60;
  void build(double sr, uint64_t seed);
};

// Looping mono buffer player (AudioBufferSourceNode loop=true equivalent).
class LoopSource {
 public:
  void attach(const std::vector<float>* b) { buf_ = b; pos_ = 0; }
  void detach() { buf_ = nullptr; pos_ = 0; }
  bool active() const { return buf_ != nullptr && !buf_->empty(); }
  void restart() { pos_ = 0; }
  inline void process(float* out, uint32_t frames) {
    if (!active()) {
      std::fill(out, out + frames, 0.0f);
      return;
    }
    const size_t n = buf_->size();
    for (uint32_t i = 0; i < frames; ++i) {
      out[i] = (*buf_)[pos_];
      pos_ = (pos_ + 1) % n;
    }
  }

 private:
  const std::vector<float>* buf_ = nullptr;
  size_t pos_ = 0;
};

// OscillatorNode(sine) equivalent with retuned frequency.
class SineSource {
 public:
  void prepare(double sr, double freqHz) {
    sr_ = sr;
    phase_ = 0.0;
    freq_.init(freqHz);
    freq_.setTau(sr, 0.02);
  }
  void setFreq(double f) { freq_.setTarget(f); }
  void stepQuantum() { freq_.stepN(kQuantum); }
  inline void process(float* out, uint32_t frames) {
    for (uint32_t i = 0; i < frames; ++i) {
      out[i] = static_cast<float>(std::sin(phase_));
      phase_ += 2.0 * kPi * freq_.current() / sr_;
      if (phase_ >= 2.0 * kPi * 1e6) phase_ = std::fmod(phase_, 2.0 * kPi);
    }
  }

 private:
  double sr_ = 48000.0, phase_ = 0.0;
  Smoother freq_;
};

}  // namespace udac
