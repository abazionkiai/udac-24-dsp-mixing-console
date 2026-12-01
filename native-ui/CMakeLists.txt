cmake_minimum_required(VERSION 3.24)

project(udac_studio
  VERSION 1.0.0
  DESCRIPTION "UDAC Studio — Native C++20 GPU-Rendered Digital Audio Console"
  LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

option(UDAC_UI_BUILD_TESTS "Build native-ui CTest unit & persistence tests" ON)
option(UDAC_UI_BUILD_APP   "Build the udac_studio GPU executable" ON)

include(FetchContent)

# ---- 1. In-Process C++20 DSP Engine Core -------------------------------------
set(UDAC_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(UDAC_BUILD_TOOL  OFF CACHE BOOL "" FORCE)
add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../engine ${CMAKE_CURRENT_BINARY_DIR}/engine_build)

# ---- 2. SQLite3 Amalgamation (Public Domain, pinned SHA-256) -----------------
FetchContent_Declare(
  sqlite3_amalg
  URL      https://www.sqlite.org/2026/sqlite-amalgamation-3540100.zip
  URL_HASH SHA256=0A9C8E34352DAD46006AA82836D5383BFF9DC6BC9CE5A60553C05AA30E6AD1F9
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_MakeAvailable(sqlite3_amalg)

add_library(sqlite3_udac STATIC
  ${sqlite3_amalg_SOURCE_DIR}/sqlite3.c)
target_include_directories(sqlite3_udac SYSTEM PUBLIC ${sqlite3_amalg_SOURCE_DIR})
target_compile_definitions(sqlite3_udac PRIVATE
  SQLITE_THREADSAFE=1
  SQLITE_OMIT_LOAD_EXTENSION=1
  SQLITE_DEFAULT_WAL_SYNCHRONOUS=1
  SQLITE_DQS=0
  SQLITE_DEFAULT_FOREIGN_KEYS=1)
if(MSVC)
  target_compile_options(sqlite3_udac PRIVATE /W0)
else()
  target_compile_options(sqlite3_udac PRIVATE -w)
endif()

# ---- 3. Dear ImGui (MIT, pinned v1.93.1) -------------------------------------
FetchContent_Declare(
  imgui_src
  GIT_REPOSITORY https://github.com/ocornut/imgui.git
  GIT_TAG        v1.93.1
  GIT_SHALLOW    TRUE
)
FetchContent_MakeAvailable(imgui_src)

# ---- 4. SDL3 (zlib, pinned release-3.4.22, minimal subsystems) ---------------
if(UDAC_UI_BUILD_APP)
  set(SDL_SHARED        OFF CACHE BOOL "" FORCE)
  set(SDL_STATIC        ON  CACHE BOOL "" FORCE)
  set(SDL_TEST_LIBRARY  OFF CACHE BOOL "" FORCE)
  set(SDL_TESTS         OFF CACHE BOOL "" FORCE)
  set(SDL_EXAMPLES      OFF CACHE BOOL "" FORCE)
  set(SDL_INSTALL       OFF CACHE BOOL "" FORCE)
  # Strip unused SDL subsystems (UDAC uses its own WASAPI/ASIO engine)
  set(SDL_AUDIO         OFF CACHE BOOL "" FORCE)
  set(SDL_JOYSTICK      OFF CACHE BOOL "" FORCE)
  set(SDL_HAPTIC        OFF CACHE BOOL "" FORCE)
  set(SDL_HIDAPI        OFF CACHE BOOL "" FORCE)
  set(SDL_POWER         OFF CACHE BOOL "" FORCE)
  set(SDL_SENSOR        OFF CACHE BOOL "" FORCE)
  set(SDL_CAMERA        OFF CACHE BOOL "" FORCE)
  set(SDL_VULKAN        OFF CACHE BOOL "" FORCE)
  set(SDL_GPU           OFF CACHE BOOL "" FORCE)
  if(WIN32)
    set(SDL_OPENGL      OFF CACHE BOOL "" FORCE)
    set(SDL_OPENGLES    OFF CACHE BOOL "" FORCE)
    set(SDL_DIRECTX     ON  CACHE BOOL "" FORCE)
  endif()

  FetchContent_Declare(
    sdl3_src
    GIT_REPOSITORY https://github.com/libsdl-org/SDL.git
    GIT_TAG        release-3.4.22
    GIT_SHALLOW    TRUE
  )
  FetchContent_MakeAvailable(sdl3_src)
endif()

# ---- ImGui Core Library (used by both headless tests and GPU app) ------------
set(IMGUI_CORE_SOURCES
  ${imgui_src_SOURCE_DIR}/imgui.cpp
  ${imgui_src_SOURCE_DIR}/imgui_draw.cpp
  ${imgui_src_SOURCE_DIR}/imgui_tables.cpp
  ${imgui_src_SOURCE_DIR}/imgui_widgets.cpp)

add_library(imgui_core STATIC ${IMGUI_CORE_SOURCES})
target_include_directories(imgui_core SYSTEM PUBLIC
  ${imgui_src_SOURCE_DIR}
  ${imgui_src_SOURCE_DIR}/backends)
if(MSVC)
  target_compile_options(imgui_core PRIVATE /W0)
else()
  target_compile_options(imgui_core PRIVATE -w)
endif()

if(UDAC_UI_BUILD_APP)
  set(IMGUI_BACKEND_SOURCES
    ${imgui_src_SOURCE_DIR}/backends/imgui_impl_sdl3.cpp)
  if(WIN32)
    list(APPEND IMGUI_BACKEND_SOURCES ${imgui_src_SOURCE_DIR}/backends/imgui_impl_dx11.cpp)
  else()
    list(APPEND IMGUI_BACKEND_SOURCES ${imgui_src_SOURCE_DIR}/backends/imgui_impl_opengl3.cpp)
  endif()
  add_library(imgui_backends STATIC ${IMGUI_BACKEND_SOURCES})
  target_link_libraries(imgui_backends PUBLIC imgui_core SDL3::SDL3-static)
  if(WIN32)
    target_link_libraries(imgui_backends PUBLIC d3d11 dxgi d3dcompiler)
  else()
    find_package(OpenGL REQUIRED)
    target_link_libraries(imgui_backends PUBLIC OpenGL::GL)
  endif()
  if(MSVC)
    target_compile_options(imgui_backends PRIVATE /W0)
  else()
    target_compile_options(imgui_backends PRIVATE -w)
  endif()
endif()

# ---- 5. Embedded SIL OFL Fonts (Geist + Geist Mono) --------------------------
set(EMBEDDED_FONT_SOURCES "")
set(GEN_ASSET_DIR "${CMAKE_CURRENT_BINARY_DIR}/generated_assets")

function(udac_embed_asset ASSET_FILE SYM_NAME OUT_LIST)
  set(OUT_CPP "${GEN_ASSET_DIR}/${SYM_NAME}.cpp")
  set(OUT_H   "${GEN_ASSET_DIR}/${SYM_NAME}.h")
  add_custom_command(
    OUTPUT "${OUT_CPP}" "${OUT_H}"
    COMMAND ${CMAKE_COMMAND}
      -DIN_FILE=${ASSET_FILE}
      -DOUT_CPP=${OUT_CPP}
      -DOUT_H=${OUT_H}
      -DSYM_NAME=${SYM_NAME}
      -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed_binary.cmake
    DEPENDS "${ASSET_FILE}" "${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed_binary.cmake"
    COMMENT "Embedding binary asset ${SYM_NAME}")
  list(APPEND ${OUT_LIST} "${OUT_CPP}" "${OUT_H}")
  set(${OUT_LIST} "${${OUT_LIST}}" PARENT_SCOPE)
endfunction()

if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/assets/fonts/Geist-Regular.ttf")
  udac_embed_asset("${CMAKE_CURRENT_SOURCE_DIR}/assets/fonts/Geist-Regular.ttf"      font_geist_regular      EMBEDDED_FONT_SOURCES)
  udac_embed_asset("${CMAKE_CURRENT_SOURCE_DIR}/assets/fonts/Geist-SemiBold.ttf"     font_geist_semibold     EMBEDDED_FONT_SOURCES)
  udac_embed_asset("${CMAKE_CURRENT_SOURCE_DIR}/assets/fonts/GeistMono-Regular.ttf"  font_geistmono_regular  EMBEDDED_FONT_SOURCES)
  udac_embed_asset("${CMAKE_CURRENT_SOURCE_DIR}/assets/fonts/GeistMono-SemiBold.ttf" font_geistmono_semibold EMBEDDED_FONT_SOURCES)
  set(UDAC_HAVE_EMBEDDED_FONTS 1)
else()
  set(UDAC_HAVE_EMBEDDED_FONTS 0)
endif()

# ---- Strict Compiler Flags for Owned C++20 Code ------------------------------
function(udac_apply_strict_warnings TARGET_NAME)
  if(MSVC)
    target_compile_options(${TARGET_NAME} PRIVATE /W4 /WX /permissive- /Zc:__cplusplus /utf-8 /wd4324)
    target_compile_definitions(${TARGET_NAME} PRIVATE _CRT_SECURE_NO_WARNINGS NOMINMAX WIN32_LEAN_AND_MEAN)
  else()
    target_compile_options(${TARGET_NAME} PRIVATE
      -Wall -Wextra -Wpedantic -Wshadow -Wnon-virtual-dtor -Woverloaded-virtual -Werror)
  endif()
endfunction()

# ---- 6. Core Logic Library (headless-testable: state, persistence, math, scheduler) ----
add_library(udac_studio_core STATIC
  src/app/frame_scheduler.cpp
  src/app/theme.cpp
  src/state/audio_math.cpp
  src/state/persistence.cpp
  src/state/console_state.cpp
  src/widgets/controls.cpp
  src/widgets/fader.cpp
  src/widgets/knob.cpp
  src/widgets/meter.cpp
  src/widgets/dsp_plots.cpp
  src/views/chrome.cpp
  src/views/universal_preamp.cpp
  src/views/ws_overview.cpp
  src/views/ws_console.cpp
  src/views/ws_channel.cpp
  src/views/ws_geq.cpp
  src/views/ws_dynamics.cpp
  src/views/ws_analyzer.cpp
  src/views/ws_devices.cpp
  src/views/ws_placeholders.cpp
  ${EMBEDDED_FONT_SOURCES})

target_include_directories(udac_studio_core PUBLIC
  ${CMAKE_CURRENT_SOURCE_DIR}/src
  ${GEN_ASSET_DIR})
target_compile_definitions(udac_studio_core PUBLIC
  UDAC_HAVE_EMBEDDED_FONTS=${UDAC_HAVE_EMBEDDED_FONTS})
target_link_libraries(udac_studio_core PUBLIC
  udac_engine_core
  sqlite3_udac
  imgui_core)
if(WIN32)
  target_link_libraries(udac_studio_core PUBLIC shell32 ole32)
endif()
udac_apply_strict_warnings(udac_studio_core)

# ---- 7. Native GPU Executable: udac_studio -----------------------------------
if(UDAC_UI_BUILD_APP)
  set(APP_SOURCES
    src/app/main.cpp
    src/app/gpu_backend.cpp)
  if(WIN32)
    list(APPEND APP_SOURCES
      resources/udac_studio.rc
      resources/udac_studio.manifest)
    add_executable(udac_studio WIN32 ${APP_SOURCES})
    target_link_libraries(udac_studio PRIVATE
      udac_studio_core
      imgui_backends
      SDL3::SDL3-static
      d3d11 dxgi dwmapi comdlg32)
    # Strip unused code/data & generate PDB for release diagnostics
    target_link_options(udac_studio PRIVATE
      $<$<CONFIG:Release>:/OPT:REF /OPT:ICF /DEBUG:FULL>)
  else()
    add_executable(udac_studio ${APP_SOURCES})
    target_link_libraries(udac_studio PRIVATE
      udac_studio_core
      imgui_backends
      SDL3::SDL3-static)
  endif()
  udac_apply_strict_warnings(udac_studio)
endif()

# ---- 8. Automated Unit & Persistence Tests (CTest) ---------------------------
if(UDAC_UI_BUILD_TESTS)
  enable_testing()
  foreach(t test_ui_math test_ui_scheduler test_ui_persistence)
    add_executable(${t} tests/${t}.cpp)
    target_link_libraries(${t} PRIVATE udac_studio_core)
    udac_apply_strict_warnings(${t})
    add_test(NAME ${t} COMMAND ${t})
    set_tests_properties(${t} PROPERTIES TIMEOUT 120)
  endforeach()
endif()
