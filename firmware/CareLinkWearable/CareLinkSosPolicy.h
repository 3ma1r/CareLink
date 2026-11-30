#pragma once
#include <stdint.h>
#include <stddef.h>
#include <string.h>

namespace CareLinkSos {
constexpr size_t SLOTS=32;
constexpr uint32_t DEBOUNCE_MS=35;
enum class State { Idle, Recording, Queued, Sending, Acknowledged, Retry, Blocked, StorageError, Full, NoPairing, WaitingClock };
// Active-low input. A stable release is required before the next deliberate press.
// Unsigned subtraction also works across millis() wrap. Require a stable release
// at boot so restarting while held cannot manufacture another event.
class Button {
 public:
  bool sample(bool low,uint32_t now) {
    if(low!=raw_) { raw_=low; changed_=now; }
    if(raw_==stable_ || uint32_t(now-changed_)<DEBOUNCE_MS) return false;
    stable_=raw_;
    if(!stable_) { armed_=true; return false; }
    if(!armed_) return false;
    armed_=false; return true;
  }
 private:
  bool raw_=true,stable_=true,armed_=false;
  uint32_t changed_=0;
};

struct Record {
  uint32_t version;
  char id[37];
  int64_t capturedAt; // 0 means clock unknown at capture. Never filled in later.
  uint32_t generation; // 0 means pairing unknown/unpaired at capture. Never retagged.
  uint32_t checksum;
  uint32_t hash() const {
    uint32_t h=2166136261U;
    auto add=[&](const void* p,size_t n) { const auto* b=static_cast<const uint8_t*>(p); while(n--) { h^=*b++; h*=16777619U; } };
    add(&version,sizeof(version)); add(id,sizeof(id)); add(&capturedAt,sizeof(capturedAt)); add(&generation,sizeof(generation));
    return h;
  }
  void seal() { version=1; checksum=hash(); }
  bool valid() const {
    if(version!=1 || id[36]!=0 || generation>INT32_MAX || (capturedAt!=0 && capturedAt<1700000000) || checksum!=hash()) return false;
    for(size_t i=0;i<36;++i) {
      if(i==8 || i==13 || i==18 || i==23) { if(id[i]!='-') return false; }
      else if(!((id[i]>='0' && id[i]<='9') || (id[i]>='a' && id[i]<='f'))) return false;
    }
    return id[14]=='4' && (id[19]=='8' || id[19]=='9' || id[19]=='a' || id[19]=='b');
  }
};
// Store contract: read returns 0=empty, 1=valid bytes, -1=storage/corruption.
// Full or corrupt storage never evicts an older SOS. Exact identity ACK only.
template<class Store> int append(Store& store,const Record& record) {
  if(!record.valid()) return -1;
  for(size_t slot=0;slot<SLOTS;++slot) {
    Record existing={}; int found=store.read(slot,existing);
    if(found<0 || (found==1 && !existing.valid())) return -1;
    if(found==0) return store.write(slot,record) ? int(slot) : -1;
  }
  return -2;
}
template<class Store> bool acknowledge(Store& store,size_t slot,const Record& sent) {
  Record current={};
  return store.read(slot,current)==1 && current.valid() && !strcmp(current.id,sent.id) &&
    current.checksum==sent.checksum && store.remove(slot);
}
}
