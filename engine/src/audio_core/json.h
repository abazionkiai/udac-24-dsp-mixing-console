// Minimal, dependency-free JSON value with parser and writer.
// Scope: the engine control contract (ConsoleConfig apply, snapshots, meters,
// events, health, devices). Defensive by default: depth limit 64, input size
// limit 8 MB, no exceptions. This is first-party audited code (ADR-0007).
#pragma once

#include <cstdint>
#include <string>
#include <utility>
#include <vector>

namespace udac {

class Json {
 public:
  enum class Type { Null, Bool, Num, Str, Arr, Obj };

  Type type = Type::Null;
  bool boolean = false;
  double number = 0.0;
  std::string str;
  std::vector<Json> arr;
  std::vector<std::pair<std::string, Json>> obj;

  Json() = default;

  static Json null() { return Json{}; }
  static Json makeBool(bool b) { Json j; j.type = Type::Bool; j.boolean = b; return j; }
  static Json makeNum(double n) { Json j; j.type = Type::Num; j.number = n; return j; }
  static Json makeStr(std::string s) { Json j; j.type = Type::Str; j.str = std::move(s); return j; }
  static Json makeArr() { Json j; j.type = Type::Arr; return j; }
  static Json makeObj() { Json j; j.type = Type::Obj; return j; }

  bool isNull() const { return type == Type::Null; }
  bool isObj() const { return type == Type::Obj; }
  bool isArr() const { return type == Type::Arr; }
  bool isNum() const { return type == Type::Num; }
  bool isStr() const { return type == Type::Str; }
  bool isBool() const { return type == Type::Bool; }

  // Object access.
  Json& set(const std::string& k, Json v) {
    for (auto& kv : obj) if (kv.first == k) { kv.second = std::move(v); return *this; }
    obj.emplace_back(k, std::move(v));
    return *this;
  }
  const Json* get(const std::string& k) const {
    if (type != Type::Obj) return nullptr;
    for (const auto& kv : obj) if (kv.first == k) return &kv.second;
    return nullptr;
  }
  double numOr(const std::string& k, double dflt) const {
    const Json* j = get(k);
    return (j && j->isNum()) ? j->number : dflt;
  }
  bool boolOr(const std::string& k, bool dflt) const {
    const Json* j = get(k);
    return (j && j->isBool()) ? j->boolean : dflt;
  }
  std::string strOr(const std::string& k, const std::string& dflt) const {
    const Json* j = get(k);
    return (j && j->isStr()) ? j->str : dflt;
  }

  // Array access.
  void push(Json v) { arr.push_back(std::move(v)); }
  const Json* at(size_t i) const {
    if (type != Type::Arr || i >= arr.size()) return nullptr;
    return &arr[i];
  }
  size_t size() const { return type == Type::Arr ? arr.size() : (type == Type::Obj ? obj.size() : 0); }

  // Serialize (compact).
  std::string dump() const;

  // Parse. Returns false and fills err on malformed input, trailing garbage,
  // depth/size limit violations.
  static bool parse(const std::string& input, Json& out, std::string& err);
};

}  // namespace udac
