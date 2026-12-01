// UDAC Studio — Single-Process Native C++20 GPU-Rendered Digital Audio Console
// Links udac_engine_core statically in-process with SDL3 + Dear ImGui + D3D11/OpenGL3.

#include <SDL3/SDL.h>
#include <SDL3/SDL_main.h>

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>

#include "app/gpu_backend.h"
#include "app/theme.h"
#include "imgui.h"
#include "imgui_impl_sdl3.h"
#include "state/console_state.h"
#include "views/views.h"

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <shellapi.h>
#endif

namespace {

struct PendingWavLoad {
  std::mutex mtx;
  std::string channelId;
  std::string filePath;
  bool ready = false;
};

PendingWavLoad g_pendingWav;

void SDLCALL onWavFileChosen(void* userdata, const char* const* filelist, int /*filter*/) {
  auto* chIdPtr = static_cast<std::string*>(userdata);
  std::string chId = chIdPtr ? *chIdPtr : std::string();
  delete chIdPtr;
  if (filelist && filelist[0] && filelist[0][0]) {
    std::lock_guard<std::mutex> lock(g_pendingWav.mtx);
    g_pendingWav.channelId = std::move(chId);
    g_pendingWav.filePath  = filelist[0];
    g_pendingWav.ready     = true;
  }
}

void openFolderInOs(const std::string& path) {
#if defined(_WIN32)
  ShellExecuteA(nullptr, "open", path.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
#else
  std::string cmd = "xdg-open \"" + path + "\" &";
  (void)std::system(cmd.c_str());
#endif
}

double monotonicSec() {
  return static_cast<double>(SDL_GetTicksNS()) * 1e-9;
}

}  // namespace

int main(int argc, char** argv) {
  bool smokeMode = false;
  int autoCloseMs = 0;
  bool startVirtual = false;

  for (int i = 1; i < argc; ++i) {
    if (std::strcmp(argv[i], "--smoke-test") == 0) {
      smokeMode = true;
      autoCloseMs = 2000;
    } else if (std::strcmp(argv[i], "--virtual") == 0) {
      startVirtual = true;
    } else if (std::strncmp(argv[i], "--auto-close-ms=", 16) == 0) {
      autoCloseMs = std::atoi(argv[i] + 16);
    }
  }

  if (!SDL_Init(SDL_INIT_VIDEO | SDL_INIT_EVENTS)) {
    std::fprintf(stderr, "[udac_studio] SDL_Init failed: %s\n", SDL_GetError());
    return 1;
  }

  SDL_WindowFlags winFlags = SDL_WINDOW_RESIZABLE | SDL_WINDOW_HIGH_PIXEL_DENSITY;
#if !defined(_WIN32)
  winFlags |= SDL_WINDOW_OPENGL;
#endif
  SDL_Window* window = SDL_CreateWindow(
      "UDAC Studio — Universal Digital Audio Console", 1500, 920, winFlags);
  if (!window) {
    std::fprintf(stderr, "[udac_studio] SDL_CreateWindow failed: %s\n", SDL_GetError());
    SDL_Quit();
    return 1;
  }
  SDL_SetWindowMinimumSize(window, 1120, 680);

  IMGUI_CHECKVERSION();
  ImGui::CreateContext();
  ImGuiIO& io = ImGui::GetIO();
  io.IniFilename = nullptr;  // Do not clutter working directory with imgui.ini
  io.ConfigFlags |= ImGuiConfigFlags_NavEnableKeyboard;

  const float dpiScale = std::clamp(SDL_GetWindowDisplayScale(window), 1.0f, 3.0f);
  udac::ui::ApplyConsoleTheme(dpiScale);
  const udac::ui::FontSet fonts = udac::ui::LoadConsoleFonts(dpiScale);

  udac::ui::GpuBackend gpu;
  std::string gpuErr;
  if (!gpu.init(window, gpuErr)) {
    std::fprintf(stderr, "[udac_studio] GPU backend init failed: %s\n", gpuErr.c_str());
    ImGui::DestroyContext();
    SDL_DestroyWindow(window);
    SDL_Quit();
    return 2;
  }

  udac::ui::ConsoleState state;
  state.fonts = fonts;
  state.gpuBackendName = gpu.backendName();
  state.uploadTexture = [&gpu](uint32_t slot, int w, int h, const uint8_t* rgba) {
    return gpu.createOrUpdateTexture(slot, w, h, rgba);
  };
  state.requestOpenWavFile = [window](const std::string& chId) {
    static const SDL_DialogFileFilter kFilters[] = {
        {"WAV Audio", "wav"},
        {"All Files", "*"},
    };
    auto* heapId = new std::string(chId);
    SDL_ShowOpenFileDialog(onWavFileChosen, heapId, window, kFilters, 2, nullptr, false);
  };
  state.requestOpenFolder = [](const std::string& folder) {
    openFolderInOs(folder);
  };

  if (startVirtual) {
    state.selectedDeviceId = "virtual";
  }
  std::string initErr;
  if (!state.initialize(udac::ui::GetUdacUserDataRoot(), true, initErr)) {
    std::fprintf(stderr, "[udac_studio] ConsoleState init failed: %s\n", initErr.c_str());
    gpu.shutdown();
    ImGui::DestroyContext();
    SDL_DestroyWindow(window);
    SDL_Quit();
    return 3;
  }

  const double startSec = monotonicSec();
  state.scheduler.onInputEvent(startSec);
  const float clearRgba[4] = {0.055f, 0.071f, 0.094f, 1.0f};  // #0e1218

  bool running = true;
  while (running) {
    const double nowPre = monotonicSec();
    if (autoCloseMs > 0 && (nowPre - startSec) * 1000.0 >= static_cast<double>(autoCloseMs)) {
      break;
    }

    // Check asynchronous native file dialog result
    {
      std::string chId, path;
      {
        std::lock_guard<std::mutex> lock(g_pendingWav.mtx);
        if (g_pendingWav.ready) {
          chId = std::move(g_pendingWav.channelId);
          path = std::move(g_pendingWav.filePath);
          g_pendingWav.ready = false;
        }
      }
      if (!chId.empty() && !path.empty()) {
        state.loadWavIntoChannel(chId, path);
        state.scheduler.onInputEvent(nowPre);
      }
    }

    // Drain any queued SDL events without blocking first
    SDL_Event ev;
    auto handleEvent = [&](const SDL_Event& e, double t) {
      ImGui_ImplSDL3_ProcessEvent(&e);
      if (e.type == SDL_EVENT_QUIT) {
        running = false;
      } else if (e.type == SDL_EVENT_WINDOW_CLOSE_REQUESTED &&
                 e.window.windowID == SDL_GetWindowID(window)) {
        running = false;
      } else if (e.type == SDL_EVENT_WINDOW_MINIMIZED) {
        state.scheduler.onWindowMinimized(true, t);
      } else if (e.type == SDL_EVENT_WINDOW_RESTORED || e.type == SDL_EVENT_WINDOW_EXPOSED) {
        state.scheduler.onWindowExposed(t);
      } else if (e.type == SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED || e.type == SDL_EVENT_WINDOW_RESIZED) {
        int pw = 0, ph = 0;
        SDL_GetWindowSizeInPixels(window, &pw, &ph);
        gpu.resize(pw, ph);
        state.scheduler.onInputEvent(t);
      } else if (e.type == SDL_EVENT_MOUSE_MOTION || e.type == SDL_EVENT_MOUSE_BUTTON_DOWN ||
                 e.type == SDL_EVENT_MOUSE_BUTTON_UP || e.type == SDL_EVENT_MOUSE_WHEEL ||
                 e.type == SDL_EVENT_KEY_DOWN || e.type == SDL_EVENT_KEY_UP ||
                 e.type == SDL_EVENT_TEXT_INPUT) {
        state.scheduler.onInputEvent(t);
      }
    };

    while (SDL_PollEvent(&ev)) {
      handleEvent(ev, monotonicSec());
    }
    if (!running) break;

    const double now = monotonicSec();
    state.pollTelemetry(now, false);
    state.tickPersistence(now);

    const auto decision = state.scheduler.evaluate(now);
    if (!decision.shouldRender) {
      if (decision.waitTimeoutMs < 0) {
        // Minimized0Hz: true zero-CPU OS wait until restored/exposed/quit!
        if (SDL_WaitEvent(&ev)) {
          handleEvent(ev, monotonicSec());
        }
      } else {
        int waitMs = decision.waitTimeoutMs;
        if (autoCloseMs > 0) {
          const int remMs = std::max(1, autoCloseMs - static_cast<int>((now - startSec) * 1000.0));
          waitMs = std::min(waitMs, remMs);
        }
        if (SDL_WaitEventTimeout(&ev, waitMs)) {
          handleEvent(ev, monotonicSec());
        }
      }
      continue;
    }

    // Single unified GPU frame submission
    gpu.newFrame();
    ImGui::NewFrame();
    udac::ui::DrawConsoleShell(state, now);
    ImGui::Render();
    gpu.renderFrame(ImGui::GetDrawData(), clearRgba, decision.state == udac::ui::PowerState::Interactive60Hz);
    state.scheduler.onFrameRendered(monotonicSec());
  }

  if (smokeMode) {
    std::printf("[udac_studio] smoke-test complete: frames=%llu backend=%s device=%s\n",
                static_cast<unsigned long long>(state.scheduler.totalFrames()),
                gpu.backendName(), state.engine.activeDeviceId().c_str());
  }

  // Orderly teardown: stop recording, flush state.json + SQLite WAL, stop WASAPI, release GPU
  state.shutdown();
  gpu.shutdown();
  ImGui::DestroyContext();
  SDL_DestroyWindow(window);
  SDL_Quit();
  return 0;
}
