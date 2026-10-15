#pragma once
#include "Stream.h"
// Execute the pinned core's two real transfer methods; only sockets/Arduino APIs are mocked.
#define HTTP_TCP_BUFFER_SIZE 1460
#define HTTPC_TE_IDENTITY 0
#define HTTPC_TE_CHUNKED 1
#define HTTPC_ERROR_NO_STREAM -6
#define HTTPC_ERROR_NOT_CONNECTED -4
#define HTTPC_ERROR_CONNECTION_LOST -5
#define HTTPC_ERROR_READ_TIMEOUT -11
#define HTTPC_ERROR_STREAM_WRITE -10
#define HTTPC_ERROR_ENCODING -9
#define HTTPC_ERROR_TOO_LESS_RAM -8
#define log_d(...) ((void)0)
#define log_w(...) ((void)0)
class WireClient : public Stream {
  std::string wire_; size_t position_=0;
 public:
  explicit WireClient(const std::string& wire):wire_(wire) {}
  size_t write(uint8_t) override { return 0; }
  int available() override { return static_cast<int>(wire_.size()-position_); }
  virtual uint8_t connected() { return 1; }
  int read() override { return available() ? static_cast<unsigned char>(wire_[position_++]) : -1; }
  int peek() override { return available() ? static_cast<unsigned char>(wire_[position_]) : -1; }
  void flush() override {}
};
class HTTPClient {
  WireClient* _client; int _size,_transferEncoding;
 public:
  HTTPClient(WireClient& client,int length,bool chunked):_client(&client),_size(length),_transferEncoding(chunked?HTTPC_TE_CHUNKED:HTTPC_TE_IDENTITY) {}
  bool connected() { return _client->available()>0; }
  int getSize() { return _size; }
  int returnError(int error) { return error; }
  void disconnect(bool) {}
  int writeToStream(Stream* stream);
  int writeToStreamDataBlock(Stream* stream,int size);
};
#include "PinnedHttpMethods.inc"
