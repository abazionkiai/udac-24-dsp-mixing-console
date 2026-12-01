#pragma once

#include "imgui.h"
#include "app/theme.h"

namespace udac::ui {

enum class KnobTaper : uint8_t { Linear, Log };

// 270-degree anti-aliased vector rotary encoder (sm=36, md=44, lg=56 px).
bool RotaryKnob(const char* id, const char* label, double* value,
                double minVal, double maxVal, double defaultVal,
                const char* valueFmt, const FontSet& fonts,
                float diameter = 42.0f, KnobTaper taper = KnobTaper::Linear,
                bool bipolar = false, ImU32 arcColor = ThemeColors::SigCyan);

}  // namespace udac::ui
