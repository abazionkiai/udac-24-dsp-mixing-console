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
    retire(deadlineNanos, 0, 0, 0, std::move(fn));
  }

  void retire(uint64_t deadlineNanos, uint64_t needAudio, uint64_t needBg, uint64_t needSup,
              std::function<void()> fn) {
    std::lock_guard<std::mutex> lock(m_);
    items_.push_back(Item{deadlineNanos, needAudio, needBg, needSup, std::move(fn)});
  }

  // Called from the control thread (FFI entry points / supervision tick).
  void tick(uint64_t nowNanos) {
    tick(nowNanos, UINT64_MAX, UINT64_MAX, UINT64_MAX);
  }

  void tick(uint64_t nowNanos, uint64_t curAudio, uint64_t curBg, uint64_t curSup) {
    std::vector<std::function<void()>> due;
    {
      std::lock_guard<std::mutex> lock(m_);
      size_t w = 0;
      for (size_t r = 0; r < items_.size(); ++r) {
        const Item& it = items_[r];
        if (it.deadlineNs <= nowNanos && curAudio >= it.needAudio &&
            curBg >= it.needBg && curSup >= it.needSup) {
          due.push_back(std::move(items_[r].fn));
        } else {
          items_[w++] = std::move(items_[r]);
        }
      }
      items_.resize(w);
    }
    for (auto& fn : due) fn();  // run unlocked
  }

  // Only valid once all reader threads (audio/analysis/supervisor) are joined.
  void flushAll() {
    tick(UINT64_MAX, UINT64_MAX, UINT64_MAX, UINT64_MAX);
  }

 private:
  struct Item {
    uint64_t deadlineNs = 0;
    uint64_t needAudio = 0;
    uint64_t needBg = 0;
    uint64_t needSup = 0;
    std::function<void()> fn;
  };
  std::mutex m_;
  std::vector<Item> items_;
};

}  // namespace udac
