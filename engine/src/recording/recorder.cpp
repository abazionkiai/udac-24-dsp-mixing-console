#include "recorder.h"

#include <chrono>

namespace udac {

bool Recorder::start(const std::string& path, uint32_t sampleRate, std::string& err) {
  std::lock_guard<std::mutex> lock(ctrlMutex_);
  if (running_.load(std::memory_order_acquire)) {
    err = "recorder already running";
    return false;
  }
  sr_ = sampleRate;
  path_ = path;
  // Initialize ring, writer, and staging BEFORE exposing running_ to the audio
  // thread so push() never races with ring_.init() buffer allocation.
  if (!ring_.init(1u << 19)) {  // 524288 floats ~ 5.4 s at 48 k stereo
    err = "recorder ring alloc failed";
    return false;
  }
  writer_ = WavWriter::create(path, sampleRate, 2, err);
  if (!writer_) {
    return false;
  }
  staging_.resize(8192);
  dropped_.store(0, std::memory_order_relaxed);
  running_.store(true, std::memory_order_release);
  thread_ = std::thread([this] { diskLoop(); });
  return true;
}

void Recorder::stop() {
  std::lock_guard<std::mutex> lock(ctrlMutex_);
  if (!running_.exchange(false, std::memory_order_acq_rel)) return;
  if (thread_.joinable()) thread_.join();
  if (writer_) {
    writer_->close();
    writer_ = nullptr;
  }
}

void Recorder::push(const float* l, const float* r, uint32_t frames) {
  if (!running_.load(std::memory_order_acquire)) return;
  // Interleave into the ring in chunks.
  float tmp[kQuantum * 2];
  uint32_t off = 0;
  while (off < frames) {
    const uint32_t n = std::min<uint32_t>(frames - off, kQuantum);
    for (uint32_t i = 0; i < n; ++i) {
      tmp[i * 2] = l[off + i];
      tmp[i * 2 + 1] = r[off + i];
    }
    if (!ring_.push(tmp, n * 2)) {
      dropped_.fetch_add(n, std::memory_order_relaxed);
      return;  // ring full: drop the rest of this block
    }
    off += n;
  }
}

void Recorder::diskLoop() {
  while (running_.load(std::memory_order_relaxed)) {
    const size_t got = ring_.pop(staging_.data(), staging_.size());
    if (got > 0) {
      if (writer_) writer_->write(staging_.data(), static_cast<uint32_t>(got / 2));
    } else {
      std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }
  }
  // Final drain.
  size_t got;
  while ((got = ring_.pop(staging_.data(), staging_.size())) > 0) {
    if (writer_) writer_->write(staging_.data(), static_cast<uint32_t>(got / 2));
  }
}

}  // namespace udac
