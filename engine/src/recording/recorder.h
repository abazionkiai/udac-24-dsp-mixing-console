// Master-bus WAV recorder: bounded SPSC ring fed by the audio thread, disk
// writes on a dedicated thread with preallocated staging. Overflow drops the
// newest frames and counts them - the callback never blocks (ADR-0003).
#pragma once

#include <atomic>
#include <mutex>
#include <string>
#include <thread>

#include "../audio_core/spsc_ring.h"
#include "../audio_core/wav.h"

namespace udac {

class Recorder {
 public:
  ~Recorder() { stop(); }
  bool start(const std::string& path, uint32_t sampleRate, std::string& err);
  void stop();
  bool active() const { return running_.load(std::memory_order_acquire); }
  // Audio thread: push a stereo block.
  void push(const float* l, const float* r, uint32_t frames);
  uint64_t droppedFrames() const { return dropped_.load(std::memory_order_relaxed); }
  const std::string& path() const { return path_; }

 private:
  void diskLoop();
  std::mutex ctrlMutex_;
  SpscFloatRing ring_;
  std::vector<float> staging_;  // disk-thread owned
  std::thread thread_;
  std::atomic<bool> running_{false};
  std::atomic<uint64_t> dropped_{0};
  std::string path_;
  uint32_t sr_ = 48000;
  WavWriter* writer_ = nullptr;
};

}  // namespace udac
