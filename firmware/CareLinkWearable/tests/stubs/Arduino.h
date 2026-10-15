#pragma once
// Host-only minimal Arduino API. Never included in the ESP32 sketch build.
#include <string>
#include <cstdint>
#include <cstring>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <algorithm>
#ifdef _WIN32
inline tm* gmtime_r(const time_t* input,tm* output) {
  const tm* value=std::gmtime(input); if(!value) return nullptr; *output=*value; return output;
}
#endif
class String {
  std::string text_;
 public:
  static bool failReserve,failConcat;
  String()=default;
  String(const char* text):text_(text) {}
  String& operator=(const char* text) { text_=text; return *this; }
  size_t length() const { return text_.size(); }
  const char* c_str() const { return text_.c_str(); }
  bool reserve(unsigned int count) { if(failReserve) return false; text_.reserve(count); return true; }
  bool concat(const char* text,unsigned int count) { if(failConcat) return false; text_.append(text,count); return true; }
  void trim() {
    size_t first=text_.find_first_not_of(" \r\n\t"),last=text_.find_last_not_of(" \r\n\t");
    text_=first==std::string::npos ? "" : text_.substr(first,last-first+1);
  }
};
inline void delay(unsigned int) {}
extern uint32_t testMillis;
inline uint32_t millis() { return testMillis; }
