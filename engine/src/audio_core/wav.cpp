#include "wav.h"

#include <cstdio>
#include <cstring>

namespace udac {

namespace {

uint32_t rdU32(const uint8_t* p) {
  return static_cast<uint32_t>(p[0]) | (static_cast<uint32_t>(p[1]) << 8) |
         (static_cast<uint32_t>(p[2]) << 16) | (static_cast<uint32_t>(p[3]) << 24);
}
uint16_t rdU16(const uint8_t* p) {
  return static_cast<uint16_t>(p[0]) | (static_cast<uint16_t>(p[1]) << 8);
}

bool parseWav(const uint8_t* d, size_t n, WavData& out, std::string& err) {
  if (n < 12 || std::memcmp(d, "RIFF", 4) != 0 || std::memcmp(d + 8, "WAVE", 4) != 0) {
    err = "not a RIFF/WAVE file";
    return false;
  }
  size_t pos = 12;
  bool haveFmt = false;
  uint16_t fmtTag = 0, channels = 0, bits = 0;
  uint32_t rate = 0;
  const uint8_t* dataPtr = nullptr;
  size_t dataLen = 0;
  while (pos + 8 <= n) {
    const uint8_t* id = d + pos;
    const uint32_t sz = rdU32(d + pos + 4);
    const size_t body = pos + 8;
    if (body + sz > n) break;  // truncated chunk: ignore tail
    if (std::memcmp(id, "fmt ", 4) == 0 && sz >= 16) {
      fmtTag = rdU16(d + body);
      channels = rdU16(d + body + 2);
      rate = rdU32(d + body + 4);
      bits = rdU16(d + body + 14);
      if (fmtTag == 0xFFFE && sz >= 40) {  // EXTENSIBLE
        fmtTag = static_cast<uint16_t>(rdU32(d + body + 24));  // first 2 bytes of subformat GUID
      }
      haveFmt = true;
    } else if (std::memcmp(id, "data", 4) == 0) {
      dataPtr = d + body;
      dataLen = sz;
    }
    pos = body + sz + (sz & 1);  // chunks are word aligned
  }
  if (!haveFmt || !dataPtr) { err = "missing fmt/data chunk"; return false; }
  if (channels == 0 || channels > 8 || rate == 0) { err = "unsupported channel count or rate"; return false; }

  size_t frameBytes = 0;
  int fmtClass = 0;  // 0=int, 1=float
  if (fmtTag == 1 && (bits == 16 || bits == 24 || bits == 32)) { fmtClass = 0; frameBytes = channels * (bits / 8); }
  else if (fmtTag == 3 && (bits == 32 || bits == 64)) { fmtClass = 1; frameBytes = channels * (bits / 8); }
  else { err = "unsupported WAV format (need PCM 16/24/32 int or 32/64 float)"; return false; }

  const size_t frames = frameBytes ? (dataLen / frameBytes) : 0;
  out.sampleRate = rate;
  out.channels = channels;
  out.samples.assign(frames * channels, 0.0f);
  for (size_t f = 0; f < frames; ++f) {
    for (uint16_t c = 0; c < channels; ++c) {
      const uint8_t* sp = dataPtr + f * frameBytes + c * (bits / 8);
      float v = 0.0f;
      if (fmtClass == 1) {
        if (bits == 32) { std::memcpy(&v, sp, 4); }
        else { double dv; std::memcpy(&dv, sp, 8); v = static_cast<float>(dv); }
      } else {
        if (bits == 16) {
          int16_t s; std::memcpy(&s, sp, 2); v = static_cast<float>(s) / 32768.0f;
        } else if (bits == 24) {
          int32_t s = sp[0] | (sp[1] << 8) | (sp[2] << 16);
          if (s & 0x800000) s |= ~0xFFFFFF;  // sign extend
          v = static_cast<float>(s) / 8388608.0f;
        } else {
          int32_t s; std::memcpy(&s, sp, 4); v = static_cast<float>(s) / 2147483648.0f;
        }
      }
      out.samples[f * channels + c] = v;
    }
  }
  return true;
}

void putU32(std::vector<uint8_t>& v, uint32_t x) {
  v.push_back(static_cast<uint8_t>(x));
  v.push_back(static_cast<uint8_t>(x >> 8));
  v.push_back(static_cast<uint8_t>(x >> 16));
  v.push_back(static_cast<uint8_t>(x >> 24));
}
void putU16(std::vector<uint8_t>& v, uint16_t x) {
  v.push_back(static_cast<uint8_t>(x));
  v.push_back(static_cast<uint8_t>(x >> 8));
}

}  // namespace

bool wavReadFile(const std::string& path, WavData& out, std::string& err) {
  constexpr size_t kMaxWavBytes = 128u * 1024u * 1024u;  // 128 MB safety cap
  FILE* f = std::fopen(path.c_str(), "rb");
  if (!f) { err = "cannot open file"; return false; }
  std::vector<uint8_t> bytes;
  uint8_t chunk[65536];
  size_t r;
  while ((r = std::fread(chunk, 1, sizeof(chunk), f)) > 0) {
    if (bytes.size() + r > kMaxWavBytes) {
      std::fclose(f);
      err = "wav file exceeds 128 MB limit";
      return false;
    }
    bytes.insert(bytes.end(), chunk, chunk + r);
  }
  std::fclose(f);
  return wavReadMemory(bytes.data(), bytes.size(), out, err);
}

bool wavReadMemory(const uint8_t* data, size_t size, WavData& out, std::string& err) {
  return parseWav(data, size, out, err);
}

WavWriter* WavWriter::create(const std::string& path, uint32_t sampleRate, uint16_t channels,
                             std::string& err) {
  if (channels == 0 || channels > 8 || sampleRate == 0) { err = "invalid wav params"; return nullptr; }
  FILE* f = std::fopen(path.c_str(), "wb");
  if (!f) { err = "cannot create file"; return nullptr; }
  WavWriter* w = new WavWriter();
  w->file_ = f;
  w->rate_ = sampleRate;
  w->channels_ = channels;
  w->dataBytes_ = 0;
  w->buffer_.reserve(1 << 16);

  std::vector<uint8_t> hdr;
  hdr.insert(hdr.end(), {'R', 'I', 'F', 'F'});
  putU32(hdr, 0);  // patched at close
  hdr.insert(hdr.end(), {'W', 'A', 'V', 'E'});
  hdr.insert(hdr.end(), {'f', 'm', 't', ' '});
  putU32(hdr, 16);
  putU16(hdr, 3);             // IEEE float
  putU16(hdr, channels);
  putU32(hdr, sampleRate);
  putU32(hdr, sampleRate * channels * 4);
  putU16(hdr, channels * 4);
  putU16(hdr, 32);
  hdr.insert(hdr.end(), {'d', 'a', 't', 'a'});
  putU32(hdr, 0);  // patched at close
  if (std::fwrite(hdr.data(), 1, hdr.size(), f) != hdr.size()) {
    std::fclose(f);
    delete w;
    err = "write failed";
    return nullptr;
  }
  return w;
}

bool WavWriter::write(const float* interleaved, uint32_t frames) {
  if (!file_) return false;
  const size_t n = static_cast<size_t>(frames) * channels_;
  const size_t start = buffer_.size();
  buffer_.resize(start + n * 4);
  uint8_t* dst = buffer_.data() + start;
  std::memcpy(dst, interleaved, n * 4);
  dataBytes_ += n * 4;
  if (buffer_.size() >= (1u << 16)) {
    if (std::fwrite(buffer_.data(), 1, buffer_.size(), static_cast<FILE*>(file_)) != buffer_.size()) return false;
    buffer_.clear();
  }
  return true;
}

bool WavWriter::close() {
  if (!file_) return false;
  bool ok = true;
  if (!buffer_.empty()) {
    ok = std::fwrite(buffer_.data(), 1, buffer_.size(), static_cast<FILE*>(file_)) == buffer_.size();
    buffer_.clear();
  }
  FILE* f = static_cast<FILE*>(file_);
  // Patch RIFF size and data size.
  const uint32_t riffSize = static_cast<uint32_t>(36 + dataBytes_);
  const uint32_t dataSize = static_cast<uint32_t>(dataBytes_);
  ok = ok && std::fseek(f, 4, SEEK_SET) == 0 && std::fwrite(&riffSize, 4, 1, f) == 1;
  ok = ok && std::fseek(f, 40, SEEK_SET) == 0 && std::fwrite(&dataSize, 4, 1, f) == 1;
  ok = (std::fclose(f) == 0) && ok;
  file_ = nullptr;
  delete this;
  return ok;
}

}  // namespace udac
