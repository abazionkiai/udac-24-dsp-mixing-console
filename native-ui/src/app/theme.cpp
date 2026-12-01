#include "app/theme.h"

#include <algorithm>
#include <cstdio>
#include <cstring>

#if defined(UDAC_HAVE_EMBEDDED_FONTS) && UDAC_HAVE_EMBEDDED_FONTS
#include "font_geist_regular.h"
#include "font_geist_semibold.h"
#include "font_geistmono_regular.h"
#include "font_geistmono_semibold.h"
#endif

namespace udac::ui {

namespace {

constexpr ImU32 kChannelPalette[10] = {
    IM_COL32(0xf5, 0xa6, 0x23, 0xff),  // #f5a623
    IM_COL32(0xfb, 0x92, 0x3c, 0xff),  // #fb923c
    IM_COL32(0xfa, 0xcc, 0x15, 0xff),  // #facc15
    IM_COL32(0x34, 0xd1, 0x7b, 0xff),  // #34d17b
    IM_COL32(0x2d, 0xd4, 0xbf, 0xff),  // #2dd4bf
    IM_COL32(0xe8, 0x79, 0xa9, 0xff),  // #e879a9
    IM_COL32(0xa3, 0xe6, 0x35, 0xff),  // #a3e635
    IM_COL32(0xf8, 0x71, 0x71, 0xff),  // #f87171
    IM_COL32(0xc0, 0x84, 0xfc, 0xff),  // #c084fc
    IM_COL32(0x94, 0xa3, 0xb8, 0xff),  // #94a3b8
};

}  // namespace

ImVec4 Col4(ImU32 col) {
  return ImGui::ColorConvertU32ToFloat4(col);
}

ImU32 WithAlpha(ImU32 col, uint8_t alpha) {
  return (col & 0x00FFFFFFu) | (static_cast<ImU32>(alpha) << 24u);
}

ImU32 ChannelColor(size_t index) {
  return kChannelPalette[index % 10];
}

ImU32 ParseHexColor(const char* hex, ImU32 fallback) {
  if (!hex || hex[0] != '#' || std::strlen(hex) < 7) return fallback;
  unsigned int r = 0, g = 0, b = 0;
  if (std::sscanf(hex + 1, "%02x%02x%02x", &r, &g, &b) != 3) return fallback;
  return IM_COL32(r & 0xFFu, g & 0xFFu, b & 0xFFu, 0xFFu);
}

void ApplyConsoleTheme(float dpiScale) {
  ImGuiStyle& s = ImGui::GetStyle();
  s = ImGuiStyle{};

  s.WindowPadding      = ImVec2(8.0f, 8.0f);
  s.FramePadding       = ImVec2(7.0f, 4.0f);
  s.CellPadding        = ImVec2(5.0f, 3.0f);
  s.ItemSpacing        = ImVec2(6.0f, 5.0f);
  s.ItemInnerSpacing   = ImVec2(4.0f, 4.0f);
  s.ScrollbarSize      = 10.0f;
  s.GrabMinSize        = 10.0f;

  s.WindowRounding     = 0.0f;
  s.ChildRounding      = 6.0f;
  s.FrameRounding      = 4.0f;
  s.PopupRounding      = 6.0f;
  s.ScrollbarRounding  = 5.0f;
  s.GrabRounding       = 3.0f;
  s.TabRounding        = 4.0f;

  s.WindowBorderSize   = 0.0f;
  s.ChildBorderSize    = 1.0f;
  s.PopupBorderSize    = 1.0f;
  s.FrameBorderSize    = 1.0f;
  s.TabBorderSize      = 1.0f;

  s.AntiAliasedLines       = true;
  s.AntiAliasedLinesUseTex = true;
  s.AntiAliasedFill        = true;
  s.CurveTessellationTol   = 0.8f;
  s.CircleTessellationMaxError = 0.25f;

  ImVec4* c = s.Colors;
  c[ImGuiCol_Text]                 = Col4(ThemeColors::Text);
  c[ImGuiCol_TextDisabled]         = Col4(ThemeColors::TextFaint);
  c[ImGuiCol_WindowBg]             = Col4(ThemeColors::BgChassis);
  c[ImGuiCol_ChildBg]              = Col4(ThemeColors::Panel);
  c[ImGuiCol_PopupBg]              = Col4(ThemeColors::Panel2);
  c[ImGuiCol_Border]               = Col4(ThemeColors::Border);
  c[ImGuiCol_BorderShadow]         = ImVec4(0, 0, 0, 0);
  c[ImGuiCol_FrameBg]              = Col4(ThemeColors::Well);
  c[ImGuiCol_FrameBgHovered]       = Col4(ThemeColors::Panel3);
  c[ImGuiCol_FrameBgActive]        = Col4(ThemeColors::Panel2);
  c[ImGuiCol_TitleBg]              = Col4(ThemeColors::ModuleHeadLo);
  c[ImGuiCol_TitleBgActive]        = Col4(ThemeColors::ModuleHeadHi);
  c[ImGuiCol_TitleBgCollapsed]     = Col4(ThemeColors::BgChassis);
  c[ImGuiCol_MenuBarBg]            = Col4(ThemeColors::Panel);
  c[ImGuiCol_ScrollbarBg]          = Col4(ThemeColors::Inset);
  c[ImGuiCol_ScrollbarGrab]        = Col4(ThemeColors::Border);
  c[ImGuiCol_ScrollbarGrabHovered] = Col4(ThemeColors::BorderHi);
  c[ImGuiCol_ScrollbarGrabActive]  = Col4(ThemeColors::SigCyanDim);
  c[ImGuiCol_CheckMark]            = Col4(ThemeColors::SigGreen);
  c[ImGuiCol_SliderGrab]           = Col4(ThemeColors::SigCyan);
  c[ImGuiCol_SliderGrabActive]     = Col4(ThemeColors::SigGreen);
  c[ImGuiCol_Button]               = Col4(ThemeColors::Panel3);
  c[ImGuiCol_ButtonHovered]        = Col4(ThemeColors::ModuleHeadHi);
  c[ImGuiCol_ButtonActive]         = Col4(ThemeColors::SigCyanDim);
  c[ImGuiCol_Header]               = Col4(ThemeColors::Panel3);
  c[ImGuiCol_HeaderHovered]        = Col4(ThemeColors::ModuleHeadHi);
  c[ImGuiCol_HeaderActive]         = Col4(ThemeColors::SigCyanDim);
  c[ImGuiCol_Separator]            = Col4(ThemeColors::Border);
  c[ImGuiCol_SeparatorHovered]     = Col4(ThemeColors::SigCyan);
  c[ImGuiCol_SeparatorActive]      = Col4(ThemeColors::SigGreen);
  c[ImGuiCol_Tab]                  = Col4(ThemeColors::Panel);
  c[ImGuiCol_TabHovered]           = Col4(ThemeColors::Panel3);
  c[ImGuiCol_TabSelected]          = Col4(ThemeColors::ModuleHeadHi);
  c[ImGuiCol_TableHeaderBg]        = Col4(ThemeColors::ModuleHeadLo);
  c[ImGuiCol_TableBorderStrong]    = Col4(ThemeColors::Border);
  c[ImGuiCol_TableBorderLight]     = Col4(ThemeColors::WellBorder);
  c[ImGuiCol_TableRowBg]           = ImVec4(0, 0, 0, 0);
  c[ImGuiCol_TableRowBgAlt]        = ImVec4(1, 1, 1, 0.02f);

  const float scale = std::clamp(dpiScale, 1.0f, 3.0f);
  if (scale > 1.01f) {
    s.ScaleAllSizes(scale);
  }
}

FontSet LoadConsoleFonts(float dpiScale) {
  FontSet fs{};
  ImGuiIO& io = ImGui::GetIO();
  io.Fonts->Clear();
  const float sc = std::clamp(dpiScale, 1.0f, 3.0f);

#if defined(UDAC_HAVE_EMBEDDED_FONTS) && UDAC_HAVE_EMBEDDED_FONTS
  ImFontConfig cfg;
  cfg.FontDataOwnedByAtlas = false;
  cfg.OversampleH = 1;
  cfg.OversampleV = 1;
  cfg.PixelSnapH  = true;

  auto loadBuf = [&](const uint8_t* data, size_t size, float px) -> ImFont* {
    return io.Fonts->AddFontFromMemoryTTF(
        const_cast<uint8_t*>(data), static_cast<int>(size), px * sc, &cfg);
  };

  fs.sans     = loadBuf(assets::font_geist_regular_data,      assets::font_geist_regular_size,      13.5f);
  fs.sansBold = loadBuf(assets::font_geist_semibold_data,     assets::font_geist_semibold_size,     13.5f);
  fs.sansSm   = loadBuf(assets::font_geist_semibold_data,     assets::font_geist_semibold_size,     10.5f);
  fs.mono     = loadBuf(assets::font_geistmono_regular_data,  assets::font_geistmono_regular_size,  12.5f);
  fs.monoBold = fs.mono;
  fs.monoLg   = loadBuf(assets::font_geistmono_semibold_data, assets::font_geistmono_semibold_size, 17.0f);
#else
  ImFontConfig cfg;
  cfg.SizePixels = 13.0f * sc;
  ImFont* def = io.Fonts->AddFontDefault(&cfg);
  fs.sans = fs.sansBold = fs.sansSm = fs.mono = fs.monoBold = fs.monoLg = def;
#endif

  io.FontDefault = fs.sans;
  return fs;
}

}  // namespace udac::ui
