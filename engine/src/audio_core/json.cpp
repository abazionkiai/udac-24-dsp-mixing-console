#include "json.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>

namespace udac {

namespace {

constexpr size_t kMaxDepth = 64;
constexpr size_t kMaxInput = 8u * 1024 * 1024;

struct Parser {
  const char* p;
  const char* end;
  size_t depth = 0;
  std::string err;

  bool fail(const std::string& m) {
    if (err.empty()) err = m;
    return false;
  }
  void skipWs() {
    while (p < end && (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r')) ++p;
  }
  bool eof() const { return p >= end; }

  bool parseValue(Json& out) {
    if (depth >= kMaxDepth) return fail("nesting too deep");
    skipWs();
    if (eof()) return fail("unexpected end of input");
    ++depth;
    bool ok = false;
    switch (*p) {
      case '{': ok = parseObject(out); break;
      case '[': ok = parseArray(out); break;
      case '"': {
        out.type = Json::Type::Str;
        ok = parseString(out.str);
        break;
      }
      case 't':
        ok = parseLit("true");
        if (ok) { out.type = Json::Type::Bool; out.boolean = true; }
        break;
      case 'f':
        ok = parseLit("false");
        if (ok) { out.type = Json::Type::Bool; out.boolean = false; }
        break;
      case 'n':
        ok = parseLit("null");
        if (ok) out.type = Json::Type::Null;
        break;
      default: ok = parseNumber(out); break;
    }
    --depth;
    return ok;
  }

  bool parseLit(const char* lit) {
    const size_t n = std::strlen(lit);
    if (static_cast<size_t>(end - p) < n || std::strncmp(p, lit, n) != 0) return fail("bad literal");
    p += n;
    return true;
  }

  bool parseNumber(Json& out) {
    if (*p != '-' && (*p < '0' || *p > '9')) return fail("unexpected token");
    const char* start = p;
    if (*p == '-') ++p;
    while (p < end && *p >= '0' && *p <= '9') ++p;
    if (p < end && *p == '.') {
      ++p;
      while (p < end && *p >= '0' && *p <= '9') ++p;
    }
    if (p < end && (*p == 'e' || *p == 'E')) {
      ++p;
      if (p < end && (*p == '+' || *p == '-')) ++p;
      while (p < end && *p >= '0' && *p <= '9') ++p;
    }
    if (p == start) return fail("empty number");
    std::string tok(start, p);
    char* endp = nullptr;
    const double v = std::strtod(tok.c_str(), &endp);
    if (endp != tok.c_str() + tok.size()) return fail("malformed number");
    out.type = Json::Type::Num;
    out.number = v;
    return true;
  }

  void appendUtf8(std::string& s, uint32_t cp) {
    if (cp < 0x80) s.push_back(static_cast<char>(cp));
    else if (cp < 0x800) {
      s.push_back(static_cast<char>(0xC0 | (cp >> 6)));
      s.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else if (cp < 0x10000) {
      s.push_back(static_cast<char>(0xE0 | (cp >> 12)));
      s.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
      s.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else {
      s.push_back(static_cast<char>(0xF0 | (cp >> 18)));
      s.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
      s.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
      s.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    }
  }

  bool parseHex4(uint32_t& v) {
    if (end - p < 4) return fail("bad \\u escape");
    v = 0;
    for (int i = 0; i < 4; ++i) {
      char c = *p++;
      v <<= 4;
      if (c >= '0' && c <= '9') v |= static_cast<uint32_t>(c - '0');
      else if (c >= 'a' && c <= 'f') v |= static_cast<uint32_t>(c - 'a' + 10);
      else if (c >= 'A' && c <= 'F') v |= static_cast<uint32_t>(c - 'A' + 10);
      else return fail("bad \\u escape");
    }
    return true;
  }

  bool parseString(std::string& out) {
    out.clear();
    if (*p != '"') return fail("expected string");
    ++p;
    while (true) {
      if (eof()) return fail("unterminated string");
      const char c = *p++;
      if (c == '"') return true;
      if (static_cast<unsigned char>(c) < 0x20) return fail("control character in string");
      if (c != '\\') { out.push_back(c); continue; }
      if (eof()) return fail("unterminated escape");
      const char e = *p++;
      switch (e) {
        case '"': out.push_back('"'); break;
        case '\\': out.push_back('\\'); break;
        case '/': out.push_back('/'); break;
        case 'b': out.push_back('\b'); break;
        case 'f': out.push_back('\f'); break;
        case 'n': out.push_back('\n'); break;
        case 'r': out.push_back('\r'); break;
        case 't': out.push_back('\t'); break;
        case 'u': {
          uint32_t cp = 0;
          if (!parseHex4(cp)) return false;
          if (cp >= 0xD800 && cp <= 0xDBFF) {  // high surrogate
            if (end - p >= 6 && p[0] == '\\' && p[1] == 'u') {
              p += 2;
              uint32_t lo = 0;
              if (!parseHex4(lo)) return false;
              if (lo >= 0xDC00 && lo <= 0xDFFF) {
                cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
              } else {
                appendUtf8(out, 0xFFFD);
                cp = lo;
              }
            } else {
              cp = 0xFFFD;
            }
          } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
            cp = 0xFFFD;  // lone low surrogate
          }
          appendUtf8(out, cp);
          break;
        }
        default: return fail("bad escape");
      }
    }
  }

  bool parseArray(Json& out) {
    ++p;  // [
    out.type = Json::Type::Arr;
    skipWs();
    if (p < end && *p == ']') { ++p; return true; }
    while (true) {
      Json v;
      if (!parseValue(v)) return false;
      out.arr.push_back(std::move(v));
      skipWs();
      if (eof()) return fail("unterminated array");
      if (*p == ',') { ++p; continue; }
      if (*p == ']') { ++p; return true; }
      return fail("expected , or ]");
    }
  }

  bool parseObject(Json& out) {
    ++p;  // {
    out.type = Json::Type::Obj;
    skipWs();
    if (p < end && *p == '}') { ++p; return true; }
    while (true) {
      skipWs();
      if (eof() || *p != '"') return fail("expected object key");
      std::string key;
      if (!parseString(key)) return false;
      skipWs();
      if (eof() || *p != ':') return fail("expected :");
      ++p;
      Json v;
      if (!parseValue(v)) return false;
      out.obj.emplace_back(std::move(key), std::move(v));
      skipWs();
      if (eof()) return fail("unterminated object");
      if (*p == ',') { ++p; continue; }
      if (*p == '}') { ++p; return true; }
      return fail("expected , or }");
    }
  }
};

void dumpString(const std::string& s, std::string& out) {
  out.push_back('"');
  for (char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (static_cast<unsigned char>(c) < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(c);
        }
    }
  }
  out.push_back('"');
}

void dumpImpl(const Json& j, std::string& out) {
  switch (j.type) {
    case Json::Type::Null: out += "null"; break;
    case Json::Type::Bool: out += j.boolean ? "true" : "false"; break;
    case Json::Type::Num: {
      if (std::isnan(j.number) || std::isinf(j.number)) { out += "null"; break; }
      char buf[40];
      std::snprintf(buf, sizeof(buf), "%.17g", j.number);
      out += buf;
      break;
    }
    case Json::Type::Str: dumpString(j.str, out); break;
    case Json::Type::Arr: {
      out.push_back('[');
      for (size_t i = 0; i < j.arr.size(); ++i) {
        if (i) out.push_back(',');
        dumpImpl(j.arr[i], out);
      }
      out.push_back(']');
      break;
    }
    case Json::Type::Obj: {
      out.push_back('{');
      for (size_t i = 0; i < j.obj.size(); ++i) {
        if (i) out.push_back(',');
        dumpString(j.obj[i].first, out);
        out.push_back(':');
        dumpImpl(j.obj[i].second, out);
      }
      out.push_back('}');
      break;
    }
  }
}

}  // namespace

std::string Json::dump() const {
  std::string out;
  out.reserve(256);
  dumpImpl(*this, out);
  return out;
}

bool Json::parse(const std::string& input, Json& out, std::string& err) {
  if (input.size() > kMaxInput) { err = "input too large"; return false; }
  Parser ps;
  ps.p = input.data();
  ps.end = input.data() + input.size();
  ps.depth = 0;
  out = Json();
  if (!ps.parseValue(out)) { err = ps.err.empty() ? "parse error" : ps.err; return false; }
  ps.skipWs();
  if (!ps.eof()) { err = "trailing garbage"; return false; }
  return true;
}

}  // namespace udac
