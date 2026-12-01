#include "views/views.h"

#include <algorithm>
#include <cstdio>

#include "state/audio_math.h"
#include "widgets/controls.h"
#include "widgets/meter.h"

namespace udac::ui {

void DrawOverviewWorkspace(ConsoleState& st, double nowSec) {
  const float availW = ImGui::GetContentRegionAvail().x;

  // Offline banner if engine stopped
  if (!st.engine.isRunning()) {
    ImGui::PushStyleColor(ImGuiCol_ChildBg, IM_COL32(48, 28, 12, 255));
    ImGui::BeginChild("##OffBanner", ImVec2(availW, 34.0f), ImGuiChildFlags_Borders);
    ImGui::TextColored(Col4(ThemeColors::SigWarn),
                       "AUDIO ENGINE STOPPED — Click START ENGINE or choose a WASAPI/Virtual device in Devices.");
    ImGui::SameLine(availW - 140.0f);
    if (IlluminatedButton("START NOW", false, ThemeColors::SigGreen, ImVec2(120, 22), &st.fonts)) {
      st.toggleEngine();
    }
    ImGui::EndChild();
    ImGui::PopStyleColor();
    ImGui::Spacing();
  }

  DrawInputTabBar(st, nowSec, availW);
  ImGui::Spacing();

  // Middle row: UniversalPreamp + ChannelOutput + Right Telemetry/Scene Rack
  const float rackW   = 295.0f;
  const float chOutW  = 315.0f;
  const float preampW = std::max(380.0f, availW - rackW - chOutW - 16.0f);
  const float midH    = 360.0f;

  DrawUniversalPreamp(st, nowSec, ImVec2(preampW, midH));
  ImGui::SameLine(0, 8.0f);
  DrawChannelOutput(st, nowSec, ImVec2(chOutW, midH));
  ImGui::SameLine(0, 8.0f);

  // Right Telemetry & Scene Quick-Recall Rack
  if (BeginRackModule("##OvwTeleRack", "TELEMETRY & SCENES", "LIVE ENGINE",
                      ImVec2(rackW, midH), st.fonts, ThemeColors::SigGreen)) {
    const float iw = rackW - 18.0f;
    char cbBuf[32], utilBuf[32];
    std::snprintf(cbBuf, sizeof(cbBuf), "%.2f / %.1f ms", st.health.cbAvgMs, st.health.cbDeadlineMs);
    std::snprintf(utilBuf, sizeof(utilBuf), "%u / 800", st.stats.nodeCount);

    DrawReadoutWell("CALLBACK AVG / DEADLINE", cbBuf, ThemeColors::SigGreen, st.fonts, iw);
    DrawSparkline("##cbspark", st.latencyHistory.data(), st.latencyHistory.size(),
                  st.latencyHistPos, 0.0f, std::max(5.0f, static_cast<float>(st.health.cbDeadlineMs)),
                  ImVec2(iw, 42.0f), ThemeColors::SigCyan);

    ImGui::Spacing();
    if (st.fonts.sansSm) ImGui::PushFont(st.fonts.sansSm);
    ImGui::TextColored(Col4(ThemeColors::TextDim), "DSP UTILIZATION (%s NODES)", utilBuf);
    if (st.fonts.sansSm) ImGui::PopFont();
    DrawSegBar("##dspbar", static_cast<float>(st.stats.nodeCount) / 800.0f, 20, ImVec2(iw, 12.0f),
               ThemeColors::SigGreen);

    ImGui::Spacing();
    ImGui::Separator();
    if (st.fonts.sansSm) ImGui::PushFont(st.fonts.sansSm);
    ImGui::TextColored(Col4(ThemeColors::TextDim), "QUICK SCENE SAVE / RECALL (SQLITE)");
    if (st.fonts.sansSm) ImGui::PopFont();

    static char s_sceneName[64] = "";
    ImGui::SetNextItemWidth(iw - 62.0f);
    ImGui::InputTextWithHint("##qscn", "Scene name...", s_sceneName, sizeof(s_sceneName));
    ImGui::SameLine(0, 4.0f);
    if (BezelButton("SAVE", false, ThemeColors::SigGreen, ImVec2(54, 22))) {
      if (s_sceneName[0]) {
        st.saveCurrentScene(s_sceneName);
        s_sceneName[0] = '\0';
      }
    }

    ImGui::BeginChild("##SceneListMini", ImVec2(iw, 118.0f), ImGuiChildFlags_Borders);
    if (st.scenes.empty()) {
      ImGui::TextColored(Col4(ThemeColors::TextFaint), "No saved scenes yet.");
    }
    for (size_t i = 0; i < st.scenes.size(); ++i) {
      ImGui::PushID(static_cast<int>(i));
      const auto& sc = st.scenes[i];
      if (ImGui::Selectable(sc.name.c_str(), sc.name == st.cfg.activeSceneName, 0, ImVec2(iw - 76.0f, 20.0f))) {
        st.recallScene(sc);
      }
      ImGui::SameLine(iw - 64.0f);
      if (!sc.isLocked && BezelButton("DEL", false, ThemeColors::SigRed, ImVec2(42, 18))) {
        st.deleteScene(sc.id);
        ImGui::PopID();
        break;
      }
      ImGui::PopID();
    }
    ImGui::EndChild();
  }
  EndRackModule();

  ImGui::Spacing();

  // Bottom row: Main Outputs MeterBridge | Engine Stability ArcGauge | Loudness & Quick Nav
  const float botH = std::max(175.0f, ImGui::GetContentRegionAvail().y - 4.0f);
  const float col1W = availW * 0.42f;
  const float col2W = availW * 0.28f;
  const float col3W = std::max(220.0f, availW - col1W - col2W - 16.0f);

  if (BeginRackModule("##OvwMainOut", "MAIN OUTPUTS & MONITOR", "POST-LIMITER L/R",
                      ImVec2(col1W, botH), st.fonts, ThemeColors::SigGreen)) {
    const float iw = col1W - 18.0f;
    DrawStereoMeterBridge("##ovw_lr", st.meters.masterLR[0], st.meters.masterLR[1],
                          nowSec, iw, 40.0f, st.fonts);
    ImGui::Spacing();
    DrawGainReductionBar("##ovw_mst_gr", st.meters.masterGr, iw, 20.0f, st.fonts, "MASTER LIM");
    ImGui::Spacing();

    char lufsB[32], tpB[32], monB[32];
    std::snprintf(lufsB, sizeof(lufsB), "%.1f LUFS", st.meters.roomLufs);
    std::snprintf(tpB, sizeof(tpB), "%.1f dBTP", st.meters.roomTp);
    std::snprintf(monB, sizeof(monB), "%s", st.cfg.master.monitorSource.c_str());
    DrawReadoutWell("ROOM LOUDNESS", lufsB, ThemeColors::SigGreen, st.fonts, (iw - 10.0f) / 3.0f);
    ImGui::SameLine(0, 5);
    DrawReadoutWell("TRUE PEAK", tpB, st.meters.roomTp > -1.0 ? ThemeColors::SigRed : ThemeColors::SigCyan,
                    st.fonts, (iw - 10.0f) / 3.0f);
    ImGui::SameLine(0, 5);
    DrawReadoutWell("MONITOR FEED", monB, ThemeColors::SigWarn, st.fonts, (iw - 10.0f) / 3.0f);
  }
  EndRackModule();

  ImGui::SameLine(0, 8.0f);
  if (BeginRackModule("##OvwStab", "ENGINE STABILITY", "REAL-TIME HEALTH",
                      ImVec2(col2W, botH), st.fonts, ThemeColors::SigCyan)) {
    const float stab = st.stats.stabilityPct >= 0.0 ? static_cast<float>(st.stats.stabilityPct) : 100.0f;
    DrawArcGauge("##stab_g", "STABILITY", stab, 0.0f, 100.0f, "%.1f%%",
                 st.stats.xruns == 0 ? ThemeColors::SigGreen : ThemeColors::SigWarn, 44.0f, st.fonts);
    ImGui::SameLine(0, 12.0f);
    ImGui::BeginGroup();
    if (st.fonts.mono) ImGui::PushFont(st.fonts.mono);
    ImGui::TextColored(Col4(ThemeColors::Text), "Callbacks: %llu",
                       static_cast<unsigned long long>(st.health.cbCount));
    ImGui::TextColored(Col4(st.health.xruns == 0 ? ThemeColors::SigGreen : ThemeColors::SigRed),
                       "XRuns:     %llu", static_cast<unsigned long long>(st.health.xruns));
    ImGui::TextColored(Col4(st.health.rtViolations == 0 ? ThemeColors::SigGreen : ThemeColors::SigRed),
                       "RT Guard:  %llu viol", static_cast<unsigned long long>(st.health.rtViolations));
    ImGui::TextColored(Col4(ThemeColors::TextDim), "Cmd Drops: %llu",
                       static_cast<unsigned long long>(st.health.cmdDrops));
    ImGui::TextColored(Col4(ThemeColors::TextDim), "Max CB:    %.2f ms", st.health.cbMaxMs);
    if (st.fonts.mono) ImGui::PopFont();
    ImGui::EndGroup();
  }
  EndRackModule();

  ImGui::SameLine(0, 8.0f);
  if (BeginRackModule("##OvwQuick", "PROCESSING & TOOLS", "DIRECT JUMP",
                      ImVec2(col3W, botH), st.fonts, ThemeColors::SigWarn)) {
    const float bw = (col3W - 24.0f) * 0.5f;
    if (BezelButton("LIVE CONSOLE", false, ThemeColors::SigCyan, ImVec2(bw, 28))) st.activeWorkspace = WorkspaceId::Console;
    ImGui::SameLine(0, 6);
    if (BezelButton("CHANNEL PEQ", false, ThemeColors::SigCyan, ImVec2(bw, 28))) st.activeWorkspace = WorkspaceId::Channel;
    if (BezelButton("31-BAND GEQ", false, ThemeColors::SigGreen, ImVec2(bw, 28))) st.activeWorkspace = WorkspaceId::Geq;
    ImGui::SameLine(0, 6);
    if (BezelButton("DYNAMICS", false, ThemeColors::SigWarn, ImVec2(bw, 28))) st.activeWorkspace = WorkspaceId::Dynamics;
    if (BezelButton("RTA / REC", false, ThemeColors::SigGreen, ImVec2(bw, 28))) st.activeWorkspace = WorkspaceId::Analyzer;
    ImGui::SameLine(0, 6);
    if (BezelButton("AUDIO DEVICES", false, ThemeColors::SigCyan, ImVec2(bw, 28))) st.activeWorkspace = WorkspaceId::Devices;
  }
  EndRackModule();
}

}  // namespace udac::ui
