#pragma once

#include <cstdint>
#include "imgui.h"
#include "app/theme.h"

namespace udac::ui {

// Ballistic audio meter state (-60..0 dBFS, 14 dB/s peak-hold falloff, 1.5 s clip latch).
struct MeterBallistics {
  double displayDb  = -60.0;
  double holdDb     = -60.0;
  double holdUntil  = 0.0;
  double clipUntil  = 0.0;
  double lastUpdate = 0.0;

  void update(double rmsLinear, double peakLinear, double nowSec);
  bool isClipped(double nowSec) const { return nowSec < clipUntil; }
};

void DrawLevelMeterVertical(const char* id, double rmsLinear, double peakLinear,
                            double nowSec, float width, float height,
                            const FontSet& fonts, int segments = 18,
                            bool showScale = false, const char* label = nullptr);

void DrawLevelMeterHorizontal(const char* id, double rmsLinear, double peakLinear,
                              double nowSec, float width, float height,
                              int segments = 24);

void DrawLevelMeterHorizontalAt(ImDrawList* dl, ImVec2 p, ImGuiID key,
                                double rmsLinear, double peakLinear, double nowSec,
                                float width, float height, int segments = 14);

void DrawStereoMeterBridge(const char* id, const double lvL[2], const double lvR[2],
                           double nowSec, float width, float height, const FontSet& fonts);

void DrawGainReductionBar(const char* id, double grDb, float width, float height,
                          const FontSet& fonts, const char* label = nullptr);

}  // namespace udac::ui
