#include "widgets/knob.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

#include "state/audio_math.h"

namespace udac::ui {

namespace {
constexpr float kPi = 3.14159265358979323846f;
}  // namespace

bool RotaryKnob(const char* id, const char* label, double* value,
                double minVal, double maxVal, double defaultVal,
                const char* valueFmt, const FontSet& fonts,
                float diameter, KnobTaper taper, bool bipolar, ImU32 arcColor) {
  if (!value) return false;
  ImGui::PushID(id);

  auto toNorm = [&](double v) -> float {
    if (taper == KnobTaper::Log && minVal > 0.0 && maxVal > minVal) {
      return FreqToLogNorm(v, minVal, maxVal);
    }
    return static_cast<float>(std::clamp((v - minVal) / std::max(1e-9, maxVal - minVal), 0.0, 1.0));
  };
  auto fromNorm = [&](float n) -> double {
    n = std::clamp(n, 0.0f, 1.0f);
    if (taper == KnobTaper::Log && minVal > 0.0 && maxVal > minVal) {
      return LogNormToFreq(n, minVal, maxVal);
    }
    return minVal + static_cast<double>(n) * (maxVal - minVal);
  };

  const float boxW = std::max(diameter + 14.0f, 54.0f);
  const float boxH = diameter + 28.0f;
  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::InvisibleButton("##knob", ImVec2(boxW, boxH));
  const bool hovered = ImGui::IsItemHovered();
  const bool active  = ImGui::IsItemActive();
  bool changed = false;

  if (hovered && ImGui::IsMouseDoubleClicked(ImGuiMouseButton_Left)) {
    *value = defaultVal;
    changed = true;
  } else if (active && ImGui::IsMouseDragging(ImGuiMouseButton_Left, 0.0f)) {
    const float dy = ImGui::GetIO().MouseDelta.y;
    const float sens = ImGui::GetIO().KeyShift ? 0.0012f : 0.0055f;
    float n = std::clamp(toNorm(*value) - dy * sens, 0.0f, 1.0f);
    *value = fromNorm(n);
    changed = true;
  } else if (hovered && std::abs(ImGui::GetIO().MouseWheel) > 0.01f) {
    const float step = ImGui::GetIO().KeyShift ? 0.005f : 0.025f;
    float n = std::clamp(toNorm(*value) + ImGui::GetIO().MouseWheel * step, 0.0f, 1.0f);
    *value = fromNorm(n);
    changed = true;
  }

  ImDrawList* dl = ImGui::GetWindowDrawList();
  const float r  = diameter * 0.5f;
  const ImVec2 c(p.x + boxW * 0.5f, p.y + r + 2.0f);

  const float startAng = kPi * 0.75f;  // 135 deg
  const float endAng   = kPi * 2.25f;  // 405 deg (270 deg sweep)
  const float norm     = toNorm(*value);
  const float valAng   = startAng + norm * (endAng - startAng);

  // Background track arc
  dl->PathArcTo(c, r - 1.5f, startAng, endAng, 32);
  dl->PathStroke(ThemeColors::Well, 0, 3.0f);

  // Active value arc (bipolar radiates from 12 o'clock)
  if (bipolar) {
    const float midAng = (startAng + endAng) * 0.5f;
    const float a0 = std::min(midAng, valAng);
    const float a1 = std::max(midAng, valAng);
    if (a1 - a0 > 0.02f) {
      dl->PathArcTo(c, r - 1.5f, a0, a1, 24);
      dl->PathStroke(arcColor, 0, 3.2f);
    }
  } else if (norm > 0.005f) {
    dl->PathArcTo(c, r - 1.5f, startAng, valAng, 28);
    dl->PathStroke(arcColor, 0, 3.2f);
  }

  // Knurled metallic dial body
  const float innerR = r - 5.5f;
  dl->AddCircleFilled(c, innerR, ThemeColors::Panel2, 28);
  dl->AddCircle(c, innerR, active ? arcColor : (hovered ? ThemeColors::BorderHi : ThemeColors::Border),
                28, 1.2f);

  // Pointer hairline
  const ImVec2 p0(c.x + std::cos(valAng) * (innerR * 0.25f), c.y + std::sin(valAng) * (innerR * 0.25f));
  const ImVec2 p1(c.x + std::cos(valAng) * (innerR * 0.85f), c.y + std::sin(valAng) * (innerR * 0.85f));
  dl->AddLine(p0, p1, active ? arcColor : ThemeColors::Text, 2.0f);

  // Value readout
  char valBuf[32];
  std::snprintf(valBuf, sizeof(valBuf), valueFmt, *value);
  if (fonts.mono) ImGui::PushFont(fonts.mono);
  const ImVec2 vsz = ImGui::CalcTextSize(valBuf);
  dl->AddText(ImVec2(c.x - vsz.x * 0.5f, p.y + diameter + 2.0f),
              active ? arcColor : ThemeColors::Text, valBuf);
  if (fonts.mono) ImGui::PopFont();

  // Bottom uppercase micro-label
  if (label && label[0]) {
    if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
    const ImVec2 lsz = ImGui::CalcTextSize(label);
    dl->AddText(ImVec2(c.x - lsz.x * 0.5f, p.y + diameter + 15.0f), ThemeColors::TextFaint, label);
    if (fonts.sansSm) ImGui::PopFont();
  }

  ImGui::PopID();
  return changed;
}

}  // namespace udac::ui
