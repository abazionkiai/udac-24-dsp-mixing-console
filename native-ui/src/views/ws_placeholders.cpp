#include "views/views.h"

#include <cstdio>

#include "widgets/controls.h"

namespace udac::ui {

void DrawRoadmapWorkspace(ConsoleState& st, double nowSec) {
  (void)nowSec;
  const float availW = ImGui::GetContentRegionAvail().x;
  const float availH = ImGui::GetContentRegionAvail().y;

  // Scenes already works directly against native SQLite3 in Phase 1!
  if (st.activeWorkspace == WorkspaceId::Scenes) {
    if (BeginRackModule("##ScenesFull", "SCENE MANAGER (NATIVE SQLITE3)",
                        st.db.dbPath().string().c_str(), ImVec2(availW, availH - 4.0f),
                        st.fonts, ThemeColors::SigCyan)) {
      static char s_name[80] = "";
      static char s_desc[160] = "";
      ImGui::SetNextItemWidth(220.0f);
      ImGui::InputTextWithHint("##scn_n", "Scene name...", s_name, sizeof(s_name));
      ImGui::SameLine(0, 6);
      ImGui::SetNextItemWidth(320.0f);
      ImGui::InputTextWithHint("##scn_d", "Description (optional)...", s_desc, sizeof(s_desc));
      ImGui::SameLine(0, 6);
      if (IlluminatedButton("SAVE CURRENT CONSOLE", false, ThemeColors::SigGreen, ImVec2(170, 24), &st.fonts)) {
        if (s_name[0]) {
          st.saveCurrentScene(s_name, s_desc);
          s_name[0] = '\0';
          s_desc[0] = '\0';
        }
      }
      ImGui::SameLine(0, 6);
      if (BezelButton("REFRESH", false, ThemeColors::SigCyan, ImVec2(76, 24))) {
        st.refreshDbCaches();
      }
      ImGui::Spacing();

      if (ImGui::BeginTable("##scn_tbl", 5, ImGuiTableFlags_Borders | ImGuiTableFlags_RowBg | ImGuiTableFlags_ScrollY,
                            ImVec2(availW - 20.0f, availH - 96.0f))) {
        ImGui::TableSetupColumn("NAME", ImGuiTableColumnFlags_WidthFixed, 200.0f);
        ImGui::TableSetupColumn("DESCRIPTION", ImGuiTableColumnFlags_WidthStretch, 1.0f);
        ImGui::TableSetupColumn("CATEGORY", ImGuiTableColumnFlags_WidthFixed, 86.0f);
        ImGui::TableSetupColumn("UPDATED", ImGuiTableColumnFlags_WidthFixed, 165.0f);
        ImGui::TableSetupColumn("ACTIONS", ImGuiTableColumnFlags_WidthFixed, 150.0f);
        ImGui::TableHeadersRow();
        for (size_t i = 0; i < st.scenes.size(); ++i) {
          const auto& s = st.scenes[i];
          ImGui::TableNextRow();
          ImGui::PushID(static_cast<int>(i));
          ImGui::TableNextColumn(); ImGui::Text("%s", s.name.c_str());
          ImGui::TableNextColumn(); ImGui::TextColored(Col4(ThemeColors::TextDim), "%s", s.description.c_str());
          ImGui::TableNextColumn(); ImGui::Text("%s", s.category.c_str());
          ImGui::TableNextColumn(); ImGui::TextColored(Col4(ThemeColors::TextDim), "%s", s.updatedAt.c_str());
          ImGui::TableNextColumn();
          if (BezelButton("RECALL", s.name == st.cfg.activeSceneName, ThemeColors::SigGreen, ImVec2(66, 20))) {
            st.recallScene(s);
          }
          ImGui::SameLine(0, 4);
          if (!s.isLocked && BezelButton("DELETE", false, ThemeColors::SigRed, ImVec2(62, 20))) {
            st.deleteScene(s.id);
            ImGui::PopID();
            break;
          }
          ImGui::PopID();
        }
        ImGui::EndTable();
      }
    }
    EndRackModule();
    return;
  }

  const auto& tabs = AllWorkspaces();
  const auto& meta = tabs[static_cast<size_t>(st.activeWorkspace)];
  if (BeginRackModule("##RoadmapMod", meta.fullTitle, "PHASE 2 / PHASE 3 NATIVE MODULE",
                      ImVec2(availW, availH - 4.0f), st.fonts, ThemeColors::SigWarn)) {
    ImGui::TextColored(Col4(ThemeColors::SigCyan),
                       "Engine DSP for %s is ALREADY ACTIVE in-process inside udac_engine_core.",
                       meta.fullTitle);
    ImGui::Spacing();
    ImGui::TextWrapped(
        "This workspace surface is scheduled for Phase 2 (Intelligence, Restore, Routing, Crossover, "
        "Outputs, Hardware) and Phase 3 (Native C++ OBS Studio WS v5 + In-Process OBS Bridge + "
        "Embedded LAN Phone Remote EIOv4 Server). All Phase 1 core mixing, PEQ, 31-Band GEQ, "
        "Dynamics, RTA/Spectrogram, WAV Recorder, SQLite Scenes, and WASAPI/Virtual Device "
        "controls are live now.");
    ImGui::Spacing();
    if (st.activeWorkspace == WorkspaceId::Intelligence) {
      char buf[128];
      std::snprintf(buf, sizeof(buf), "Live Intelligence Snapshot: running=%s | mode=%s | masterAgc=%.1f dB | guardTrim=%.1f dB | suggestions=%zu",
                    st.intel.running ? "YES" : "NO", st.intel.cfg.mode.c_str(),
                    st.intel.masterAgcDb, st.intel.guardTrimDb, st.intel.suggestions.size());
      ImGui::TextColored(Col4(ThemeColors::SigGreen), "%s", buf);
    }
    ImGui::Spacing();
    if (BezelButton("RETURN TO LIVE CONSOLE", false, ThemeColors::SigGreen, ImVec2(190, 28))) {
      st.activeWorkspace = WorkspaceId::Console;
    }
  }
  EndRackModule();
}

}  // namespace udac::ui
