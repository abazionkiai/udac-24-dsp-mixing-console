#pragma once

#include <array>
#include <cstdint>
#include <functional>

#include "app/theme.h"
#include "imgui.h"
#include "measurement/analysis.h"
#include "routing/snapshot.h"

namespace udac::ui {

// Interactive 8-band Parametric EQ + HPF/LPF frequency response canvas with draggable handles.
bool DrawPeqResponseCanvas(const char* id, ChannelParams& ch, const SpectrumPod* spec,
                           double sampleRate, ImVec2 size, const FontSet& fonts,
                           int* selectedBand = nullptr);

// Interactive 31-band GEQ frequency response + live spectrum underlay + draggable band nodes.
bool DrawGeqResponseCanvas(const char* id, GeqCfg& geq, const SpectrumPod* spec,
                           double sampleRate, ImVec2 size, const FontSet& fonts);

// Soft-knee compressor transfer curve (-60..0 dB) with threshold crosshair & live signal dot.
void DrawDynamicsTransferCanvas(const char* id, const CompState& comp, double liveInDb,
                                double grDb, ImVec2 size, const FontSet& fonts);

// 241-bar log-spaced RTA with decaying yellow peak hold trace (post-master 8192-pt FFT).
void DrawRtaCanvas(const char* id, const SpectrumPod& spec, double nowSec,
                   ImVec2 size, const FontSet& fonts);

// Rolling GPU-texture waterfall spectrogram (20 Hz..20 kHz log axis).
class SpectrogramWaterfall {
 public:
  static constexpr int kWidth  = 256;
  static constexpr int kHeight = 128;

  SpectrogramWaterfall();
  void pushSpectrum(const SpectrumPod& spec);
  void draw(const char* id, ImVec2 size, const FontSet& fonts,
            const std::function<ImTextureID(uint32_t, int, int, const uint8_t*)>& uploader);

 private:
  std::array<uint8_t, kWidth * kHeight * 4> pixels_{};
  bool dirty_ = true;
};

}  // namespace udac::ui
