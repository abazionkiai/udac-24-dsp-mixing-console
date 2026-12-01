#include "views/views.h"

#include <algorithm>
#include <cstdio>

#include "widgets/controls.h"
#include "widgets/fader.h"
#include "widgets/knob.h"
#include "widgets/meter.h"

namespace udac::ui {

void DrawConsoleWorkspace(ConsoleState& st, double nowSec) {
  const float availW = ImGui::GetContentRegionAvail().x;
  const float availH = ImGui::GetContentRegionAvail().y;

  DrawInputTabBar(st, nowSec, availW);
  ImGui::Spacing();

  const float masterH = 250.0f;
  const float topH    = std::max(330.0f, availH - 64.0f - masterH - 18.0f);
  const float chOutW  = 345.0f;
  const float preampW = std::max(420.0f, availW - chOutW - 8.0f);

  DrawUniversalPreamp(st, nowSec, ImVec2(preampW, topH));
  ImGui::SameLine(0, 8.0f);
  DrawChannelOutput(st, nowSec, ImVec2(chOutW, topH));

  ImGui::Spacing();

  // Bottom horizontal Master Section (MAIN + AUX 1..4 + Master Limiter/Gain/Ceiling)
  if (BeginRackModule("##MasterSection", "MASTER & AUX BUS SECTION",
                      "DIRECT IN-PROCESS BUS ENGINE", ImVec2(availW, masterH), st.fonts,
                      ThemeColors::SigGreen)) {
    for (size_t i = 0; i < st.cfg.buses.size() && i < 5; ++i) {
      if (i > 0) ImGui::SameLine(0, 14.0f);
      auto& bus = st.cfg.buses[i];
      ImGui::PushID(static_cast<int>(i));
      ImGui::BeginGroup();
      bool bDirty = false;
      const bool isMain = (bus.id == "MAIN");
      if (ConsoleFader("##bf", &bus.fader, -60.0, 10.0, 0.0, 148.0f, st.fonts,
                       bus.id.c_str(), isMain ? ThemeColors::SigGreen : ThemeColors::SigCyan)) {
        bDirty = true;
      }
      ImGui::SameLine(0, 4.0f);
      const double rms = isMain ? st.meters.masterLv[0] : (i < kMaxBuses ? st.meters.busLv[i][0] : 0.0);
      const double pk  = isMain ? st.meters.masterLv[1] : (i < kMaxBuses ? st.meters.busLv[i][1] : 0.0);
      DrawLevelMeterVertical("##bm", rms, pk, nowSec, 9.0f, 148.0f, st.fonts, 16, isMain);

      if (IlluminatedButton("MUTE", bus.mute, ThemeColors::SigRed, ImVec2(54, 22), &st.fonts)) {
        bus.mute = !bus.mute;
        bDirty = true;
      }
      if (bDirty) st.commitBus(i);
      ImGui::EndGroup();
      ImGui::PopID();
    }

    // Master Output Stage & Limiter Card on the right
    ImGui::SameLine(0, 26.0f);
    ImGui::BeginGroup();
    bool mDirty = false;
    if (st.fonts.sansBold) ImGui::PushFont(st.fonts.sansBold);
    ImGui::TextColored(Col4(ThemeColors::SigGreen), "MASTER LIMITER & OUTPUT STAGE");
    if (st.fonts.sansBold) ImGui::PopFont();
    ImGui::Spacing();

    if (IlluminatedButton(st.cfg.master.limiterOn ? "LIMITER ON" : "LIMITER BYP",
                          st.cfg.master.limiterOn, ThemeColors::SigWarn, ImVec2(110, 26), &st.fonts)) {
      st.cfg.master.limiterOn = !st.cfg.master.limiterOn;
      mDirty = true;
    }
    ImGui::SameLine(0, 8.0f);
    if (IlluminatedButton(st.engine.isRecording() ? "REC STOP" : "REC MAIN",
                          st.engine.isRecording(), ThemeColors::SigRed, ImVec2(94, 26), &st.fonts)) {
      st.toggleRecording();
    }

    ImGui::Spacing();
    if (RotaryKnob("##mst_out", "OUT GAIN", &st.cfg.master.outGain, -40.0, 6.0, -3.0,
                   "%+.1fdB", st.fonts, 46.0f, KnobTaper::Linear, false, ThemeColors::SigGreen)) {
      mDirty = true;
    }
    ImGui::SameLine(0, 12.0f);
    if (RotaryKnob("##mst_ceil", "CEILING", &st.cfg.master.limiterCeiling, -12.0, 0.0, -1.0,
                   "%.1fdB", st.fonts, 46.0f, KnobTaper::Linear, false, ThemeColors::SigWarn)) {
      mDirty = true;
    }
    ImGui::SameLine(0, 14.0f);
    ImGui::BeginGroup();
    DrawStereoMeterBridge("##con_lr", st.meters.masterLR[0], st.meters.masterLR[1],
                          nowSec, 220.0f, 36.0f, st.fonts);
    ImGui::Spacing();
    DrawGainReductionBar("##con_gr", st.meters.masterGr, 220.0f, 20.0f, st.fonts, "LIMITER GR");
    ImGui::EndGroup();

    if (mDirty) st.commitMaster();
    ImGui::EndGroup();
  }
  EndRackModule();
}

}  // namespace udac::ui
