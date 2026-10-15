#pragma once
#include "Arduino.h"
class Stream {
 public:
  virtual ~Stream()=default;
  virtual size_t write(uint8_t)=0;
  virtual size_t write(const uint8_t* bytes,size_t count) {
    size_t total=0; while(total<count && write(bytes[total])) ++total; return total;
  }
  virtual int available()=0;
  virtual int read()=0;
  virtual int peek()=0;
  virtual void flush()=0;
  int getWriteError() { return 0; }
  void clearWriteError() {}
  size_t readBytes(uint8_t* output,size_t count) {
    size_t total=0; while(total<count && available()) output[total++]=static_cast<uint8_t>(read()); return total;
  }
  String readStringUntil(char end) {
    String result; while(available()) { char byte=static_cast<char>(read()); if(byte==end) break; result.concat(&byte,1); } return result;
  }
};
