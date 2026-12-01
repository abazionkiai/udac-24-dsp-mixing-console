#include "views/views.h"

#include <algorithm>
#include <cstdio>

#include "widgets/controls.h"
#include "widgets/knob.h"

namespace udac::ui {

void DrawDevicesWorkspace(ConsoleState& st, double nowSec) {
  (void)nowSec;
  const float availW = ImGui::GetContentRegionAvail().x;
  const float availH = ImGui::GetContentRegionAvail().y;

  // Top bar: Rescan, Rate selector, Buffer size selector, Monitor controls
  ImGui::BeginChild("##DevTop", ImVec2(availW, 44.0f), ImGuiChildFlags_Borders);
  if (BezelButton("RESCAN HARDWARE", false, ThemeColors::SigCyan, ImVec2(140, 26))) {
    st.refreshDevices();
    st.statusBanner = "Discovered " + std::to_string(st.devices.size()) + " native audio endpoints";
  }

  ImGui::SameLine(0, 14);
  ImGui::TextColored(Col4(ThemeColors::TextDim), "RATE:");
  static constexpr uint32_t kRates[3] = {44100, 48000, 96000};
  for (uint32_t r : kRates) {
    ImGui::SameLine(0, 4);
    char lb[16]; std::snprintf(lb, sizeof(lb), "%u", r);
    if (IlluminatedButton(lb, st.requestedRate == r, ThemeColors::SigGreen, ImVec2(58, 24), &st.fonts)) {
      st.requestedRate = r;
      if (st.engine.isRunning()) st.startEngine(st.selectedDeviceId, st.requestedRate, st.requestedBuffer);
    }
  }

  ImGui::SameLine(0, 14);
  ImGui::TextColored(Col4(ThemeColors::TextDim), "BUFFER:");
  static constexpr uint32_t kBufs[3] = {128, 256, 512};
  for (uint32_t b : kBufs) {
    ImGui::SameLine(0, 4);
    char lb[16]; std::snprintf(lb, sizeof(lb), "%u", b);
    if (IlluminatedButton(lb, st.requestedBuffer == b, ThemeColors::SigCyan, ImVec2(48, 24), &st.fonts)) {
      st.requestedBuffer = b;
      if (st.engine.isRunning()) st.startEngine(st.selectedDeviceId, st.requestedRate, st.requestedBuffer);
    }
  }
  ImGui::EndChild();
  ImGui::Spacing();

  const float bodyH = std::max(400.0f, availH - 54.0f);
  const float leftW = availW * 0.58f;
  const float rightW = std::max(300.0f, availW - leftW - 8.0f);

  // Left: Discovered Native Audio Endpoints
  if (BeginRackModule("##DevList", "DISCOVERED NATIVE AUDIO ENDPOINTS (WASAPI / ASIO / VIRTUAL)",
                      "CLICK TO ACTIVATE", ImVec2(leftW, bodyH), st.fonts, ThemeColors::SigCyan)) {
    const float iw = leftW - 18.0f;
    if (ImGui::BeginTable("##dev_tbl", 5, ImGuiTableFlags_Borders | ImGuiTableFlags_RowBg | ImGuiTableFlags_ScrollY,
                          ImVec2(iw, bodyH - 46.0f))) {
      ImGui::TableSetupColumn("BACKEND", ImGuiTableColumnFlags_WidthFixed, 76.0f);
      ImGui::TableSetupColumn("ENDPOINT NAME", ImGuiTableColumnFlags_WidthStretch, 1.0f);
      ImGui::TableSetupColumn("I/O", ImGuiTableColumnFlags_WidthFixed, 58.0f);
      ImGui::TableSetupColumn("MODE", ImGuiTableColumnFlags_WidthFixed, 74.0f);
      ImGui::TableSetupColumn("ACTION", ImGuiTableColumnFlags_WidthFixed, 82.0f);
      ImGui::TableHeadersRow();

      const std::string activeId = st.engine.isRunning() ? st.engine.activeDeviceId() : std::string();
      for (size_t i = 0; i < st.devices.size(); ++i) {
        const auto& d = st.devices[i];
        ImGui::TableNextRow();
        ImGui::PushID(static_cast<int>(i));
        const bool isActive = (!activeId.empty() && activeId == d.id);

        ImGui::TableNextColumn();
        ImGui::TextColored(Col4(isActive ? ThemeColors::SigGreen : ThemeColors::SigCyan), "%s", d.backend.c_str());

        ImGui::TableNextColumn();
        ImGui::TextColored(Col4(isActive ? ThemeColors::SigGreen : ThemeColors::Text), "%s%s",
                           d.name.c_str(), d.isDefault ? " [DEFAULT]" : "");

        ImGui::TableNextColumn();
        ImGui::Text("%u / %u", d.inChannels, d.outChannels);

        ImGui::TableNextColumn();
        const bool isExcl = d.id.rfind("wasapi-exclusive:", 0) == 0;
        const char* modeLbl = d.loopback ? "LOOPBACK" : (isExcl ? "EXCLUSIVE" : "SHARED");
        ImGui::TextColored(Col4(isExcl ? ThemeColors::SigWarn : (d.loopback ? ThemeColors::SigCyan : ThemeColors::TextDim)),
                           "%s", modeLbl);

        ImGui::TableNextColumn();
        if (IlluminatedButton(isActive ? "ACTIVE" : "SELECT", isActive, ThemeColors::SigGreen,
                              ImVec2(72, 20), &st.fonts)) {
          st.startEngine(d.id, st.requestedRate, st.requestedBuffer);
        }
        ImGui::PopID();
      }
      ImGui::EndTable();
    }
  }
  EndRackModule();

  ImGui::SameLine(0, 8.0f);

  // Right: Engine Capability & Real-Time Health Report + Monitor Level
  if (BeginRackModule("##DevCap", "ENGINE CAPABILITY & RT HEALTH REPORT", "IN-PROCESS C++20",
                      ImVec2(rightW, bodyH), st.fonts, ThemeColors::SigGreen)) {
    const float iw = rightW - 18.0f;
    if (ImGui::BeginTable("##cap_tbl", 2, ImGuiTableFlags_Borders | ImGuiTableFlags_RowBg,
                          ImVec2(iw, 280.0f))) {
      ImGui::TableSetupColumn("METRIC", ImGuiTableColumnFlags_WidthFixed, 155.0f);
      ImGui::TableSetupColumn("VALUE", ImGuiTableColumnFlags_WidthStretch, 1.0f);
      auto row = [&](const char* k, const char* v, ImU32 col = ThemeColors::Text) {
        ImGui::TableNextRow();
        ImGui::TableNextColumn();
        ImGui::TextColored(Col4(ThemeColors::TextDim), "%s", k);
        ImGui::TableNextColumn();
        if (st.fonts.mono) ImGui::PushFont(st.fonts.mono);
        ImGui::TextColored(Col4(col), "%s", v);
        if (st.fonts.mono) ImGui::PopFont();
      };
      char b[96];
      row("Engine Binding", "udac_engine_core (In-Process Static)", ThemeColors::SigGreen);
      row("GPU Renderer", st.gpuBackendName.c_str(), ThemeColors::SigCyan);
      row("Audio State", st.health.running ? "RUNNING" : "STOPPED",
          st.health.running ? ThemeColors::SigGreen : ThemeColors::SigWarn);
      row("Active Endpoint", st.health.device.empty() ? "(none)" : st.health.device.c_str());
      std::snprintf(b, sizeof(b), "%u Hz", st.stats.sampleRate);
      row("Sample Rate", b);
      std::snprintf(b, sizeof(b), "In %.2f ms / Out %.2f ms", st.stats.baseLatencyMs, st.stats.outputLatencyMs);
      row("Stream Latency", b);
      std::snprintf(b, sizeof(b), "Avg %.2f ms / Max %.2f ms (Deadline %.2f ms)",
                    st.health.cbAvgMs, st.health.cbMaxMs, st.health.cbDeadlineMs);
      row("RT Callback", b, st.health.pctOfDeadlineMax < 70.0 ? ThemeColors::SigGreen : ThemeColors::SigWarn);
      std::snprintf(b, sizeof(b), "%llu xruns | %llu cmd drops | %llu RT viol",
                    static_cast<unsigned long long>(st.health.xruns),
                    static_cast<unsigned long long>(st.health.cmdDrops),
                    static_cast<unsigned long long>(st.health.rtViolations));
      row("Reliability", b, (st.health.xruns == 0 && st.health.rtViolations == 0) ? ThemeColors::SigGreen : ThemeColors::SigRed);
      row("SQLite DB", st.db.dbPath().string().c_str(), ThemeColors::TextDim);
      ImGui::EndTable();
    }

    ImGui::Spacing();
    double monDb = st.engine.monitorLevelDb();
    if (RotaryKnob("##dev_mon", "MON LEVEL", &monDb, -60.0, 6.0, -0.92, "%+.1fdB", st.fonts,
                   48.0f, KnobTaper::Linear, false, ThemeColors::SigCyan)) {
      st.engine.setMonitorLevelDb(monDb);
    }
    ImGui::SameLine(0, 14);
    const bool muted = st.engine.monitorMuted();
    if (IlluminatedButton(muted ? "MONITOR MUTED" : "MONITOR LIVE", !muted,
                          muted ? ThemeColors::SigRed : ThemeColors::SigGreen, ImVec2(140, 32), &st.fonts)) {
      st.toggleMonitorMute();
    }
  }
  EndRackModule();
}

}  // namespace udac::ui
