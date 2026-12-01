#include "views/views.h"

#include <algorithm>
#include <cstdio>

#include "widgets/controls.h"
#include "widgets/dsp_plots.h"
#include "widgets/knob.h"
#include "widgets/meter.h"

namespace udac::ui {

void DrawAnalyzerWorkspace(ConsoleState& st, double nowSec) {
  static SpectrogramWaterfall s_waterfall;
  static double s_lastWfPush = 0.0;
  if (st.hasSpectrum && st.engine.isRunning() && (nowSec - s_lastWfPush) >= 0.05) {
    s_waterfall.pushSpectrum(st.spectrum);
    s_lastWfPush = nowSec;
  }

  const float availW = ImGui::GetContentRegionAvail().x;
  const float availH = ImGui::GetContentRegionAvail().y;

  // Top Recording & Measurement Action Bar
  ImGui::BeginChild("##RtaTop", ImVec2(availW, 42.0f), ImGuiChildFlags_Borders);
  const bool rec = st.engine.isRecording();
  if (IlluminatedButton(rec ? "REC STOP" : "REC MAIN (32F WAV)", rec,
                        ThemeColors::SigRed, ImVec2(150, 26), &st.fonts)) {
    st.toggleRecording();
  }
  ImGui::SameLine(0, 8);
  if (BezelButton("OPEN RECORDINGS FOLDER", false, ThemeColors::SigCyan, ImVec2(178, 26))) {
    if (st.requestOpenFolder) st.requestOpenFolder(st.db.recordingsDir().string());
  }
  ImGui::SameLine(0, 14);
  if (st.fonts.mono) ImGui::PushFont(st.fonts.mono);
  if (rec) {
    ImGui::TextColored(Col4(ThemeColors::SigRed), "RECORDING: %s", st.lastRecordingPath.c_str());
  } else if (!st.lastRecordingPath.empty()) {
    ImGui::TextColored(Col4(ThemeColors::SigGreen), "LAST SAVED: %s", st.lastRecordingPath.c_str());
  } else {
    ImGui::TextColored(Col4(ThemeColors::TextDim), "FFT 8192-pt (%.2f Hz/bin) · BS.1770-4 True Peak + LUFS",
                       st.spectrum.postBinHz);
  }
  if (st.fonts.mono) ImGui::PopFont();
  ImGui::EndChild();
  ImGui::Spacing();

  const float rightW = 285.0f;
  const float leftW  = std::max(500.0f, availW - rightW - 8.0f);
  const float bodyH  = std::max(440.0f, availH - 52.0f);
  const float rtaH   = bodyH * 0.56f;
  const float wfH    = std::max(140.0f, bodyH - rtaH - 8.0f);

  // Left: RTA + GPU-Texture Spectrogram Waterfall
  ImGui::BeginGroup();
  if (BeginRackModule("##RtaMod", "REAL-TIME SPECTRUM ANALYZER (8192-PT FFT)", "POST-MASTER · PEAK HOLD",
                      ImVec2(leftW, rtaH), st.fonts, ThemeColors::SigGreen)) {
    DrawRtaCanvas("##rta_c", st.spectrum, nowSec, ImVec2(leftW - 18.0f, rtaH - 42.0f), st.fonts);
  }
  EndRackModule();
  ImGui::Spacing();
  s_waterfall.draw("##wf_c", ImVec2(leftW, wfH), st.fonts, st.uploadTexture);
  ImGui::EndGroup();

  ImGui::SameLine(0, 8.0f);

  // Right: Master Meters, Loudness Readouts, Monitor Source & Output Controls
  if (BeginRackModule("##RtaSide", "MASTER METERS & MONITOR", "BS.1770-4",
                      ImVec2(rightW, bodyH), st.fonts, ThemeColors::SigCyan)) {
    const float iw = rightW - 18.0f;
    DrawStereoMeterBridge("##rta_lr", st.meters.masterLR[0], st.meters.masterLR[1],
                          nowSec, iw, 42.0f, st.fonts);
    ImGui::Spacing();
    DrawGainReductionBar("##rta_gr", st.meters.masterGr, iw, 20.0f, st.fonts, "MASTER LIM");
    ImGui::Spacing();

    char rLufs[24], sLufs[24], rTp[24], sTp[24];
    std::snprintf(rLufs, sizeof(rLufs), "%.1f", st.meters.roomLufs);
    std::snprintf(sLufs, sizeof(sLufs), "%.1f", st.meters.streamLufs);
    std::snprintf(rTp, sizeof(rTp), "%.1f dBTP", st.meters.roomTp);
    std::snprintf(sTp, sizeof(sTp), "%.1f dBTP", st.meters.streamTp);

    DrawReadoutWell("ROOM LUFS", rLufs, ThemeColors::SigGreen, st.fonts, (iw - 6.0f) * 0.5f);
    ImGui::SameLine(0, 6);
    DrawReadoutWell("ROOM TP", rTp, ThemeColors::SigCyan, st.fonts, (iw - 6.0f) * 0.5f);
    DrawReadoutWell("STREAM LUFS", sLufs, ThemeColors::SigGreen, st.fonts, (iw - 6.0f) * 0.5f);
    ImGui::SameLine(0, 6);
    DrawReadoutWell("STREAM TP", sTp, ThemeColors::SigCyan, st.fonts, (iw - 6.0f) * 0.5f);

    ImGui::Spacing();
    ImGui::Separator();
    if (st.fonts.sansSm) ImGui::PushFont(st.fonts.sansSm);
    ImGui::TextColored(Col4(ThemeColors::TextDim), "MONITOR SOURCE");
    if (st.fonts.sansSm) ImGui::PopFont();
    static constexpr const char* kMonSrcs[] = {"MAIN", "AUX1", "AUX2", "AUX3", "AUX4", "SUB"};
    for (int i = 0; i < 6; ++i) {
      if (i % 3 != 0) ImGui::SameLine(0, 4);
      if (IlluminatedButton(kMonSrcs[i], st.cfg.master.monitorSource == kMonSrcs[i],
                            ThemeColors::SigCyan, ImVec2((iw - 8.0f) / 3.0f, 24), &st.fonts)) {
        st.setMonitorSource(kMonSrcs[i]);
      }
    }

    ImGui::Spacing();
    bool mDirty = false;
    if (RotaryKnob("##rta_out", "OUT GAIN", &st.cfg.master.outGain, -40.0, 6.0, -3.0,
                   "%+.1fdB", st.fonts, 48.0f, KnobTaper::Linear, false, ThemeColors::SigGreen)) {
      mDirty = true;
    }
    ImGui::SameLine(0, 14);
    if (IlluminatedButton(st.cfg.master.limiterOn ? "LIM ON" : "LIM BYP",
                          st.cfg.master.limiterOn, ThemeColors::SigWarn, ImVec2(90, 28), &st.fonts)) {
      st.cfg.master.limiterOn = !st.cfg.master.limiterOn;
      mDirty = true;
    }
    if (mDirty) st.commitMaster();
  }
  EndRackModule();
}

}  // namespace udac::ui
