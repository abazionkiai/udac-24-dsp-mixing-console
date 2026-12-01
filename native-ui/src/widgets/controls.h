#pragma once

#include <cstdint>
#include "imgui.h"
#include "app/theme.h"

namespace udac::ui {

enum class PillTone : uint8_t { Active, Bypassed, Warning, Danger, Off };

void DrawUdacMark(ImDrawList* dl, ImVec2 origin, float size, ImU32 color = ThemeColors::SigGreen);
void DrawLed(ImVec2 pos, float radius, bool on, ImU32 onColor, ImU32 offColor = IM_COL32(34, 42, 52, 255));
void DrawPill(const char* text, PillTone tone, const FontSet& fonts);
bool IlluminatedButton(const char* label, bool active, ImU32 activeColor,
                       ImVec2 size = ImVec2(0, 0), const FontSet* fonts = nullptr);
bool BezelButton(const char* label, bool active = false, ImU32 activeColor = ThemeColors::SigCyan,
                 ImVec2 size = ImVec2(0, 0));

// Dual-header recessed console module wrapper (matches .module / .module-head CSS)
bool BeginRackModule(const char* id, const char* title, const char* subtitle,
                     ImVec2 size, const FontSet& fonts, ImU32 accentColor = ThemeColors::SigCyan);
void EndRackModule();

// LCD numeric readout well (matches .console-lcd / .well)
void DrawReadoutWell(const char* label, const char* value, ImU32 valueColor,
                     const FontSet& fonts, float minWidth = 78.0f);

// 240-degree analog/digital arc gauge (Engine Stability / LUFS)
void DrawArcGauge(const char* id, const char* label, float value, float minVal, float maxVal,
                  const char* unitFmt, ImU32 arcColor, float radius, const FontSet& fonts);

// LED segmented utilization bar + rolling scalar sparkline
void DrawSegBar(const char* id, float frac, int segments, ImVec2 size, ImU32 color);
void DrawSparkline(const char* id, const float* values, size_t count, size_t headPos,
                   float minVal, float maxVal, ImVec2 size, ImU32 lineColor);

}  // namespace udac::ui
