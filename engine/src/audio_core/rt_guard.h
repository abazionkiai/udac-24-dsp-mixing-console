// RT allocation guard (ADR-0003). In debug/test builds (UDAC_RT_GUARD) global
// operator new/delete is intercepted; an allocation while the audio thread is
// inside an RtScope aborts the process with a diagnostic. Release builds keep
// only the counter (no interposition).
#pragma once

#include <cstdint>

namespace udac::rt {

extern thread_local bool g_in_rt_section;

class RtScope {
 public:
  RtScope() { g_in_rt_section = true; }
  ~RtScope() { g_in_rt_section = false; }
  RtScope(const RtScope&) = delete;
  RtScope& operator=(const RtScope&) = delete;
};

void recordViolation(const char* what);
uint64_t violationCount();

}  // namespace udac::rt
