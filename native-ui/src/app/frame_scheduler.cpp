#include "app/frame_scheduler.h"

#include <algorithm>
#include <cmath>

namespace udac::ui {

const char* PowerStateLabel(PowerState st) {
  switch (st) {
    case PowerState::Interactive60Hz:  return "60 Hz INTERACTIVE";
    case PowerState::ActiveMeters30Hz: return "30 Hz LIVE METERS";
    case PowerState::DeepIdle0Hz:      return "0 Hz DEEP IDLE";
    case PowerState::Minimized0Hz:     return "0 Hz SUSPENDED";
  }
  return "IDLE";
}

FrameScheduler::FrameScheduler(SchedulerConfig cfg) : cfg_(cfg) {}

void FrameScheduler::onInputEvent(double nowSec) {
  lastInputSec_ = nowSec;
  dirty_ = true;
}

void FrameScheduler::onWindowMinimized(bool minimized, double nowSec) {
  minimized_ = minimized;
  if (!minimized) {
    lastInputSec_ = nowSec;
    dirty_ = true;
  }
}

void FrameScheduler::onWindowExposed(double nowSec) {
  minimized_ = false;
  lastInputSec_ = nowSec;
  dirty_ = true;
}

void FrameScheduler::onAudioActivity(double maxLinearLevel, bool recording, double nowSec) {
  if (maxLinearLevel >= cfg_.silenceLinear || recording) {
    lastAudioSec_ = nowSec;
  }
}

void FrameScheduler::forceRender(double nowSec) {
  (void)nowSec;
  dirty_ = true;
}

SchedulerDecision FrameScheduler::evaluate(double nowSec) const {
  SchedulerDecision d{};
  if (minimized_) {
    d.state = PowerState::Minimized0Hz;
    d.shouldRender = false;
    d.waitTimeoutMs = -1;  // Block indefinitely until OS restores/exposes/quits
    lastState_ = d.state;
    return d;
  }

  const bool interactive = (nowSec - lastInputSec_) < cfg_.interactiveHoldSec;
  const bool audioActive = (nowSec - lastAudioSec_) < cfg_.silentHoldSec;

  if (interactive) {
    d.state = PowerState::Interactive60Hz;
    const double period = 1.0 / std::max(1.0, cfg_.interactiveFps);
    const double elapsed = nowSec - lastRenderSec_;
    if (dirty_ || elapsed >= period - 0.001) {
      d.shouldRender = true;
      d.waitTimeoutMs = 0;
    } else {
      d.shouldRender = false;
      d.waitTimeoutMs = std::max(1, static_cast<int>(std::ceil((period - elapsed) * 1000.0)));
    }
    lastState_ = d.state;
    return d;
  }

  if (audioActive) {
    d.state = PowerState::ActiveMeters30Hz;
    const double period = 1.0 / std::max(1.0, cfg_.activeMeterFps);
    const double elapsed = nowSec - lastRenderSec_;
    if (dirty_ || elapsed >= period - 0.001) {
      d.shouldRender = true;
      d.waitTimeoutMs = 0;
    } else {
      d.shouldRender = false;
      d.waitTimeoutMs = std::max(1, static_cast<int>(std::ceil((period - elapsed) * 1000.0)));
    }
    lastState_ = d.state;
    return d;
  }

  // Visible window, silent audio & ballistics settled: draw once if dirty, then 0 fps!
  d.state = PowerState::DeepIdle0Hz;
  if (dirty_) {
    d.shouldRender = true;
    d.waitTimeoutMs = 0;
  } else {
    d.shouldRender = false;
    d.waitTimeoutMs = cfg_.deepIdleProbeMs;
  }
  lastState_ = d.state;
  return d;
}

void FrameScheduler::onFrameRendered(double nowSec) {
  dirty_ = false;
  lastRenderSec_ = nowSec;
  ++totalFrames_;
  ++fpsFrames_;
  if (fpsWindowSec_ <= 0.0) {
    fpsWindowSec_ = nowSec;
  } else if (nowSec - fpsWindowSec_ >= 1.0) {
    measuredFps_ = static_cast<double>(fpsFrames_) / (nowSec - fpsWindowSec_);
    fpsFrames_ = 0;
    fpsWindowSec_ = nowSec;
  }
}

}  // namespace udac::ui
