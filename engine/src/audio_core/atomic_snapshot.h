// Seqlock-style snapshot publication for fixed-size POD blocks.
// Writer: analysis thread (single). Readers: control/FFI thread(s).
// Readers retry on torn reads; data is copied out under an even sequence number.
#pragma once

#include <atomic>
#include <type_traits>

#include "essentials.h"

namespace udac {

template <typename T>
class SeqSnapshot {
  static_assert(std::is_trivially_copyable_v<T>, "POD snapshots only");

 public:
  void publish(const T& v) {
    uint64_t s = seq_.load(std::memory_order_relaxed);
    seq_.store(s + 1, std::memory_order_release);  // odd -> writing
    std::atomic_thread_fence(std::memory_order_release);
    data_ = v;
    std::atomic_thread_fence(std::memory_order_release);
    seq_.store(s + 2, std::memory_order_release);  // even -> stable
  }

  // Returns false when a consistent copy could not be obtained after retries.
  bool load(T& out) const {
    for (int attempt = 0; attempt < 64; ++attempt) {
      const uint64_t a = seq_.load(std::memory_order_acquire);
      if (a & 1) continue;
      T copy = data_;
      std::atomic_thread_fence(std::memory_order_acquire);
      const uint64_t b = seq_.load(std::memory_order_acquire);
      if (a == b) {
        out = copy;
        return true;
      }
    }
    return false;
  }

 private:
  T data_{};
  alignas(64) std::atomic<uint64_t> seq_{0};
};

}  // namespace udac
