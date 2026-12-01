#include "views/views.h"

#include <algorithm>
#include <cstdio>

#include "widgets/controls.h"
#include "widgets/dsp_plots.h"
#include "widgets/fader.h"
#include "widgets/knob.h"
#include "widgets/meter.h"

namespace udac::ui {

namespace {
const char* kPeqTypeLabels[9] = {
    "BELL", "L-SHELF", "H-SHELF", "NOTCH", "LPF", "HPF", "B-PASS", "A-PASS", "TILT"
};
const char* kSourceNames[7] = {
    "OPEN", "LIVE", "PINK", "WHITE", "SINE", "SWEEP", "FILE"
};
}  // namespace

void DrawChannelWorkspace(ConsoleState& st, double nowSec) {
  const float availW = ImGui::GetContentRegionAvail().x;
  DrawInputTabBar(st, nowSec, availW);
  ImGui::Spacing();

  ChannelParams* ch = st.selectedChannel();
  if (!ch) {
    ImGui::TextColored(Col4(ThemeColors::TextDim), "Add a channel from the top bar to edit channel processing.");
    return;
  }
  const int slot = st.channelIndexById(ch->id);
  bool dirty = false;

  // Channel identity strip
  ImGui::BeginChild("##ChHdr", ImVec2(availW, 42.0f), ImGuiChildFlags_Borders);
  char nameBuf[64];
  std::snprintf(nameBuf, sizeof(nameBuf), "%s", ch->name.c_str());
  ImGui::SetNextItemWidth(160.0f);
  if (ImGui::InputText("##chname", nameBuf, sizeof(nameBuf))) {
    ch->name = nameBuf;
    dirty = true;
  }
  ImGui::SameLine(0, 10);
  if (IlluminatedButton("MUTE", ch->mute, ThemeColors::SigRed, ImVec2(64, 24), &st.fonts)) {
    ch->mute = !ch->mute; dirty = true;
  }
  ImGui::SameLine(0, 4);
  if (IlluminatedButton("SOLO", ch->solo, ThemeColors::MeterYellow, ImVec2(64, 24), &st.fonts)) {
    ch->solo = !ch->solo; dirty = true;
  }
  ImGui::SameLine(0, 12);
  const double rms = (slot >= 0 && slot < static_cast<int>(kMaxChannels)) ? st.meters.chOut[slot][0] : 0.0;
  const double pk  = (slot >= 0 && slot < static_cast<int>(kMaxChannels)) ? st.meters.chOut[slot][1] : 0.0;
  DrawLevelMeterHorizontal("##ch_hdr_m", rms, pk, nowSec, std::max(140.0f, availW - 460.0f), 16.0f, 32);
  ImGui::SameLine(availW - 110.0f);
  if (BezelButton("DELETE CH", false, ThemeColors::SigRed, ImVec2(92, 24))) {
    st.removeChannel(ch->id);
    ImGui::EndChild();
    return;
  }
  ImGui::EndChild();
  ImGui::Spacing();

  // 3-Column Layout: [Input & Source] | [8-Band PEQ & Filters] | [Dynamics & Routing]
  const float bodyH = std::max(460.0f, ImGui::GetContentRegionAvail().y - 4.0f);
  const float col1W = 260.0f;
  const float col3W = 290.0f;
  const float col2W = std::max(420.0f, availW - col1W - col3W - 16.0f);

  // Column 1: Input & Source Assignment
  if (BeginRackModule("##ChSrc", "INPUT & SOURCE", ch->id.c_str(), ImVec2(col1W, bodyH), st.fonts,
                      ThemeColors::SigGreen)) {
    if (st.fonts.sansSm) ImGui::PushFont(st.fonts.sansSm);
    ImGui::TextColored(Col4(ThemeColors::TextDim), "SOURCE MODE");
    if (st.fonts.sansSm) ImGui::PopFont();

    for (int i = 0; i < 7; ++i) {
      if (i % 3 != 0) ImGui::SameLine(0, 4);
      const SourceType sv = static_cast<SourceType>(i);
      if (IlluminatedButton(kSourceNames[i], ch->source == sv, ThemeColors::SigCyan, ImVec2(76, 24), &st.fonts)) {
        ch->source = sv;
        dirty = true;
      }
    }

    ImGui::Spacing();
    if (BezelButton("LOAD WAV FILE...", ch->hasFile, ThemeColors::SigGreen, ImVec2(col1W - 20.0f, 26))) {
      if (st.requestOpenWavFile) st.requestOpenWavFile(ch->id);
    }

    ImGui::Spacing();
    if (RotaryKnob("##src_lv", "SRC LVL", &ch->sourceLevel, -60.0, 0.0, -12.0, "%+.1fdB", st.fonts,
                   44.0f, KnobTaper::Linear, false, ThemeColors::SigGreen)) dirty = true;
    ImGui::SameLine(0, 8);
    if (RotaryKnob("##sine_f", "SINE HZ", &ch->sineFreq, 20.0, 20000.0, 1000.0, "%.0f", st.fonts,
                   44.0f, KnobTaper::Log, false, ThemeColors::SigCyan)) dirty = true;
    ImGui::SameLine(0, 8);
    if (RotaryKnob("##ch_trim", "TRIM", &ch->trim, -24.0, 24.0, 0.0, "%+.1f", st.fonts,
                   44.0f, KnobTaper::Linear, true, ThemeColors::SigCyan)) dirty = true;

    if (RotaryKnob("##ch_del", "DELAY", &ch->delayMs, 0.0, 500.0, 0.0, "%.1fms", st.fonts,
                   44.0f, KnobTaper::Linear, false, ThemeColors::SigWarn)) dirty = true;
    ImGui::SameLine(0, 12);
    ImGui::BeginGroup();
    if (IlluminatedButton("POL INV", ch->polarity, ThemeColors::SigCyan, ImVec2(90, 24), &st.fonts)) {
      ch->polarity = !ch->polarity; dirty = true;
    }
    if (IlluminatedButton("PAD -20", ch->pad, ThemeColors::SigWarn, ImVec2(90, 24), &st.fonts)) {
      ch->pad = !ch->pad; dirty = true;
    }
    ImGui::EndGroup();

    // 31-Band GEQ Insert Assignment
    ImGui::Spacing();
    ImGui::Separator();
    if (st.fonts.sansSm) ImGui::PushFont(st.fonts.sansSm);
    ImGui::TextColored(Col4(ThemeColors::TextDim), "31-BAND GEQ INSERT");
    if (st.fonts.sansSm) ImGui::PopFont();
    const char* curGeq = ch->geqInstanceId.empty() ? "None" : ch->geqInstanceId.c_str();
    ImGui::SetNextItemWidth(col1W - 20.0f);
    if (ImGui::BeginCombo("##ch_geq", curGeq)) {
      if (ImGui::Selectable("None", ch->geqInstanceId.empty())) {
        ch->geqInstanceId.clear(); dirty = true;
      }
      for (const auto& g : st.cfg.geqInstances) {
        if (ImGui::Selectable(g.name.c_str(), ch->geqInstanceId == g.id)) {
          ch->geqInstanceId = g.id; dirty = true;
        }
      }
      ImGui::EndCombo();
    }
  }
  EndRackModule();

  ImGui::SameLine(0, 8.0f);

  // Column 2: Filters & 8-Band Parametric EQ
  static int s_selBand = 0;
  if (BeginRackModule("##ChPeq", "FILTERS & 8-BAND PARAMETRIC EQ", "DRAG HANDLES · WHEEL = Q",
                      ImVec2(col2W, bodyH), st.fonts, ThemeColors::SigCyan)) {
    const float iw = col2W - 18.0f;
    if (IlluminatedButton("PEQ ON", ch->peqOn, ThemeColors::SigCyan, ImVec2(72, 24), &st.fonts)) {
      ch->peqOn = !ch->peqOn; dirty = true;
    }
    ImGui::SameLine(0, 6);
    if (IlluminatedButton("HPF", ch->hpfOn, ThemeColors::SigGreen, ImVec2(52, 24), &st.fonts)) {
      ch->hpfOn = !ch->hpfOn; dirty = true;
    }
    ImGui::SameLine(0, 4);
    float hpfF = static_cast<float>(ch->hpfFreq);
    ImGui::SetNextItemWidth(76.0f);
    if (ImGui::DragFloat("##hpff", &hpfF, 2.0f, 20.0f, 8000.0f, "%.0f Hz")) {
      ch->hpfFreq = hpfF; dirty = true;
    }
    ImGui::SameLine(0, 8);
    if (IlluminatedButton("LPF", ch->lpfOn, ThemeColors::SigGreen, ImVec2(52, 24), &st.fonts)) {
      ch->lpfOn = !ch->lpfOn; dirty = true;
    }
    ImGui::SameLine(0, 4);
    float lpfF = static_cast<float>(ch->lpfFreq);
    ImGui::SetNextItemWidth(76.0f);
    if (ImGui::DragFloat("##lpff", &lpfF, 25.0f, 2000.0f, 20000.0f, "%.0f Hz")) {
      ch->lpfFreq = lpfF; dirty = true;
    }
    ImGui::SameLine(0, 8);
    if (BezelButton("RESET PEQ", false, ThemeColors::SigWarn, ImVec2(78, 24))) {
      for (auto& b : ch->peqBands) { b.on = false; b.gain = 0.0; b.q = 1.0; }
      dirty = true;
    }

    ImGui::Spacing();
    if (DrawPeqResponseCanvas("##peqc", *ch, st.hasSpectrum ? &st.spectrum : nullptr,
                              st.stats.sampleRate ? st.stats.sampleRate : 48000.0,
                              ImVec2(iw, 195.0f), st.fonts, &s_selBand)) {
      dirty = true;
    }

    ImGui::Spacing();
    if (ImGui::BeginTable("##peq_tbl", 5, ImGuiTableFlags_Borders | ImGuiTableFlags_RowBg | ImGuiTableFlags_SizingStretchProp,
                          ImVec2(iw, bodyH - 275.0f))) {
      ImGui::TableSetupColumn("BAND", ImGuiTableColumnFlags_WidthFixed, 54.0f);
      ImGui::TableSetupColumn("TYPE", ImGuiTableColumnFlags_WidthFixed, 86.0f);
      ImGui::TableSetupColumn("FREQ (Hz)", ImGuiTableColumnFlags_WidthStretch, 1.0f);
      ImGui::TableSetupColumn("GAIN (dB)", ImGuiTableColumnFlags_WidthStretch, 1.0f);
      ImGui::TableSetupColumn("Q", ImGuiTableColumnFlags_WidthStretch, 0.7f);
      ImGui::TableHeadersRow();

      for (int i = 0; i < static_cast<int>(kMaxPeqBands); ++i) {
        auto& b = ch->peqBands[static_cast<size_t>(i)];
        ImGui::TableNextRow();
        ImGui::PushID(i);

        ImGui::TableNextColumn();
        char bl[16];
        std::snprintf(bl, sizeof(bl), "B%d", i + 1);
        if (IlluminatedButton(bl, b.on, (s_selBand == i) ? ThemeColors::SigGreen : ThemeColors::SigCyan,
                              ImVec2(46, 20), &st.fonts)) {
          b.on = !b.on;
          s_selBand = i;
          dirty = true;
        }

        ImGui::TableNextColumn();
        int tIdx = static_cast<int>(b.type);
        ImGui::SetNextItemWidth(-1.0f);
        if (ImGui::Combo("##tp", &tIdx, kPeqTypeLabels, 9)) {
          b.type = static_cast<PeqType>(tIdx);
          dirty = true;
        }

        ImGui::TableNextColumn();
        float f = static_cast<float>(b.freq);
        ImGui::SetNextItemWidth(-1.0f);
        if (ImGui::DragFloat("##fr", &f, std::max(1.0f, f * 0.01f), 20.0f, 20000.0f, "%.0f")) {
          b.freq = f; b.on = true; s_selBand = i; dirty = true;
        }

        ImGui::TableNextColumn();
        float g = static_cast<float>(b.gain);
        ImGui::SetNextItemWidth(-1.0f);
        if (ImGui::DragFloat("##gn", &g, 0.1f, -18.0f, 18.0f, "%+.1f")) {
          b.gain = g; b.on = true; s_selBand = i; dirty = true;
        }

        ImGui::TableNextColumn();
        float q = static_cast<float>(b.q);
        ImGui::SetNextItemWidth(-1.0f);
        if (ImGui::DragFloat("##qv", &q, 0.05f, 0.3f, 12.0f, "%.2f")) {
          b.q = q; s_selBand = i; dirty = true;
        }
        ImGui::PopID();
      }
      ImGui::EndTable();
    }
  }
  EndRackModule();

  ImGui::SameLine(0, 8.0f);

  // Column 3: Dynamics Compressor & Mix Output
  if (BeginRackModule("##ChDyn", "DYNAMICS & MIX SENDS", "COMPRESSOR + FADER",
                      ImVec2(col3W, bodyH), st.fonts, ThemeColors::SigWarn)) {
    const float iw = col3W - 18.0f;
    if (IlluminatedButton(ch->compOn ? "COMPRESSOR ON" : "COMPRESSOR BYP",
                          ch->compOn, ThemeColors::SigWarn, ImVec2(iw, 24), &st.fonts)) {
      ch->compOn = !ch->compOn;
      ch->comp.on = ch->compOn;
      dirty = true;
    }
    const double gr = (slot >= 0 && slot < static_cast<int>(kMaxChannels)) ? st.meters.chGr[slot] : 0.0;
    DrawGainReductionBar("##ch_gr", gr, iw, 20.0f, st.fonts, "COMP GR");
    ImGui::Spacing();

    if (RotaryKnob("##c_thr", "THRESH", &ch->comp.threshold, -50.0, 0.0, -18.0, "%.1fdB", st.fonts,
                   44.0f, KnobTaper::Linear, false, ThemeColors::SigWarn)) dirty = true;
    ImGui::SameLine(0, 10);
    if (RotaryKnob("##c_rat", "RATIO", &ch->comp.ratio, 1.0, 20.0, 3.0, "%.1f:1", st.fonts,
                   44.0f, KnobTaper::Linear, false, ThemeColors::SigCyan)) dirty = true;
    ImGui::SameLine(0, 10);
    if (RotaryKnob("##c_kn", "KNEE", &ch->comp.knee, 0.0, 24.0, 6.0, "%.1fdB", st.fonts,
                   44.0f, KnobTaper::Linear, false, ThemeColors::SigCyan)) dirty = true;

    double atkMs = ch->comp.attack * 1000.0;
    double relMs = ch->comp.release * 1000.0;
    if (RotaryKnob("##c_atk", "ATTACK", &atkMs, 0.5, 200.0, 10.0, "%.1fms", st.fonts,
                   44.0f, KnobTaper::Log, false, ThemeColors::SigGreen)) {
      ch->comp.attack = atkMs / 1000.0; dirty = true;
    }
    ImGui::SameLine(0, 10);
    if (RotaryKnob("##c_rel", "RELEASE", &relMs, 15.0, 1200.0, 180.0, "%.0fms", st.fonts,
                   44.0f, KnobTaper::Log, false, ThemeColors::SigGreen)) {
      ch->comp.release = relMs / 1000.0; dirty = true;
    }
    ImGui::SameLine(0, 10);
    if (RotaryKnob("##c_mk", "MAKEUP", &ch->comp.makeup, -12.0, 24.0, 0.0, "%+.1fdB", st.fonts,
                   44.0f, KnobTaper::Linear, true, ThemeColors::SigGreen)) dirty = true;

    ImGui::Spacing();
    ImGui::Separator();
    if (RotaryKnob("##ch_pan2", "PAN", &ch->pan, -1.0, 1.0, 0.0, "%+.2f", st.fonts,
                   44.0f, KnobTaper::Linear, true, ThemeColors::SigCyan)) dirty = true;
    ImGui::SameLine(0, 10);
    if (RotaryKnob("##ch_fad2", "FADER", &ch->fader, -60.0, 10.0, 0.0, "%+.1fdB", st.fonts,
                   44.0f, KnobTaper::Linear, false, ThemeColors::SigGreen)) dirty = true;
  }
  EndRackModule();

  if (dirty && slot >= 0) {
    st.commitChannel(static_cast<size_t>(slot));
  }
}

}  // namespace udac::ui
