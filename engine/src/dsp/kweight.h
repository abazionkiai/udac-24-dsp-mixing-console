// ITU-R BS.1770-5 loudness + true-peak (ADR-0006).
// Audio side: K-weighting, 400 ms blocks with 100 ms hop (four overlapping
// accumulators), true-peak via 4x oversampling. Block powers are handed to the
// reader through a wait-free ring; the reader derives momentary / short-term /
// gated integrated. No allocation on the audio path (fixed rings).
#pragma once

#include <atomic>
#include <vector>

#include "../audio_core/essentials.h"
#include "../audio_core/spsc_ring.h"
#include "../dsp/shaper.h"

namespace udac {

class KWeightChannel {
 public:
  void prepare(double sr);
  inline double process(double x) {
    double w0 = x - hs_.a1 * s1_ - hs_.a2 * s2_;
    double y = hs_.b0 * w0 + hs_.b1 * s1_ + hs_.b2 * s2_;
    s2_ = s1_; s1_ = w0;
    w0 = y - hp_.a1 * t1_ - hp_.a2 * t2_;
    y = hp_.b0 * w0 + hp_.b1 * t1_ + hp_.b2 * t2_;
    t2_ = t1_; t1_ = w0;
    return y;
  }
  void reset() { s1_ = s2_ = t1_ = t2_ = 0.0; }

 private:
  struct C { double b0=1, b1=0, b2=0, a1=0, a2=0; };
  C hs_, hp_;
  double s1_ = 0, s2_ = 0, t1_ = 0, t2_ = 0;
};

// Audio-thread side.
class LoudnessMeter {
 public:
  void prepare(double sr, uint32_t channels);
  void reset();
  void process(const float* const* ch, uint32_t nch, uint32_t frames);
  // Reader drains one finished block power (z = sum of channel mean squares).
  bool popBlockPower(double& z) { return blocks_.pop(z); }
  double truePeakLinear() const { return tpMax_.load(std::memory_order_relaxed); }
  uint64_t blockCount() const { return blocksOut_.load(std::memory_order_relaxed); }

 private:
  double sr_ = 48000.0;
  uint32_t channels_ = 2;
  KWeightChannel kw_[2];
  double acc_[4][2] = {{0}};   // four overlapping 400 ms accumulators
  uint64_t hopSamples_ = 0;
  uint32_t hopIdx_ = 0;
  uint32_t hopsCompleted_ = 0;
  uint64_t hopTarget_ = 4800;   // 100 ms
  uint64_t blockTarget_ = 19200;  // 400 ms
  SpscRing<double> blocks_;     // finished block powers (audio -> reader)
  std::atomic<double> tpMax_{0.0};
  std::atomic<uint64_t> blocksOut_{0};
  Polyphase2x tpUp1_[2], tpUp2_[2];
  uint32_t silentFrames_ = 0;
};

// Reader side (analysis thread): momentary / short-term / gated integrated.
class LoudnessReader {
 public:
  void reset();
  // Feed one block power (already drained from the meter).
  void pushBlock(double z);
  double momentaryLufs() const { return momentary_.load(std::memory_order_relaxed); }
  double shortTermLufs() const { return shortTerm_.load(std::memory_order_relaxed); }
  double integratedLufs() const { return integrated_.load(std::memory_order_relaxed); }

 private:
  struct BlockEntry {
    double lufs = -120.0;
    double power = 0.0;
  };
  std::vector<BlockEntry> history_;  // bounded ring of block LUFS + linear power
  size_t histPos_ = 0, histCount_ = 0;
  std::atomic<double> momentary_{-120.0}, shortTerm_{-120.0}, integrated_{-120.0};
  static constexpr size_t kMaxHistory = 36000;  // 1 h of 100 ms blocks
};

}  // namespace udac
