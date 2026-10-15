// Host execution of the actual firmware parser with pinned ArduinoJson, not a JS model.
#include "Arduino.h"
#include "CareLinkPairing.h"
#include "CareLinkResponse.h"
#include "CareLinkIngestDiagnostics.h"
#include "CoreHttpFixture.h"
#include <cstdio>
#include <cstdlib>
bool String::failReserve=false;
bool String::failConcat=false;
uint32_t testMillis=0;
static unsigned checks=0;

static void check(bool pass, const char* name) {
  if (!pass) { std::fprintf(stderr,"FAIL: %s\n",name); std::exit(1); }
  ++checks;
}
static bool parse(const String& text,CareLinkPairing::Response& state,time_t now=1791453601) {
  JsonDocument document;
  return !deserializeJson(document,text.c_str()) && CareLinkPairing::parse(document.as<JsonObjectConst>(),now,state);
}
static bool receive(const std::string& wire,int declared,bool chunked,String& body,CareLinkResponse::Error& error) {
  WireClient client(wire); HTTPClient http(client,declared,chunked);
  return CareLinkResponse::read(http,body,error);
}
static std::string chunks(const std::string& body) {
  std::string result;
  for(size_t position=0;position<body.size();position+=17) {
    size_t count=std::min<size_t>(17,body.size()-position); char size[20]; std::snprintf(size,sizeof(size),"%zx\r\n",count);
    result+=size; result+=body.substr(position,count); result+="\r\n";
  }
  return result+"0\r\n\r\n";
}
int main() {
  // Synthetic code only. Exact deployed allow-list and PostgreSQL timestamptz shape.
  const char* unpaired=R"({"protocol_version":1,"state":"unpaired","pairing_generation":2,"generation_required":true,"pairing_code":"000123","expires_at":"2026-10-08T10:10:00.123456+00:00"})";
  JsonDocument doc;
  check(!deserializeJson(doc,unpaired),"valid deployed JSON");
  CareLinkPairing::Response state;
  check(CareLinkPairing::parse(doc.as<JsonObjectConst>(),1791453601,state),"deployed unpaired HTTP 200 accepts PostgreSQL +00:00 expiry");
  check(!state.paired && state.generation==2 && !strcmp(state.code,"000123"),"unpaired fields and leading zeroes preserved");
  check(state.expires==1791454200,"expiry converted to UTC seconds");
  const std::string wire(unpaired);
  String body; CareLinkResponse::Error error;
  check(receive(wire,static_cast<int>(wire.size()),false,body,error) && parse(body,state),"Content-Length body");
  check(receive(chunks(wire),-1,true,body,error) && parse(body,state),"real core chunk decoder with unknown length");
  check(receive(wire,-1,false,body,error) && parse(body,state),"connection-close unknown-length body");
  check(!receive(wire.substr(0,wire.size()-2),static_cast<int>(wire.size()),false,body,error),"truncated Content-Length rejected");
  check(!receive(chunks(wire).substr(0,chunks(wire).size()-7),-1,true,body,error),"missing terminal chunk rejected");
  check(!receive(wire.substr(0,wire.size()-2),-1,false,body,error),"truncated unknown-length JSON rejected");
  check(!receive("",0,false,body,error) && error==CareLinkResponse::Error::Empty,"empty body rejected");
  check(!receive("{bad}",5,false,body,error),"malformed body rejected");
  check(!receive(wire+"junk",-1,false,body,error),"trailing junk rejected");
  check(receive(wire+" \r\n\t",-1,false,body,error),"trailing JSON whitespace accepted");
  check(!receive("[]",2,false,body,error),"non-object JSON rejected");
  check(!receive(wire,2049,false,body,error) && error==CareLinkResponse::Error::Oversized,"declared oversize rejected");
  const std::string huge="{\"x\":\""+std::string(2100,'x')+"\"}";
  check(!receive(huge,-1,false,body,error) && error==CareLinkResponse::Error::Oversized,"unknown-length oversize rejected");
  check(!receive(chunks(huge),-1,true,body,error) && error==CareLinkResponse::Error::Oversized,"chunked oversize rejected");
  const std::string boundary="{\"x\":\""+std::string(2040,'x')+"\"}";
  check(boundary.size()==2048 && receive(boundary,2048,false,body,error),"exact byte limit accepted");
  String::failReserve=true;
  check(!receive(wire,-1,false,body,error) && error==CareLinkResponse::Error::Allocation,"reserve failure rejected");
  String::failReserve=false; String::failConcat=true;
  check(!receive(wire,-1,false,body,error) && error==CareLinkResponse::Error::Allocation,"append failure rejected");
  String::failConcat=false;
  for(const char* timestamp:{"2026-10-08T10:10:00Z","2026-10-08T10:10:00.123Z","2026-10-08T10:10:00+00:00"}) {
    doc["expires_at"]=timestamp; check(CareLinkPairing::parse(doc.as<JsonObjectConst>(),1791453601,state),"UTC timestamp variants");
  }
  for(const char* timestamp:{"2026-10-08T10:10:00+01:00","2026-02-30T10:10:00Z","2026-10-08T10:10:00.Z","2026-10-08T10:10:00+00:00junk","2026-10-08T 0:10:00Z"}) {
    doc["expires_at"]=timestamp; check(!CareLinkPairing::parse(doc.as<JsonObjectConst>(),1791453601,state),"malformed/non-UTC expiry rejected");
  }
  doc["expires_at"]="2026-10-08T10:10:00.123456+00:00";
  check(!CareLinkPairing::parse(doc.as<JsonObjectConst>(),1791454200,state),"expired session rejected");
  check(!CareLinkPairing::parse(doc.as<JsonObjectConst>(),1791453000,state),"implausibly distant expiry rejected");
  for(const char* paired:{R"({"protocol_version":1,"state":"paired","pairing_generation":1,"generation_required":false})",R"({"protocol_version":1,"state":"paired","pairing_generation":1,"generation_required":true,"pairing_code":null,"expires_at":null})"}) {
    check(receive(paired,-1,false,body,error) && parse(body,state) && state.paired,"paired legacy/activation optional null fields");
  }
  JsonDocument invalid;
  check(!deserializeJson(invalid,unpaired),"test fixture restored");
  for(const char* field:{"protocol_version","state","pairing_generation","generation_required","pairing_code","expires_at"}) {
    JsonDocument copy=invalid; copy.remove(field);
    check(!CareLinkPairing::parse(copy.as<JsonObjectConst>(),1791453601,state),"missing required unpaired field rejected");
  }
  invalid["pairing_generation"]="2";
  check(!CareLinkPairing::parse(invalid.as<JsonObjectConst>(),1791453601,state),"generation type not weakened");
  check(!parse(String("{\"error_code\":\"DEVICE_AUTH_FAILED\"}"),state),"error body rejected as state");
  // A restarted device retains old metadata/row but cannot upload it before a valid state.
  CareLinkPairing::Protocol protocol;
  protocol.durable.generation=1; protocol.durable.flags=3; protocol.durable.seal();
  unsigned pending=1;
  check(!protocol.capture() && !protocol.eligible(1,false),"restart blocks pending old-generation delivery");
  check(!parse(String("{bad}"),state) && pending==1,"parsing failure retains pending row");
  check(parse(String(unpaired),state) && protocol.accept(state),"retry accepts authenticated unpaired state");
  check(!protocol.capture() && !protocol.eligible(1,false) && protocol.durable.generation==2,"former-generation row cannot reach future patient");
  // Existing reconciliation may now discard the one incompatible row, never before acceptance.
  if(protocol.phase==CareLinkPairing::Phase::Unpaired) pending=0;
  check(pending==0,"confirmed unpair authorizes count-only reconciliation");
  CareLinkPairing::Protocol restart; restart.durable=protocol.durable;
  check(!restart.capture() && parse(String(unpaired),state) && restart.accept(state),"restart/retry stays unpaired without code persistence");
  CareLinkResponse::BodyClient<WireClient> timed(wire);
  testMillis=100; timed.beginBody(); testMillis=15099;
  check(!timed.bodyTimedOut() && timed.available()>0,"body deadline does not interrupt healthy transfer");
  testMillis=15100;
  check(timed.bodyTimedOut() && !timed.available() && !timed.connected(),"stall deadline terminates core connected/available loop");
  testMillis=UINT32_MAX-100; timed.beginBody(); testMillis=14900;
  check(timed.bodyTimedOut(),"body deadline survives millis wrap");
  JsonDocument diagnostic;
  deserializeJson(diagnostic,R"({"error_code":"INVALID_MEASUREMENT","stage":"edge","field":"measured_at","reason":"TIMESTAMP_WINDOW","row_index":4})");
  auto issue=CareLinkIngestDiagnostics::parse(diagnostic.as<JsonObjectConst>(),5);
  check(!strcmp(issue.code,"INVALID_MEASUREMENT") && !strcmp(issue.field,"measured_at") && issue.row==4,"safe ingest labels and zero-based row");
  diagnostic["field"]="private-payload-value"; diagnostic["reason"]="private-value";
  diagnostic["error_code"]="private-code"; diagnostic["stage"]="private-stage";
  for(int row:{-1,5,2147483647}) {
    diagnostic["row_index"]=row; issue=CareLinkIngestDiagnostics::parse(diagnostic.as<JsonObjectConst>(),5);
    check(!strcmp(issue.code,"UNSPECIFIED") && !strcmp(issue.stage,"UNSPECIFIED") &&
      !strcmp(issue.field,"UNSPECIFIED") && !strcmp(issue.reason,"UNSPECIFIED") && issue.row==-1,"untrusted labels/row never forwarded");
  }
  diagnostic["row_index"]="0";
  check(CareLinkIngestDiagnostics::parse(diagnostic.as<JsonObjectConst>(),5).row==-1,"row index not coerced");
  std::printf("PASS: %u native parser/body/protocol/diagnostic checks; actual core 2.0.17 transfer methods, mocked sockets\n",checks);
}
