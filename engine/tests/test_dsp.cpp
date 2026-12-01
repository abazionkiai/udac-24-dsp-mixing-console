// DSP reference tests: biquad vs analytic response, LR crossover summation,
// W3C compressor statics + dynamics, panner law, saturation curves, Kellet
// pink spectrum, FFT vs naive DFT, BS.1770 loudness + true peak.
#include <cmath>
#include <cstdio>
#include <vector>

#include "../src/dsp/biquad.h"
#include "../src/dsp/dynamics.h"
#include "../src/dsp/fft.h"
#include "../src/dsp/generators.h"
#include "../src/dsp/kweight.h"
#include "../src/dsp/panner.h"
#include "../src/dsp/shaper.h"
#include "../src/routing/console_graph.h"
#include "../src/routing/snapshot.h"

using namespace udac;

static int g_failed = 0, g_total = 0;
#define CHECK(cond)                                                \
  do {                                                             \
    ++g_total;                                                     \
    if (!(cond)) {                                                 \
      ++g_failed;                                                  \
      std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);  \
    }                                                              \
  } while (0)
#define CHECK_NEAR(a, b, tol)                                          \
  do {                                                                 \
    ++g_total;                                                         \
    const double _va = static_cast<double>(a);                         \
    const double _vb = static_cast<double>(b);                         \
    if (std::fabs(_va - _vb) > (tol)) {                                \
      ++g_failed;                                                      \
      std::printf("FAIL %s:%d: %s (%.6f) != %s (%.6f) tol %.6f\n",     \
                  __FILE__, __LINE__, #a, _va, #b, _vb,                \
                  static_cast<double>(tol));                           \
    }                                                                  \
  } while (0)

static double db(double x) { return 20.0 * std::log10(std::max(x, 1e-30)); }

// Magnitude of a filter chain driven by an impulse (independent measurement
// path: engine processes float samples; the reference is the analytic
// z-domain response in double precision).
static double measuredMagnitudeAt(const std::vector<Biquad>& chain, double freq, double sr) {
  const size_t N = 16384;
  std::vector<float> x(N, 0.0f);
  x[N / 2] = 1.0f;  // center: the Blackman window is 0 at n = 0
  std::vector<float> y = x;
  for (Biquad b : chain) {
    for (size_t i = 0; i < N; ++i) y[i] = b.process(y[i]);
  }
  std::vector<double> mag;
  Fft::magnitudeSpectrum(y.data(), N, mag);
  const double binHz = sr / static_cast<double>(N);
  const size_t k = static_cast<size_t>(std::lround(freq / binHz));
  return mag[std::min(k, mag.size() - 1)];
}

static void testBiquadReference() {
  const double sr = 48000.0;
  struct Case {
    FilterType t;
    double f, q, g;
  };
  const std::vector<Case> cases = {
      {FilterType::Peaking, 1000, 1.0, 6.0},   {FilterType::Peaking, 8000, 4.0, -12.0},
      {FilterType::Lowshelf, 200, 0.7, 4.0},   {FilterType::Highshelf, 4000, 0.7, -3.0},
      {FilterType::Notch, 3000, 8.0, 0.0},     {FilterType::Highpass, 100, 0.707, 0.0},
      {FilterType::Lowpass, 12000, 0.707, 0.0}};
  for (const auto& c : cases) {
    const BiquadCoeffs co = designBiquad(c.t, c.f, c.q, c.g, sr);
    Biquad b;
    b.setCoeffs(co);
    const std::vector<Biquad> chain{b};
    for (double freq : {63.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0}) {
      // Skip points inside the transition band of this filter.
      const double ratio = freq / c.f;
      const bool hpLp = c.t == FilterType::Highpass || c.t == FilterType::Lowpass;
      if (ratio > (hpLp ? 0.45 : 0.7) && ratio < (hpLp ? 2.2 : 1.4)) continue;
      const double ref = biquadMagnitudeAt(co, freq, sr);
      const double meas = measuredMagnitudeAt(chain, freq, sr);
      CHECK_NEAR(db(meas), db(ref), 0.05);  // 0.05 dB gate (prompt EQ gate)
    }
  }
  // Unity: peaking with gain 0 is transparent.
  const BiquadCoeffs id = designBiquad(FilterType::Peaking, 1000, 1.0, 0.0, sr);
  CHECK_NEAR(db(biquadMagnitudeAt(id, 1000, sr)), 0.0, 1e-9);

  // Shelf SHAPE gates (absolute, not implementation-relative): a lowshelf
  // boosts DC by the full gain and is flat at Nyquist; a highshelf mirrors
  // it. These would have caught the a2 sign error the consistency checks
  // above cannot see (fix #5).
  {
    const BiquadCoeffs ls = designBiquad(FilterType::Lowshelf, 200, 0.707, 6.0, sr);
    CHECK_NEAR(db(biquadMagnitudeAt(ls, 20, sr)), 6.0, 0.15);
    CHECK_NEAR(db(biquadMagnitudeAt(ls, 20000, sr)), 0.0, 0.15);
    const BiquadCoeffs hs = designBiquad(FilterType::Highshelf, 4000, 0.707, -3.0, sr);
    CHECK_NEAR(db(biquadMagnitudeAt(hs, 20, sr)), 0.0, 0.15);
    CHECK_NEAR(db(biquadMagnitudeAt(hs, 20000, sr)), -3.0, 0.15);
    // Shelf symmetry: at the corner the response is half the shelf gain.
    CHECK_NEAR(db(biquadMagnitudeAt(ls, 200, sr)), 3.0, 1.0);
  }
}

static void testPeqBandDesign() {
  // Reference checks for the 8-band PEQ section designer (wire codes).
  const double sr = 48000.0;
  BiquadCoeffs cs[2];

  // Section counts: 1 per type, 2 for tilt, 0 for unknown codes.
  CHECK(peqSectionCount(static_cast<uint32_t>(PeqType::Peaking)) == 1);
  CHECK(peqSectionCount(static_cast<uint32_t>(PeqType::Tilt)) == 2);
  CHECK(peqSectionCount(99) == 0);
  CHECK(designPeqSections(99, 1000, 1, 0, sr, cs) == 0);

  // Bandpass (constant 0 dB peak form): unity at centre, strong skirts.
  {
    const int n = designPeqSections(static_cast<uint32_t>(PeqType::Bandpass), 1000, 4.0, 0.0, sr, cs);
    CHECK(n == 1);
    CHECK_NEAR(db(biquadMagnitudeAt(cs[0], 1000, sr)), 0.0, 0.05);
    CHECK(db(biquadMagnitudeAt(cs[0], 100, sr)) < -20.0);
    CHECK(db(biquadMagnitudeAt(cs[0], 10000, sr)) < -20.0);
  }
  // Allpass: magnitude exactly unity across the spectrum.
  {
    const int n = designPeqSections(static_cast<uint32_t>(PeqType::Allpass), 1000, 1.0, 0.0, sr, cs);
    CHECK(n == 1);
    for (double f : {20.0, 100.0, 997.0, 4000.0, 16000.0, 23900.0}) {
      CHECK_NEAR(db(biquadMagnitudeAt(cs[0], f, sr)), 0.0, 0.001);
    }
  }
  // Tilt (+6 dB at 1 kHz pivot): ~-3 dB at the bottom, ~+3 dB at the top,
  // flat at the pivot; exactly 6 dB of broadband tilt.
  {
    const int n = designPeqSections(static_cast<uint32_t>(PeqType::Tilt), 1000, 0.707, 6.0, sr, cs);
    CHECK(n == 2);
    auto magDb = [&](double f) {
      return db(biquadMagnitudeAt(cs[0], f, sr) * biquadMagnitudeAt(cs[1], f, sr));
    };
    CHECK_NEAR(magDb(20.0), -3.0, 0.5);
    CHECK_NEAR(magDb(20000.0), 3.0, 0.5);
    CHECK_NEAR(magDb(1000.0), 0.0, 0.5);
    CHECK_NEAR(magDb(20000.0) - magDb(20.0), 6.0, 0.2);
  }
  // Tilt at gain 0 is two identity shelves (the encoder marks it
  // transparent, but the design itself must also be flat).
  {
    const int n = designPeqSections(static_cast<uint32_t>(PeqType::Tilt), 1000, 0.707, 0.0, sr, cs);
    CHECK(n == 2);
    const double m = db(biquadMagnitudeAt(cs[0], 997, sr) * biquadMagnitudeAt(cs[1], 997, sr));
    CHECK_NEAR(m, 0.0, 1e-9);
  }
}

static void testLrSummation() {
  const double sr = 48000.0;
  for (int slope : {12, 24, 48}) {
    const LrSpec spec = lrSpecForSlopeDb(slope);
    const double fc = 1000.0;
    std::vector<BiquadCoeffs> lpC, hpC;
    for (int i = 0; i < spec.sections; ++i) {
      lpC.push_back(designBiquad(FilterType::Lowpass, fc, spec.q[i], 0.0, sr));
      hpC.push_back(designBiquad(FilterType::Highpass, fc, spec.q[i], 0.0, sr));
    }
    // Linkwitz-Riley branches are in phase at all frequencies: the coherent
    // amplitude sum is flat (allpass complementary). Each branch is -6 dB at fc.
    for (double freq : {100.0, 300.0, 700.0, 1000.0, 1400.0, 3000.0, 10000.0}) {
      double lpM = 1.0, hpM = 1.0;
      for (const auto& c : lpC) lpM *= biquadMagnitudeAt(c, freq, sr);
      for (const auto& c : hpC) hpM *= biquadMagnitudeAt(c, freq, sr);
      CHECK_NEAR(db(lpM + hpM), 0.0, 0.25);  // prompt gate: 0.25 dB
    }
  }
}

static void testDynamics() {
  // Static gain computer.
  CompParams p;
  p.thresholdDb = -20.0;
  p.kneeDb = 0.0;
  p.ratio = 4.0;
  CHECK_NEAR(DynamicsCompressor::gainComputerDb(-40.0, p), -40.0, 1e-9);  // below: linear
  CHECK_NEAR(DynamicsCompressor::gainComputerDb(0.0, p), -15.0, 1e-9);    // -20 + 20/4
  CHECK_NEAR(DynamicsCompressor::gainComputerDb(-10.0, p), -17.5, 1e-9);  // -20 + 10/4
  // Soft knee continuity.
  p.kneeDb = 6.0;
  const double atKnee = DynamicsCompressor::gainComputerDb(-20.0, p);
  CHECK_NEAR(DynamicsCompressor::gainComputerDb(-23.5, p), -23.5, 0.5);
  CHECK_NEAR(DynamicsCompressor::gainComputerDb(-16.5, p), DynamicsCompressor::gainComputerDb(-16.4, p), 0.3);
  (void)atKnee;
  // Dynamic behaviour: sustained -6 dBFS PEAK into threshold -20, ratio 4:
  // the W3C peak detector tracks the sine peak; output peak = -20 + 14/4 = -16.5 dB.
  DynamicsCompressor comp;
  comp.prepare(48000.0, 2);
  p.kneeDb = 0.0;
  comp.setParams(p);
  std::vector<float> l(48000), r(48000);
  for (size_t i = 0; i < l.size(); ++i) {
    l[i] = static_cast<float>(0.5 * std::sin(2.0 * kPi * 997.0 * static_cast<double>(i) / 48000.0));
    r[i] = l[i];
  }
  float* legs[2] = {l.data(), r.data()};
  comp.process(legs, 2, 48000);
  // After release (0.25 s default), steady state.
  double peak = 0.0;
  for (size_t i = 24000; i < 48000; ++i) peak = std::max(peak, std::fabs(static_cast<double>(l[i])));
  CHECK_NEAR(db(peak), -16.5, 0.5);
  CHECK(comp.reductionDb() < -8.0);
}

static void testPanner() {
  StereoPanner p;
  p.prepare(48000.0);
  p.setPan(0.0);
  for (int i = 0; i < 20; ++i) p.stepQuantum();
  float l, r;
  p.mono(1.0f, l, r);
  CHECK_NEAR(db(l), -3.0103, 0.01);  // equal power center
  CHECK_NEAR(db(r), -3.0103, 0.01);
  p.setPan(-1.0);
  for (int i = 0; i < 300; ++i) p.stepQuantum();
  p.mono(1.0f, l, r);
  CHECK_NEAR(l, 1.0, 1e-6);
  CHECK_NEAR(r, 0.0, 1e-6);
  p.setPan(1.0);
  for (int i = 0; i < 300; ++i) p.stepQuantum();
  p.mono(1.0f, l, r);
  CHECK_NEAR(l, 0.0, 1e-6);
  CHECK_NEAR(r, 1.0, 1e-6);
  // Stereo panner law (W3C): center preserves L/R separation; hard left/right route cleanly.
  p.setPan(0.0);
  for (int i = 0; i < 300; ++i) p.stepQuantum();
  p.stereo(1.0f, 0.0f, l, r);
  CHECK_NEAR(l, 1.0, 1e-5);
  CHECK_NEAR(r, 0.0, 1e-5);
  p.stereo(0.0f, 1.0f, l, r);
  CHECK_NEAR(l, 0.0, 1e-5);
  CHECK_NEAR(r, 1.0, 1e-5);
  p.setPan(-1.0);
  for (int i = 0; i < 300; ++i) p.stepQuantum();
  p.stereo(0.4f, 0.5f, l, r);
  CHECK_NEAR(l, 0.9, 1e-5);
  CHECK_NEAR(r, 0.0, 1e-5);
  p.setPan(1.0);
  for (int i = 0; i < 300; ++i) p.stepQuantum();
  p.stereo(0.4f, 0.5f, l, r);
  CHECK_NEAR(l, 0.0, 1e-5);
  CHECK_NEAR(r, 0.9, 1e-5);
}

static void testShapers() {
  const auto di = makeDiSatCurve(1024);
  CHECK_NEAR(di.back(), 0.75, 1e-6);   // y(1) = 1 - 0.25 = 0.75
  CHECK(std::fabs(static_cast<double>(di[512])) < 0.002);   // odd through origin (1023 intervals)
  CHECK_NEAR(di[256] + di[1023 - 256], 0.0, 1e-6);  // odd symmetry
  const auto tube0 = makeSaturationCurve("tube", 0.0, 1024);
  // drive 0 -> k = 1 -> y = tanh(x) (the stage is bypassed at drive 0, but the
  // curve itself is tanh).
  CHECK_NEAR(static_cast<double>(tube0[512 + 256]), std::tanh(-1.0 + 2.0 * 768.0 / 1023.0), 1e-5);
  const auto soft = makeSoftCeilingCurve(4096);
  // Endpoint value: knee + (1-knee) tanh(1) = 0.9046 (tanh shoulder).
  CHECK_NEAR(static_cast<double>(soft[4095]), 0.6 + 0.4 * std::tanh(1.0), 1e-6);
  CHECK(std::fabs(static_cast<double>(soft[2048])) < 0.001);
  // Linear region below knee 0.6.
  size_t idx = static_cast<size_t>(0.3 * 2047.5 + 2047.5);
  CHECK_NEAR(soft[idx], 0.3, 0.005);
  // Oversampled processing matches the direct curve in steady state.
  WaveShaper ws;
  ws.prepare(2);
  float y = 0.0f;
  for (int i = 0; i < 64; ++i) y = ws.process(0.5f, &di);
  CHECK_NEAR(y, 0.5 - 0.25 * 0.125, 2e-3);
}

static void testGenerators() {
  TestBuffers tb;
  tb.build(48000.0, 42);
  // Pink: -3 dB/oct slope: compare octave band energies 125 vs 2000 Hz.
  std::vector<double> bandEnergy(32, 0.0);
  const size_t N = 65536;  // power-of-two analysis window
  std::vector<double> mag;
  CHECK(Fft::magnitudeSpectrum(tb.pink.data(), N, mag));
  const double binHz = 48000.0 / static_cast<double>(N);
  // Kellet pink: power spectral density falls ~3 dB/oct.
  auto bandPsdDb = [&](double lo, double hi) {
    double acc = 0.0;
    const size_t k0 = static_cast<size_t>(lo / binHz);
    const size_t k1 = std::min(mag.size() - 1, static_cast<size_t>(hi / binHz));
    for (size_t k = k0; k <= k1; ++k) acc += mag[k] * mag[k];
    return 10.0 * std::log10(acc / ((k1 - k0 + 1) * binHz));
  };
  const double b125 = bandPsdDb(90, 180);
  const double b2k = bandPsdDb(1414, 2828);
  const double slopePerOct = (b2k - b125) / 4.0;  // 4 octaves
  std::printf("  pink slope: %.2f dB/oct (Kellet target ~ -3)\n", slopePerOct);
  CHECK(slopePerOct > -4.0 && slopePerOct < -2.0);
  // Sweep: log sweep starts low, ends high (zero-crossing density).
  {
    auto zc = [&](size_t a, size_t b) {
      int z = 0;
      for (size_t i = a + 1; i < b; ++i) {
        if ((tb.sweep[i] >= 0) != (tb.sweep[i - 1] >= 0)) ++z;
      }
      return z;
    };
    const size_t sweepLen = tb.sweep.size() * 4 / 5;
    const int lowZ = zc(4800, 9600);
    const int hiZ = zc(sweepLen - 9600, sweepLen - 4800);
    std::printf("  sweep zc: low=%d hi=%d\n", lowZ, hiZ);
    CHECK(lowZ >= 2 && lowZ <= 80);
    CHECK(hiZ > 2000);  // >= ~10 kHz average at the sweep end
    CHECK(hiZ > lowZ * 10);
  }
  // Hum: fundamental + decaying harmonics.
  double h1 = 0.0, h2 = 0.0;
  for (size_t i = 0; i < 48000; ++i) {
    const double hv = static_cast<double>(tb.hum50[i % tb.hum50.size()]);
    h1 += hv * std::sin(2.0 * kPi * 50.0 * static_cast<double>(i) / 48000.0);
    h2 += hv * std::sin(2.0 * kPi * 100.0 * static_cast<double>(i) / 48000.0);
  }
  h1 = std::fabs(h1) / 24000.0;
  h2 = std::fabs(h2) / 24000.0;
  CHECK(h1 > 0.01);
  CHECK_NEAR(20.0 * std::log10(h2 / h1), -6.0, 3.0);  // -6 dB/oct harmonic decay
}

static void testFft() {
  // Compare radix-2 FFT against a naive DFT at N = 64.
  const size_t N = 64;
  std::vector<std::complex<double>> a(N);
  for (size_t i = 0; i < N; ++i) {
    a[i] = std::complex<double>(std::sin(0.13 * i) + 0.4 * std::cos(0.71 * i + 0.2), 0.0);
  }
  auto naive = a;
  for (size_t k = 0; k < N; ++k) {
    std::complex<double> acc(0.0, 0.0);
    for (size_t n = 0; n < N; ++n) {
      acc += a[n] * std::exp(std::complex<double>(0.0, -2.0 * kPi * static_cast<double>(k * n) / static_cast<double>(N)));
    }
    naive[k] = acc;
  }
  Fft::forward(a);
  for (size_t k = 0; k < N; ++k) {
    CHECK(std::abs(a[k] - naive[k]) < 1e-8);
  }
}

static void testLoudness() {
  // A mono -20 dBFS-peak 997 Hz sine (RMS -23.01 dBFS) reads -23.01 LUFS:
  // K-weighting is +0.691 dB at 1 kHz by design of the -0.691 offset.
  // A dual-mono pair reads +3.01 higher (channel power sum, BS.1770).
  LoudnessMeter m;
  m.prepare(48000.0, 2);
  LoudnessReader rd;
  rd.reset();
  std::vector<float> l(48000), r(48000);
  for (size_t rep = 0; rep < 6; ++rep) {  // 6 s
    for (size_t i = 0; i < 48000; ++i) {
      const double s = 0.1 * std::sin(2.0 * kPi * 997.0 * static_cast<double>(i) / 48000.0);
      l[i] = static_cast<float>(s);
      r[i] = static_cast<float>(s);
    }
    const float* ch[2] = {l.data(), r.data()};
    m.process(ch, 2, 48000);
    double z;
    while (m.popBlockPower(z)) rd.pushBlock(z);
  }
  CHECK_NEAR(rd.momentaryLufs(), -20.0, 0.15);   // dual-mono: -23.01 + 3.01
  CHECK_NEAR(rd.integratedLufs(), -20.0, 0.15);
  // Mono measurement.
  LoudnessMeter mm;
  mm.prepare(48000.0, 1);
  LoudnessReader rmr;
  rmr.reset();
  for (size_t rep = 0; rep < 6; ++rep) {
    for (size_t i = 0; i < 48000; ++i) {
      l[i] = static_cast<float>(0.1 * std::sin(2.0 * kPi * 997.0 * static_cast<double>(i) / 48000.0));
    }
    const float* ch1[1] = {l.data()};
    mm.process(ch1, 1, 48000);
    double z;
    while (mm.popBlockPower(z)) rmr.pushBlock(z);
  }
  CHECK_NEAR(rmr.momentaryLufs(), -23.01, 0.15);
  CHECK_NEAR(rmr.integratedLufs(), -23.01, 0.15);
  // True peak of an inter-sample-peak signal exceeds the sample peak.
  LoudnessMeter tp;
  tp.prepare(48000.0, 2);
  // 12 kHz sine, amplitude 0.5: sample peak is 0.4776, true peak is 0.5.
  for (size_t i = 0; i < 48000; ++i) {
    const double s = 0.5 * std::sin(2.0 * kPi * 12000.0 * static_cast<double>(i) / 48000.0 + 0.3);
    l[i] = static_cast<float>(s);
    r[i] = 0.0f;
  }
  const float* ch[2] = {l.data(), r.data()};
  tp.process(ch, 2, 48000);
  CHECK(tp.truePeakLinear() > 0.478);        // above the sample peak
  CHECK(tp.truePeakLinear() <= 0.5 + 1e-3);  // and at the true crest
}

static void testKWeightUnity() {
  // K-weighting at 1 kHz is +0.691 dB by design: it calibrates the -0.691
  // offset so a 1 kHz sine reads RMS dBFS == LUFS.
  KWeightChannel k;
  k.prepare(48000.0);
  // Feed a 1 kHz sine at amplitude A; output RMS should be ~A/sqrt(2).
  double acc = 0.0;
  const int N = 48000;
  for (int i = 0; i < N; ++i) {
    const double y = k.process(0.5 * std::sin(2.0 * kPi * 1000.0 * static_cast<double>(i) / 48000.0));
    acc += y * y;
  }
  const double rms = std::sqrt(acc / N);
  CHECK_NEAR(db(rms / (0.5 / std::sqrt(2.0))), 0.691, 0.05);
}

int main() {
  testBiquadReference();
  testPeqBandDesign();
  testLrSummation();
  testDynamics();
  testPanner();
  testShapers();
  testGenerators();
  testFft();
  testLoudness();
  testKWeightUnity();
  std::printf("test_dsp: %d/%d checks passed\n", g_total - g_failed, g_total);
  return g_failed ? 1 : 0;
}
