// UDAC native engine - public C ABI (version 1).
//
// Contract (ADR-0002):
//  - Opaque handle; no C++ objects cross this boundary.
//  - Bulk state crosses as JSON strings (the camelCase ConsoleConfig shape
//    the web store already persists). Callers own the output buffers.
//  - The library never calls back into the host: events, meters, health and
//    PCM taps are polled.
//  - All functions are thread-safe at the control level (internally
//    serialized); none of them may be called from the audio thread.
#ifndef UDAC_ENGINE_H
#define UDAC_ENGINE_H

#include <stddef.h>
#include <stdint.h>

#ifdef _WIN32
#ifdef UDAC_BUILDING_DLL
#define UDAC_API __declspec(dllexport)
#elif defined(UDAC_STATIC)
#define UDAC_API
#else
#define UDAC_API __declspec(dllimport)
#endif
#else
#define UDAC_API __attribute__((visibility("default")))
#endif

#ifdef __cplusplus
extern "C" {
#endif

#define UDAC_ABI_VERSION 1

typedef struct udac_engine udac_engine;  // opaque

// ---- Version / errors --------------------------------------------------------
UDAC_API const char* udac_engine_version(void);      // "1.0.0"
UDAC_API int udac_abi_version(void);                 // UDAC_ABI_VERSION

// All json_out calls: writes a NUL-terminated string into buf. Returns the
// needed byte count (including NUL); if the return exceeds cap, call again
// with a bigger buffer. err buffers behave the same way.

// ---- Lifecycle ----------------------------------------------------------------
// jsonStart: {"device":"","sampleRate":48000,"bufferFrames":256}
// (device "" = the platform default output; the engine resolves it per
// ADR-0004 and falls back to the virtual device, logged, when unavailable)
UDAC_API udac_engine* udac_engine_create(const char* jsonStart, char* err, size_t errCap);
UDAC_API void udac_engine_destroy(udac_engine* h);
UDAC_API int udac_engine_running(udac_engine* h);
UDAC_API int udac_engine_start(udac_engine* h, const char* jsonStart, char* err, size_t errCap);
UDAC_API void udac_engine_stop(udac_engine* h);

// ---- State (ConsoleConfig contract) -------------------------------------------
// Full/partial apply: {"channels":[...],"buses":[...],...} (missing sections
// keep their current values via defaults of the section parse rules).
UDAC_API int udac_apply_config(udac_engine* h, const char* json, char* err, size_t errCap);
// Hot path: a single ChannelParams object. A `null` json payload removes the
// channel (protocol v1 removal semantics).
UDAC_API int udac_apply_channel(udac_engine* h, const char* chId, const char* json, char* err,
                                size_t errCap);
// Explicit removal (same semantics as applyChannel with a null payload).
UDAC_API int udac_remove_channel(udac_engine* h, const char* chId, char* err, size_t errCap);
UDAC_API size_t udac_snapshot(udac_engine* h, char* buf, size_t cap);

// ---- Devices / IO ---------------------------------------------------------------
UDAC_API size_t udac_enumerate_devices(char* buf, size_t cap);
// endpoint: "<deviceId>:in<N>"
UDAC_API int udac_assign_input(udac_engine* h, const char* chId, const char* endpointId, char* err,
                               size_t errCap);
UDAC_API int udac_load_file(udac_engine* h, const char* chId, const char* path, char* err,
                            size_t errCap);
UDAC_API int udac_set_monitor_sink(udac_engine* h, const char* deviceId, char* err, size_t errCap);
UDAC_API int udac_set_monitor_source(udac_engine* h, const char* sourceId, char* err, size_t errCap);
UDAC_API int udac_set_monitor_muted(udac_engine* h, int muted);
UDAC_API int udac_set_monitor_level(udac_engine* h, double db);
UDAC_API int udac_set_obs_tap(udac_engine* h, int on);

// ---- Recording -------------------------------------------------------------------
// 32-bit float WAV at the engine rate, master mix. stop finalizes the file.
UDAC_API int udac_record_start(udac_engine* h, const char* path, char* err, size_t errCap);
UDAC_API void udac_record_stop(udac_engine* h);
UDAC_API int udac_recording(udac_engine* h);

// ---- Meters / spectra / telemetry --------------------------------------------------
// Binary meter frame: see the layout block below.
UDAC_API int udac_read_meters(udac_engine* h, double* out, int maxDoubles);
// target: 0 = post master, 1 = pre master-GEQ. bytes 0..255 over [-100,0] dB.
UDAC_API int udac_read_spectrum(udac_engine* h, int target, uint8_t* out, int maxBytes,
                                double* binHzOut);
UDAC_API size_t udac_stats(udac_engine* h, char* buf, size_t cap);
UDAC_API size_t udac_health(udac_engine* h, char* buf, size_t cap);
UDAC_API size_t udac_intel_status(udac_engine* h, char* buf, size_t cap);
UDAC_API size_t udac_events(udac_engine* h, int limit, char* buf, size_t cap);
UDAC_API size_t udac_signal_trace(udac_engine* h, const char* chId, char* buf, size_t cap);

// ---- Intelligence actions -----------------------------------------------------------
UDAC_API int udac_apply_suggestion(udac_engine* h, uint64_t id);
UDAC_API void udac_dismiss_suggestion(udac_engine* h, uint64_t id);
UDAC_API void udac_reset_guard(udac_engine* h);

// ---- OBS PCM tap ----------------------------------------------------------------------
// Drains interleaved stereo frames from the broadcast tap. Returns frames read.
UDAC_API int udac_obs_drain(udac_engine* h, float* out, int maxFrames);

// ---- Offline deterministic render (tests/CLI) ------------------------------------------
// Renders the current config for `seconds` and writes a stereo WAV. Returns 0
// on success. Not for use while the engine is running.
UDAC_API int udac_offline_render(udac_engine* h, double seconds, const char* outPath, char* err,
                                 size_t errCap);

#ifdef __cplusplus
}
#endif

/*
 * Meter frame layout (doubles, version 1):
 *   [0]  abi marker: 0x55444143 ("UDAC")
 *   [1]  layout version: 1
 *   [2]  tNanos (steady clock)
 *   [3]  nCh        [4] nBus      [5] nBands   [6] nOut
 *   Channel block (nCh entries of 12):
 *     inPeak, inRms, outPeak, outRms, drivePeak, driveRms, gr, clip,
 *     (4 reserved)
 *   Bus block (nBus entries of 2): peak, rms
 *   Band block (nBands entries of 2): peak, rms
 *   Sub: peak, rms, gr
 *   Master: peak, rms, lPeak, lRms, rPeak, rRms, gr
 *   Output block (nOut entries of 2): peak, rms
 *   Stream: peak, rms
 *   Tail: roomLufs, streamLufs, roomTp, streamTp
 */
#endif  // UDAC_ENGINE_H
