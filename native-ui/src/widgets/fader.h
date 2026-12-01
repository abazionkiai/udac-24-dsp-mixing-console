#pragma once

#include "imgui.h"
#include "app/theme.h"

namespace udac::ui {

// Long-throw vertical console fader with audio taper, recessed track, beveled cap,
// Shift fine adjust, scroll wheel, and double-click reset.
bool ConsoleFader(const char* id, double* valueDb, double minDb, double maxDb,
                  double defaultDb, float height, const FontSet& fonts,
                  const char* bottomLabel = nullptr, ImU32 accentColor = ThemeColors::SigCyan);

// Narrow 31-band ISO GEQ fader with center 0 dB notch, green boost / red cut fill.
bool GeqBandFader(const char* id, double* valueDb, int rangeDb, float width, float height,
                  const char* freqLabel, const FontSet& fonts);

}  // namespace udac::ui
