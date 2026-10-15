#pragma once
#include <Arduino.h>
#include <Stream.h>
#include <ArduinoJson.h>

namespace CareLinkResponse {
static constexpr size_t MAX_BYTES=2048;
enum class Error { None, Oversized, Allocation, Transfer, Empty, Json };
// Core 2.0.17's identity/no-length loop has no idle timeout of its own.
// Keep the existing verified TLS client, adding a total body-read deadline only.
template<class SecureClient> class BodyClient : public SecureClient {
  bool reading_=false; uint32_t started_=0;
 public:
  using SecureClient::SecureClient;
  void beginBody() { started_=millis(); reading_=true; }
  bool bodyTimedOut() const { return reading_ && static_cast<uint32_t>(millis()-started_)>=15000; }
  int available() override { return bodyTimedOut() ? 0 : SecureClient::available(); }
  uint8_t connected() override { return bodyTimedOut() ? 0 : SecureClient::connected(); }
};
inline const char* reason(Error error) {
  switch(error) {
    case Error::Oversized: return "body oversized";
    case Error::Allocation: return "body allocation failed";
    case Error::Transfer: return "body incomplete";
    case Error::Empty: return "body empty";
    case Error::Json: return "JSON invalid or unavailable";
    default: return "schema invalid";
  }
}
class BoundedSink : public Stream {
  String& text_;
 public:
  Error error=Error::None;
  explicit BoundedSink(String& text):text_(text) {
    text_="";
    if(!text_.reserve(MAX_BYTES)) error=Error::Allocation;
  }
  size_t write(uint8_t byte) override { return write(&byte,1); }
  size_t write(const uint8_t* bytes,size_t count) override {
    if(error!=Error::None) return 0;
    if(count>MAX_BYTES-text_.length()) { error=Error::Oversized; return 0; }
    if(!text_.concat(reinterpret_cast<const char*>(bytes),count)) { error=Error::Allocation; return 0; }
    return count;
  }
  int available() override { return 0; }
  int read() override { return -1; }
  int peek() override { return -1; }
  void flush() override {}
};
// Validate the complete owned body, including trailing bytes, before HTTP cleanup.
inline bool validJson(const String& text) {
  struct Reader {
    const char* bytes; size_t length,position;
    Reader(const char* data,size_t size):bytes(data),length(size),position(0) {}
    int read() { return position<length ? static_cast<unsigned char>(bytes[position++]) : -1; }
    size_t readBytes(char* output,size_t count) {
      size_t copied=0; while(copied<count && position<length) output[copied++]=bytes[position++]; return copied;
    }
  } reader(text.c_str(),text.length());
  JsonDocument document;
  if(deserializeJson(document,reader,DeserializationOption::NestingLimit(8)) ||
     document.overflowed() || !document.is<JsonObject>()) return false;
  int byte;
  while((byte=reader.read())>=0) if(byte!=' ' && byte!='\r' && byte!='\n' && byte!='\t') return false;
  return true;
}
// HTTPClient 2.0.17 owns Content-Length/chunk decoding; never read its raw stream.
template<class Http> bool read(Http& http,String& body,Error& error) {
  body=""; error=Error::None;
  const int declared=http.getSize();
  if(declared>static_cast<int>(MAX_BYTES)) { error=Error::Oversized; return false; }
  if(declared==0) { error=Error::Empty; return false; }
  BoundedSink sink(body);
  if(sink.error!=Error::None) { error=sink.error; return false; }
  const int received=http.writeToStream(&sink);
  if(sink.error!=Error::None) { error=sink.error; return false; }
  if(received<0 || static_cast<size_t>(received)!=body.length() ||
     (declared>=0 && received!=declared)) { error=Error::Transfer; return false; }
  if(body.length()==0) { error=Error::Empty; return false; }
  if(!validJson(body)) { error=Error::Json; return false; }
  return true;
}
}
