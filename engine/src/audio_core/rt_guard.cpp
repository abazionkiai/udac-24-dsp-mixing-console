#include "rt_guard.h"

#include <atomic>
#include <cstdio>
#include <cstdlib>

namespace udac::rt {

thread_local bool g_in_rt_section = false;

static std::atomic<uint64_t> g_violations{0};

void recordViolation(const char* what) {
  g_violations.fetch_add(1, std::memory_order_relaxed);
  std::fprintf(stderr,
               "[udac][FATAL] real-time violation: %s allocated/freed on the audio "
               "thread. This is a release blocker (ADR-0003).\n",
               what);
  std::abort();
}

uint64_t violationCount() { return g_violations.load(std::memory_order_relaxed); }

}  // namespace udac::rt

#if defined(UDAC_RT_GUARD)
#include <new>
void* operator new(std::size_t n) {
  if (udac::rt::g_in_rt_section) udac::rt::recordViolation("operator new");
  void* p = std::malloc(n == 0 ? 1 : n);
  if (!p) throw std::bad_alloc();
  return p;
}
void operator delete(void* p) noexcept {
  if (udac::rt::g_in_rt_section) udac::rt::recordViolation("operator delete");
  std::free(p);
}
void operator delete(void* p, std::size_t) noexcept { operator delete(p); }
void* operator new[](std::size_t n) { return operator new(n); }
void operator delete[](void* p) noexcept { operator delete(p); }
void operator delete[](void* p, std::size_t) noexcept { operator delete(p); }
#endif
