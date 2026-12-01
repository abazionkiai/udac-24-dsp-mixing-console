// Denormal and non-finite protection.
// - FTZ/DAZ is per-thread (MXCSR on x86/x64); call enableFtzDaz() on every
//   audio thread (and control thread for offline rendering).
// - Block scrubbing replaces NaN/Inf with zero at strip/master boundaries and
//   counts the event so telemetry can report it.
#pragma once

#include "essentials.h"

#if defined(__x86_64__) || defined(__i386__) || defined(_M_X64) || defined(_M_IX86)
#define UDAC_X86 1
#include <pmmintrin.h>
#include <xmmintrin.h>
#endif

namespace udac {

inline void enableFtzDaz() {
#if defined(UDAC_X86)
  _MM_SET_FLUSH_ZERO_MODE(_MM_FLUSH_ZERO_ON);
  _MM_SET_DENORMALS_ZERO_MODE(_MM_DENORMALS_ZERO_ON);
#endif
}

// Returns the number of replaced samples (0 when clean).
inline size_t scrubBlock(f32* p, size_t n) {
  size_t bad = 0;
  for (size_t i = 0; i < n; ++i) {
    const f32 v = p[i];
    if (!(v > -1e30f && v < 1e30f)) {  // catches NaN, Inf, huge
      p[i] = 0.0f;
      ++bad;
    }
  }
  return bad;
}

}  // namespace udac
