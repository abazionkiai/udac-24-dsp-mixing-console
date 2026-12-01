#include "views/views.h"

#include <algorithm>
#include <cstdio>

#include "state/audio_math.h"
#include "widgets/controls.h"
#include "widgets/fader.h"
#include "widgets/knob.h"
#include "widgets/meter.h"

namespace udac::ui {

void DrawUniversalPreamp(ConsoleState& st, double nowSec, ImVec2 size) {
  ChannelParams* ch = st.boundPreampChannel();
  if (!ch) {
    if (BeginRackModule("##PreampEmpty", "UNIVERSAL PREAMP", "NO CHANNEL", size, st.fonts)) {
      ImGui::TextColored(Col4(ThemeColors::TextDim), "Click + INPUT to add a channel.");
    }
    EndRackModule();
    return;
  }
  const int slot = st.channelIndexById(ch->id);
  const bool pinned = (!st.preampPinnedTo.empty() && st.preampPinnedTo == ch->id);
  char sub[64];
  std::snprintf(sub, sizeof(sub), "CH %d · %s%s", slot + 1, ch->name.c_str(), pinned ? " [PINNED]" : "");

  if (BeginRackModule("##UniversalPreamp", "UNIVERSAL PREAMP", sub, size, st.fonts, ThemeColors::SigGreen)) {
    bool dirty = false;

    // Header bar: PIN, 48V, PAD -20, POLARITY, CLIP GUARD, INPUT CLASS
    if (IlluminatedButton(pinned ? "UNPIN" : "PIN", pinned, ThemeColors::SigWarn, ImVec2(56, 22), &st.fonts)) {
      st.preampPinnedTo = pinned ? std::string() : ch->id;
    }
    ImGui::SameLine(0, 6);
    if (IlluminatedButton("PAD -20", ch->pad, ThemeColors::SigWarn, ImVec2(64, 22), &st.fonts)) {
      ch->pad = !ch->pad; dirty = true;
    }
    ImGui::SameLine(0, 4);
    const bool allow48 = (ch->inputClass == InputClass::Mic || (ch->inputClass == InputClass::Di && ch->diOn));
    ImGui::BeginDisabled(!allow48);
    if (IlluminatedButton("48V", ch->phantom48 && allow48, ThemeColors::SigRed, ImVec2(42, 22), &st.fonts)) {
      ch->phantom48 = !ch->phantom48; dirty = true;
    }
    ImGui::EndDisabled();
    ImGui::SameLine(0, 4);
    if (IlluminatedButton("POL", ch->polarity, ThemeColors::SigCyan, ImVec2(40, 22), &st.fonts)) {
      ch->polarity = !ch->polarity; dirty = true;
    }
    ImGui::SameLine(0, 4);
    if (IlluminatedButton("GUARD", ch->clipGuard, ThemeColors::SigGreen, ImVec2(54, 22), &st.fonts)) {
      ch->clipGuard = !ch->clipGuard; dirty = true;
    }

    // Input Class selector
    ImGui::SameLine(0, 10);
    const char* clsNames[3] = {"MIC", "LINE", "DI"};
    const InputClass clsVals[3] = {InputClass::Mic, InputClass::Line, InputClass::Di};
    for (int i = 0; i < 3; ++i) {
      if (i > 0) ImGui::SameLine(0, 2);
      if (IlluminatedButton(clsNames[i], ch->inputClass == clsVals[i], ThemeColors::SigCyan,
                            ImVec2(42, 22), &st.fonts)) {
        ch->inputClass = clsVals[i];
        dirty = true;
      }
    }

    // Character selector (TUBE / TAPE / TRANS)
    ImGui::SameLine(0, 10);
    const char* charNames[3] = {"TUBE", "TAPE", "TRN"};
    const DriveChar charVals[3] = {DriveChar::Tube, DriveChar::Tape, DriveChar::Trans};
    for (int i = 0; i < 3; ++i) {
      if (i > 0) ImGui::SameLine(0, 2);
      if (IlluminatedButton(charNames[i], ch->driveChar == charVals[i], ThemeColors::SigWarn,
                            ImVec2(42, 22), &st.fonts)) {
        ch->driveChar = charVals[i];
        dirty = true;
      }
    }

    ImGui::Spacing();

    // Main preamp row: GAIN fader + PRE meter | Knobs + Filter Switches + DI/Hi-Z subpanel
    ImGui::BeginGroup();
    if (ConsoleFader("##pregain", &ch->sourceLevel, -60.0, 0.0, -12.0, 148.0f, st.fonts, "GAIN",
                     ThemeColors::SigGreen)) {
      dirty = true;
    }
    ImGui::SameLine(0, 6);
    const double preRms = (slot >= 0 && slot < static_cast<int>(kMaxChannels)) ? st.meters.chIn[slot][0] : 0.0;
    const double prePk  = (slot >= 0 && slot < static_cast<int>(kMaxChannels)) ? st.meters.chIn[slot][1] : 0.0;
    DrawLevelMeterVertical("##pre_m", preRms, prePk, nowSec, 10.0f, 148.0f, st.fonts, 18, true, "PRE");
    ImGui::EndGroup();

    ImGui::SameLine(0, 14);

    // Right column: rotary controls + readouts + conditional DI/Hi-Z panel
    ImGui::BeginGroup();

    // Live pre readout + gain-staging coach
    const double preRmsDb = LinearToDb(preRms);
    const double prePkDb  = LinearToDb(prePk);
    char rmsB[16], pkB[16];
    std::snprintf(rmsB, sizeof(rmsB), "%.1f", preRmsDb);
    std::snprintf(pkB, sizeof(pkB), "%.1f", prePkDb);
    const char* coach = (prePkDb > -1.0) ? "CLIP RISK"
                        : (preRmsDb > -12.0) ? "HOT"
                        : (preRmsDb >= -24.0) ? "OPTIMAL (-18)"
                        : (preRmsDb > -55.0) ? "LOW" : "SILENT";
    const ImU32 coachCol = (prePkDb > -1.0) ? ThemeColors::SigRed
                           : (preRmsDb >= -24.0 && preRmsDb <= -12.0) ? ThemeColors::SigGreen
                           : ThemeColors::TextDim;

    DrawReadoutWell("PRE RMS", rmsB, ThemeColors::SigGreen, st.fonts, 68.0f);
    ImGui::SameLine(0, 5);
    DrawReadoutWell("PRE PEAK", pkB, prePkDb > -2.0 ? ThemeColors::SigRed : ThemeColors::SigCyan, st.fonts, 68.0f);
    ImGui::SameLine(0, 5);
    DrawReadoutWell("GAIN STAGE", coach, coachCol, st.fonts, 118.0f);

    ImGui::Spacing();

    // Knobs row: TRIM, DRIVE, HPF FREQ, LPF FREQ, TIME ALIGN
    if (RotaryKnob("##trim", "TRIM", &ch->trim, -24.0, 24.0, 0.0, "%+.1f", st.fonts, 42.0f,
                   KnobTaper::Linear, true, ThemeColors::SigCyan)) dirty = true;
    ImGui::SameLine(0, 6);
    if (RotaryKnob("##drive", "DRIVE", &ch->driveDb, 0.0, 12.0, 0.0, "%.1fdB", st.fonts, 42.0f,
                   KnobTaper::Linear, false, ThemeColors::SigWarn)) dirty = true;
    ImGui::SameLine(0, 6);
    if (RotaryKnob("##hpf", "HPF HZ", &ch->hpfFreq, 20.0, 8000.0, 80.0, "%.0f", st.fonts, 42.0f,
                   KnobTaper::Log, false, ch->hpfOn ? ThemeColors::SigGreen : ThemeColors::TextFaint)) dirty = true;
    ImGui::SameLine(0, 6);
    if (RotaryKnob("##lpf", "LPF HZ", &ch->lpfFreq, 2000.0, 20000.0, 16000.0, "%.0f", st.fonts, 42.0f,
                   KnobTaper::Log, false, ch->lpfOn ? ThemeColors::SigGreen : ThemeColors::TextFaint)) dirty = true;
    ImGui::SameLine(0, 6);
    if (RotaryKnob("##delay", "ALIGN", &ch->delayMs, 0.0, 200.0, 0.0, "%.1fms", st.fonts, 42.0f,
                   KnobTaper::Linear, false, ThemeColors::SigCyan)) dirty = true;

    // Filter enables & quick source selector
    if (IlluminatedButton("HPF", ch->hpfOn, ThemeColors::SigGreen, ImVec2(48, 22), &st.fonts)) {
      ch->hpfOn = !ch->hpfOn; dirty = true;
    }
    ImGui::SameLine(0, 4);
    if (IlluminatedButton("LPF", ch->lpfOn, ThemeColors::SigGreen, ImVec2(48, 22), &st.fonts)) {
      ch->lpfOn = !ch->lpfOn; dirty = true;
    }
    ImGui::SameLine(0, 10);
    // Quick source pills (OPEN / PINK / SINE / FILE)
    const char* srcLbls[4] = {"OPEN", "PINK", "SINE", "FILE"};
    const SourceType srcVals[4] = {SourceType::Open, SourceType::Pink, SourceType::Sine, SourceType::File};
    for (int i = 0; i < 4; ++i) {
      if (i > 0) ImGui::SameLine(0, 3);
      if (IlluminatedButton(srcLbls[i], ch->source == srcVals[i], ThemeColors::SigCyan,
                            ImVec2(46, 22), &st.fonts)) {
        if (srcVals[i] == SourceType::File && !ch->hasFile && st.requestOpenWavFile) {
          st.requestOpenWavFile(ch->id);
        } else {
          ch->source = srcVals[i];
          dirty = true;
        }
      }
    }

    // Conditional Instrument Hi-Z & DI Box panel when inputClass == DI
    if (ch->inputClass == InputClass::Di) {
      ImGui::Spacing();
      ImGui::Separator();
      const auto rlc = SolveInstrumentLoad(ch->instPickup, ch->instZ, ch->instCablePf);
      if (IlluminatedButton(ch->diOn ? "DI IN" : "DI OUT", ch->diOn, ThemeColors::SigGreen, ImVec2(56, 22), &st.fonts)) {
        ch->diOn = !ch->diOn; dirty = true;
      }
      ImGui::SameLine(0, 4);
      if (IlluminatedButton(ch->diType == DiType::Active ? "ACTIVE" : "PASSIVE", true,
                            ThemeColors::SigCyan, ImVec2(64, 22), &st.fonts)) {
        ch->diType = (ch->diType == DiType::Active) ? DiType::Passive : DiType::Active;
        dirty = true;
      }
      ImGui::SameLine(0, 4);
      if (IlluminatedButton(ch->diLift ? "GND LIFT" : "GND", ch->diLift, ThemeColors::SigWarn, ImVec2(68, 22), &st.fonts)) {
        ch->diLift = !ch->diLift; dirty = true;
      }
      ImGui::SameLine(0, 4);
      if (IlluminatedButton("HUM TEST", ch->diHumTest, ThemeColors::SigRed, ImVec2(72, 22), &st.fonts)) {
        ch->diHumTest = !ch->diHumTest; dirty = true;
      }
      ImGui::SameLine(0, 8);
      if (st.fonts.mono) ImGui::PushFont(st.fonts.mono);
      ImGui::TextColored(Col4(ThemeColors::SigCyan), "RES %.1fkHz (%+.1fdB) LOSS %.1fdB",
                         rlc.resFreqHz / 1000.0, rlc.resPeakDb, rlc.levelLossDb);
      if (st.fonts.mono) ImGui::PopFont();
    }

    // Compact clickable signal flow ribbon
    ImGui::Spacing();
    struct StageChip { const char* name; bool on; WorkspaceId target; };
    const StageChip chips[] = {
        {"GAIN", true, WorkspaceId::Console},
        {"HPF",  ch->hpfOn, WorkspaceId::Channel},
        {"PEQ",  ch->peqOn, WorkspaceId::Channel},
        {"DYN",  ch->compOn, WorkspaceId::Dynamics},
        {"GEQ",  !ch->geqInstanceId.empty(), WorkspaceId::Geq},
        {"MAIN", ch->mainOn, WorkspaceId::Console},
    };
    for (size_t i = 0; i < 6; ++i) {
      if (i > 0) ImGui::SameLine(0, 4);
      if (IlluminatedButton(chips[i].name, chips[i].on, ThemeColors::SigGreen, ImVec2(48, 20), &st.fonts)) {
        st.activeWorkspace = chips[i].target;
      }
    }

    ImGui::EndGroup();

    if (dirty && slot >= 0) {
      st.commitChannel(static_cast<size_t>(slot));
    }
  }
  EndRackModule();
}

void DrawChannelOutput(ConsoleState& st, double nowSec, ImVec2 size) {
  ChannelParams* ch = st.boundPreampChannel();
  if (!ch) {
    if (BeginRackModule("##ChOutEmpty", "CHANNEL OUTPUT", "NONE", size, st.fonts)) {
      ImGui::TextColored(Col4(ThemeColors::TextDim), "No channel selected.");
    }
    EndRackModule();
    return;
  }
  const int slot = st.channelIndexById(ch->id);
  char sub[48];
  std::snprintf(sub, sizeof(sub), "CH %d STRIP", slot + 1);

  if (BeginRackModule("##ChannelOutput", "CHANNEL OUTPUT", sub, size, st.fonts, ThemeColors::SigCyan)) {
    bool dirty = false;

    // Left: long-throw channel FADER + POST LevelMeter
    ImGui::BeginGroup();
    if (ConsoleFader("##chfader", &ch->fader, -60.0, 10.0, 0.0, 182.0f, st.fonts, "FADER",
                     ThemeColors::SigCyan)) {
      dirty = true;
    }
    ImGui::SameLine(0, 6);
    const double postRms = (slot >= 0 && slot < static_cast<int>(kMaxChannels)) ? st.meters.chOut[slot][0] : 0.0;
    const double postPk  = (slot >= 0 && slot < static_cast<int>(kMaxChannels)) ? st.meters.chOut[slot][1] : 0.0;
    DrawLevelMeterVertical("##post_m", postRms, postPk, nowSec, 10.0f, 182.0f, st.fonts, 18, true, "POST");
    ImGui::EndGroup();

    ImGui::SameLine(0, 14);

    // Right: MUTE / SOLO / MAIN / CUE PFL / PAN / 4× AUX Sends / Jump buttons
    ImGui::BeginGroup();
    if (IlluminatedButton("MUTE", ch->mute, ThemeColors::SigRed, ImVec2(66, 26), &st.fonts)) {
      ch->mute = !ch->mute; dirty = true;
    }
    ImGui::SameLine(0, 5);
    if (IlluminatedButton("SOLO", ch->solo, ThemeColors::MeterYellow, ImVec2(66, 26), &st.fonts)) {
      ch->solo = !ch->solo; dirty = true;
    }

    if (IlluminatedButton("MAIN MIX", ch->mainOn, ThemeColors::SigGreen, ImVec2(66, 24), &st.fonts)) {
      ch->mainOn = !ch->mainOn; dirty = true;
    }
    ImGui::SameLine(0, 5);
    const std::string pflKey = "PFL:" + ch->id;
    const bool cueOn = (st.cfg.master.monitorSource == pflKey);
    if (IlluminatedButton("CUE PFL", cueOn, ThemeColors::SigCyan, ImVec2(66, 24), &st.fonts)) {
      st.setMonitorSource(cueOn ? "MAIN" : pflKey);
    }

    ImGui::Spacing();
    if (RotaryKnob("##pan", "PAN", &ch->pan, -1.0, 1.0, 0.0, "%+.2f", st.fonts, 40.0f,
                   KnobTaper::Linear, true, ThemeColors::SigCyan)) {
      dirty = true;
    }

    // 4× AUX Sends compact grid (2×2)
    for (size_t s = 0; s < ch->sends.size() && s < 4; ++s) {
      if (s % 2 == 1) ImGui::SameLine(0, 6);
      ImGui::PushID(static_cast<int>(s));
      bool sendOn = (s < ch->sendOns.size()) ? ch->sendOns[s].second : false;
      ImGui::BeginGroup();
      if (IlluminatedButton(ch->sends[s].first.c_str(), sendOn, ThemeColors::SigGreen, ImVec2(64, 18), &st.fonts)) {
        if (s < ch->sendOns.size()) {
          ch->sendOns[s].second = !sendOn;
          dirty = true;
        }
      }
      if (RotaryKnob("##auxk", "", &ch->sends[s].second, -60.0, 6.0, -60.0, "%+.0fdB", st.fonts,
                     32.0f, KnobTaper::Linear, false, sendOn ? ThemeColors::SigGreen : ThemeColors::TextFaint)) {
        dirty = true;
      }
      ImGui::EndGroup();
      ImGui::PopID();
    }

    // Quick workspace jump buttons
    if (BezelButton("PEQ", ch->peqOn, ThemeColors::SigCyan, ImVec2(43, 22))) st.activeWorkspace = WorkspaceId::Channel;
    ImGui::SameLine(0, 3);
    if (BezelButton("DYN", ch->compOn, ThemeColors::SigWarn, ImVec2(43, 22))) st.activeWorkspace = WorkspaceId::Dynamics;
    ImGui::SameLine(0, 3);
    if (BezelButton("GEQ", !ch->geqInstanceId.empty(), ThemeColors::SigGreen, ImVec2(43, 22))) st.activeWorkspace = WorkspaceId::Geq;

    ImGui::EndGroup();

    if (dirty && slot >= 0) {
      st.commitChannel(static_cast<size_t>(slot));
    }
  }
  EndRackModule();
}

}  // namespace udac::ui
