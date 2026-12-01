#include <cstdio>
#include <cstdlib>

#include "app/frame_scheduler.h"

#define CHECK(cond, msg)                                                      \
  do {                                                                        \
    if (!(cond)) {                                                            \
      std::fprintf(stderr, "FAIL [%s:%d]: %s\n", __FILE__, __LINE__, (msg));  \
      std::exit(1);                                                           \
    }                                                                         \
  } while (0)

int main() {
  using namespace udac::ui;

  SchedulerConfig cfg;
  cfg.interactiveHoldSec = 0.25;
  cfg.silentHoldSec      = 1.50;
  cfg.activeMeterFps     = 30.0;
  cfg.interactiveFps     = 60.0;
  cfg.deepIdleProbeMs    = 250;
  FrameScheduler sched(cfg);

  // 1. Fresh input -> Interactive60Hz, render immediately
  sched.onInputEvent(10.0);
  auto d = sched.evaluate(10.0);
  CHECK(d.state == PowerState::Interactive60Hz && d.shouldRender, "initial input renders at 60 Hz");
  sched.onFrameRendered(10.0);

  // Right after rendering, wait ~16 ms
  d = sched.evaluate(10.002);
  CHECK(d.state == PowerState::Interactive60Hz && !d.shouldRender && d.waitTimeoutMs > 0 && d.waitTimeoutMs <= 18,
        "paces 60 Hz frame interval");

  // 2. Audio active after interactive window expires -> ActiveMeters30Hz
  sched.onAudioActivity(0.1, false, 10.5);
  d = sched.evaluate(10.5);
  CHECK(d.state == PowerState::ActiveMeters30Hz && d.shouldRender, "active audio drops to 30 Hz");
  sched.onFrameRendered(10.5);
  d = sched.evaluate(10.505);
  CHECK(d.state == PowerState::ActiveMeters30Hz && !d.shouldRender && d.waitTimeoutMs >= 25 && d.waitTimeoutMs <= 34,
        "paces 30 Hz meter interval");

  // 3. Audio drops silent & hold window settles -> DeepIdle0Hz (0 fps, 250 ms probe)
  sched.onAudioActivity(0.0, false, 12.2);
  d = sched.evaluate(12.2);
  CHECK(d.state == PowerState::DeepIdle0Hz && !d.shouldRender && d.waitTimeoutMs == 250,
        "enters DeepIdle0Hz (0 fps) when audio silent and ballistics settled");

  // 4. Minimized -> Minimized0Hz (-1 ms indefinite OS wait) even if audio is active
  sched.onAudioActivity(0.5, true, 12.3);
  sched.onWindowMinimized(true, 12.3);
  d = sched.evaluate(12.3);
  CHECK(d.state == PowerState::Minimized0Hz && !d.shouldRender && d.waitTimeoutMs == -1,
        "minimized window blocks indefinitely (0% GPU/UI CPU)");

  // 5. Restored -> wakes immediately into Interactive60Hz
  sched.onWindowExposed(15.0);
  d = sched.evaluate(15.0);
  CHECK(d.state == PowerState::Interactive60Hz && d.shouldRender,
        "window restore wakes immediately to render");

  std::printf("test_ui_scheduler: ALL CHECKS PASSED\n");
  return 0;
}
