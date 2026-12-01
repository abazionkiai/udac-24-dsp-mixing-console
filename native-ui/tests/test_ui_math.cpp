#include <cmath>
#include <cstdio>
#include <cstdlib>

#include "state/audio_math.h"
#include "widgets/meter.h"

#define CHECK(cond, msg)                                                      \
  do {                                                                        \
    if (!(cond)) {                                                            \
      std::fprintf(stderr, "FAIL [%s:%d]: %s\n", __FILE__, __LINE__, (msg));  \
      std::exit(1);                                                           \
    }                                                                         \
  } while (0)

int main() {
  using namespace udac::ui;

  // 1. Fader audio-taper round-trip
  for (double db : {-60.0, -40.0, -20.0, -6.0, 0.0, 5.0, 10.0}) {
    const float n = FaderDbToNorm(db, -60.0, 10.0);
    const double back = NormToFaderDb(n, -60.0, 10.0);
    CHECK(std::abs(back - db) < 1e-4, "fader taper round-trip");
  }

  // 2. Log frequency round-trip
  for (double hz : {20.0, 100.0, 1000.0, 6300.0, 20000.0}) {
    const float n = FreqToLogNorm(hz, 20.0, 20000.0);
    const double back = LogNormToFreq(n, 20.0, 20000.0);
    CHECK(std::abs(back - hz) < hz * 1e-4 + 1e-3, "log freq round-trip");
  }

  // 3. PEQ RBJ peaking accuracy at center frequency
  udac::ChannelParams ch;
  ch.peqOn = true;
  ch.peqBands[0].on = true;
  ch.peqBands[0].type = udac::PeqType::Peaking;
  ch.peqBands[0].freq = 1000.0;
  ch.peqBands[0].gain = 6.0;
  ch.peqBands[0].q = 2.0;
  const double mag1k = EvaluatePeqMagnitudeDb(ch, 1000.0, 48000.0);
  CHECK(std::abs(mag1k - 6.0) < 0.05, "PEQ +6 dB peaking exact at 1 kHz");
  const double mag50 = EvaluatePeqMagnitudeDb(ch, 50.0, 48000.0);
  CHECK(std::abs(mag50) < 0.2, "PEQ transparent far from center");

  // 4. GEQ evaluation
  udac::GeqCfg geq;
  geq.bands[17] = -6.0;  // 1 kHz
  const double gMag = EvaluateGeqMagnitudeDb(geq, 1000.0, 48000.0);
  CHECK(std::abs(gMag - (-6.0)) < 0.15, "GEQ -6 dB at 1 kHz");

  // 5. Soft-knee compressor transfer curve
  udac::CompState comp;
  comp.on = true;
  comp.threshold = -20.0;
  comp.ratio = 4.0;
  comp.knee = 0.0;
  comp.makeup = 0.0;
  CHECK(std::abs(EvaluateCompTransferDb(comp, -30.0) - (-30.0)) < 1e-4, "below threshold 1:1");
  CHECK(std::abs(EvaluateCompTransferDb(comp, 0.0) - (-15.0)) < 1e-4, "0 dB at -20 thr 4:1 -> -15 dB");

  // 6. Hi-Z instrument load solver
  const auto single1m = SolveInstrumentLoad(udac::Pickup::Single, 1000000.0, 300.0);
  const auto single47k = SolveInstrumentLoad(udac::Pickup::Single, 47000.0, 300.0);
  CHECK(single1m.resFreqHz > 2000.0 && single1m.resFreqHz < 8000.0, "single-coil resonant freq realistic");
  CHECK(single47k.levelLossDb < single1m.levelLossDb, "47k input loads pickup more than 1M");

  // 7. Ballistic meter clip latch & decay
  MeterBallistics mb;
  mb.update(0.95, 1.0, 1.0);
  CHECK(mb.isClipped(1.5), "clip LED latched for 1.5 s");
  CHECK(!mb.isClipped(2.6), "clip LED releases after 1.5 s");
  mb.update(0.0, 0.0, 1.5);
  CHECK(mb.displayDb < 0.0 && mb.holdDb > mb.displayDb, "peak hold stays above decaying bar");

  // 8. Factory EQ presets count
  CHECK(FactoryEqPresets().size() == 10, "10 factory EQ presets seeded");

  std::printf("test_ui_math: ALL CHECKS PASSED\n");
  return 0;
}
