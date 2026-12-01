#include "widgets/dsp_plots.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>

#include "state/audio_math.h"

namespace udac::ui {

namespace {

void drawLogFreqGrid(ImDrawList* dl, ImVec2 p, ImVec2 sz, double dbRange, const FontSet& fonts) {
  dl->AddRectFilled(p, ImVec2(p.x + sz.x, p.y + sz.y), ThemeColors::Well, 5.0f);
  dl->AddRect(p, ImVec2(p.x + sz.x, p.y + sz.y), ThemeColors::WellBorder, 5.0f, 0, 1.0f);

  static constexpr double kFreqTicks[] = {
      30, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 16000
  };
  static constexpr const char* kFreqNames[] = {
      "30", "50", "100", "200", "500", "1k", "2k", "5k", "10k", "16k"
  };

  if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
  for (size_t i = 0; i < 10; ++i) {
    const float x = p.x + FreqToLogNorm(kFreqTicks[i], 20.0, 20000.0) * sz.x;
    dl->AddLine(ImVec2(x, p.y + 1), ImVec2(x, p.y + sz.y - 1), IM_COL32(34, 44, 56, 170), 1.0f);
    dl->AddText(ImVec2(x + 2.0f, p.y + sz.y - 13.0f), ThemeColors::TextFaint, kFreqNames[i]);
  }

  const int step = dbRange > 15.0 ? 6 : 3;
  for (int db = -static_cast<int>(dbRange); db <= static_cast<int>(dbRange); db += step) {
    const float n = 0.5f - static_cast<float>(db / (2.0 * dbRange));
    const float y = p.y + n * sz.y;
    const bool zero = (db == 0);
    dl->AddLine(ImVec2(p.x + 1, y), ImVec2(p.x + sz.x - 1, y),
                zero ? ThemeColors::BorderHi : IM_COL32(32, 42, 54, 150),
                zero ? 1.3f : 1.0f);
    if (db != -static_cast<int>(dbRange) && db != static_cast<int>(dbRange)) {
      char buf[12];
      std::snprintf(buf, sizeof(buf), "%+d", db);
      dl->AddText(ImVec2(p.x + 4.0f, y - 6.0f), ThemeColors::TextFaint, buf);
    }
  }
  if (fonts.sansSm) ImGui::PopFont();
}

void drawSpectrumUnderlay(ImDrawList* dl, ImVec2 p, ImVec2 sz, const SpectrumPod* spec) {
  if (!spec || spec->postBins < 16 || spec->postBinHz <= 0.0) return;
  constexpr int kSteps = 128;
  ImVec2 prev{};
  for (int i = 0; i < kSteps; ++i) {
    const float frac = static_cast<float>(i) / static_cast<float>(kSteps - 1);
    const double hz = LogNormToFreq(frac, 20.0, 20000.0);
    const size_t bin = std::clamp<size_t>(
        static_cast<size_t>(std::round(hz / spec->postBinHz)), 1, spec->postBins - 1);
    const float magNorm = static_cast<float>(spec->post[bin]) / 255.0f;
    const float x = p.x + frac * sz.x;
    const float y = p.y + sz.y - magNorm * (sz.y * 0.85f);
    if (i > 0) {
      dl->AddQuadFilled(ImVec2(prev.x, p.y + sz.y - 1.0f), prev, ImVec2(x, y),
                        ImVec2(x, p.y + sz.y - 1.0f), IM_COL32(53, 214, 224, 28));
      dl->AddLine(prev, ImVec2(x, y), IM_COL32(53, 214, 224, 90), 1.0f);
    }
    prev = ImVec2(x, y);
  }
}

void colormapThermal(uint8_t v, uint8_t out[4]) {
  // Deep navy -> cyan -> signal green -> yellow -> red
  const float t = static_cast<float>(v) / 255.0f;
  float r = 0, g = 0, b = 0;
  if (t < 0.25f) {
    const float u = t / 0.25f;
    r = 10.0f + u * 8.0f;
    g = 15.0f + u * 45.0f;
    b = 22.0f + u * 70.0f;
  } else if (t < 0.55f) {
    const float u = (t - 0.25f) / 0.30f;
    r = 18.0f + u * 64.0f;
    g = 60.0f + u * 157.0f;
    b = 92.0f - u * 40.0f;
  } else if (t < 0.82f) {
    const float u = (t - 0.55f) / 0.27f;
    r = 82.0f + u * 163.0f;
    g = 217.0f - u * 20.0f;
    b = 52.0f - u * 28.0f;
  } else {
    const float u = (t - 0.82f) / 0.18f;
    r = 245.0f - u * 16.0f;
    g = 197.0f - u * 125.0f;
    b = 24.0f + u * 53.0f;
  }
  out[0] = static_cast<uint8_t>(std::clamp(r, 0.0f, 255.0f));
  out[1] = static_cast<uint8_t>(std::clamp(g, 0.0f, 255.0f));
  out[2] = static_cast<uint8_t>(std::clamp(b, 0.0f, 255.0f));
  out[3] = 255;
}

}  // namespace

bool DrawPeqResponseCanvas(const char* id, ChannelParams& ch, const SpectrumPod* spec,
                           double sampleRate, ImVec2 size, const FontSet& fonts,
                           int* selectedBand) {
  ImGui::PushID(id);
  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::InvisibleButton("##peq_canvas", size);
  const bool hovered = ImGui::IsItemHovered();
  bool changed = false;

  ImDrawList* dl = ImGui::GetWindowDrawList();
  dl->PushClipRect(p, ImVec2(p.x + size.x, p.y + size.y), true);

  constexpr double kRangeDb = 18.0;
  drawLogFreqGrid(dl, p, size, kRangeDb, fonts);
  drawSpectrumUnderlay(dl, p, size, spec);

  // Sample combined response across 180 log-spaced pixels
  constexpr int kPts = 180;
  const float midY = p.y + size.y * 0.5f;
  ImVec2 prev{};
  for (int i = 0; i < kPts; ++i) {
    const float frac = static_cast<float>(i) / static_cast<float>(kPts - 1);
    const double hz  = LogNormToFreq(frac, 20.0, 20000.0);
    const double db  = std::clamp(EvaluatePeqMagnitudeDb(ch, hz, sampleRate), -kRangeDb, kRangeDb);
    const float x = p.x + frac * size.x;
    const float y = p.y + (0.5f - static_cast<float>(db / (2.0 * kRangeDb))) * size.y;
    const ImVec2 cur(x, y);
    if (i > 0) {
      const ImU32 fillCol = (db >= 0.0) ? IM_COL32(82, 217, 53, 38) : IM_COL32(229, 72, 77, 36);
      dl->AddQuadFilled(ImVec2(prev.x, midY), prev, cur, ImVec2(cur.x, midY), fillCol);
      dl->AddLine(prev, cur, ch.peqOn ? ThemeColors::SigCyan : ThemeColors::TextFaint, 2.0f);
    }
    prev = cur;
  }

  // Interactive handles for all 8 PEQ bands
  static int s_dragBand = -1;
  static ImGuiID s_dragOwner = 0;
  const ImGuiID myId = ImGui::GetID("##peq_canvas");
  const ImVec2 mouse = ImGui::GetIO().MousePos;

  if (hovered && ImGui::IsMouseClicked(ImGuiMouseButton_Left)) {
    float bestDist = 18.0f;
    int bestIdx = -1;
    for (int i = 0; i < static_cast<int>(kMaxPeqBands); ++i) {
      const auto& b = ch.peqBands[static_cast<size_t>(i)];
      const float bx = p.x + FreqToLogNorm(b.freq, 20.0, 20000.0) * size.x;
      const float by = p.y + (0.5f - static_cast<float>(b.gain / (2.0 * kRangeDb))) * size.y;
      const float d  = std::hypot(mouse.x - bx, mouse.y - by);
      if (d < bestDist) { bestDist = d; bestIdx = i; }
    }
    if (bestIdx >= 0) {
      s_dragBand = bestIdx;
      s_dragOwner = myId;
      if (selectedBand) *selectedBand = bestIdx;
      if (!ch.peqBands[static_cast<size_t>(bestIdx)].on) {
        ch.peqBands[static_cast<size_t>(bestIdx)].on = true;
        changed = true;
      }
    }
  }
  if (!ImGui::IsMouseDown(ImGuiMouseButton_Left) && s_dragOwner == myId) {
    s_dragBand = -1;
    s_dragOwner = 0;
  }
  if (s_dragOwner == myId && s_dragBand >= 0 && s_dragBand < static_cast<int>(kMaxPeqBands)) {
    auto& b = ch.peqBands[static_cast<size_t>(s_dragBand)];
    const float fx = std::clamp((mouse.x - p.x) / size.x, 0.0f, 1.0f);
    const float fy = std::clamp((mouse.y - p.y) / size.y, 0.0f, 1.0f);
    b.freq = std::clamp(LogNormToFreq(fx, 20.0, 20000.0), 20.0, 20000.0);
    b.gain = std::clamp((0.5 - static_cast<double>(fy)) * 2.0 * kRangeDb, -kRangeDb, kRangeDb);
    if (std::abs(ImGui::GetIO().MouseWheel) > 0.01f) {
      b.q = std::clamp(b.q + ImGui::GetIO().MouseWheel * 0.35, 0.3, 12.0);
    }
    changed = true;
  }

  for (int i = 0; i < static_cast<int>(kMaxPeqBands); ++i) {
    const auto& b = ch.peqBands[static_cast<size_t>(i)];
    const float bx = p.x + FreqToLogNorm(b.freq, 20.0, 20000.0) * size.x;
    const float by = p.y + (0.5f - static_cast<float>(b.gain / (2.0 * kRangeDb))) * size.y;
    const bool sel = (selectedBand && *selectedBand == i) || (s_dragOwner == myId && s_dragBand == i);
    const ImU32 col = b.on ? (sel ? ThemeColors::SigGreen : ThemeColors::SigCyan) : ThemeColors::TextFaint;
    dl->AddCircleFilled(ImVec2(bx, by), sel ? 8.0f : 6.5f, WithAlpha(col, b.on ? 210 : 80), 16);
    dl->AddCircle(ImVec2(bx, by), sel ? 8.0f : 6.5f, ThemeColors::Text, 16, sel ? 1.5f : 1.0f);
    char nbuf[4];
    std::snprintf(nbuf, sizeof(nbuf), "%d", i + 1);
    if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
    const ImVec2 tsz = ImGui::CalcTextSize(nbuf);
    dl->AddText(ImVec2(bx - tsz.x * 0.5f, by - tsz.y * 0.5f), ThemeColors::BgChassis, nbuf);
    if (fonts.sansSm) ImGui::PopFont();
  }

  dl->PopClipRect();
  ImGui::PopID();
  return changed;
}

bool DrawGeqResponseCanvas(const char* id, GeqCfg& geq, const SpectrumPod* spec,
                           double sampleRate, ImVec2 size, const FontSet& fonts) {
  ImGui::PushID(id);
  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::InvisibleButton("##geq_canvas", size);
  const bool hovered = ImGui::IsItemHovered();
  const bool active  = ImGui::IsItemActive();
  bool changed = false;

  const double lim = static_cast<double>(geq.range == 15 ? 15 : 12);
  ImDrawList* dl = ImGui::GetWindowDrawList();
  dl->PushClipRect(p, ImVec2(p.x + size.x, p.y + size.y), true);

  drawLogFreqGrid(dl, p, size, lim, fonts);
  drawSpectrumUnderlay(dl, p, size, spec);

  // Dragging across the canvas paints the nearest 31-band ISO node directly
  if (active && ImGui::IsMouseDown(ImGuiMouseButton_Left)) {
    const ImVec2 m = ImGui::GetIO().MousePos;
    const float fx = std::clamp((m.x - p.x) / size.x, 0.0f, 1.0f);
    const double hz = LogNormToFreq(fx, 20.0, 20000.0);
    size_t best = 0;
    double bestDiff = 1e9;
    for (size_t i = 0; i < 31; ++i) {
      const double diff = std::abs(std::log(hz / kGeqFreqs[i]));
      if (diff < bestDiff) { bestDiff = diff; best = i; }
    }
    const float fy = std::clamp((m.y - p.y) / size.y, 0.0f, 1.0f);
    double db = (0.5 - static_cast<double>(fy)) * 2.0 * lim;
    if (std::abs(db) < 0.25) db = 0.0;
    geq.bands[best] = std::clamp(db, -lim, lim);
    changed = true;
  }

  // Draw response curve
  constexpr int kPts = 180;
  const float midY = p.y + size.y * 0.5f;
  ImVec2 prev{};
  for (int i = 0; i < kPts; ++i) {
    const float frac = static_cast<float>(i) / static_cast<float>(kPts - 1);
    const double hz  = LogNormToFreq(frac, 20.0, 20000.0);
    const double db  = std::clamp(EvaluateGeqMagnitudeDb(geq, hz, sampleRate), -lim, lim);
    const float x = p.x + frac * size.x;
    const float y = p.y + (0.5f - static_cast<float>(db / (2.0 * lim))) * size.y;
    const ImVec2 cur(x, y);
    if (i > 0) {
      const ImU32 fill = (db >= 0.0) ? IM_COL32(82, 217, 53, 36) : IM_COL32(229, 72, 77, 36);
      dl->AddQuadFilled(ImVec2(prev.x, midY), prev, cur, ImVec2(cur.x, midY), fill);
      dl->AddLine(prev, cur, geq.bypass ? ThemeColors::TextFaint : ThemeColors::SigGreen, 2.0f);
    }
    prev = cur;
  }

  // 31 band dots
  for (size_t i = 0; i < 31; ++i) {
    const float x = p.x + FreqToLogNorm(kGeqFreqs[i], 20.0, 20000.0) * size.x;
    const float y = p.y + (0.5f - static_cast<float>(geq.bands[i] / (2.0 * lim))) * size.y;
    const bool nz = std::abs(geq.bands[i]) >= 0.1;
    dl->AddCircleFilled(ImVec2(x, y), nz ? 3.5f : 2.2f,
                        nz ? (geq.bands[i] > 0.0 ? ThemeColors::SigGreen : ThemeColors::SigRed)
                           : ThemeColors::TextFaint, 10);
  }

  if (hovered) {
    const ImVec2 m = ImGui::GetIO().MousePos;
    const double hz = LogNormToFreq(std::clamp((m.x - p.x) / size.x, 0.0f, 1.0f), 20.0, 20000.0);
    const double db = (0.5 - std::clamp((m.y - p.y) / size.y, 0.0f, 1.0f)) * 2.0 * lim;
    dl->AddLine(ImVec2(m.x, p.y), ImVec2(m.x, p.y + size.y), IM_COL32(255, 255, 255, 45), 1.0f);
    char tip[32];
    if (hz >= 1000.0) std::snprintf(tip, sizeof(tip), "%.2f kHz  %+.1f dB", hz / 1000.0, db);
    else              std::snprintf(tip, sizeof(tip), "%.0f Hz  %+.1f dB", hz, db);
    if (fonts.mono) ImGui::PushFont(fonts.mono);
    dl->AddText(ImVec2(p.x + size.x - 132.0f, p.y + 6.0f), ThemeColors::SigCyan, tip);
    if (fonts.mono) ImGui::PopFont();
  }

  dl->PopClipRect();
  ImGui::PopID();
  return changed;
}

void DrawDynamicsTransferCanvas(const char* id, const CompState& comp, double liveInDb,
                                double grDb, ImVec2 size, const FontSet& fonts) {
  ImGui::PushID(id);
  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::Dummy(size);
  ImDrawList* dl = ImGui::GetWindowDrawList();
  dl->AddRectFilled(p, ImVec2(p.x + size.x, p.y + size.y), ThemeColors::Well, 5.0f);
  dl->AddRect(p, ImVec2(p.x + size.x, p.y + size.y), ThemeColors::WellBorder, 5.0f, 0, 1.0f);

  auto toX = [&](double db) { return p.x + static_cast<float>(std::clamp((db + 60.0) / 60.0, 0.0, 1.0)) * size.x; };
  auto toY = [&](double db) { return p.y + size.y - static_cast<float>(std::clamp((db + 60.0) / 60.0, 0.0, 1.0)) * size.y; };

  // Grid every 12 dB
  for (int db = -48; db <= -12; db += 12) {
    const float gx = toX(db);
    const float gy = toY(db);
    dl->AddLine(ImVec2(gx, p.y), ImVec2(gx, p.y + size.y), IM_COL32(34, 44, 56, 150), 1.0f);
    dl->AddLine(ImVec2(p.x, gy), ImVec2(p.x + size.x, gy), IM_COL32(34, 44, 56, 150), 1.0f);
  }
  // Unity 1:1 line
  dl->AddLine(ImVec2(p.x, p.y + size.y), ImVec2(p.x + size.x, p.y), ThemeColors::TextFaint, 1.0f);

  // Threshold crosshair
  const float tx = toX(comp.threshold);
  dl->AddLine(ImVec2(tx, p.y), ImVec2(tx, p.y + size.y), WithAlpha(ThemeColors::SigWarn, 140), 1.0f);

  // Transfer curve
  constexpr int kSteps = 80;
  ImVec2 prev{};
  for (int i = 0; i <= kSteps; ++i) {
    const double inDb  = -60.0 + (static_cast<double>(i) / kSteps) * 60.0;
    const double outDb = EvaluateCompTransferDb(comp, inDb);
    const ImVec2 cur(toX(inDb), toY(outDb));
    if (i > 0) dl->AddLine(prev, cur, comp.on ? ThemeColors::SigCyan : ThemeColors::TextDim, 2.2f);
    prev = cur;
  }

  // Live signal dot
  const double clampedIn = std::clamp(liveInDb, -60.0, 0.0);
  const double liveOut   = EvaluateCompTransferDb(comp, clampedIn);
  const ImVec2 dot(toX(clampedIn), toY(liveOut));
  dl->AddCircleFilled(dot, 6.0f, WithAlpha(ThemeColors::SigGreen, 70), 16);
  dl->AddCircleFilled(dot, 3.8f, ThemeColors::Text, 16);

  char buf[48];
  std::snprintf(buf, sizeof(buf), "THR %.1f dB | %.1f:1 | GR -%.1f dB",
                comp.threshold, comp.ratio, std::abs(grDb));
  if (fonts.mono) ImGui::PushFont(fonts.mono);
  dl->AddText(ImVec2(p.x + 8.0f, p.y + 6.0f), ThemeColors::SigGreen, buf);
  if (fonts.mono) ImGui::PopFont();
  ImGui::PopID();
}

void DrawRtaCanvas(const char* id, const SpectrumPod& spec, double nowSec,
                   ImVec2 size, const FontSet& fonts) {
  ImGui::PushID(id);
  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::Dummy(size);
  ImDrawList* dl = ImGui::GetWindowDrawList();
  dl->PushClipRect(p, ImVec2(p.x + size.x, p.y + size.y), true);

  dl->AddRectFilled(p, ImVec2(p.x + size.x, p.y + size.y), ThemeColors::Well, 5.0f);
  dl->AddRect(p, ImVec2(p.x + size.x, p.y + size.y), ThemeColors::WellBorder, 5.0f, 0, 1.0f);

  // Horizontal dB lines (-80, -60, -40, -20, -6)
  static constexpr int kDbLines[] = {-80, -60, -40, -20, -6};
  if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
  for (int db : kDbLines) {
    const float y = p.y + static_cast<float>(-db / 100.0) * size.y;
    dl->AddLine(ImVec2(p.x, y), ImVec2(p.x + size.x, y), IM_COL32(34, 44, 56, 150), 1.0f);
    char b[8]; std::snprintf(b, sizeof(b), "%d", db);
    dl->AddText(ImVec2(p.x + 4.0f, y - 6.0f), ThemeColors::TextFaint, b);
  }
  static constexpr double kF[] = {50, 100, 200, 500, 1000, 2000, 5000, 10000, 16000};
  static constexpr const char* kFL[] = {"50", "100", "200", "500", "1k", "2k", "5k", "10k", "16k"};
  for (size_t i = 0; i < 9; ++i) {
    const float x = p.x + FreqToLogNorm(kF[i], 20.0, 20000.0) * size.x;
    dl->AddLine(ImVec2(x, p.y), ImVec2(x, p.y + size.y), IM_COL32(34, 44, 56, 150), 1.0f);
    dl->AddText(ImVec2(x + 2.0f, p.y + size.y - 13.0f), ThemeColors::TextFaint, kFL[i]);
  }
  if (fonts.sansSm) ImGui::PopFont();

  constexpr int kBars = 128;
  static std::array<float, kBars> s_peaks{};
  static double s_lastT = 0.0;
  const float dt = (s_lastT > 0.0 && nowSec > s_lastT)
                       ? static_cast<float>(std::clamp(nowSec - s_lastT, 0.0, 0.25))
                       : 0.033f;
  s_lastT = nowSec;

  if (spec.postBins >= 16 && spec.postBinHz > 0.0) {
    const float bw = (size.x - 4.0f) / static_cast<float>(kBars);
    ImVec2 prevPeak{};
    for (int i = 0; i < kBars; ++i) {
      const float f0 = static_cast<float>(i) / static_cast<float>(kBars);
      const float f1 = static_cast<float>(i + 1) / static_cast<float>(kBars);
      const double hz0 = LogNormToFreq(f0, 20.0, 20000.0);
      const double hz1 = LogNormToFreq(f1, 20.0, 20000.0);
      const size_t b0 = std::clamp<size_t>(static_cast<size_t>(hz0 / spec.postBinHz), 1, spec.postBins - 1);
      const size_t b1 = std::clamp<size_t>(static_cast<size_t>(std::ceil(hz1 / spec.postBinHz)), b0, spec.postBins - 1);
      uint8_t maxV = 0;
      for (size_t b = b0; b <= b1; ++b) maxV = std::max(maxV, spec.post[b]);
      const float norm = static_cast<float>(maxV) / 255.0f;

      if (norm >= s_peaks[static_cast<size_t>(i)]) {
        s_peaks[static_cast<size_t>(i)] = norm;
      } else {
        s_peaks[static_cast<size_t>(i)] = std::max(norm, s_peaks[static_cast<size_t>(i)] - 0.14f * dt);
      }

      const float x1 = p.x + 2.0f + static_cast<float>(i) * bw;
      const float x2 = std::max(x1 + 1.0f, x1 + bw - 1.0f);
      const float y  = p.y + size.y - 16.0f - norm * (size.y - 22.0f);
      const ImU32 col = (norm > 0.90f) ? ThemeColors::SigRed
                        : (norm > 0.72f) ? ThemeColors::MeterYellow
                        : ThemeColors::SigGreen;
      if (norm > 0.01f) {
        dl->AddRectFilled(ImVec2(x1, y), ImVec2(x2, p.y + size.y - 16.0f), WithAlpha(col, 215), 1.0f);
      }

      const float py = p.y + size.y - 16.0f - s_peaks[static_cast<size_t>(i)] * (size.y - 22.0f);
      const ImVec2 curPeak((x1 + x2) * 0.5f, py);
      if (i > 0) dl->AddLine(prevPeak, curPeak, WithAlpha(ThemeColors::MeterYellow, 200), 1.2f);
      prevPeak = curPeak;
    }
  }

  dl->PopClipRect();
  ImGui::PopID();
}

SpectrogramWaterfall::SpectrogramWaterfall() {
  for (size_t i = 0; i < pixels_.size(); i += 4) {
    pixels_[i + 0] = 10;
    pixels_[i + 1] = 15;
    pixels_[i + 2] = 22;
    pixels_[i + 3] = 255;
  }
}

void SpectrogramWaterfall::pushSpectrum(const SpectrumPod& spec) {
  if (spec.postBins < 16 || spec.postBinHz <= 0.0) return;
  // Shift image down by 1 row (newest spectrum at top)
  const size_t rowBytes = static_cast<size_t>(kWidth) * 4;
  std::memmove(pixels_.data() + rowBytes, pixels_.data(), rowBytes * static_cast<size_t>(kHeight - 1));
  for (int x = 0; x < kWidth; ++x) {
    const float f = static_cast<float>(x) / static_cast<float>(kWidth - 1);
    const double hz = LogNormToFreq(f, 20.0, 20000.0);
    const size_t bin = std::clamp<size_t>(
        static_cast<size_t>(std::round(hz / spec.postBinHz)), 1, spec.postBins - 1);
    colormapThermal(spec.post[bin], &pixels_[static_cast<size_t>(x) * 4]);
  }
  dirty_ = true;
}

void SpectrogramWaterfall::draw(
    const char* id, ImVec2 size, const FontSet& fonts,
    const std::function<ImTextureID(uint32_t, int, int, const uint8_t*)>& uploader) {
  ImGui::PushID(id);
  const ImVec2 p = ImGui::GetCursorScreenPos();
  ImGui::Dummy(size);
  ImDrawList* dl = ImGui::GetWindowDrawList();
  dl->AddRectFilled(p, ImVec2(p.x + size.x, p.y + size.y), ThemeColors::Well, 5.0f);
  if (uploader) {
    const ImTextureID tex = uploader(0, kWidth, kHeight, pixels_.data());
    dirty_ = false;
    if (tex != 0) {
      dl->AddImage(tex, ImVec2(p.x + 1.0f, p.y + 1.0f),
                   ImVec2(p.x + size.x - 1.0f, p.y + size.y - 1.0f));
    }
  }
  dl->AddRect(p, ImVec2(p.x + size.x, p.y + size.y), ThemeColors::WellBorder, 5.0f, 0, 1.0f);
  if (fonts.sansSm) ImGui::PushFont(fonts.sansSm);
  dl->AddText(ImVec2(p.x + 8.0f, p.y + 5.0f), ThemeColors::TextDim, "WATERFALL SPECTROGRAM (20 Hz - 20 kHz)");
  if (fonts.sansSm) ImGui::PopFont();
  ImGui::PopID();
}

}  // namespace udac::ui
