#pragma once
#include <ArduinoJson.h>
#include <stdint.h>
#include <string.h>
#include <time.h>

namespace CareLinkPairing {
enum class Phase { Connecting, Legacy, Activating, Paired, Unpaired, AuthError, StorageError };
struct Response {
  bool paired = false;
  bool required = true;
  uint32_t generation = 0;
  char code[7] = {};
  time_t expires = 0;
};
struct Durable {
  uint32_t version = 1, generation = 0, flags = 0, checksum = 0;
  void seal() { checksum = 0x434c5031U ^ version ^ generation ^ flags; }
  bool valid() const { return version == 1 && generation > 0 && generation <= INT32_MAX &&
    flags <= 3 && checksum == (0x434c5031U ^ version ^ generation ^ flags); }
};
// No credentials or pairing codes in durable protocol metadata.
struct Protocol {
  Durable durable;
  Phase phase = Phase::Connecting;
  bool synchronized = false, uploadVerified = false;
  bool accept(const Response& state) {
    if (!state.generation || state.generation > INT32_MAX ||
        state.generation < durable.generation || ((durable.flags & 2) && !state.required)) return false;
    durable.generation = state.generation;
    durable.flags = (state.paired ? 1U : 0U) | ((state.required || (durable.flags & 2)) ? 2U : 0U);
    durable.seal();
    synchronized = uploadVerified = true;
    phase = !state.paired ? Phase::Unpaired : state.required ? Phase::Paired : Phase::Legacy;
    return true;
  }
  bool capture() const { return synchronized && phase == Phase::Paired; }
  bool activate(size_t legacyRows) const {
    return synchronized && uploadVerified && phase == Phase::Legacy && legacyRows == 0;
  }
  bool eligible(uint32_t generation, bool legacy) const {
    return synchronized && uploadVerified && (durable.flags & 1) &&
      (phase == Phase::Paired || phase == Phase::Legacy) &&
      (legacy ? !(durable.flags & 2) : generation == durable.generation);
  }
};
inline bool generation(JsonVariantConst value, uint32_t& output) {
  if (!value.is<uint32_t>()) return false;
  output = value.as<uint32_t>();
  return output > 0 && output <= INT32_MAX;
}
// UTC RFC3339: PostgreSQL JSON uses +00:00, not necessarily Z. No local timezone conversion.
inline bool expiry(const char* text, time_t& output) {
  if (!text || strlen(text) < 20 || strlen(text) > 35) return false;
  for(size_t i=0;i<19;++i) {
    if(i==4 || i==7 || i==10 || i==13 || i==16) continue;
    if(text[i]<'0' || text[i]>'9') return false;
  }
  int y,m,d,h,n,s,used=0;
  if (sscanf(text,"%4d-%2d-%2dT%2d:%2d:%2d%n",&y,&m,&d,&h,&n,&s,&used) != 6 || used != 19 ||
      text[4]!='-' || text[7]!='-' || text[10]!='T' || text[13]!=':' || text[16]!=':' ||
      y<2020 || y>2100 || m<1 || m>12 || d<1 || d>31 || h>23 || n>59 || s>59 || h<0 || n<0 || s<0) return false;
  size_t end=19;
  if (text[end]=='.') {
    ++end; size_t start=end;
    while(text[end]>='0' && text[end]<='9') ++end;
    if(end==start || end-start>9) return false;
  }
  if(strcmp(text+end,"Z") && strcmp(text+end,"+00:00")) return false;
  struct tm utc = {}; utc.tm_year=y-1900; utc.tm_mon=m-1; utc.tm_mday=d; utc.tm_hour=h; utc.tm_min=n; utc.tm_sec=s;
  // ESP32 timegm is not available in the pinned core. Civil-date conversion is TZ independent.
  int year=y-(m<=2); int era=year/400; unsigned yo=year-era*400;
  unsigned doy=(153*(m+(m>2 ? -3 : 9))+2)/5+d-1;
  int64_t days=era*146097+yo*365+yo/4-yo/100+doy-719468;
  output=static_cast<time_t>(days*86400+h*3600+n*60+s);
  struct tm round; gmtime_r(&output,&round);
  return round.tm_year==utc.tm_year && round.tm_mon==utc.tm_mon && round.tm_mday==d;
}
inline bool parse(JsonObjectConst body, time_t now, Response& output) {
  Response state;
  if (!body["protocol_version"].is<int>() || body["protocol_version"].as<int>()!=1 ||
      !generation(body["pairing_generation"],state.generation) || !body["generation_required"].is<bool>()) return false;
  const char* name=body["state"] | "";
  if(strcmp(name,"paired") && strcmp(name,"unpaired")) return false;
  state.paired=!strcmp(name,"paired"); state.required=body["generation_required"].as<bool>();
  if(state.paired) { if(!body["pairing_code"].isNull() || !body["expires_at"].isNull()) return false; }
  else {
    const char* code=body["pairing_code"] | "";
    if(!state.required || strlen(code)!=6 || now<1700000000) return false;
    for(size_t i=0;i<6;++i) if(code[i]<'0' || code[i]>'9') return false;
    if(!expiry(body["expires_at"] | "",state.expires) || state.expires<=now || state.expires-now>610) return false;
    memcpy(state.code,code,7);
  }
  output=state; return true;
}
}
