#pragma once

#include <cstdint>

namespace udac::ui {

enum class PowerState : uint8_t {
  Interactive60Hz = 0,  // User dragging/clicking/typing/resizing -> 60 Hz VSync
  ActiveMeters30Hz,     // Live audio > -80 dBFS or ballistics decaying -> 30 Hz
  DeepIdle0Hz,          // Window visible, silent & settled -> 0 fps (250 ms probe)
  Minimized0Hz,         // Window minimized or occluded -> 0 fps (block on OS event)
};

const char* PowerStateLabel(PowerState st);

struct SchedulerConfig {
  double interactiveHoldSec = 0.25;  // Keep 60 Hz for 250 ms after last input
  double silentHoldSec      = 1.50;  // Keep 30 Hz for 1.5 s after audio drops silent
  double activeMeterFps     = 30.0;  // Live meter/RTA render cadence
  double interactiveFps     = 60.0;  // Active drag/interaction cadence
  int    deepIdleProbeMs    = 250;   // Wake cadence in DeepIdle0Hz to check audio/clock
  double silenceLinear      = 1e-4;  // -80 dBFS linear threshold
};

struct SchedulerDecision {
  PowerState state = PowerState::Interactive60Hz;
  bool shouldRender = true;
  int  waitTimeoutMs = 0;  // <0 = wait indefinitely (SDL_WaitEvent), >=0 = SDL_WaitEventTimeout
};

// Pure, deterministic zero-heat frame scheduler (no SDL dependency; unit-testable).
class FrameScheduler {
 public:
  explicit FrameScheduler(SchedulerConfig cfg = {});

  void onInputEvent(double nowSec);
  void onWindowMinimized(bool minimized, double nowSec);
  void onWindowExposed(double nowSec);
  void onAudioActivity(double maxLinearLevel, bool recording, double nowSec);
  void forceRender(double nowSec);

  // Computes whether to draw a frame right now and how long to sleep if not.
  SchedulerDecision evaluate(double nowSec) const;
  void onFrameRendered(double nowSec);

  PowerState state() const { return lastState_; }
  double measuredFps() const { return measuredFps_; }
  uint64_t totalFrames() const { return totalFrames_; }

 private:
  SchedulerConfig cfg_;
  bool minimized_         = false;
  bool dirty_             = true;
  double lastInputSec_    = 0.0;
  double lastAudioSec_    = -100.0;
  double lastRenderSec_   = -100.0;
  double fpsWindowSec_    = 0.0;
  uint32_t fpsFrames_     = 0;
  double measuredFps_     = 0.0;
  uint64_t totalFrames_   = 0;
  mutable PowerState lastState_ = PowerState::Interactive60Hz;
};

}  // namespace udac::ui
