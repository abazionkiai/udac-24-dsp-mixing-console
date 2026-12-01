#include "widgets/fader.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

#include "state/audio_math.h"

namespace udac::ui {

bool ConsoleFader(const char* id, double* valueDb, double minDb, double maxDb,
                  double defaultDb, float height, const FontSet& fonts,
                  const char* bottomLabel, ImU32 accentColor) {
  if (!valueDb) return false;
  ImGui::PushID(id);
  const float trackW = 34.0f;
  const float capH   = 26.0f;
  const float capW   = 24.0f;
  const float topPad = 14.0f;
  const float botPad = bottomLabel ? 30.0f : 16.0f;
  const float totalH = height + topPad + botPad;

  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::InvisibleButton("##fader", ImVec2(trackW, totalH));
  const bool hovered = ImGui::IsItemHovered();
  const bool active  = ImGui::IsItemActive();
  bool changed = false;

  const float slotTop = p.y + topPad + capH * 0.5f;
  const float slotBot = p.y + topPad + height - capH * 0.5f;
  const float slotLen = std::max(10.0f, slotBot - slotTop);

  if (hovered && ImGui::IsMouseDoubleClicked(ImGuiMouseButton_Left)) {
    *valueDb = defaultDb;
    changed = true;
  } else if (active && ImGui::IsMouseDragging(ImGuiMouseButton_Left, 0.0f)) {
    const float dy = ImGui::GetIO().MouseDelta.y;
    const float scale = ImGui::GetIO().KeyShift ? 0.15f : 1.0f;
    float norm = FaderDbToNorm(*valueDb, minDb, maxDb);
    norm = std::clamp(norm - (dy / slotLen) * scale, 0.0f, 1.0f);
    *valueDb = NormToFaderDb(norm, minDb, maxDb);
    changed = true;
  } else if (hovered && std::abs(ImGui::GetIO().MouseWheel) > 0.01f) {
    const double step = ImGui::GetIO().KeyShift ? 0.2 : 1.0;
    *valueDb = std::clamp(*valueDb + ImGui::GetIO().MouseWheel * step, minDb, maxDb);
    changed = true;
  }

  ImDrawList* dl = ImGui::GetWindowDrawList();
  const float cx = p.x + trackW * 0.5f;

  // Recessed track chassis
  dl->AddRectFilled(ImVec2(cx - 4.0f, slotTop - 6.0f), ImVec2(cx + 4.0f, slotBot + 6.0f),
                    ThemeColors::Inset, 3.0f);
  dl->AddRect(ImVec2(cx - 4.0f, slotTop - 6.0f), ImVec2(cx + 4.0f, slotBot + 6.0f),
              ThemeColors::WellBorder, 3.0f, 0, 1.0f);

  // dB calibration ticks
  static constexpr double kTicks[] = {10.0, 5.0, 0.0, -5.0, -10.0, -20.0, -30.0, -45.0, -60.0};
  for (double tk : kTicks) {
    if (tk < minDb - 0.1 || tk > maxDb + 0.1) continue;
    const float n = FaderDbToNorm(tk, minDb, maxDb);
    const float y = slotBot - n * slotLen;
    const bool unity = std::abs(tk) < 0.05;
    const ImU32 tc = unity ? ThemeColors::SigGreen : ThemeColors::TextFaint;
    const float len = unity ? 6.0f : 4.0f;
    dl->AddLine(ImVec2(cx - 6.0f - len, y), ImVec2(cx - 6.0f, y), tc, unity ? 1.5f : 1.0f);
    dl->AddLine(ImVec2(cx + 6.0f, y), ImVec2(cx + 6.0f + len, y), tc, unity ? 1.5f : 1.0f);
  }

  // Active track fill
  const float norm = FaderDbToNorm(*valueDb, minDb, maxDb);
  const float capY = slotBot - norm * slotLen;
  if (norm > 0.005f) {
    dl->AddRectFilled(ImVec2(cx - 1.5f, capY), ImVec2(cx + 1.5f, slotBot + 2.0f),
                      WithAlpha(accentColor, 200), 1.0f);
  }

  // Hardware brushed aluminum fader cap
  const ImVec2 c1(cx - capW * 0.5f, capY - capH * 0.5f);
  const ImVec2 c2(cx + capW * 0.5f, capY + capH * 0.5f);
  dl->AddRectFilled(ImVec2(c1.x, c1.y + 2.0f), ImVec2(c2.x, c2.y + 2.0f),
                    IM_COL32(0, 0, 0, 140), 3.0f);
  dl->AddRectFilledMultiColor(c1, c2,
                              IM_COL32(0x4b, 0x56, 0x65, 0xff), IM_COL32(0x4b, 0x56, 0x65, 0xff),
                              IM_COL32(0x28, 0x30, 0x3a, 0xff), IM_COL32(0x28, 0x30, 0x3a, 0xff));
  dl->AddRect(c1, c2, active ? accentColor : (hovered ? ThemeColors::BorderHi : ThemeColors::Border),
              3.0f, 0, 1.0f);
  // Center white hairline groove
  dl->AddLine(ImVec2(c1.x + 3.0f, capY), ImVec2(c2.x - 3.0f, capY),
              active ? accentColor : ThemeColors::Text, 2.0f);

  // Top dB readout
  char buf[16];
  if (*valueDb <= minDb + 0.05) {
    std::snprintf(buf, sizeof(buf), "-inf");
  } else {
    std::snprintf(buf, sizeof(buf), "%+.1f", *valueDb);
  }
  if (fonts.mono) ImGui::PushFont(fonts.mono);
  const ImVec2 tsz = ImGui::CalcTextSize(buf);
  dl->AddText(ImVec2(cx - tsz.x * 0.5f, p.y),
              (*valueDb > 0.05) ? ThemeColors::SigWarn : ThemeColors::SigGreen, buf);
  if (fonts.mono) ImGui::PopFont();

  if (bottomLabel) {
    if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
    const ImVec2 lsz = ImGui::CalcTextSize(bottomLabel);
    dl->AddText(ImVec2(cx - lsz.x * 0.5f, p.y + totalH - 14.0f), ThemeColors::TextDim, bottomLabel);
    if (fonts.sansSm) ImGui::PopFont();
  }

  ImGui::PopID();
  return changed;
}

bool GeqBandFader(const char* id, double* valueDb, int rangeDb, float width, float height,
                  const char* freqLabel, const FontSet& fonts) {
  if (!valueDb) return false;
  ImGui::PushID(id);
  const double lim = static_cast<double>(rangeDb == 15 ? 15 : 12);
  const float topPad = 14.0f;
  const float botPad = 16.0f;
  const float totalH = height + topPad + botPad;

  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::InvisibleButton("##geqf", ImVec2(width, totalH));
  const bool hovered = ImGui::IsItemHovered();
  const bool active  = ImGui::IsItemActive();
  bool changed = false;

  const float slotTop = p.y + topPad;
  const float slotBot = p.y + topPad + height;
  const float midY    = (slotTop + slotBot) * 0.5f;

  if (hovered && ImGui::IsMouseDoubleClicked(ImGuiMouseButton_Left)) {
    *valueDb = 0.0;
    changed = true;
  } else if (active && ImGui::IsMouseDragging(ImGuiMouseButton_Left, 0.0f)) {
    const float dy = ImGui::GetIO().MouseDelta.y;
    const double sens = ImGui::GetIO().KeyShift ? 0.2 : 1.0;
    *valueDb = std::clamp(*valueDb - (static_cast<double>(dy) / height) * (2.0 * lim) * sens, -lim, lim);
    if (std::abs(*valueDb) < 0.15) *valueDb = 0.0;  // subtle 0 dB center detent
    changed = true;
  } else if (hovered && std::abs(ImGui::GetIO().MouseWheel) > 0.01f) {
    const double step = ImGui::GetIO().KeyShift ? 0.25 : 0.5;
    *valueDb = std::clamp(*valueDb + ImGui::GetIO().MouseWheel * step, -lim, lim);
    changed = true;
  }

  ImDrawList* dl = ImGui::GetWindowDrawList();
  const float cx = p.x + width * 0.5f;

  // Track slot + 0 dB hairline
  dl->AddRectFilled(ImVec2(cx - 2.5f, slotTop), ImVec2(cx + 2.5f, slotBot), ThemeColors::Inset, 1.5f);
  dl->AddLine(ImVec2(p.x + 2.0f, midY), ImVec2(p.x + width - 2.0f, midY), ThemeColors::BorderHi, 1.0f);

  const float frac = static_cast<float>(std::clamp(*valueDb / lim, -1.0, 1.0));
  const float ky   = midY - frac * (height * 0.48f);

  if (std::abs(frac) > 0.005f) {
    const ImU32 fillCol = frac > 0.0f ? ThemeColors::SigGreen : ThemeColors::SigRed;
    dl->AddRectFilled(ImVec2(cx - 2.5f, std::min(midY, ky)),
                      ImVec2(cx + 2.5f, std::max(midY, ky)),
                      WithAlpha(fillCol, 220), 1.0f);
  }

  // Compact slider thumb
  const float tw = std::min(width - 4.0f, 16.0f);
  const float th = 10.0f;
  dl->AddRectFilled(ImVec2(cx - tw * 0.5f, ky - th * 0.5f),
                    ImVec2(cx + tw * 0.5f, ky + th * 0.5f),
                    active ? ThemeColors::SigCyan : (hovered ? ThemeColors::ModuleHeadHi : ThemeColors::Panel3),
                    2.0f);
  dl->AddRect(ImVec2(cx - tw * 0.5f, ky - th * 0.5f),
              ImVec2(cx + tw * 0.5f, ky + th * 0.5f),
              active ? ThemeColors::SigCyan : ThemeColors::BorderHi, 2.0f, 0, 1.0f);

  // Top value when non-zero or hovered
  if (hovered || active || std::abs(*valueDb) >= 0.1) {
    char buf[12];
    std::snprintf(buf, sizeof(buf), "%+.0f", *valueDb);
    if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
    const ImVec2 tsz = ImGui::CalcTextSize(buf);
    dl->AddText(ImVec2(cx - tsz.x * 0.5f, p.y),
                (*valueDb > 0.05) ? ThemeColors::SigGreen : (*valueDb < -0.05 ? ThemeColors::SigRed : ThemeColors::TextDim),
                buf);
    if (fonts.sansSm) ImGui::PopFont();
  }

  if (freqLabel) {
    if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
    const ImVec2 lsz = ImGui::CalcTextSize(freqLabel);
    dl->AddText(ImVec2(cx - lsz.x * 0.5f, slotBot + 3.0f), ThemeColors::TextFaint, freqLabel);
    if (fonts.sansSm) ImGui::PopFont();
  }

  if (hovered || active) {
    ImGui::SetTooltip("%s Hz: %+.1f dB", freqLabel ? freqLabel : "", *valueDb);
  }
  ImGui::PopID();
  return changed;
}

}  // namespace udac::ui
