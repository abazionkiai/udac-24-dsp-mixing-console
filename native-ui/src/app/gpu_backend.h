#pragma once

#include <cstdint>
#include <string>
#include <SDL3/SDL.h>
#include "imgui.h"

namespace udac::ui {

// Cross-platform minimal GPU backend: Direct3D 11 (Windows) / OpenGL 3.3 (Linux).
class GpuBackend {
 public:
  GpuBackend();
  ~GpuBackend();
  GpuBackend(const GpuBackend&) = delete;
  GpuBackend& operator=(const GpuBackend&) = delete;

  bool init(SDL_Window* window, std::string& err);
  void shutdown();
  void resize(int width, int height);

  void newFrame();
  void renderFrame(ImDrawData* drawData, const float clearRgba[4], bool vsync);

  // Dynamic RGBA8 streaming texture (used for zero-CPU waterfall spectrogram).
  ImTextureID createOrUpdateTexture(uint32_t slot, int width, int height, const uint8_t* rgba);

  const char* backendName() const;

 private:
  struct Impl;
  Impl* impl_ = nullptr;
};

}  // namespace udac::ui
