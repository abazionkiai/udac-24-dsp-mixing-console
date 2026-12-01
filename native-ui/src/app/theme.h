#pragma once

#include <cstdint>
#include "imgui.h"

namespace udac::ui {

struct ThemeColors {
  static constexpr ImU32 BgChassis    = IM_COL32(0x0e, 0x12, 0x18, 0xff);
  static constexpr ImU32 BgWindow     = IM_COL32(0x0b, 0x0d, 0x11, 0xff);
  static constexpr ImU32 Panel        = IM_COL32(0x16, 0x1c, 0x24, 0xff);
  static constexpr ImU32 Panel2       = IM_COL32(0x1b, 0x22, 0x2c, 0xff);
  static constexpr ImU32 Panel3       = IM_COL32(0x23, 0x2b, 0x36, 0xff);
  static constexpr ImU32 ModuleHeadHi = IM_COL32(0x2b, 0x33, 0x3e, 0xff);
  static constexpr ImU32 ModuleHeadLo = IM_COL32(0x21, 0x29, 0x32, 0xff);
  static constexpr ImU32 ModuleSub    = IM_COL32(0x12, 0x18, 0x20, 0xff);
  static constexpr ImU32 Inset        = IM_COL32(0x0b, 0x10, 0x16, 0xff);
  static constexpr ImU32 Well         = IM_COL32(0x0a, 0x0f, 0x15, 0xff);
  static constexpr ImU32 WellBorder   = IM_COL32(0x1d, 0x25, 0x30, 0xff);
  static constexpr ImU32 LcdBg        = IM_COL32(0x0a, 0x12, 0x0d, 0xff);
  static constexpr ImU32 LcdBorder    = IM_COL32(0x1f, 0x2a, 0x24, 0xff);

  static constexpr ImU32 Border       = IM_COL32(0x2a, 0x32, 0x3c, 0xff);
  static constexpr ImU32 BorderHi     = IM_COL32(0x3c, 0x47, 0x53, 0xff);
  static constexpr ImU32 Text         = IM_COL32(0xdf, 0xe6, 0xee, 0xff);
  static constexpr ImU32 TextDim      = IM_COL32(0x97, 0xa3, 0xb0, 0xff);
  static constexpr ImU32 TextFaint    = IM_COL32(0x5d, 0x69, 0x76, 0xff);

  // Signal Semaphore
  static constexpr ImU32 SigGreen     = IM_COL32(0x52, 0xd9, 0x35, 0xff);
  static constexpr ImU32 SigGreenHi   = IM_COL32(0x6e, 0xe8, 0x4a, 0xff);
  static constexpr ImU32 SigGreenDim  = IM_COL32(0x2c, 0x8f, 0x1e, 0xff);
  static constexpr ImU32 SigGreenGlow = IM_COL32(0x52, 0xd9, 0x35, 0x58);

  static constexpr ImU32 SigCyan      = IM_COL32(0x35, 0xd6, 0xe0, 0xff);
  static constexpr ImU32 SigCyanDim   = IM_COL32(0x1f, 0x8a, 0x94, 0xff);
  static constexpr ImU32 SigCyanGlow  = IM_COL32(0x35, 0xd6, 0xe0, 0x48);

  static constexpr ImU32 SigWarn      = IM_COL32(0xf0, 0x91, 0x2d, 0xff);
  static constexpr ImU32 SigWarnDim   = IM_COL32(0x9c, 0x5c, 0x1a, 0xff);
  static constexpr ImU32 SigWarnGlow  = IM_COL32(0xf0, 0x91, 0x2d, 0x50);

  static constexpr ImU32 SigRed       = IM_COL32(0xe5, 0x48, 0x4d, 0xff);
  static constexpr ImU32 SigRedDim    = IM_COL32(0x8c, 0x24, 0x28, 0xff);
  static constexpr ImU32 SigRedGlow   = IM_COL32(0xe5, 0x48, 0x4d, 0x58);

  static constexpr ImU32 MeterYellow  = IM_COL32(0xf5, 0xc5, 0x18, 0xff);
};

struct FontSet {
  ImFont* sans      = nullptr;  // 13 px UI body
  ImFont* sansBold  = nullptr;  // 13 px headers/buttons
  ImFont* sansSm    = nullptr;  // 10.5 px micro console labels
  ImFont* mono      = nullptr;  // 12.5 px tabular readouts
  ImFont* monoBold  = nullptr;  // 13 px LCD readouts
  ImFont* monoLg    = nullptr;  // 18 px big LCD (clock / latency / dB)
};

ImVec4 Col4(ImU32 col);
ImU32 WithAlpha(ImU32 col, uint8_t alpha);
ImU32 ChannelColor(size_t index);
ImU32 ParseHexColor(const char* hex, ImU32 fallback);

void ApplyConsoleTheme(float dpiScale);
FontSet LoadConsoleFonts(float dpiScale);

}  // namespace udac::ui
