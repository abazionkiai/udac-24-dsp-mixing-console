#include "app/gpu_backend.h"

#include <array>
#include <cstring>

#include "imgui_impl_sdl3.h"

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_4.h>
#include <dwmapi.h>
#include "imgui_impl_dx11.h"
#else
#include <SDL3/SDL_opengl.h>
#include "imgui_impl_opengl3.h"
#endif

namespace udac::ui {

namespace {
constexpr size_t kMaxDynamicTextures = 8;
}  // namespace

#if defined(_WIN32)

struct GpuBackend::Impl {
  SDL_Window* window = nullptr;
  ID3D11Device* device = nullptr;
  ID3D11DeviceContext* ctx = nullptr;
  IDXGISwapChain1* swapChain = nullptr;
  ID3D11RenderTargetView* rtv = nullptr;
  HANDLE waitableObj = nullptr;
  bool warpFallback = false;

  struct DynTex {
    ID3D11Texture2D* tex = nullptr;
    ID3D11ShaderResourceView* srv = nullptr;
    int w = 0, h = 0;
  };
  std::array<DynTex, kMaxDynamicTextures> textures{};

  void createRtv() {
    ID3D11Texture2D* backBuf = nullptr;
    if (SUCCEEDED(swapChain->GetBuffer(0, IID_PPV_ARGS(&backBuf))) && backBuf) {
      device->CreateRenderTargetView(backBuf, nullptr, &rtv);
      backBuf->Release();
    }
  }
  void releaseRtv() {
    if (rtv) { rtv->Release(); rtv = nullptr; }
  }
};

GpuBackend::GpuBackend() : impl_(new Impl()) {}
GpuBackend::~GpuBackend() { shutdown(); delete impl_; }

bool GpuBackend::init(SDL_Window* window, std::string& err) {
  impl_->window = window;
  HWND hwnd = static_cast<HWND>(SDL_GetPointerProperty(
      SDL_GetWindowProperties(window), SDL_PROP_WINDOW_WIN32_HWND_POINTER, nullptr));
  if (!hwnd) { err = "Failed to obtain Win32 HWND from SDL3 window"; return false; }

  // Native Windows 10/11 dark titlebar (DWMWA_USE_IMMERSIVE_DARK_MODE = 20)
  const BOOL dark = TRUE;
  DwmSetWindowAttribute(hwnd, 20, &dark, sizeof(dark));

  const D3D_FEATURE_LEVEL levels[] = { D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_10_0 };
  D3D_FEATURE_LEVEL gotLevel = D3D_FEATURE_LEVEL_11_0;
  UINT flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT;
  HRESULT hr = D3D11CreateDevice(
      nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, flags,
      levels, 2, D3D11_SDK_VERSION, &impl_->device, &gotLevel, &impl_->ctx);
  if (FAILED(hr)) {
    // Graceful software WARP fallback (e.g. headless CI / VM without GPU)
    hr = D3D11CreateDevice(
        nullptr, D3D_DRIVER_TYPE_WARP, nullptr, flags,
        levels, 2, D3D11_SDK_VERSION, &impl_->device, &gotLevel, &impl_->ctx);
    impl_->warpFallback = true;
  }
  if (FAILED(hr) || !impl_->device || !impl_->ctx) {
    err = "D3D11CreateDevice failed";
    return false;
  }

  IDXGIDevice* dxgiDevice = nullptr;
  IDXGIAdapter* adapter = nullptr;
  IDXGIFactory2* factory = nullptr;
  hr = impl_->device->QueryInterface(IID_PPV_ARGS(&dxgiDevice));
  if (SUCCEEDED(hr)) hr = dxgiDevice->GetAdapter(&adapter);
  if (SUCCEEDED(hr)) hr = adapter->GetParent(IID_PPV_ARGS(&factory));

  DXGI_SWAP_CHAIN_DESC1 scd{};
  scd.Width = 0;
  scd.Height = 0;
  scd.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
  scd.SampleDesc.Count = 1;
  scd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
  scd.BufferCount = 2;
  scd.Scaling = DXGI_SCALING_STRETCH;
  scd.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;
  scd.AlphaMode = DXGI_ALPHA_MODE_IGNORE;
  scd.Flags = DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT;

  if (SUCCEEDED(hr) && factory) {
    hr = factory->CreateSwapChainForHwnd(impl_->device, hwnd, &scd, nullptr, nullptr, &impl_->swapChain);
    if (SUCCEEDED(hr)) {
      factory->MakeWindowAssociation(hwnd, DXGI_MWA_NO_ALT_ENTER);
      IDXGISwapChain2* sc2 = nullptr;
      if (SUCCEEDED(impl_->swapChain->QueryInterface(IID_PPV_ARGS(&sc2))) && sc2) {
        sc2->SetMaximumFrameLatency(1);
        impl_->waitableObj = sc2->GetFrameLatencyWaitableObject();
        sc2->Release();
      }
    }
  }
  if (factory) factory->Release();
  if (adapter) adapter->Release();
  if (dxgiDevice) dxgiDevice->Release();

  if (FAILED(hr) || !impl_->swapChain) {
    err = "DXGI CreateSwapChainForHwnd failed";
    return false;
  }

  impl_->createRtv();
  if (!ImGui_ImplSDL3_InitForD3D(window)) {
    err = "ImGui_ImplSDL3_InitForD3D failed";
    return false;
  }
  if (!ImGui_ImplDX11_Init(impl_->device, impl_->ctx)) {
    err = "ImGui_ImplDX11_Init failed";
    return false;
  }
  return true;
}

void GpuBackend::shutdown() {
  if (!impl_ || !impl_->device) return;
  ImGui_ImplDX11_Shutdown();
  ImGui_ImplSDL3_Shutdown();
  for (auto& t : impl_->textures) {
    if (t.srv) { t.srv->Release(); t.srv = nullptr; }
    if (t.tex) { t.tex->Release(); t.tex = nullptr; }
    t.w = t.h = 0;
  }
  impl_->releaseRtv();
  if (impl_->waitableObj) { CloseHandle(impl_->waitableObj); impl_->waitableObj = nullptr; }
  if (impl_->swapChain)   { impl_->swapChain->Release(); impl_->swapChain = nullptr; }
  if (impl_->ctx)         { impl_->ctx->Release(); impl_->ctx = nullptr; }
  if (impl_->device)      { impl_->device->Release(); impl_->device = nullptr; }
}

void GpuBackend::resize(int width, int height) {
  if (!impl_->swapChain || width <= 0 || height <= 0) return;
  impl_->ctx->OMSetRenderTargets(0, nullptr, nullptr);
  impl_->releaseRtv();
  impl_->swapChain->ResizeBuffers(
      0, static_cast<UINT>(width), static_cast<UINT>(height),
      DXGI_FORMAT_UNKNOWN, DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT);
  impl_->createRtv();
}

void GpuBackend::newFrame() {
  ImGui_ImplDX11_NewFrame();
  ImGui_ImplSDL3_NewFrame();
}

void GpuBackend::renderFrame(ImDrawData* drawData, const float clearRgba[4], bool vsync) {
  if (!impl_->rtv || !impl_->swapChain) return;
  if (impl_->waitableObj) {
    WaitForSingleObjectEx(impl_->waitableObj, 100, TRUE);
  }
  impl_->ctx->OMSetRenderTargets(1, &impl_->rtv, nullptr);
  impl_->ctx->ClearRenderTargetView(impl_->rtv, clearRgba);
  ImGui_ImplDX11_RenderDrawData(drawData);
  impl_->swapChain->Present(vsync ? 1 : 0, 0);
}

ImTextureID GpuBackend::createOrUpdateTexture(uint32_t slot, int width, int height, const uint8_t* rgba) {
  if (slot >= kMaxDynamicTextures || width <= 0 || height <= 0 || !rgba || !impl_->device) return 0;
  auto& t = impl_->textures[slot];
  if (!t.tex || t.w != width || t.h != height) {
    if (t.srv) { t.srv->Release(); t.srv = nullptr; }
    if (t.tex) { t.tex->Release(); t.tex = nullptr; }
    D3D11_TEXTURE2D_DESC desc{};
    desc.Width = static_cast<UINT>(width);
    desc.Height = static_cast<UINT>(height);
    desc.MipLevels = 1;
    desc.ArraySize = 1;
    desc.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
    desc.SampleDesc.Count = 1;
    desc.Usage = D3D11_USAGE_DYNAMIC;
    desc.BindFlags = D3D11_BIND_SHADER_RESOURCE;
    desc.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
    if (FAILED(impl_->device->CreateTexture2D(&desc, nullptr, &t.tex)) || !t.tex) return 0;
    D3D11_SHADER_RESOURCE_VIEW_DESC srvDesc{};
    srvDesc.Format = desc.Format;
    srvDesc.ViewDimension = D3D11_SRV_DIMENSION_TEXTURE2D;
    srvDesc.Texture2D.MipLevels = 1;
    if (FAILED(impl_->device->CreateShaderResourceView(t.tex, &srvDesc, &t.srv)) || !t.srv) {
      t.tex->Release(); t.tex = nullptr; return 0;
    }
    t.w = width;
    t.h = height;
  }
  D3D11_MAPPED_SUBRESOURCE mapped{};
  if (SUCCEEDED(impl_->ctx->Map(t.tex, 0, D3D11_MAP_WRITE_DISCARD, 0, &mapped))) {
    const size_t rowBytes = static_cast<size_t>(width) * 4;
    for (int y = 0; y < height; ++y) {
      std::memcpy(static_cast<uint8_t*>(mapped.pData) + static_cast<size_t>(y) * mapped.RowPitch,
                  rgba + static_cast<size_t>(y) * rowBytes, rowBytes);
    }
    impl_->ctx->Unmap(t.tex, 0);
  }
  return reinterpret_cast<ImTextureID>(t.srv);
}

const char* GpuBackend::backendName() const {
  return impl_->warpFallback ? "Direct3D 11 (WARP)" : "Direct3D 11";
}

#else

struct GpuBackend::Impl {
  SDL_Window* window = nullptr;
  SDL_GLContext glCtx = nullptr;
  struct DynTex { GLuint id = 0; int w = 0, h = 0; };
  std::array<DynTex, kMaxDynamicTextures> textures{};
};

GpuBackend::GpuBackend() : impl_(new Impl()) {}
GpuBackend::~GpuBackend() { shutdown(); delete impl_; }

bool GpuBackend::init(SDL_Window* window, std::string& err) {
  impl_->window = window;
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_FLAGS, 0);
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_CORE);
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3);
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 3);
  impl_->glCtx = SDL_GL_CreateContext(window);
  if (!impl_->glCtx) { err = SDL_GetError(); return false; }
  SDL_GL_MakeCurrent(window, impl_->glCtx);
  SDL_GL_SetSwapInterval(1);
  if (!ImGui_ImplSDL3_InitForOpenGL(window, impl_->glCtx)) {
    err = "ImGui_ImplSDL3_InitForOpenGL failed";
    return false;
  }
  if (!ImGui_ImplOpenGL3_Init("#version 330")) {
    err = "ImGui_ImplOpenGL3_Init failed";
    return false;
  }
  return true;
}

void GpuBackend::shutdown() {
  if (!impl_ || !impl_->glCtx) return;
  ImGui_ImplOpenGL3_Shutdown();
  ImGui_ImplSDL3_Shutdown();
  for (auto& t : impl_->textures) {
    if (t.id) { glDeleteTextures(1, &t.id); t.id = 0; }
    t.w = t.h = 0;
  }
  SDL_GL_DestroyContext(impl_->glCtx);
  impl_->glCtx = nullptr;
}

void GpuBackend::resize(int width, int height) {
  if (width > 0 && height > 0) glViewport(0, 0, width, height);
}

void GpuBackend::newFrame() {
  ImGui_ImplOpenGL3_NewFrame();
  ImGui_ImplSDL3_NewFrame();
}

void GpuBackend::renderFrame(ImDrawData* drawData, const float clearRgba[4], bool vsync) {
  SDL_GL_SetSwapInterval(vsync ? 1 : 0);
  int w = 0, h = 0;
  SDL_GetWindowSizeInPixels(impl_->window, &w, &h);
  glViewport(0, 0, w, h);
  glClearColor(clearRgba[0], clearRgba[1], clearRgba[2], clearRgba[3]);
  glClear(GL_COLOR_BUFFER_BIT);
  ImGui_ImplOpenGL3_RenderDrawData(drawData);
  SDL_GL_SwapWindow(impl_->window);
}

ImTextureID GpuBackend::createOrUpdateTexture(uint32_t slot, int width, int height, const uint8_t* rgba) {
  if (slot >= kMaxDynamicTextures || width <= 0 || height <= 0 || !rgba) return 0;
  auto& t = impl_->textures[slot];
  if (!t.id) {
    glGenTextures(1, &t.id);
    glBindTexture(GL_TEXTURE_2D, t.id);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
  } else {
    glBindTexture(GL_TEXTURE_2D, t.id);
  }
  if (t.w != width || t.h != height) {
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, width, height, 0, GL_RGBA, GL_UNSIGNED_BYTE, rgba);
    t.w = width; t.h = height;
  } else {
    glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, width, height, GL_RGBA, GL_UNSIGNED_BYTE, rgba);
  }
  return static_cast<ImTextureID>(static_cast<uintptr_t>(t.id));
}

const char* GpuBackend::backendName() const { return "OpenGL 3.3"; }

#endif

}  // namespace udac::ui
