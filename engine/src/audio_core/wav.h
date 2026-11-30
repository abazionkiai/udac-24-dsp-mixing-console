// WAV read/write. Formats: PCM 16/24/32-bit int, 32/64-bit IEEE float;
// WAVE_FORMAT_EXTENSIBLE with those subformats. Output is 32-bit float.
// First-party codec (ADR-0007), round-trip tested.
#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace udac {

struct WavData {
  uint32_t sampleRate = 0;
  uint16_t channels = 0;   // 1..8
  std::vector<float> samples;  // interleaved
  uint64_t frames() const { return channels ? samples.size() / channels : 0; }
};

bool wavReadFile(const std::string& path, WavData& out, std::string& err);
bool wavReadMemory(const uint8_t* data, size_t size, WavData& out, std::string& err);

class WavWriter {
 public:
  // Creates (truncates) a 32-bit float WAV file.
  static WavWriter* create(const std::string& path, uint32_t sampleRate, uint16_t channels,
                           std::string& err);
  // Appends interleaved float frames. Buffered; call close() to finalize.
  bool write(const float* interleaved, uint32_t frames);
  bool close();

 private:
  WavWriter() = default;
  void* file_ = nullptr;      // FILE*
  uint32_t rate_ = 0;
  uint16_t channels_ = 0;
  uint64_t dataBytes_ = 0;
  std::vector<uint8_t> buffer_;
};

}  // namespace udac
