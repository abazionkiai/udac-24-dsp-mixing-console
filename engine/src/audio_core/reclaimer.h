// Deferred destruction: objects retired from the live graph are freed by the
// control thread after a grace period (>= 3 callback periods), never on the
// audio thread (ADR-0003). std::function allocation happens on the retiring
// (control) thread only.
#pragma once

#include <cstdint>
#include <functional>
#include <mutex>
#include <utility>
#include <vector>

#include "essentials.h"

namespace udac {

class Reclaimer {
 public:
  void retire(uint64_t deadlineNanos, std::function<void()> fn) {
    std::lock_guard<std::mutex> lock(m_);
    items_.emplace_back(deadlineNanos, std::move(fn));
  }

  // Called from the control thread (FFI entry points / supervision tick).
  void tick(uint64_t nowNanos) {
    std::vector<std::function<void()>> due;
    {
      std::lock_guard<std::mutex> lock(m_);
      size_t w = 0;
      for (size_t r = 0; r < items_.size(); ++r) {
        if (items_[r].first <= nowNanos) due.push_back(std::move(items_[r].second));
        else items_[w++] = std::move(items_[r]);
      }
      items_.resize(w);
    }
    for (auto& fn : due) fn();  // run unlocked
  }

 private:
  std::mutex m_;
  std::vector<std::pair<uint64_t, std::function<void()>>> items_;
};

}  // namespace udac
