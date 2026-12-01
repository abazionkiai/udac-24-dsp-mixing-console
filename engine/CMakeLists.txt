cmake_minimum_required(VERSION 3.24)

project(udac_engine
  VERSION 1.0.0
  DESCRIPTION "UDAC native real-time audio engine (C++20)"
  LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

# ---- Options -----------------------------------------------------------------
option(UDAC_BUILD_TESTS   "Build the offline deterministic test suite" ON)
option(UDAC_BUILD_TOOL    "Build the udac_tool CLI harness" ON)
option(UDAC_ENABLE_WASAPI "Enable the WASAPI device backend (Windows production target)" ON)
option(UDAC_ENABLE_ASIO   "Enable the ASIO adapter. Requires the Steinberg ASIO SDK; the
                           developer must accept the Steinberg ASIO SDK licence agreement
                           before downloading it. The SDK is NEVER redistributed with this
                           project." OFF)
set(UDAC_ASIO_SDK_PATH "" CACHE PATH "Directory containing the accepted Steinberg ASIO SDK (common/ directory with asio.h)")

# Warnings-as-errors for owned code. -Wconversion is deliberately omitted for
# DSP code (documented in ADR-0003); the curated set below is enforced.
if(MSVC)
  add_compile_options(/W4 /WX /permissive- /Zc:__cplusplus /w14242 /wd4324)
  add_compile_definitions(_CRT_SECURE_NO_WARNINGS NOMINMAX)
else()
  add_compile_options(
    -Wall -Wextra -Wpedantic -Wshadow -Wdouble-promotion
    -Wnon-virtual-dtor -Woverloaded-virtual -Wnull-dereference -Werror)
endif()

# RT allocation guard: aborts when heap allocation happens on the audio thread
# (debug/test builds only).
set(UDAC_RT_GUARD OFF)
if(CMAKE_BUILD_TYPE STREQUAL "Debug" OR CMAKE_BUILD_TYPE STREQUAL "RelWithDebInfo")
  if(NOT MSVC)
    set(UDAC_RT_GUARD ON)
  endif()
endif()

# ---- Engine shared library ----------------------------------------------------
set(UDAC_SOURCES
  src/audio_core/json.cpp
  src/audio_core/wav.cpp
  src/audio_core/rt_guard.cpp
  src/dsp/biquad.cpp
  src/dsp/dynamics.cpp
  src/dsp/shaper.cpp
  src/dsp/generators.cpp
  src/dsp/fft.cpp
  src/dsp/kweight.cpp
  src/routing/snapshot.cpp
  src/routing/console_graph.cpp
  src/engine/engine.cpp
  src/device_backends/virtual_device.cpp
  src/device_backends/registry.cpp
  src/measurement/analysis.cpp
  src/recording/recorder.cpp
  src/engine_api/c_api.cpp)

set(UDAC_LIBS "")
set(UDAC_DEFINES "")

if(WIN32)
  list(APPEND UDAC_LIBS avrt)
endif()

if(WIN32 AND UDAC_ENABLE_WASAPI)
  list(APPEND UDAC_SOURCES src/device_backends/wasapi_backend.cpp)
  list(APPEND UDAC_LIBS ole32)
  list(APPEND UDAC_DEFINES UDAC_HAVE_WASAPI=1)
endif()

if(UDAC_ENABLE_ASIO)
  if(NOT EXISTS "${UDAC_ASIO_SDK_PATH}/common/asio.h")
    message(FATAL_ERROR
      "UDAC_ENABLE_ASIO is ON but ${UDAC_ASIO_SDK_PATH}/common/asio.h was not found. "
      "Download the Steinberg ASIO SDK after accepting its licence agreement and point "
      "UDAC_ASIO_SDK_PATH at the SDK root. The SDK must not be committed or redistributed.")
  endif()
  list(APPEND UDAC_SOURCES src/device_backends/asio_backend.cpp)
  list(APPEND UDAC_DEFINES UDAC_HAVE_ASIO=1)
endif()

# Internal static core (tests, tool, and native C++ UI link this; full C++ surface) ...
add_library(udac_engine_core STATIC ${UDAC_SOURCES})
target_compile_definitions(udac_engine_core PUBLIC UDAC_STATIC=1 PRIVATE ${UDAC_DEFINES})
target_include_directories(udac_engine_core
  PUBLIC  $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/src>
          $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>)
if(UDAC_ENABLE_ASIO)
  target_include_directories(udac_engine_core PRIVATE ${UDAC_ASIO_SDK_PATH}/common)
endif()
if(UDAC_LIBS)
  target_link_libraries(udac_engine_core PUBLIC ${UDAC_LIBS})
endif()
if(UDAC_RT_GUARD)
  target_compile_definitions(udac_engine_core PRIVATE UDAC_RT_GUARD=1)
endif()

# ... and the published C ABI shared library (only UDAC_API symbols exported).
add_library(udac_engine SHARED ${UDAC_SOURCES})
set_target_properties(udac_engine PROPERTIES
  VERSION ${PROJECT_VERSION}
  SOVERSION ${PROJECT_VERSION_MAJOR}
  C_VISIBILITY_PRESET hidden
  VISIBILITY_INLINES_HIDDEN ON)
target_compile_definitions(udac_engine PRIVATE UDAC_BUILDING_DLL=1 ${UDAC_DEFINES})
target_include_directories(udac_engine
  PUBLIC  $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
  PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/src)
if(UDAC_ENABLE_ASIO)
  target_include_directories(udac_engine PRIVATE ${UDAC_ASIO_SDK_PATH}/common)
endif()
if(UDAC_LIBS)
  target_link_libraries(udac_engine PRIVATE ${UDAC_LIBS})
endif()
if(MSVC)
  # Emit .pdb debug symbols even for Release DLL builds (CI symbol upload).
  target_compile_options(udac_engine PRIVATE /Zi)
  target_link_options(udac_engine PRIVATE /DEBUG /OPT:REF /OPT:ICF)
endif()

# Hide the C ABI only: export via UDAC_API macro in the public header.
if(NOT MSVC)
  target_compile_options(udac_engine PRIVATE -fvisibility=hidden)
endif()

# ---- CLI harness ---------------------------------------------------------------
if(UDAC_BUILD_TOOL)
  add_executable(udac_tool apps/udac_tool.cpp)
  target_include_directories(udac_tool PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/src)
  target_link_libraries(udac_tool PRIVATE udac_engine_core)
endif()

# ---- Offline deterministic test suite ------------------------------------------
if(UDAC_BUILD_TESTS)
  enable_testing()
  foreach(t test_core test_dsp test_graph test_engine test_intel test_facade)
    add_executable(${t} tests/${t}.cpp)
    target_include_directories(${t} PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/src)
    target_link_libraries(${t} PRIVATE udac_engine_core)
    add_test(NAME ${t} COMMAND ${t})
    set_tests_properties(${t} PROPERTIES TIMEOUT 300)
  endforeach()
endif()

# ---- Install --------------------------------------------------------------------
install(TARGETS udac_engine DESTINATION lib)
install(FILES include/udac/udac_engine.h DESTINATION include/udac)
