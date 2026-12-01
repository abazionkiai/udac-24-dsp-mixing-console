// Wait-free single-producer single-consumer ring (power-of-two capacity).
// Producer: audio thread. Consumer: analysis/control thread (or the reverse for
// the command queue - the class is symmetric). Overflow policy is explicit at
// the call site (push returns false; callers count drops). No allocation after
// init(); no locks; single cache line per cursor.
#pragma once

#include <atomic>
#include <type_traits>
#include <vector>

#include "essentials.h"

namespace udac {

template <typename T>
class SpscRing {
  static_assert(std::is_trivially_copyable_v<T>, "SpscRing requires trivially copyable T");

 public:
  bool init(size_t capacity) {
    if (capacity == 0 || (capacity & (capacity - 1)) != 0) return false;
    buf_.assign(capacity, T{});
    head_.store(0, std::memory_order_relaxed);
    tail_.store(0, std::memory_order_relaxed);
    return true;
  }

  size_t capacity() const { return buf_.size(); }

  // Producer side.
  bool push(const T& v) {
    const size_t h = head_.load(std::memory_order_relaxed);
    const size_t t = tail_.load(std::memory_order_acquire);
    const size_t next = h + 1;
    if (next - t > capacity()) return false;  // full
    buf_[h & (capacity() - 1)] = v;
    head_.store(next, std::memory_order_release);
    return true;
  }

  // Consumer side.
  bool pop(T& out) {
    const size_t t = tail_.load(std::memory_order_relaxed);
    const size_t h = head_.load(std::memory_order_acquire);
    if (h == t) return false;  // empty
    out = buf_[t & (capacity() - 1)];
    tail_.store(t + 1, std::memory_order_release);
    return true;
  }

  size_t used() const {
    const size_t t = tail_.load(std::memory_order_acquire);
    const size_t h = head_.load(std::memory_order_acquire);
    return h >= t ? (h - t) : 0;
  }

  void clearForProducer() {
    // Only valid when producer is quiescent (rebuild time).
    head_.store(0, std::memory_order_relaxed);
    tail_.store(0, std::memory_order_relaxed);
  }

 private:
  std::vector<T> buf_;
  alignas(64) std::atomic<size_t> head_{0};
  alignas(64) std::atomic<size_t> tail_{0};
};

// Raw float ring for PCM taps (frames of interleaved data pushed as one item
// count via FrameChunk). Capacity is in floats.
class SpscFloatRing {
 public:
  bool init(size_t capacityFloats) {
    if (capacityFloats == 0 || (capacityFloats & (capacityFloats - 1)) != 0) return false;
    buf_.assign(capacityFloats, 0.0f);
    head_.store(0, std::memory_order_relaxed);
    tail_.store(0, std::memory_order_relaxed);
    return true;
  }
  size_t capacity() const { return buf_.size(); }

  // Push n floats (wrap-around safe). Returns false when insufficient space.
  bool push(const float* src, size_t n) {
    const size_t h = head_.load(std::memory_order_relaxed);
    const size_t t = tail_.load(std::memory_order_acquire);
    if (capacity() - (h - t) < n) return false;
    const size_t mask = capacity() - 1;
    size_t pos = h & mask;
    for (size_t i = 0; i < n; ++i) {
      buf_[pos] = src[i];
      pos = (pos + 1) & mask;
    }
    head_.store(h + n, std::memory_order_release);
    return true;
  }

  // Pop up to max floats. Returns the number popped.
  size_t pop(float* dst, size_t max) {
    const size_t t = tail_.load(std::memory_order_relaxed);
    const size_t h = head_.load(std::memory_order_acquire);
    const size_t avail = h - t;
    const size_t n = avail < max ? avail : max;
    const size_t mask = capacity() - 1;
    size_t pos = t & mask;
    for (size_t i = 0; i < n; ++i) {
      dst[i] = buf_[pos];
      pos = (pos + 1) & mask;
    }
    tail_.store(t + n, std::memory_order_release);
    return n;
  }

  size_t used() const {
    const size_t t = tail_.load(std::memory_order_acquire);
    const size_t h = head_.load(std::memory_order_acquire);
    return h >= t ? (h - t) : 0;
  }

 private:
  std::vector<float> buf_;
  alignas(64) std::atomic<size_t> head_{0};
  alignas(64) std::atomic<size_t> tail_{0};
};

}  // namespace udac
