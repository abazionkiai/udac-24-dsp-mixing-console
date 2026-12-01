#include "widgets/meter.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <unordered_map>

#include "state/audio_math.h"

namespace udac::ui {

namespace {
std::unordered_map<ImGuiID, MeterBallistics> g_ballistics;

ImU32 meterZoneColor(float db) {
  if (db >= -2.0f) return ThemeColors::SigRed;
  if (db >= -12.0f) return ThemeColors::MeterYellow;
  return ThemeColors::SigGreen;
}

float dbToMeterNorm(double db) {
  return static_cast<float>(std::clamp((db + 60.0) / 60.0, 0.0, 1.0));
}
}  // namespace

void MeterBallistics::update(double rmsLinear, double peakLinear, double nowSec) {
  const double dt = (lastUpdate > 0.0 && nowSec > lastUpdate)
                        ? std::clamp(nowSec - lastUpdate, 0.0, 0.25)
                        : 0.033;
  lastUpdate = nowSec;

  const double rmsDb  = std::clamp(LinearToDb(rmsLinear), -60.0, 6.0);
  const double peakDb = std::clamp(LinearToDb(peakLinear), -60.0, 6.0);
  const double target = std::max(rmsDb, peakDb - 3.0);

  if (target >= displayDb) {
    displayDb = target;
  } else {
    displayDb = std::max(target, displayDb - 28.0 * dt);
  }

  if (peakDb >= holdDb) {
    holdDb = peakDb;
    holdUntil = nowSec + 0.65;
  } else if (nowSec > holdUntil) {
    holdDb = std::max(displayDb, holdDb - 14.0 * dt);
  }

  if (peakDb >= -0.1) {
    clipUntil = nowSec + 1.5;
  }
}

void DrawLevelMeterVertical(const char* id, double rmsLinear, double peakLinear,
                            double nowSec, float width, float height,
                            const FontSet& fonts, int segments,
                            bool showScale, const char* label) {
  ImGui::PushID(id);
  const ImGuiID key = ImGui::GetID("##mv");
  auto& st = g_ballistics[key];
  st.update(rmsLinear, peakLinear, nowSec);

  const float scaleW = showScale ? 22.0f : 0.0f;
  const float clipH  = 5.0f;
  const float lblH   = label ? 15.0f : 0.0f;
  const ImVec2 totalSz(width + 2.0f + scaleW, height + clipH + 4.0f + lblH);
  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::Dummy(totalSz);

  ImDrawList* dl = ImGui::GetWindowDrawList();
  // Clip LED at top
  const ImU32 clipCol = st.isClipped(nowSec) ? ThemeColors::SigRed : ThemeColors::Well;
  dl->AddRectFilled(p, ImVec2(p.x + width + 2.0f, p.y + clipH), clipCol, 1.5f);

  const float mTop = p.y + clipH + 2.0f;
  const float mBot = mTop + height;
  dl->AddRectFilled(ImVec2(p.x, mTop), ImVec2(p.x + width + 2.0f, mBot), ThemeColors::Well, 2.0f);
  dl->AddRect(ImVec2(p.x, mTop), ImVec2(p.x + width + 2.0f, mBot), ThemeColors::WellBorder, 2.0f, 0, 1.0f);

  const float norm = dbToMeterNorm(st.displayDb);
  const float holdNorm = dbToMeterNorm(st.holdDb);

  if (segments > 0) {
    const float gap = 1.5f;
    const float innerH = height - 4.0f;
    const float segH = (innerH - gap * static_cast<float>(segments - 1)) / static_cast<float>(segments);
    const int lit = static_cast<int>(std::round(norm * static_cast<float>(segments)));
    for (int i = 0; i < segments; ++i) {
      const float frac = static_cast<float>(i + 1) / static_cast<float>(segments);
      const float segDb = -60.0f + frac * 60.0f;
      const float y2 = mBot - 2.0f - static_cast<float>(i) * (segH + gap);
      const float y1 = y2 - segH;
      const ImU32 c = (i < lit) ? meterZoneColor(segDb) : IM_COL32(20, 28, 36, 255);
      dl->AddRectFilled(ImVec2(p.x + 1.5f, y1), ImVec2(p.x + width + 0.5f, y2), c, 1.0f);
    }
  } else {
    const float fillH = norm * (height - 2.0f);
    if (fillH > 0.5f) {
      dl->AddRectFilled(ImVec2(p.x + 1.0f, mBot - 1.0f - fillH),
                        ImVec2(p.x + width + 1.0f, mBot - 1.0f),
                        meterZoneColor(static_cast<float>(st.displayDb)), 1.0f);
    }
  }

  // Peak hold marker line
  if (holdNorm > 0.01f) {
    const float hy = mBot - 1.0f - holdNorm * (height - 2.0f);
    dl->AddLine(ImVec2(p.x + 1.0f, hy), ImVec2(p.x + width + 1.0f, hy),
                meterZoneColor(static_cast<float>(st.holdDb)), 2.0f);
  }

  if (showScale) {
    if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
    static constexpr int kMarks[] = {0, -6, -12, -24, -48};
    for (int db : kMarks) {
      const float mn = dbToMeterNorm(static_cast<double>(db));
      const float y  = mBot - mn * height - 5.0f;
      char buf[8];
      std::snprintf(buf, sizeof(buf), "%d", db);
      dl->AddText(ImVec2(p.x + width + 5.0f, y), ThemeColors::TextFaint, buf);
    }
    if (fonts.sansSm) ImGui::PopFont();
  }

  if (label) {
    if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
    const ImVec2 lsz = ImGui::CalcTextSize(label);
    dl->AddText(ImVec2(p.x + (width + 2.0f - lsz.x) * 0.5f, mBot + 2.0f), ThemeColors::TextFaint, label);
    if (fonts.sansSm) ImGui::PopFont();
  }
  ImGui::PopID();
}

void DrawLevelMeterHorizontalAt(ImDrawList* dl, ImVec2 p, ImGuiID key,
                                double rmsLinear, double peakLinear, double nowSec,
                                float width, float height, int segments) {
  auto& st = g_ballistics[key];
  st.update(rmsLinear, peakLinear, nowSec);

  const float clipW = 5.0f;
  const float barW  = std::max(10.0f, width - clipW - 2.0f);
  dl->AddRectFilled(p, ImVec2(p.x + barW, p.y + height), ThemeColors::Well, 2.0f);
  dl->AddRect(p, ImVec2(p.x + barW, p.y + height), ThemeColors::WellBorder, 2.0f, 0, 1.0f);

  const float norm = dbToMeterNorm(st.displayDb);
  const float holdNorm = dbToMeterNorm(st.holdDb);
  if (segments > 0) {
    const float gap = 1.5f;
    const float innerW = barW - 4.0f;
    const float sw = (innerW - gap * static_cast<float>(segments - 1)) / static_cast<float>(segments);
    const int lit = static_cast<int>(std::round(norm * static_cast<float>(segments)));
    for (int i = 0; i < segments; ++i) {
      const float db = -60.0f + (static_cast<float>(i + 1) / static_cast<float>(segments)) * 60.0f;
      const float x1 = p.x + 2.0f + static_cast<float>(i) * (sw + gap);
      const ImU32 c = (i < lit) ? meterZoneColor(db) : IM_COL32(20, 28, 36, 255);
      dl->AddRectFilled(ImVec2(x1, p.y + 1.5f), ImVec2(x1 + sw, p.y + height - 1.5f), c, 1.0f);
    }
  } else {
    const float fw = norm * (barW - 2.0f);
    if (fw > 0.5f) {
      dl->AddRectFilled(ImVec2(p.x + 1.0f, p.y + 1.0f), ImVec2(p.x + 1.0f + fw, p.y + height - 1.0f),
                        meterZoneColor(static_cast<float>(st.displayDb)), 1.0f);
    }
  }
  if (holdNorm > 0.01f) {
    const float hx = p.x + 1.0f + holdNorm * (barW - 2.0f);
    dl->AddLine(ImVec2(hx, p.y + 1.0f), ImVec2(hx, p.y + height - 1.0f),
                meterZoneColor(static_cast<float>(st.holdDb)), 2.0f);
  }
  dl->AddRectFilled(ImVec2(p.x + barW + 2.0f, p.y), ImVec2(p.x + width, p.y + height),
                    st.isClipped(nowSec) ? ThemeColors::SigRed : ThemeColors::Well, 1.5f);
}

void DrawLevelMeterHorizontal(const char* id, double rmsLinear, double peakLinear,
                              double nowSec, float width, float height, int segments) {
  ImGui::PushID(id);
  const ImGuiID key = ImGui::GetID("##mh");
  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::Dummy(ImVec2(width, height));
  DrawLevelMeterHorizontalAt(ImGui::GetWindowDrawList(), p, key,
                             rmsLinear, peakLinear, nowSec, width, height, segments);
  ImGui::PopID();
}

void DrawStereoMeterBridge(const char* id, const double lvL[2], const double lvR[2],
                           double nowSec, float width, float height, const FontSet& fonts) {
  ImGui::PushID(id);
  const float barH = std::max(8.0f, (height - 6.0f) * 0.5f);
  ImGui::BeginGroup();
  if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
  ImGui::TextColored(Col4(ThemeColors::TextDim), "L");
  ImGui::SameLine(14.0f);
  DrawLevelMeterHorizontal("##L", lvL[0], lvL[1], nowSec, std::max(40.0f, width - 16.0f), barH, 32);
  ImGui::TextColored(Col4(ThemeColors::TextDim), "R");
  ImGui::SameLine(14.0f);
  DrawLevelMeterHorizontal("##R", lvR[0], lvR[1], nowSec, std::max(40.0f, width - 16.0f), barH, 32);
  if (fonts.sansSm) ImGui::PopFont();
  ImGui::EndGroup();
  ImGui::PopID();
}

void DrawGainReductionBar(const char* id, double grDb, float width, float height,
                          const FontSet& fonts, const char* label) {
  ImGui::PushID(id);
  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::Dummy(ImVec2(width, height));
  ImDrawList* dl = ImGui::GetWindowDrawList();
  dl->AddRectFilled(p, ImVec2(p.x + width, p.y + height), ThemeColors::Well, 3.0f);
  dl->AddRect(p, ImVec2(p.x + width, p.y + height), ThemeColors::WellBorder, 3.0f, 0, 1.0f);

  const double absGr = std::clamp(std::abs(grDb), 0.0, 24.0);
  const float frac   = static_cast<float>(absGr / 24.0);
  if (frac > 0.005f) {
    // Gain reduction pulls right-to-left in warning orange/amber
    const float fillW = frac * (width - 2.0f);
    dl->AddRectFilled(ImVec2(p.x + width - 1.0f - fillW, p.y + 1.0f),
                      ImVec2(p.x + width - 1.0f, p.y + height - 1.0f),
                      absGr > 12.0 ? ThemeColors::SigRed : ThemeColors::SigWarn, 2.0f);
  }
  char buf[32];
  if (label) {
    std::snprintf(buf, sizeof(buf), "%s  -%.1f dB", label, absGr);
  } else {
    std::snprintf(buf, sizeof(buf), "GR -%.1f dB", absGr);
  }
  if (fonts.mono) ImGui::PushFont(fonts.mono);
  dl->AddText(ImVec2(p.x + 6.0f, p.y + (height - ImGui::GetTextLineHeight()) * 0.5f),
              ThemeColors::Text, buf);
  if (fonts.mono) ImGui::PopFont();
  ImGui::PopID();
}

}  // namespace udac::ui
