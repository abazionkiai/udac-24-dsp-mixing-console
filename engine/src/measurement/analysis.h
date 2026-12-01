// Measurement thread: meters, spectrums (AnalyserNode emulation), 31-band
// energy for guard attribution, LUFS readback, and the feedback-risk monitor
// (spectral persistence + narrowband growth; suggestions are manual-apply
// only - never autonomous EQ changes, per the engine rules).
#pragma once

#include <atomic>
#include <vector>

#include "../dsp/fft.h"
#include "../dsp/kweight.h"
#include "../routing/console_graph.h"

namespace udac {

struct SpectrumPod {
  uint32_t postBins = 0;
  uint32_t preBins = 0;
  double postBinHz = 0.0;
  double preBinHz = 0.0;
  uint8_t post[4096] = {};
  uint8_t pre[2048] = {};
  static_assert(kGeqBands == 31, "band arrays below track GEQ bands");
};

struct GuardPod {
  double bandEnergyDb[kGeqBands] = {};
  double feedbackRisk[kGeqBands] = {};
  double feedbackPeakHz = 0.0;
  double feedbackPeakRisk = 0.0;
};

// Feedback-risk monitor state (per GEQ band EMA + growth rate).
struct FeedbackBand {
  double emaDb = -120.0;
  double growthDbPerS = 0.0;
  double aboveFloorSince = 0.0;  // seconds
  double risk = 0.0;
};

class AnalysisEngine {
 public:
  void init(double sr, ConsoleGraph* graph, LoudnessMeter* room, LoudnessMeter* stream);
  void reset();
  void tick(uint64_t nowNs);  // ~30 ms cadence, measurement thread
  bool loadSpectrum(SpectrumPod& out) const { return spectrumPub_.load(out); }
  bool loadGuard(GuardPod& out) const { return guardPub_.load(out); }
  SeqSnapshot<MeterFrame>& meterPub() { return meterPub_; }
  double roomIntegratedLufs() const { return roomReader_.integratedLufs(); }
  double streamIntegratedLufs() const { return streamReader_.integratedLufs(); }

 private:
  double sr_ = 48000.0;
  ConsoleGraph* graph_ = nullptr;
  LoudnessMeter* room_ = nullptr;
  LoudnessMeter* stream_ = nullptr;
  LoudnessReader roomReader_, streamReader_;
  SpectrumAnalyser post_, pre_;
  SeqSnapshot<MeterFrame> meterPub_;
  SeqSnapshot<SpectrumPod> spectrumPub_;
  SeqSnapshot<GuardPod> guardPub_;
  std::vector<float> tmp_, tmp2_;
  std::vector<uint8_t> tmpBytesPost_, tmpBytesPre_;
  std::vector<double> fftMag_;
  std::vector<FeedbackBand> fb_;
  double lastTickS_ = 0.0;
  uint32_t postSilentTicks_ = 100;
  uint32_t preSilentTicks_ = 100;
  bool spectrumSilentPublished_ = false;

  void computeBandEnergy(const TapRing& ring, GuardPod& out);
};

}  // namespace udac
