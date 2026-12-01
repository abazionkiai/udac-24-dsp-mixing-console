#include "widgets/controls.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>

namespace udac::ui {

namespace {
constexpr float kPi = 3.14159265358979323846f;
}  // namespace

void DrawUdacMark(ImDrawList* dl, ImVec2 origin, float size, ImU32 color) {
  static constexpr float kBars[5] = {0.42f, 0.78f, 1.0f, 0.68f, 0.50f};
  const float gap = size * 0.08f;
  const float bw  = (size - gap * 4.0f) / 5.0f;
  for (int i = 0; i < 5; ++i) {
    const float h = size * kBars[i];
    const float x = origin.x + i * (bw + gap);
    const float y = origin.y + (size - h);
    dl->AddRectFilled(ImVec2(x, y), ImVec2(x + bw, origin.y + size),
                      i == 2 ? color : WithAlpha(color, 210), bw * 0.35f);
  }
}

void DrawLed(ImVec2 pos, float radius, bool on, ImU32 onColor, ImU32 offColor) {
  ImDrawList* dl = ImGui::GetWindowDrawList();
  if (on) {
    dl->AddCircleFilled(pos, radius * 2.1f, WithAlpha(onColor, 48), 16);
    dl->AddCircleFilled(pos, radius, onColor, 16);
    dl->AddCircleFilled(ImVec2(pos.x - radius * 0.25f, pos.y - radius * 0.25f),
                        radius * 0.35f, IM_COL32(255, 255, 255, 160), 10);
  } else {
    dl->AddCircleFilled(pos, radius, offColor, 16);
    dl->AddCircle(pos, radius, ThemeColors::Border, 16, 1.0f);
  }
}

void DrawPill(const char* text, PillTone tone, const FontSet& fonts) {
  ImU32 fg = ThemeColors::TextDim;
  ImU32 bg = ThemeColors::Panel3;
  ImU32 bd = ThemeColors::Border;
  switch (tone) {
    case PillTone::Active:
      fg = ThemeColors::SigGreen; bg = IM_COL32(16, 44, 22, 255); bd = ThemeColors::SigGreenDim; break;
    case PillTone::Bypassed:
      fg = ThemeColors::SigCyan;  bg = IM_COL32(14, 38, 44, 255); bd = ThemeColors::SigCyanDim;  break;
    case PillTone::Warning:
      fg = ThemeColors::SigWarn;  bg = IM_COL32(48, 30, 12, 255); bd = ThemeColors::SigWarnDim;  break;
    case PillTone::Danger:
      fg = ThemeColors::SigRed;   bg = IM_COL32(52, 16, 18, 255); bd = ThemeColors::SigRedDim;   break;
    case PillTone::Off:
      fg = ThemeColors::TextFaint; bg = ThemeColors::Inset; bd = ThemeColors::Border; break;
  }
  if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
  const ImVec2 ts = ImGui::CalcTextSize(text);
  const ImVec2 pad(7.0f, 3.0f);
  const ImVec2 sz(ts.x + pad.x * 2.0f, ts.y + pad.y * 2.0f);
  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::Dummy(sz);
  ImDrawList* dl = ImGui::GetWindowDrawList();
  dl->AddRectFilled(p, ImVec2(p.x + sz.x, p.y + sz.y), bg, 4.0f);
  dl->AddRect(p, ImVec2(p.x + sz.x, p.y + sz.y), bd, 4.0f, 0, 1.0f);
  dl->AddText(ImVec2(p.x + pad.x, p.y + pad.y), fg, text);
  if (fonts.sansSm) ImGui::PopFont();
}

bool IlluminatedButton(const char* label, bool active, ImU32 activeColor,
                       ImVec2 size, const FontSet* fonts) {
  if (fonts && fonts->sansBold) ImGui::PushFont(fonts->sansBold);
  const ImVec2 ts = ImGui::CalcTextSize(label, nullptr, true);
  if (size.x <= 0.0f) size.x = ts.x + 16.0f;
  if (size.y <= 0.0f) size.y = ts.y + 8.0f;

  const ImVec2 p = ImGui::GetCursorScreenPos();
  const bool pressed = ImGui::InvisibleButton(label, size);
  const bool hovered = ImGui::IsItemHovered();
  const bool held    = ImGui::IsItemActive();

  ImDrawList* dl = ImGui::GetWindowDrawList();
  const ImVec2 p2(p.x + size.x, p.y + size.y);

  ImU32 bg = active ? WithAlpha(activeColor, 48) : (hovered ? ThemeColors::Panel3 : ThemeColors::Panel2);
  if (held) bg = active ? WithAlpha(activeColor, 76) : ThemeColors::Inset;
  ImU32 bd = active ? activeColor : (hovered ? ThemeColors::BorderHi : ThemeColors::Border);
  ImU32 tx = active ? activeColor : (hovered ? ThemeColors::Text : ThemeColors::TextDim);

  dl->AddRectFilled(p, p2, bg, 4.0f);
  if (active) {
    // Crisp top illumination strip like hardware illuminated pushbutton
    dl->AddRectFilled(ImVec2(p.x + 2, p.y + 1), ImVec2(p2.x - 2, p.y + 3), activeColor, 1.0f);
  }
  dl->AddRect(p, p2, bd, 4.0f, 0, 1.0f);

  const char* visEnd = std::strstr(label, "##");
  if (!visEnd) visEnd = label + std::strlen(label);
  const ImVec2 tsz = ImGui::CalcTextSize(label, visEnd);
  dl->AddText(ImVec2(p.x + (size.x - tsz.x) * 0.5f, p.y + (size.y - tsz.y) * 0.5f),
              tx, label, visEnd);

  if (fonts && fonts->sansBold) ImGui::PopFont();
  return pressed;
}

bool BezelButton(const char* label, bool active, ImU32 activeColor, ImVec2 size) {
  return IlluminatedButton(label, active, activeColor, size, nullptr);
}

bool BeginRackModule(const char* id, const char* title, const char* subtitle,
                     ImVec2 size, const FontSet& fonts, ImU32 accentColor) {
  ImGui::PushStyleColor(ImGuiCol_ChildBg, Col4(ThemeColors::Panel));
  ImGui::PushStyleColor(ImGuiCol_Border, Col4(ThemeColors::Border));
  ImGui::PushStyleVar(ImGuiStyleVar_ChildRounding, 8.0f);
  ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(0.0f, 0.0f));
  const bool open = ImGui::BeginChild(id, size, ImGuiChildFlags_Borders,
                                      ImGuiWindowFlags_NoScrollbar);
  ImGui::PopStyleVar(2);
  ImGui::PopStyleColor(2);

  if (open) {
    const float w = ImGui::GetContentRegionAvail().x;
    const float hdrH = 26.0f;
    const ImVec2 p = ImGui::GetCursorScreenPos();
    ImDrawList* dl = ImGui::GetWindowDrawList();
    dl->AddRectFilledMultiColor(p, ImVec2(p.x + w, p.y + hdrH),
                                ThemeColors::ModuleHeadHi, ThemeColors::ModuleHeadHi,
                                ThemeColors::ModuleHeadLo, ThemeColors::ModuleHeadLo);
    dl->AddLine(ImVec2(p.x, p.y + hdrH), ImVec2(p.x + w, p.y + hdrH), ThemeColors::Border, 1.0f);
    dl->AddRectFilled(ImVec2(p.x + 8.0f, p.y + 7.0f), ImVec2(p.x + 11.0f, p.y + hdrH - 7.0f),
                      accentColor, 1.5f);

    if (fonts.sansBold) ImGui::PushFont(fonts.sansBold);
    dl->AddText(ImVec2(p.x + 17.0f, p.y + (hdrH - ImGui::GetTextLineHeight()) * 0.5f),
                ThemeColors::Text, title);
    if (fonts.sansBold) ImGui::PopFont();

    if (subtitle && subtitle[0]) {
      if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
      const ImVec2 ssz = ImGui::CalcTextSize(subtitle);
      dl->AddText(ImVec2(p.x + w - ssz.x - 10.0f, p.y + (hdrH - ssz.y) * 0.5f),
                  ThemeColors::TextDim, subtitle);
      if (fonts.sansSm) ImGui::PopFont();
    }
    ImGui::SetCursorPos(ImVec2(8.0f, hdrH + 7.0f));
    ImGui::BeginGroup();
  }
  return open;
}

void EndRackModule() {
  ImGui::EndGroup();
  ImGui::EndChild();
}

void DrawReadoutWell(const char* label, const char* value, ImU32 valueColor,
                     const FontSet& fonts, float minWidth) {
  if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
  const ImVec2 lsz = ImGui::CalcTextSize(label);
  if (fonts.sansSm) ImGui::PopFont();

  if (fonts.monoBold) ImGui::PushFont(fonts.monoBold);
  const ImVec2 vsz = ImGui::CalcTextSize(value);
  if (fonts.monoBold) ImGui::PopFont();

  const float w = std::max(minWidth, std::max(lsz.x, vsz.x) + 14.0f);
  const float h = 32.0f;
  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::Dummy(ImVec2(w, h));

  ImDrawList* dl = ImGui::GetWindowDrawList();
  dl->AddRectFilled(p, ImVec2(p.x + w, p.y + h), ThemeColors::LcdBg, 4.0f);
  dl->AddRect(p, ImVec2(p.x + w, p.y + h), ThemeColors::LcdBorder, 4.0f, 0, 1.0f);

  if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
  dl->AddText(ImVec2(p.x + 6.0f, p.y + 2.0f), ThemeColors::TextFaint, label);
  if (fonts.sansSm) ImGui::PopFont();

  if (fonts.monoBold) ImGui::PushFont(fonts.monoBold);
  dl->AddText(ImVec2(p.x + 6.0f, p.y + 14.0f), valueColor, value);
  if (fonts.monoBold) ImGui::PopFont();
}

void DrawArcGauge(const char* id, const char* label, float value, float minVal, float maxVal,
                  const char* unitFmt, ImU32 arcColor, float radius, const FontSet& fonts) {
  ImGui::PushID(id);
  const float diam = radius * 2.0f;
  const ImVec2 sz(diam + 12.0f, diam + 22.0f);
  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::Dummy(sz);

  const ImVec2 c(p.x + sz.x * 0.5f, p.y + radius + 6.0f);
  const float startAng = kPi * 0.80f;
  const float endAng   = kPi * 2.20f;
  const float norm     = std::clamp((value - minVal) / std::max(1e-5f, maxVal - minVal), 0.0f, 1.0f);
  const float valAng   = startAng + norm * (endAng - startAng);

  ImDrawList* dl = ImGui::GetWindowDrawList();
  dl->PathArcTo(c, radius - 4.0f, startAng, endAng, 36);
  dl->PathStroke(ThemeColors::Well, 0, 6.0f);
  dl->PathArcTo(c, radius - 4.0f, startAng, valAng, 36);
  dl->PathStroke(arcColor, 0, 6.0f);

  // Needle indicator dot
  const ImVec2 tip(c.x + std::cos(valAng) * (radius - 4.0f),
                   c.y + std::sin(valAng) * (radius - 4.0f));
  dl->AddCircleFilled(tip, 3.5f, ThemeColors::Text, 12);

  char buf[32];
  std::snprintf(buf, sizeof(buf), unitFmt, value);
  if (fonts.monoBold) ImGui::PushFont(fonts.monoBold);
  const ImVec2 vsz = ImGui::CalcTextSize(buf);
  dl->AddText(ImVec2(c.x - vsz.x * 0.5f, c.y - vsz.y * 0.5f), arcColor, buf);
  if (fonts.monoBold) ImGui::PopFont();

  if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
  const ImVec2 lsz = ImGui::CalcTextSize(label);
  dl->AddText(ImVec2(c.x - lsz.x * 0.5f, p.y + diam + 4.0f), ThemeColors::TextDim, label);
  if (fonts.sansSm) ImGui::PopFont();
  ImGui::PopID();
}

void DrawSegBar(const char* id, float frac, int segments, ImVec2 size, ImU32 color) {
  ImGui::PushID(id);
  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::Dummy(size);
  ImDrawList* dl = ImGui::GetWindowDrawList();
  const int n = std::max(1, segments);
  const float gap = 2.0f;
  const float sw = (size.x - gap * static_cast<float>(n - 1)) / static_cast<float>(n);
  const int lit = static_cast<int>(std::round(std::clamp(frac, 0.0f, 1.0f) * static_cast<float>(n)));
  for (int i = 0; i < n; ++i) {
    const float x = p.x + static_cast<float>(i) * (sw + gap);
    ImU32 col = ThemeColors::Well;
    if (i < lit) {
      const float ratio = static_cast<float>(i) / static_cast<float>(n);
      col = (ratio > 0.85f) ? ThemeColors::SigRed
            : (ratio > 0.68f) ? ThemeColors::SigWarn
            : color;
    }
    dl->AddRectFilled(ImVec2(x, p.y), ImVec2(x + sw, p.y + size.y), col, 1.5f);
  }
  ImGui::PopID();
}

void DrawSparkline(const char* id, const float* values, size_t count, size_t headPos,
                   float minVal, float maxVal, ImVec2 size, ImU32 lineColor) {
  ImGui::PushID(id);
  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::Dummy(size);
  ImDrawList* dl = ImGui::GetWindowDrawList();
  dl->AddRectFilled(p, ImVec2(p.x + size.x, p.y + size.y), ThemeColors::Well, 4.0f);
  dl->AddRect(p, ImVec2(p.x + size.x, p.y + size.y), ThemeColors::WellBorder, 4.0f, 0, 1.0f);
  if (count < 2 || !values) { ImGui::PopID(); return; }

  const float span = std::max(1e-4f, maxVal - minVal);
  ImVec2 prev{};
  for (size_t i = 0; i < count; ++i) {
    const size_t idx = (headPos + i) % count;
    const float x = p.x + 3.0f + (size.x - 6.0f) * (static_cast<float>(i) / static_cast<float>(count - 1));
    const float n = std::clamp((values[idx] - minVal) / span, 0.0f, 1.0f);
    const float y = p.y + size.y - 3.0f - n * (size.y - 6.0f);
    const ImVec2 cur(x, y);
    if (i > 0) dl->AddLine(prev, cur, lineColor, 1.5f);
    prev = cur;
  }
  ImGui::PopID();
}

}  // namespace udac::ui
