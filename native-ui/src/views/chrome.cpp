#include "views/views.h"

#include <algorithm>
#include <cstdio>
#include <ctime>

#include "state/audio_math.h"
#include "widgets/controls.h"
#include "widgets/meter.h"

namespace udac::ui {

void DrawTopBar(ConsoleState& st, double nowSec, float width) {
  (void)nowSec;
  ImGui::PushStyleColor(ImGuiCol_ChildBg, Col4(ThemeColors::Panel));
  ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(10.0f, 6.0f));
  ImGui::BeginChild("##TopBar", ImVec2(width, 48.0f), ImGuiChildFlags_Borders,
                    ImGuiWindowFlags_NoScrollbar | ImGuiWindowFlags_NoScrollWithMouse);

  // UDAC brand mark + title
  const ImVec2 mp = ImGui::GetCursorScreenPos();
  DrawUdacMark(ImGui::GetWindowDrawList(), ImVec2(mp.x, mp.y + 4.0f), 24.0f,
               st.engine.isRunning() ? ThemeColors::SigGreen : ThemeColors::SigCyan);
  ImGui::Dummy(ImVec2(28.0f, 32.0f));
  ImGui::SameLine(0, 8.0f);

  ImGui::BeginGroup();
  if (st.fonts.sansBold) ImGui::PushFont(st.fonts.sansBold);
  ImGui::TextColored(Col4(ThemeColors::Text), "UDAC STUDIO");
  if (st.fonts.sansBold) ImGui::PopFont();
  if (st.fonts.sansSm) ImGui::PushFont(st.fonts.sansSm);
  ImGui::TextColored(Col4(ThemeColors::SigCyan), "NATIVE C++20 DSP ENGINE");
  if (st.fonts.sansSm) ImGui::PopFont();
  ImGui::EndGroup();

  ImGui::SameLine(0, 14.0f);
  const bool run = st.engine.isRunning();
  if (IlluminatedButton(run ? "ENGINE RUNNING" : "START ENGINE", run,
                        run ? ThemeColors::SigGreen : ThemeColors::SigCyan,
                        ImVec2(126.0f, 32.0f), &st.fonts)) {
    st.toggleEngine();
  }

  // Telemetry wells
  char rateBuf[24], latBuf[24], stabBuf[24], xrunBuf[24], nodeBuf[24];
  if (run && st.stats.sampleRate > 0) {
    std::snprintf(rateBuf, sizeof(rateBuf), "%.1f kHz", static_cast<double>(st.stats.sampleRate) / 1000.0);
  } else {
    std::snprintf(rateBuf, sizeof(rateBuf), "OFFLINE");
  }
  std::snprintf(latBuf, sizeof(latBuf), "%.1f ms", st.stats.outputLatencyMs);
  if (st.stats.stabilityPct >= 0.0) {
    std::snprintf(stabBuf, sizeof(stabBuf), "%.1f%%", st.stats.stabilityPct);
  } else {
    std::snprintf(stabBuf, sizeof(stabBuf), "CAL...");
  }
  std::snprintf(xrunBuf, sizeof(xrunBuf), "%llu", static_cast<unsigned long long>(st.stats.xruns));
  std::snprintf(nodeBuf, sizeof(nodeBuf), "%u", st.stats.nodeCount);

  ImGui::SameLine(0, 10.0f);
  DrawReadoutWell("RATE", rateBuf, run ? ThemeColors::SigGreen : ThemeColors::TextDim, st.fonts, 74.0f);
  ImGui::SameLine(0, 5.0f);
  DrawReadoutWell("LATENCY", latBuf, ThemeColors::SigCyan, st.fonts, 72.0f);
  ImGui::SameLine(0, 5.0f);
  DrawReadoutWell("STABILITY", stabBuf,
                  st.stats.xruns == 0 ? ThemeColors::SigGreen : ThemeColors::SigWarn, st.fonts, 72.0f);
  ImGui::SameLine(0, 5.0f);
  DrawReadoutWell("XRUNS", xrunBuf,
                  st.stats.xruns == 0 ? ThemeColors::SigGreen : ThemeColors::SigRed, st.fonts, 56.0f);
  ImGui::SameLine(0, 5.0f);
  DrawReadoutWell("NODES", nodeBuf, ThemeColors::Text, st.fonts, 56.0f);

  ImGui::SameLine(0, 8.0f);
  const std::string& scn = st.cfg.activeSceneName.empty() ? std::string("INIT") : st.cfg.activeSceneName;
  DrawReadoutWell("SCENE", scn.c_str(), ThemeColors::SigCyan, st.fonts, 110.0f);

  // Right-aligned thermal/power governor badge + live 24h digital clock
  char clockBuf[16];
  std::time_t nowT = std::time(nullptr);
  std::tm tm{};
#if defined(_WIN32)
  localtime_s(&tm, &nowT);
#else
  localtime_r(&nowT, &tm);
#endif
  std::snprintf(clockBuf, sizeof(clockBuf), "%02d:%02d:%02d", tm.tm_hour, tm.tm_min, tm.tm_sec);

  const float rightX = std::max(ImGui::GetCursorPosX() + 12.0f, width - 275.0f);
  ImGui::SameLine(rightX);
  ImGui::SetCursorPosY(11.0f);
  const PowerState ps = st.scheduler.state();
  const PillTone pt = (ps == PowerState::DeepIdle0Hz || ps == PowerState::Minimized0Hz)
                          ? PillTone::Active
                          : (ps == PowerState::ActiveMeters30Hz ? PillTone::Bypassed : PillTone::Warning);
  DrawPill(PowerStateLabel(ps), pt, st.fonts);

  ImGui::SameLine(0, 10.0f);
  ImGui::SetCursorPosY(10.0f);
  if (st.fonts.monoLg) ImGui::PushFont(st.fonts.monoLg);
  ImGui::TextColored(Col4(ThemeColors::SigGreen), "%s", clockBuf);
  if (st.fonts.monoLg) ImGui::PopFont();

  ImGui::SameLine(0, 8.0f);
  const ImVec2 lp = ImGui::GetCursorScreenPos();
  DrawLed(ImVec2(lp.x + 6.0f, lp.y + 12.0f), 4.5f, run, ThemeColors::SigGreen);

  ImGui::EndChild();
  ImGui::PopStyleVar();
  ImGui::PopStyleColor();
}

void DrawNavRail(ConsoleState& st, float height) {
  ImGui::PushStyleColor(ImGuiCol_ChildBg, Col4(ThemeColors::Inset));
  ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(4.0f, 6.0f));
  ImGui::BeginChild("##NavRail", ImVec2(68.0f, height), ImGuiChildFlags_Borders,
                    ImGuiWindowFlags_NoScrollbar);

  const auto& tabs = AllWorkspaces();
  const float availH = std::max(260.0f, height - 52.0f);
  const float btnH   = std::clamp((availH - static_cast<float>(tabs.size()) * 3.0f) / static_cast<float>(tabs.size()),
                                  24.0f, 38.0f);

  for (const auto& meta : tabs) {
    const bool active = (st.activeWorkspace == meta.id);
    const ImU32 accent = meta.phase1Ready ? ThemeColors::SigCyan : ThemeColors::TextDim;
    ImGui::PushID(static_cast<int>(meta.id));
    if (IlluminatedButton(meta.shortLabel, active, accent, ImVec2(58.0f, btnH), &st.fonts)) {
      st.activeWorkspace = meta.id;
    }
    if (ImGui::IsItemHovered()) {
      ImGui::SetTooltip("%s%s", meta.fullTitle, meta.phase1Ready ? "" : " (Phase 2/3 Roadmap)");
    }
    ImGui::PopID();
  }

  // Bottom version badge
  ImGui::SetCursorPosY(std::max(ImGui::GetCursorPosY() + 4.0f, height - 34.0f));
  if (st.fonts.sansSm) ImGui::PushFont(st.fonts.sansSm);
  ImGui::SetCursorPosX(18.0f);
  ImGui::TextColored(Col4(ThemeColors::TextFaint), "v1.0");
  if (st.fonts.sansSm) ImGui::PopFont();

  ImGui::EndChild();
  ImGui::PopStyleVar();
  ImGui::PopStyleColor();
}

void DrawFooterBar(ConsoleState& st, float width) {
  ImGui::PushStyleColor(ImGuiCol_ChildBg, Col4(ThemeColors::Panel));
  ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(8.0f, 5.0f));
  ImGui::BeginChild("##FooterBar", ImVec2(width, 36.0f), ImGuiChildFlags_Borders,
                    ImGuiWindowFlags_NoScrollbar | ImGuiWindowFlags_NoScrollWithMouse);

  if (IlluminatedButton(st.allMuted ? "RELEASE ALL" : "MUTE ALL", st.allMuted,
                        ThemeColors::SigRed, ImVec2(92.0f, 24.0f), &st.fonts)) {
    st.muteAll(!st.allMuted);
  }
  ImGui::SameLine(0, 5.0f);
  const bool monMuted = st.engine.monitorMuted();
  if (IlluminatedButton(monMuted ? "MON MUTED" : "MON MUTE", monMuted,
                        ThemeColors::SigWarn, ImVec2(88.0f, 24.0f), &st.fonts)) {
    st.toggleMonitorMute();
  }
  ImGui::SameLine(0, 5.0f);
  bool anySolo = false;
  for (const auto& c : st.cfg.channels) if (c.solo) { anySolo = true; break; }
  if (IlluminatedButton("CLEAR SOLO", anySolo, ThemeColors::MeterYellow, ImVec2(88.0f, 24.0f), &st.fonts)) {
    st.clearSolo();
  }
  ImGui::SameLine(0, 5.0f);
  if (BezelButton("FLAT MAIN EQ", false, ThemeColors::SigCyan, ImVec2(96.0f, 24.0f))) {
    st.flatMainEq();
  }

  ImGui::SameLine(0, 14.0f);
  ImGui::SetCursorPosY(9.0f);
  if (st.fonts.mono) ImGui::PushFont(st.fonts.mono);
  const std::string& ticker = !st.statusBanner.empty()
                                  ? st.statusBanner
                                  : (!st.events.empty() ? st.events.back().msg : std::string("Ready"));
  ImGui::TextColored(Col4(ThemeColors::TextDim), "[engine] %s", ticker.c_str());
  if (st.fonts.mono) ImGui::PopFont();

  // Right status: GPU backend + callback avg ms
  char rbuf[96];
  std::snprintf(rbuf, sizeof(rbuf), "%s | CB %.2f ms | %u NODES",
                st.gpuBackendName.c_str(), st.health.cbAvgMs, st.stats.nodeCount);
  if (st.fonts.mono) ImGui::PushFont(st.fonts.mono);
  const float rw = ImGui::CalcTextSize(rbuf).x;
  ImGui::SameLine(std::max(ImGui::GetCursorPosX() + 12.0f, width - rw - 14.0f));
  ImGui::SetCursorPosY(9.0f);
  ImGui::TextColored(Col4(ThemeColors::TextFaint), "%s", rbuf);
  if (st.fonts.mono) ImGui::PopFont();

  ImGui::EndChild();
  ImGui::PopStyleVar();
  ImGui::PopStyleColor();
}

void DrawInputTabBar(ConsoleState& st, double nowSec, float width) {
  ImGui::PushStyleColor(ImGuiCol_ChildBg, Col4(ThemeColors::ModuleSub));
  ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(8.0f, 6.0f));
  ImGui::BeginChild("##InputTabBar", ImVec2(width, 64.0f), ImGuiChildFlags_Borders,
                    ImGuiWindowFlags_HorizontalScrollbar);

  // Left control column: channel count + ADD INPUT + SYNC
  ImGui::BeginGroup();
  if (st.fonts.sansSm) ImGui::PushFont(st.fonts.sansSm);
  ImGui::TextColored(Col4(ThemeColors::TextDim), "%zu / 32 CH", st.cfg.channels.size());
  if (st.fonts.sansSm) ImGui::PopFont();
  if (BezelButton("+ INPUT", false, ThemeColors::SigGreen, ImVec2(64.0f, 22.0f))) {
    st.addChannel();
  }
  ImGui::SameLine(0, 4.0f);
  if (BezelButton("SYNC", false, ThemeColors::SigCyan, ImVec2(46.0f, 22.0f))) {
    st.refreshDevices();
    st.statusBanner = "Rescanned hardware endpoints (" + std::to_string(st.devices.size()) + " found)";
  }
  ImGui::EndGroup();

  for (size_t i = 0; i < st.cfg.channels.size(); ++i) {
    const auto& ch = st.cfg.channels[i];
    const bool selected = (ch.id == st.selectedChannelId);
    const bool pinned   = (ch.id == st.preampPinnedTo);
    const ImU32 chCol   = ParseHexColor(ch.color.c_str(), ChannelColor(i));

    ImGui::SameLine(0, 6.0f);
    ImGui::PushID(static_cast<int>(i));
    const ImVec2 p = ImGui::GetCursorScreenPos();
    const ImVec2 sz(128.0f, 48.0f);
    if (ImGui::InvisibleButton("##chtab", sz)) {
      st.selectedChannelId = ch.id;
    }
    const bool hov = ImGui::IsItemHovered();
    ImDrawList* dl = ImGui::GetWindowDrawList();
    dl->AddRectFilled(p, ImVec2(p.x + sz.x, p.y + sz.y),
                      selected ? ThemeColors::Panel3 : (hov ? ThemeColors::Panel2 : ThemeColors::Panel),
                      5.0f);
    dl->AddRect(p, ImVec2(p.x + sz.x, p.y + sz.y),
                selected ? ThemeColors::SigCyan : (pinned ? ThemeColors::SigWarn : ThemeColors::Border),
                5.0f, 0, selected ? 1.5f : 1.0f);
    // Color identity bar on left edge
    dl->AddRectFilled(ImVec2(p.x + 2, p.y + 3), ImVec2(p.x + 5, p.y + sz.y - 3), chCol, 1.5f);

    if (st.fonts.sansSm) ImGui::PushFont(st.fonts.sansSm);
    char hdr[24];
    std::snprintf(hdr, sizeof(hdr), "CH %zu%s", i + 1, pinned ? " [PIN]" : "");
    dl->AddText(ImVec2(p.x + 10.0f, p.y + 4.0f), pinned ? ThemeColors::SigWarn : ThemeColors::TextDim, hdr);

    // MUTE / SOLO badges
    float bx = p.x + sz.x - 6.0f;
    if (ch.mute) {
      bx -= 14.0f;
      dl->AddRectFilled(ImVec2(bx, p.y + 4.0f), ImVec2(bx + 12.0f, p.y + 15.0f), ThemeColors::SigRed, 2.0f);
      dl->AddText(ImVec2(bx + 2.5f, p.y + 4.0f), ThemeColors::BgChassis, "M");
    }
    if (ch.solo) {
      bx -= 15.0f;
      dl->AddRectFilled(ImVec2(bx, p.y + 4.0f), ImVec2(bx + 12.0f, p.y + 15.0f), ThemeColors::MeterYellow, 2.0f);
      dl->AddText(ImVec2(bx + 3.0f, p.y + 4.0f), ThemeColors::BgChassis, "S");
    }
    if (st.fonts.sansSm) ImGui::PopFont();

    if (st.fonts.sansBold) ImGui::PushFont(st.fonts.sansBold);
    dl->AddText(ImVec2(p.x + 10.0f, p.y + 17.0f), ThemeColors::Text, ch.name.c_str());
    if (st.fonts.sansBold) ImGui::PopFont();

    // Micro horizontal level bar (drawn directly on dl without mutating ImGui layout cursor)
    const double rms = (i < kMaxChannels) ? st.meters.chOut[i][0] : 0.0;
    const double pk  = (i < kMaxChannels) ? st.meters.chOut[i][1] : 0.0;
    DrawLevelMeterHorizontalAt(dl, ImVec2(p.x + 10.0f, p.y + 36.0f), ImGui::GetID("##ml"),
                               rms, pk, nowSec, sz.x - 16.0f, 6.0f, 14);

    ImGui::PopID();
  }

  ImGui::EndChild();
  ImGui::PopStyleVar();
  ImGui::PopStyleColor();
}

void DrawConsoleShell(ConsoleState& st, double nowSec) {
  const ImGuiViewport* vp = ImGui::GetMainViewport();
  ImGui::SetNextWindowPos(vp->WorkPos);
  ImGui::SetNextWindowSize(vp->WorkSize);
  ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(0, 0));
  ImGui::PushStyleVar(ImGuiStyleVar_ItemSpacing, ImVec2(0, 0));
  ImGui::Begin("##UDACRoot", nullptr,
               ImGuiWindowFlags_NoDecoration | ImGuiWindowFlags_NoMove |
               ImGuiWindowFlags_NoResize | ImGuiWindowFlags_NoSavedSettings |
               ImGuiWindowFlags_NoBringToFrontOnFocus | ImGuiWindowFlags_NoScrollbar);
  ImGui::PopStyleVar(2);

  const float fullW = vp->WorkSize.x;
  const float fullH = vp->WorkSize.y;
  const float bodyH = std::max(200.0f, fullH - 48.0f - 36.0f);

  DrawTopBar(st, nowSec, fullW);

  // Body: Left NavRail + Right Workspace pane
  DrawNavRail(st, bodyH);
  ImGui::SameLine(0, 0);

  ImGui::PushStyleColor(ImGuiCol_ChildBg, Col4(ThemeColors::BgChassis));
  ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(10.0f, 8.0f));
  ImGui::BeginChild("##WorkspaceBody", ImVec2(std::max(300.0f, fullW - 68.0f), bodyH),
                    ImGuiChildFlags_None);

  switch (st.activeWorkspace) {
    case WorkspaceId::Overview: DrawOverviewWorkspace(st, nowSec); break;
    case WorkspaceId::Console:  DrawConsoleWorkspace(st, nowSec);  break;
    case WorkspaceId::Channel:  DrawChannelWorkspace(st, nowSec);  break;
    case WorkspaceId::Geq:      DrawGeqWorkspace(st, nowSec);      break;
    case WorkspaceId::Dynamics: DrawDynamicsWorkspace(st, nowSec); break;
    case WorkspaceId::Analyzer: DrawAnalyzerWorkspace(st, nowSec); break;
    case WorkspaceId::Devices:  DrawDevicesWorkspace(st, nowSec);  break;
    default:                    DrawRoadmapWorkspace(st, nowSec);  break;
  }

  ImGui::EndChild();
  ImGui::PopStyleVar();
  ImGui::PopStyleColor();

  DrawFooterBar(st, fullW);
  ImGui::End();
}

}  // namespace udac::ui
