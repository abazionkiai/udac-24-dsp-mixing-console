#include "views/views.h"

#include <algorithm>
#include <cstdio>

#include "state/audio_math.h"
#include "widgets/controls.h"
#include "widgets/dsp_plots.h"
#include "widgets/fader.h"

namespace udac::ui {

void DrawGeqWorkspace(ConsoleState& st, double nowSec) {
  (void)nowSec;
  const float availW = ImGui::GetContentRegionAvail().x;
  const float availH = ImGui::GetContentRegionAvail().y;

  // Top GEQ instance switcher bar
  ImGui::BeginChild("##GeqTabs", ImVec2(availW, 40.0f), ImGuiChildFlags_Borders);
  if (BezelButton("+ INSTANCE", false, ThemeColors::SigGreen, ImVec2(92, 24))) {
    GeqCfg g;
    g.id = "geq-" + std::to_string(st.cfg.geqInstances.size() + 1);
    g.name = "31-Band #" + std::to_string(st.cfg.geqInstances.size() + 1);
    st.cfg.geqInstances.push_back(g);
    st.selectedGeqId = g.id;
    st.commitFullConfig();
  }
  for (size_t i = 0; i < st.cfg.geqInstances.size(); ++i) {
    const auto& gi = st.cfg.geqInstances[i];
    ImGui::SameLine(0, 6);
    ImGui::PushID(static_cast<int>(i));
    if (IlluminatedButton(gi.name.c_str(), gi.id == st.selectedGeqId,
                          gi.bypass ? ThemeColors::TextDim : ThemeColors::SigGreen,
                          ImVec2(128, 24), &st.fonts)) {
      st.selectedGeqId = gi.id;
    }
    ImGui::PopID();
  }
  ImGui::EndChild();
  ImGui::Spacing();

  GeqCfg* geq = st.selectedGeq();
  if (!geq) return;
  const int gIdx = st.geqIndexById(geq->id);
  bool dirty = false;

  // Instance toolbar
  ImGui::BeginChild("##GeqBar", ImVec2(availW, 40.0f), ImGuiChildFlags_Borders);
  char nameB[64];
  std::snprintf(nameB, sizeof(nameB), "%s", geq->name.c_str());
  ImGui::SetNextItemWidth(160.0f);
  if (ImGui::InputText("##gname", nameB, sizeof(nameB))) {
    geq->name = nameB;
    dirty = true;
  }
  ImGui::SameLine(0, 8);
  if (IlluminatedButton(geq->bypass ? "BYPASSED" : "ENGAGED", !geq->bypass,
                        ThemeColors::SigGreen, ImVec2(86, 24), &st.fonts)) {
    geq->bypass = !geq->bypass; dirty = true;
  }
  ImGui::SameLine(0, 6);
  if (BezelButton("FLAT", false, ThemeColors::SigCyan, ImVec2(54, 24))) {
    geq->bands.fill(0.0); dirty = true;
  }
  ImGui::SameLine(0, 4);
  if (BezelButton("INVERT", false, ThemeColors::SigWarn, ImVec2(62, 24))) {
    for (double& b : geq->bands) b = -b;
    dirty = true;
  }
  ImGui::SameLine(0, 6);
  if (IlluminatedButton(geq->range == 15 ? "RANGE +/-15" : "RANGE +/-12",
                        geq->range == 15, ThemeColors::SigCyan, ImVec2(96, 24), &st.fonts)) {
    geq->range = (geq->range == 12) ? 15 : 12;
    dirty = true;
  }
  if (st.cfg.geqInstances.size() > 1) {
    ImGui::SameLine(availW - 96.0f);
    if (BezelButton("DELETE", false, ThemeColors::SigRed, ImVec2(76, 24))) {
      const std::string delId = geq->id;
      if (st.cfg.master.masterGeqId == delId) st.cfg.master.masterGeqId.clear();
      for (auto& c : st.cfg.channels) if (c.geqInstanceId == delId) c.geqInstanceId.clear();
      for (auto& b : st.cfg.buses)    if (b.geqInstanceId == delId) b.geqInstanceId.clear();
      st.cfg.geqInstances.erase(st.cfg.geqInstances.begin() + gIdx);
      st.commitFullConfig();
      ImGui::EndChild();
      return;
    }
  }
  ImGui::EndChild();
  ImGui::Spacing();

  // Upper half: Response Curve + Right Assignment & SQLite Preset Library
  const float rightW = 285.0f;
  const float leftW  = std::max(540.0f, availW - rightW - 8.0f);
  const float curveH = 190.0f;
  const float stripH = std::max(210.0f, availH - 80.0f - curveH - 28.0f);

  ImGui::BeginGroup();
  if (DrawGeqResponseCanvas("##geq_resp", *geq, st.hasSpectrum ? &st.spectrum : nullptr,
                            st.stats.sampleRate ? st.stats.sampleRate : 48000.0,
                            ImVec2(leftW, curveH), st.fonts)) {
    dirty = true;
  }
  ImGui::Spacing();

  // 31-Band ISO Fader Strip
  if (BeginRackModule("##GeqFaders", "31-BAND ISO 1/3-OCTAVE FADER BANK",
                      "DOUBLE-CLICK BAND = 0 dB · SHIFT = FINE",
                      ImVec2(leftW, stripH), st.fonts, ThemeColors::SigGreen)) {
    const float fw = std::max(18.0f, (leftW - 22.0f) / 31.0f);
    const float fh = std::max(120.0f, stripH - 70.0f);
    for (size_t i = 0; i < 31; ++i) {
      if (i > 0) ImGui::SameLine(0, 0.0f);
      ImGui::PushID(static_cast<int>(i));
      if (GeqBandFader("##gb", &geq->bands[i], geq->range, fw, fh, kGeqLabels[i], st.fonts)) {
        dirty = true;
      }
      ImGui::PopID();
    }
  }
  EndRackModule();
  ImGui::EndGroup();

  ImGui::SameLine(0, 8.0f);

  // Right sidebar: Assignment Rack + SQLite Preset Library
  const float sideH = curveH + stripH + 6.0f;
  if (BeginRackModule("##GeqSide", "ASSIGNMENT & PRESETS", "SQLITE LIBRARY",
                      ImVec2(rightW, sideH), st.fonts, ThemeColors::SigCyan)) {
    const float iw = rightW - 18.0f;
    if (st.fonts.sansSm) ImGui::PushFont(st.fonts.sansSm);
    ImGui::TextColored(Col4(ThemeColors::TextDim), "ASSIGN THIS INSTANCE TO:");
    if (st.fonts.sansSm) ImGui::PopFont();

    const bool isMaster = (st.cfg.master.masterGeqId == geq->id);
    if (IlluminatedButton("MAIN MIX (MASTER)", isMaster, ThemeColors::SigGreen, ImVec2(iw, 24), &st.fonts)) {
      st.cfg.master.masterGeqId = isMaster ? std::string() : geq->id;
      st.commitMaster();
    }
    for (size_t b = 1; b < st.cfg.buses.size() && b < 5; ++b) {
      if ((b - 1) % 2 == 1) ImGui::SameLine(0, 4);
      const bool on = (st.cfg.buses[b].geqInstanceId == geq->id);
      if (IlluminatedButton(st.cfg.buses[b].id.c_str(), on, ThemeColors::SigCyan,
                            ImVec2((iw - 4.0f) * 0.5f, 22), &st.fonts)) {
        st.cfg.buses[b].geqInstanceId = on ? std::string() : geq->id;
        st.commitBus(b);
      }
    }

    ImGui::Spacing();
    ImGui::Separator();
    if (st.fonts.sansSm) ImGui::PushFont(st.fonts.sansSm);
    ImGui::TextColored(Col4(ThemeColors::TextDim), "PRESET LIBRARY (%zu)", st.eqPresets.size());
    if (st.fonts.sansSm) ImGui::PopFont();

    static char s_presetName[64] = "";
    ImGui::SetNextItemWidth(iw - 62.0f);
    ImGui::InputTextWithHint("##eqpname", "New preset...", s_presetName, sizeof(s_presetName));
    ImGui::SameLine(0, 4);
    if (BezelButton("SAVE", false, ThemeColors::SigGreen, ImVec2(54, 22))) {
      if (s_presetName[0]) {
        st.saveCurrentGeqPreset(s_presetName);
        s_presetName[0] = '\0';
      }
    }

    ImGui::BeginChild("##EqPresetList", ImVec2(iw, std::max(140.0f, sideH - 210.0f)), ImGuiChildFlags_Borders);
    for (size_t i = 0; i < st.eqPresets.size(); ++i) {
      const auto& pr = st.eqPresets[i];
      ImGui::PushID(static_cast<int>(i));
      const bool factory = (pr.category == "factory");
      if (ImGui::Selectable(pr.name.c_str(), false, 0, ImVec2(iw - (factory ? 14.0f : 58.0f), 20.0f))) {
        st.applyEqPreset(pr);
      }
      if (!factory) {
        ImGui::SameLine(iw - 52.0f);
        if (BezelButton("DEL", false, ThemeColors::SigRed, ImVec2(38, 18))) {
          std::string derr;
          st.db.deleteEqPreset(pr.id, derr);
          st.refreshDbCaches();
          ImGui::PopID();
          break;
        }
      }
      ImGui::PopID();
    }
    ImGui::EndChild();
  }
  EndRackModule();

  if (dirty && gIdx >= 0) {
    st.commitGeq(static_cast<size_t>(gIdx));
  }
}

}  // namespace udac::ui
