// Data-race-free seqlock-style snapshot publication for fixed-size POD blocks
// (Boehm MSPC 2012 atomic-word pattern — zero C++20 data-race UB, TSan-clean).
// Writer: analysis thread (single). Readers: control/FFI thread(s).
// Readers retry on torn reads; data is copied out under an even sequence number.
#pragma once

#include <atomic>
#include <cstring>
#include <type_traits>

#include "essentials.h"

namespace udac {

template <typename T>
class SeqSnapshot {
  static_assert(std::is_trivially_copyable_v<T>, "POD snapshots only");
  static constexpr size_t kWords = (sizeof(T) + sizeof(uint64_t) - 1) / sizeof(uint64_t);

 public:
  void publish(const T& v) {
    uint64_t tmp[kWords]{};
    std::memcpy(tmp, &v, sizeof(T));
    const uint64_t s = seq_.load(std::memory_order_relaxed);
    // seq_cst prevents subsequent payload stores from reordering before marking seq odd.
    seq_.store(s + 1, std::memory_order_seq_cst);
    for (size_t i = 0; i < kWords; ++i) {
      words_[i].store(tmp[i], std::memory_order_release);
    }
    seq_.store(s + 2, std::memory_order_release);  // even -> stable
  }

  // Returns false when a consistent copy could not be obtained after retries.
  bool load(T& out) const {
    uint64_t tmp[kWords]{};
    for (int attempt = 0; attempt < 64; ++attempt) {
      const uint64_t a = seq_.load(std::memory_order_acquire);
      if (a & 1) continue;
      for (size_t i = 0; i < kWords; ++i) {
        tmp[i] = words_[i].load(std::memory_order_acquire);
      }
      // seq_cst prevents payload loads from reordering after the closing seq read.
      const uint64_t b = seq_.load(std::memory_order_seq_cst);
      if (a == b) {
        std::memcpy(&out, tmp, sizeof(T));
        return true;
      }
    }
    return false;
  }

 private:
  std::atomic<uint64_t> words_[kWords]{};
  alignas(64) std::atomic<uint64_t> seq_{0};
};

}  // namespace udac
