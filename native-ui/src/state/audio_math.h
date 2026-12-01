#pragma once

#include <array>
#include <cstddef>
#include <string>
#include <vector>

#include "routing/snapshot.h"

namespace udac::ui {

inline constexpr std::array<double, 31> kGeqFreqs = {
    20.0,   25.0,   31.5,   40.0,   50.0,   63.0,   80.0,   100.0,
    125.0,  160.0,  200.0,  250.0,  315.0,  400.0,  500.0,  630.0,
    800.0,  1000.0, 1250.0, 1600.0, 2000.0, 2500.0, 3150.0, 4000.0,
    5000.0, 6300.0, 8000.0, 10000.0,12500.0,16000.0,20000.0
};

inline constexpr std::array<const char*, 31> kGeqLabels = {
    "20", "25", "31", "40", "50", "63", "80", "100",
    "125", "160", "200", "250", "315", "400", "500", "630",
    "800", "1k", "1.2k", "1.6k", "2k", "2.5k", "3.1k", "4k",
    "5k", "6.3k", "8k", "10k", "12.5k", "16k", "20k"
};

// Level / fader taper helpers
double LinearToDb(double lin);
double DbToLinear(double db);
float  FaderDbToNorm(double db, double minDb = -60.0, double maxDb = 10.0);
double NormToFaderDb(float norm, double minDb = -60.0, double maxDb = 10.0);
float  FreqToLogNorm(double hz, double minHz = 20.0, double maxHz = 20000.0);
double LogNormToFreq(float norm, double minHz = 20.0, double maxHz = 20000.0);

// Exact DSP magnitude/transfer evaluations (matching engine/src/dsp)
double EvaluatePeqMagnitudeDb(const ChannelParams& ch, double freqHz, double sampleRate = 48000.0);
double EvaluateGeqMagnitudeDb(const GeqCfg& geq, double freqHz, double sampleRate = 48000.0);
double EvaluateCompTransferDb(const CompState& comp, double inputDb);

// Hi-Z Instrument Pickup + Cable RLC load solver (parity with UniversalPreamp)
struct InstLoadResult {
  double resFreqHz  = 3800.0;
  double resPeakDb  = 2.0;
  double levelLossDb = 0.0;
};
InstLoadResult SolveInstrumentLoad(Pickup pickup, double zInOhms, double cablePf);

// Factory 31-band EQ presets (10 exact presets from src/lib/seed.ts)
struct FactoryEqPresetDef {
  const char* name;
  const char* description;
  int range;
  std::array<double, 31> bands;
};
const std::vector<FactoryEqPresetDef>& FactoryEqPresets();

}  // namespace udac::ui
