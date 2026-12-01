#include "views/views.h"

#include <algorithm>
#include <cstdio>

#include "state/audio_math.h"
#include "widgets/controls.h"
#include "widgets/dsp_plots.h"
#include "widgets/knob.h"
#include "widgets/meter.h"

namespace udac::ui {

void DrawDynamicsWorkspace(ConsoleState& st, double nowSec) {
  const float availW = ImGui::GetContentRegionAvail().x;
  const float availH = ImGui::GetContentRegionAvail().y;

  // Channel selector chips
  ImGui::BeginChild("##DynSel", ImVec2(availW, 40.0f), ImGuiChildFlags_Borders);
  for (size_t i = 0; i < st.cfg.channels.size(); ++i) {
    if (i > 0) ImGui::SameLine(0, 5);
    const auto& ch = st.cfg.channels[i];
    ImGui::PushID(static_cast<int>(i));
    if (IlluminatedButton(ch.name.c_str(), ch.id == st.selectedChannelId,
                          ch.compOn ? ThemeColors::SigWarn : ThemeColors::SigCyan,
                          ImVec2(88, 24), &st.fonts)) {
      st.selectedChannelId = ch.id;
    }
    ImGui::PopID();
  }
  ImGui::EndChild();
  ImGui::Spacing();

  ChannelParams* ch = st.selectedChannel();
  const int slot = ch ? st.channelIndexById(ch->id) : -1;
  const float topH = 310.0f;
  const float botH = std::max(160.0f, availH - 40.0f - topH - 18.0f);
  const float leftW = availW * 0.62f;
  const float rightW = std::max(300.0f, availW - leftW - 8.0f);

  // Left: Selected Channel Transfer Curve + 6 Compressor Knobs
  if (BeginRackModule("##DynCh", "CHANNEL COMPRESSOR", ch ? ch->name.c_str() : "NONE",
                      ImVec2(leftW, topH), st.fonts, ThemeColors::SigWarn)) {
    if (ch) {
      bool dirty = false;
      const double inLin = (slot >= 0 && slot < static_cast<int>(kMaxChannels)) ? st.meters.chIn[slot][0] : 0.0;
      const double grDb  = (slot >= 0 && slot < static_cast<int>(kMaxChannels)) ? st.meters.chGr[slot] : 0.0;

      DrawDynamicsTransferCanvas("##dyn_tc", ch->comp, LinearToDb(inLin), grDb,
                                 ImVec2(240.0f, 240.0f), st.fonts);
      ImGui::SameLine(0, 14.0f);
      ImGui::BeginGroup();
      const float rw = std::max(180.0f, leftW - 278.0f);
      if (IlluminatedButton(ch->compOn ? "ENGAGED" : "BYPASSED", ch->compOn,
                            ThemeColors::SigWarn, ImVec2(rw, 26), &st.fonts)) {
        ch->compOn = !ch->compOn;
        ch->comp.on = ch->compOn;
        dirty = true;
      }
      ImGui::Spacing();
      DrawGainReductionBar("##dyn_ch_gr", grDb, rw, 22.0f, st.fonts, "GAIN REDUCTION");
      ImGui::Spacing();

      if (RotaryKnob("##dt", "THRESH", &ch->comp.threshold, -50.0, 0.0, -18.0, "%.1fdB", st.fonts,
                     46.0f, KnobTaper::Linear, false, ThemeColors::SigWarn)) dirty = true;
      ImGui::SameLine(0, 12);
      if (RotaryKnob("##dr", "RATIO", &ch->comp.ratio, 1.0, 20.0, 3.0, "%.1f:1", st.fonts,
                     46.0f, KnobTaper::Linear, false, ThemeColors::SigCyan)) dirty = true;
      ImGui::SameLine(0, 12);
      if (RotaryKnob("##dk", "KNEE", &ch->comp.knee, 0.0, 24.0, 6.0, "%.1fdB", st.fonts,
                     46.0f, KnobTaper::Linear, false, ThemeColors::SigCyan)) dirty = true;

      double atkMs = ch->comp.attack * 1000.0;
      double relMs = ch->comp.release * 1000.0;
      if (RotaryKnob("##da", "ATTACK", &atkMs, 0.5, 200.0, 10.0, "%.1fms", st.fonts,
                     46.0f, KnobTaper::Log, false, ThemeColors::SigGreen)) {
        ch->comp.attack = atkMs / 1000.0; dirty = true;
      }
      ImGui::SameLine(0, 12);
      if (RotaryKnob("##dl", "RELEASE", &relMs, 15.0, 1200.0, 180.0, "%.0fms", st.fonts,
                     46.0f, KnobTaper::Log, false, ThemeColors::SigGreen)) {
        ch->comp.release = relMs / 1000.0; dirty = true;
      }
      ImGui::SameLine(0, 12);
      if (RotaryKnob("##dm", "MAKEUP", &ch->comp.makeup, -12.0, 24.0, 0.0, "%+.1fdB", st.fonts,
                     46.0f, KnobTaper::Linear, true, ThemeColors::SigGreen)) dirty = true;

      ImGui::EndGroup();
      if (dirty && slot >= 0) st.commitChannel(static_cast<size_t>(slot));
    }
  }
  EndRackModule();

  ImGui::SameLine(0, 8.0f);

  // Right: Master Limiter Card
  if (BeginRackModule("##DynMstLim", "MASTER BUS LIMITER", "BRICKWALL PROTECTION",
                      ImVec2(rightW, topH), st.fonts, ThemeColors::SigRed)) {
    const float iw = rightW - 18.0f;
    bool mDirty = false;
    if (IlluminatedButton(st.cfg.master.limiterOn ? "LIMITER ARMED" : "LIMITER BYPASSED",
                          st.cfg.master.limiterOn, ThemeColors::SigRed, ImVec2(iw, 28), &st.fonts)) {
      st.cfg.master.limiterOn = !st.cfg.master.limiterOn;
      mDirty = true;
    }
    ImGui::Spacing();
    if (RotaryKnob("##ml_ceil", "CEILING", &st.cfg.master.limiterCeiling, -12.0, 0.0, -1.0,
                   "%.1fdB", st.fonts, 52.0f, KnobTaper::Linear, false, ThemeColors::SigRed)) {
      mDirty = true;
    }
    ImGui::SameLine(0, 16);
    if (RotaryKnob("##ml_out", "OUT GAIN", &st.cfg.master.outGain, -40.0, 6.0, -3.0,
                   "%+.1fdB", st.fonts, 52.0f, KnobTaper::Linear, false, ThemeColors::SigGreen)) {
      mDirty = true;
    }

    ImGui::Spacing();
    DrawGainReductionBar("##ml_gr", st.meters.masterGr, iw, 24.0f, st.fonts, "MASTER GR");
    ImGui::Spacing();
    DrawStereoMeterBridge("##ml_lr", st.meters.masterLR[0], st.meters.masterLR[1],
                          nowSec, iw, 40.0f, st.fonts);
    if (mDirty) st.commitMaster();
  }
  EndRackModule();

  ImGui::Spacing();

  // Bottom: Multi-Channel Gain Reduction Matrix
  if (BeginRackModule("##DynAllGr", "GAIN REDUCTION — ALL COMPRESSORS", "LIVE MULTI-CHANNEL METERING",
                      ImVec2(availW, botH), st.fonts, ThemeColors::SigCyan)) {
    const float iw = availW - 20.0f;
    const int cols = 2;
    const float cw = (iw - 12.0f) / cols;
    for (size_t i = 0; i < st.cfg.channels.size(); ++i) {
      if (i % cols != 0) ImGui::SameLine(0, 12.0f);
      const auto& c = st.cfg.channels[i];
      const double gr = (i < kMaxChannels) ? st.meters.chGr[i] : 0.0;
      char lbl[48];
      std::snprintf(lbl, sizeof(lbl), "CH %zu %s%s", i + 1, c.name.c_str(), c.compOn ? "" : " (BYP)");
      ImGui::PushID(static_cast<int>(i));
      DrawGainReductionBar("##allgr", gr, cw, 20.0f, st.fonts, lbl);
      ImGui::PopID();
    }
  }
  EndRackModule();
}

}  // namespace udac::ui
