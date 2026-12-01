#pragma once

#include "state/console_state.h"

namespace udac::ui {

// Main frame chrome
void DrawTopBar(ConsoleState& st, double nowSec, float width);
void DrawNavRail(ConsoleState& st, float height);
void DrawFooterBar(ConsoleState& st, float width);
void DrawInputTabBar(ConsoleState& st, double nowSec, float width);

// Reusable channel front-end & output strip
void DrawUniversalPreamp(ConsoleState& st, double nowSec, ImVec2 size);
void DrawChannelOutput(ConsoleState& st, double nowSec, ImVec2 size);

// Phase 1 full workspaces
void DrawOverviewWorkspace(ConsoleState& st, double nowSec);
void DrawConsoleWorkspace(ConsoleState& st, double nowSec);
void DrawChannelWorkspace(ConsoleState& st, double nowSec);
void DrawGeqWorkspace(ConsoleState& st, double nowSec);
void DrawDynamicsWorkspace(ConsoleState& st, double nowSec);
void DrawAnalyzerWorkspace(ConsoleState& st, double nowSec);
void DrawDevicesWorkspace(ConsoleState& st, double nowSec);

// Phase 2/3 roadmap workspaces (wired cleanly to real engine state where available)
void DrawRoadmapWorkspace(ConsoleState& st, double nowSec);

// Master shell entry point called once per ImGui frame
void DrawConsoleShell(ConsoleState& st, double nowSec);

}  // namespace udac::ui
