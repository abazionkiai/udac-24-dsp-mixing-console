#include "state/audio_math.h"

#include <algorithm>
#include <cmath>

#include "dsp/biquad.h"

namespace udac::ui {

namespace {

constexpr double kPi = 3.14159265358979323846;

double evalBiquadDb(const udac::BiquadCoeffs& c, double freqHz, double sr) {
  const double mag = udac::biquadMagnitudeAt(c, std::clamp(freqHz, 1.0, sr * 0.495), sr);
  return 20.0 * std::log10(std::max(1e-6, mag));
}

}  // namespace

double LinearToDb(double lin) {
  if (lin <= 1e-6) return -120.0;
  return 20.0 * std::log10(lin);
}

double DbToLinear(double db) {
  if (db <= -119.5) return 0.0;
  return std::pow(10.0, db / 20.0);
}

float FaderDbToNorm(double db, double minDb, double maxDb) {
  if (db <= minDb) return 0.0f;
  if (db >= maxDb) return 1.0f;
  // Smooth audio console taper: gives extra resolution around -20..+10 dB.
  const double t = (db - minDb) / (maxDb - minDb);
  return static_cast<float>(std::pow(std::clamp(t, 0.0, 1.0), 1.45));
}

double NormToFaderDb(float norm, double minDb, double maxDb) {
  const double n = std::clamp(static_cast<double>(norm), 0.0, 1.0);
  if (n <= 0.0) return minDb;
  const double t = std::pow(n, 1.0 / 1.45);
  return minDb + t * (maxDb - minDb);
}

float FreqToLogNorm(double hz, double minHz, double maxHz) {
  const double f = std::clamp(hz, minHz, maxHz);
  return static_cast<float>(std::log(f / minHz) / std::log(maxHz / minHz));
}

double LogNormToFreq(float norm, double minHz, double maxHz) {
  const double n = std::clamp(static_cast<double>(norm), 0.0, 1.0);
  return minHz * std::pow(maxHz / minHz, n);
}

double EvaluatePeqMagnitudeDb(const ChannelParams& ch, double freqHz, double sampleRate) {
  const double sr = sampleRate > 8000.0 ? sampleRate : 48000.0;
  double totalDb = 0.0;
  if (ch.hpfOn) {
    totalDb += evalBiquadDb(udac::designBiquad(udac::FilterType::Highpass,
                                               std::clamp(ch.hpfFreq, 15.0, 8000.0), 0.707, 0.0, sr),
                            freqHz, sr);
  }
  if (ch.lpfOn) {
    totalDb += evalBiquadDb(udac::designBiquad(udac::FilterType::Lowpass,
                                               std::clamp(ch.lpfFreq, 1000.0, 20000.0), 0.707, 0.0, sr),
                            freqHz, sr);
  }
  if (ch.peqOn) {
    for (const auto& b : ch.peqBands) {
      if (!b.on) continue;
      if (b.type == PeqType::Tilt) {
        totalDb += evalBiquadDb(udac::designBiquad(udac::FilterType::Lowshelf, b.freq, 0.5, -b.gain * 0.5, sr),
                                freqHz, sr);
        totalDb += evalBiquadDb(udac::designBiquad(udac::FilterType::Highshelf, b.freq, 0.5, b.gain * 0.5, sr),
                                freqHz, sr);
      } else {
        udac::FilterType bt = udac::FilterType::Peaking;
        switch (b.type) {
          case PeqType::Peaking:   bt = udac::FilterType::Peaking;   break;
          case PeqType::LowShelf:  bt = udac::FilterType::Lowshelf;  break;
          case PeqType::HighShelf: bt = udac::FilterType::Highshelf; break;
          case PeqType::Notch:     bt = udac::FilterType::Notch;     break;
          case PeqType::LowPass:   bt = udac::FilterType::Lowpass;   break;
          case PeqType::HighPass:  bt = udac::FilterType::Highpass;  break;
          case PeqType::Bandpass:  bt = udac::FilterType::Bandpass;  break;
          case PeqType::Allpass:   bt = udac::FilterType::Allpass;   break;
          case PeqType::Tilt:      break;
        }
        totalDb += evalBiquadDb(udac::designBiquad(bt, std::clamp(b.freq, 15.0, 20500.0),
                                                   std::max(0.15, b.q), b.gain, sr),
                                freqHz, sr);
      }
    }
  }
  return totalDb;
}

double EvaluateGeqMagnitudeDb(const GeqCfg& geq, double freqHz, double sampleRate) {
  if (geq.bypass) return 0.0;
  const double sr = sampleRate > 8000.0 ? sampleRate : 48000.0;
  double totalDb = 0.0;
  for (size_t i = 0; i < 31; ++i) {
    if (std::abs(geq.bands[i]) < 1e-4) continue;
    totalDb += evalBiquadDb(
        udac::designBiquad(udac::FilterType::Peaking, kGeqFreqs[i], 4.318, geq.bands[i], sr),
        freqHz, sr);
  }
  return totalDb;
}

double EvaluateCompTransferDb(const CompState& comp, double inputDb) {
  if (!comp.on) return inputDb;
  const double T = comp.threshold;
  const double R = std::max(1.0, comp.ratio);
  const double W = std::max(0.0, comp.knee);
  double outDb = inputDb;
  if (W > 0.01 && 2.0 * (inputDb - T) > -W && 2.0 * (inputDb - T) < W) {
    const double d = inputDb - T + 0.5 * W;
    outDb = inputDb + ((1.0 / R) - 1.0) * (d * d) / (2.0 * W);
  } else if (inputDb > T) {
    outDb = T + (inputDb - T) / R;
  }
  return outDb + comp.makeup;
}

InstLoadResult SolveInstrumentLoad(Pickup pickup, double zInOhms, double cablePf) {
  InstLoadResult res{};
  double rSrc = 6200.0, lH = 2.4, cPickupPf = 120.0;
  switch (pickup) {
    case Pickup::Single:    rSrc = 6200.0;  lH = 2.4;  cPickupPf = 120.0; break;
    case Pickup::Humbucker: rSrc = 8500.0;  lH = 4.6;  cPickupPf = 160.0; break;
    case Pickup::Bass:      rSrc = 9500.0;  lH = 5.2;  cPickupPf = 180.0; break;
    case Pickup::Active:    rSrc = 2000.0;  lH = 0.05; cPickupPf = 40.0;  break;
    case Pickup::Flat:      rSrc = 600.0;   lH = 0.01; cPickupPf = 20.0;  break;
  }
  const double z = std::max(1000.0, zInOhms);
  const double cTotalF = std::max(30.0, cPickupPf + std::clamp(cablePf, 0.0, 2000.0)) * 1e-12;
  const double f0 = 1.0 / (2.0 * kPi * std::sqrt(lH * cTotalF));
  const double rPar = (250000.0 * z) / (250000.0 + z);
  const double w0 = 2.0 * kPi * f0;
  const double q = 1.0 / ((rSrc / (w0 * lH)) + (w0 * lH / rPar));
  res.resFreqHz = std::clamp(f0, 800.0, 20000.0);
  res.resPeakDb = (q > 0.707) ? 20.0 * std::log10(q) : 0.0;
  res.levelLossDb = 20.0 * std::log10(z / (z + rSrc));
  return res;
}

const std::vector<FactoryEqPresetDef>& FactoryEqPresets() {
  static const std::vector<FactoryEqPresetDef> kPresets = {
      {"Flat Response", "Zeroed 31-band reference curve", 12, {}},
      {"Loudness", "Warm low/high Fletcher-Munson contour for low-level playback", 12,
       {3.5, 3.5, 3.0, 2.5, 2.0, 1.5, 1.0, 0.5, 0, -0.5, -1.0, -1.0, -1.0, -1.0, -0.5, -0.5,
        0, 0, 0.5, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.0, 3.0, 2.5, 2.0, 1.5, 1.0}},
      {"V-Shape", "Tight sub punch and crisp air with scooped upper-mids", 12,
       {2.5, 3.0, 3.5, 3.0, 2.5, 1.5, 0.5, 0, -0.5, -1.5, -2.0, -2.5, -2.5, -2.0, -1.5, -1.0,
        -0.5, 0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.0, 2.5, 2.5, 2.0, 1.5, 1.0, 0.5}},
      {"Speech Clarity", "High-pass rumble cut with 2-4 kHz intelligibility lift", 12,
       {-8.0, -7.0, -6.0, -5.0, -4.0, -3.0, -2.0, -1.0, -0.5, -1.0, -1.5, -1.5, -1.0, 0, 0, 0.5,
        1.0, 1.5, 2.0, 2.5, 3.0, 3.0, 2.5, 2.0, 1.0, 0, -0.5, -1.0, -1.5, -2.0, -2.5}},
      {"Bass Boost", "Sub & low-end weight for PA/club systems", 12,
       {2.0, 3.5, 4.5, 5.0, 4.5, 3.5, 2.5, 1.5, 0.5, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}},
      {"Air / Presence", "Gentle shimmer above 6 kHz for vocals and acoustics", 12,
       {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0.5, 0.5, 1.0, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.0, 3.5, 3.0}},
      {"Tilt Down (Warm)", "Linear -0.2 dB/band warm studio tilt", 12,
       {3.0, 2.8, 2.6, 2.4, 2.2, 2.0, 1.8, 1.6, 1.4, 1.2, 1.0, 0.8, 0.6, 0.4, 0.2, 0.0,
        -0.2, -0.4, -0.6, -0.8, -1.0, -1.2, -1.4, -1.6, -1.8, -2.0, -2.2, -2.4, -2.6, -2.8, -3.0}},
      {"Notch 1 kHz", "Surgical -6 dB notch at 1 kHz", 12,
       {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        -2.0, -6.0, -2.0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}},
      {"Anti-Feedback Notch 2.5k", "Monitor wedge ring suppression around 2.5 kHz", 12,
       {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, -2.0, -6.0, -3.0, 0, 0, 0, 0, 0, 0, 0, 0}},
      {"Gentle High Cut", "Smooth top-end roll-off above 8 kHz for harsh rooms", 12,
       {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, -0.5, -1.5, -2.5, -4.0, -5.5, -7.0}},
  };
  return kPresets;
}

}  // namespace udac::ui
