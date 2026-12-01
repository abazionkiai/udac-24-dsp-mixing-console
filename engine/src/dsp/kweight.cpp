#include "kweight.h"

#include <cmath>
#include <complex>

namespace udac {

namespace {
struct KCoeffs { double b0, b1, b2, a1, a2; };

// BS.1770-5 reference coefficients at 48 kHz (the spec defines K-weighting by
// these; an RBJ approximation is up to 0.25 dB off around 1 kHz).
constexpr double kRefRate = 48000.0;
constexpr double kShelfB[3] = {1.53512485958697, -2.69169618940638, 1.19839281085285};
constexpr double kShelfA[3] = {1.0, -1.69065929318241, 0.73248077421585};
constexpr double kHpB[3] = {1.0, -2.0, 1.0};
constexpr double kHpA[3] = {1.0, -1.99004745483398, 0.99007225036621};

using Cx = std::complex<double>;

// Roots of z^2 + c1 z + c2.
void quadRoots(double c1, double c2, Cx& r1, Cx& r2) {
  const double disc = c1 * c1 - 4.0 * c2;
  if (disc >= 0.0) {
    const double sq = std::sqrt(disc);
    r1 = Cx((-c1 + sq) / 2.0, 0.0);
    r2 = Cx((-c1 - sq) / 2.0, 0.0);
  } else {
    const double sq = std::sqrt(-disc);
    r1 = Cx(-c1 / 2.0, sq / 2.0);
    r2 = Cx(-c1 / 2.0, -sq / 2.0);
  }
}

// Re-digitize a 48 kHz reference biquad at `sr` through its analog prototype
// (inverse bilinear at the reference rate, forward bilinear at the new rate);
// DC gain is matched. At sr = 48000 this reproduces the reference exactly.
KCoeffs refilterAtRate(const double b[3], const double a[3], double sr) {
  Cx z1, z2, p1, p2;
  quadRoots(b[1] / b[0], b[2] / b[0], z1, z2);
  quadRoots(a[1] / a[0], a[2] / a[0], p1, p2);
  const auto toAnalog = [](Cx z) { return 2.0 * kRefRate * (z - 1.0) / (z + 1.0); };
  const auto toDigital = [&](Cx s) { return (1.0 + s / (2.0 * sr)) / (1.0 - s / (2.0 * sr)); };
  const Cx zz1 = toDigital(toAnalog(z1));
  const Cx zz2 = toDigital(toAnalog(z2));
  const Cx pp1 = toDigital(toAnalog(p1));
  const Cx pp2 = toDigital(toAnalog(p2));
  const Cx bSum = -(zz1 + zz2);
  const Cx bProd = zz1 * zz2;
  const Cx aSum = -(pp1 + pp2);
  const Cx aProd = pp1 * pp2;
  // Gain match at Nyquist (z = -1). DC cannot be used: the high-pass stage
  // has a double zero there (bilinear preserves the gain at s = infinity).
  const Cx numNyq = (1.0 + zz1) * (1.0 + zz2);
  const Cx denNyq = (1.0 + pp1) * (1.0 + pp2);
  const double refNyq = (b[0] - b[1] + b[2]) / (a[0] - a[1] + a[2]);
  const Cx lead = refNyq * denNyq / numNyq;
  const Cx b0c = lead;
  const Cx b1c = lead * bSum;
  const Cx b2c = lead * bProd;
  return {b0c.real(), b1c.real(), b2c.real(), aSum.real(), aProd.real()};
}

KCoeffs highShelf1681(double sr) { return refilterAtRate(kShelfB, kShelfA, sr); }
KCoeffs highPass38(double sr) { return refilterAtRate(kHpB, kHpA, sr); }
}  // namespace

void KWeightChannel::prepare(double sr) {
  const KCoeffs hs = highShelf1681(sr);
  const KCoeffs hp = highPass38(sr);
  hs_ = {hs.b0, hs.b1, hs.b2, hs.a1, hs.a2};
  hp_ = {hp.b0, hp.b1, hp.b2, hp.a1, hp.a2};
  reset();
}

void LoudnessMeter::prepare(double sr, uint32_t channels) {
  sr_ = sr;
  channels_ = clampv(channels, 1u, 2u);
  for (uint32_t c = 0; c < 2; ++c) {
    kw_[c].prepare(sr);
    tpUp1_[c].init();
    tpUp2_[c].init();
  }
  blocks_.init(512);
  reset();
}

void LoudnessMeter::reset() {
  for (auto& k : kw_) k.reset();
  for (auto& u : tpUp1_) u.reset();
  for (auto& u : tpUp2_) u.reset();
  for (auto& a : acc_) { a[0] = 0.0; a[1] = 0.0; }
  hopSamples_ = 0;
  hopIdx_ = 0;
  hopsCompleted_ = 0;
  hopTarget_ = static_cast<uint64_t>(std::lround(0.1 * sr_));
  blockTarget_ = static_cast<uint64_t>(std::lround(0.4 * sr_));
  blocks_.clearForProducer();
  tpMax_.store(0.0, std::memory_order_relaxed);
  blocksOut_.store(0, std::memory_order_relaxed);
  silentFrames_ = 0;
}

void LoudnessMeter::process(const float* const* ch, uint32_t nch, uint32_t frames) {
  const uint32_t nc = std::min(nch, channels_);
  bool blockSilent = true;
  for (uint32_t c = 0; c < nc && blockSilent; ++c) {
    for (uint32_t i = 0; i < frames; ++i) {
      if (std::fabs(ch[c][i]) > 1e-8f) { blockSilent = false; break; }
    }
  }
  if (blockSilent) {
    if (silentFrames_ < 1000000u) silentFrames_ += frames;
  } else {
    silentFrames_ = 0;
  }
  if (blockSilent && silentFrames_ >= 4096u) {
    // K-weighting biquads & 16-tap 4x oversampling FIRs are settled at zero;
    // advance the 100 ms hop counter in O(1) while preserving exact LUFS timing.
    hopSamples_ += frames;
    while (hopSamples_ >= hopTarget_) {
      hopSamples_ -= hopTarget_;
      if (hopsCompleted_ < 4) ++hopsCompleted_;
      double z = 0.0;
      for (uint32_t c = 0; c < channels_; ++c) z += acc_[hopIdx_][c] / static_cast<double>(blockTarget_);
      acc_[hopIdx_][0] = 0.0;
      acc_[hopIdx_][1] = 0.0;
      hopIdx_ = (hopIdx_ + 1) & 3;
      if (hopsCompleted_ >= 4) {
        if (blocks_.push(z)) blocksOut_.fetch_add(1, std::memory_order_relaxed);
      }
    }
    return;
  }
  for (uint32_t i = 0; i < frames; ++i) {
    for (uint32_t c = 0; c < nc; ++c) {
      const double x = static_cast<double>(ch[c][i]);
      const double y = kw_[c].process(x);
      const double y2 = y * y;
      for (int p = 0; p < 4; ++p) acc_[p][c] += y2;
      // True peak: 4x oversampling chain.
      float up1[2], u2a[2], u2b[2];
      tpUp1_[c].upsample(static_cast<float>(x), up1);
      tpUp2_[c].upsample(up1[0], u2a);
      tpUp2_[c].upsample(up1[1], u2b);
      const double tp = std::max(std::max(std::fabs(static_cast<double>(u2a[0])),
                                          std::fabs(static_cast<double>(u2a[1]))),
                                 std::max(std::fabs(static_cast<double>(u2b[0])),
                                          std::fabs(static_cast<double>(u2b[1]))));
      if (tp > tpMax_.load(std::memory_order_relaxed)) {
        tpMax_.store(tp, std::memory_order_relaxed);
      }
    }
    // Missing channels contribute zero (their accumulators stay correct).
    ++hopSamples_;
    if (hopSamples_ >= hopTarget_) {
      hopSamples_ = 0;
      if (hopsCompleted_ < 4) ++hopsCompleted_;
      // Only emit once a full 400 ms window has been accumulated (avoid
      // polluting integrated history with the first 3 partial hops).
      double z = 0.0;
      for (uint32_t c = 0; c < channels_; ++c) z += acc_[hopIdx_][c] / static_cast<double>(blockTarget_);
      acc_[hopIdx_][0] = 0.0;
      acc_[hopIdx_][1] = 0.0;
      hopIdx_ = (hopIdx_ + 1) & 3;
      if (hopsCompleted_ >= 4) {
        if (blocks_.push(z)) {
          blocksOut_.fetch_add(1, std::memory_order_relaxed);
        }
      }
    }
  }
}

void LoudnessReader::reset() {
  history_.assign(kMaxHistory, BlockEntry{-120.0, 0.0});
  histPos_ = 0;
  histCount_ = 0;
  momentary_.store(-120.0, std::memory_order_relaxed);
  shortTerm_.store(-120.0, std::memory_order_relaxed);
  integrated_.store(-120.0, std::memory_order_relaxed);
}

void LoudnessReader::pushBlock(double z) {
  const double clampedZ = z > 1e-12 ? z : 0.0;
  const double l = clampedZ > 0.0 ? -0.691 + 10.0 * std::log10(clampedZ) : -120.0;
  history_[histPos_] = BlockEntry{l, clampedZ};
  histPos_ = (histPos_ + 1) % kMaxHistory;
  if (histCount_ < kMaxHistory) ++histCount_;
  momentary_.store(l, std::memory_order_relaxed);
  // Short-term: mean power over the last 30 blocks (3 s).
  {
    const size_t n = std::min(histCount_, static_cast<size_t>(30));
    double zs = 0.0;
    for (size_t k = 0; k < n; ++k) {
      zs += history_[(histPos_ + kMaxHistory - 1 - k) % kMaxHistory].power;
    }
    const double meanZ = n > 0 ? zs / static_cast<double>(n) : 0.0;
    shortTerm_.store(meanZ > 1e-12 ? -0.691 + 10.0 * std::log10(meanZ) : -120.0,
                     std::memory_order_relaxed);
  }
  // Gated integrated (absolute -70 LUFS, relative -10 LU).
  {
    double sumPow = 0.0;
    size_t cnt = 0;
    for (size_t k = 0; k < histCount_; ++k) {
      const BlockEntry& be = history_[k];
      if (be.lufs > -70.0) {
        sumPow += be.power;
        ++cnt;
      }
    }
    if (cnt == 0 || sumPow <= 1e-12) {
      integrated_.store(-120.0, std::memory_order_relaxed);
      return;
    }
    const double mean = -0.691 + 10.0 * std::log10(sumPow / static_cast<double>(cnt));
    const double relGate = mean - 10.0;
    double sum2 = 0.0;
    size_t cnt2 = 0;
    for (size_t k = 0; k < histCount_; ++k) {
      const BlockEntry& be = history_[k];
      if (be.lufs > -70.0 && be.lufs > relGate) {
        sum2 += be.power;
        ++cnt2;
      }
    }
    const double mean2 = cnt2 > 0 ? sum2 / static_cast<double>(cnt2) : 0.0;
    integrated_.store(mean2 > 1e-12 ? -0.691 + 10.0 * std::log10(mean2) : -120.0,
                      std::memory_order_relaxed);
  }
}

}  // namespace udac
