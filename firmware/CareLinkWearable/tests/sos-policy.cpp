#include "CareLinkSosPolicy.h"
#include "CareLinkSosDiagnostic.h"
#include <cstdio>
#include <cstdlib>
#include <cstring>
using namespace CareLinkSos;
unsigned checks=0;
void check(bool condition,const char* name) { ++checks; if(!condition) { fprintf(stderr,"FAIL: %s\n",name); exit(1); } }
struct MemoryStore {
  Record records[SLOTS]={}; bool occupied[SLOTS]={}; bool fail=false;
  int read(size_t i,Record& r) { if(!occupied[i]) return 0; r=records[i]; return 1; }
  bool write(size_t i,const Record& r) { if(fail) return false; records[i]=r; occupied[i]=true; return true; }
  bool remove(size_t i) { if(fail) return false; occupied[i]=false; return true; }
};
Record record(int n=1) {
  Record r={}; snprintf(r.id,sizeof(r.id),"c5000000-0000-4000-8000-%012d",n);
  r.capturedAt=1794211200; r.generation=4; r.seal(); return r;
}
int main() {
  RateLimitedDiagnosticInput gpio4;
  check(gpio4.sample(false,0) && gpio4.needsInitial && !gpio4.initialHigh,"GPIO4 initial LOW retained for first report");
  check(gpio4.sample(true,5) && !gpio4.initialHigh && gpio4.changes==1,"GPIO4 pending initial survives a busy serial buffer");
  gpio4.reported(5);
  check(!gpio4.needsInitial && gpio4.changes==1,"initial report preserves sampled edge");
  check(!gpio4.sample(true,99),"GPIO4 changes rate limited");
  check(gpio4.sample(true,105) && gpio4.lastHigh && gpio4.changes==1,"GPIO4 later state and edge count reported");
  gpio4.reported(105);
  check(!gpio4.sample(true,205),"GPIO4 unchanged level stays silent");
  check(!gpio4.sample(false,110) && !gpio4.sample(true,115),"GPIO4 rapid sampled edges coalesced");
  check(gpio4.sample(true,305) && gpio4.changes==2,"GPIO4 transitions retained even if final level matches");
  gpio4.reported(305);
  RateLimitedDiagnosticInput wrapDiagnostic;
  check(wrapDiagnostic.sample(true,UINT32_MAX-30),"GPIO4 initial near millis wrap");
  wrapDiagnostic.reported(UINT32_MAX-30);
  check(!wrapDiagnostic.sample(false,20) && wrapDiagnostic.sample(false,80),"GPIO4 rate limit survives millis wrap");
  DiagnosticInput diagnostic;
  check(diagnostic.sample(true),"diagnostic initial HIGH reported");
  check(!diagnostic.sample(true),"diagnostic unchanged HIGH silent");
  check(diagnostic.sample(false),"diagnostic press LOW reported");
  for(unsigned i=0;i<1000;++i) check(!diagnostic.sample(false),"diagnostic hold silent");
  check(diagnostic.sample(true),"diagnostic release HIGH reported");
  check(diagnostic.sample(false) && diagnostic.sample(true),"diagnostic sampled bounce remains visible");
  DiagnosticInput heldDiagnostic;
  check(heldDiagnostic.sample(false),"diagnostic initial LOW reported");
  Button button;
  check(!button.sample(false,0),"initial release");
  check(!button.sample(false,35),"stable boot release arms");
  check(!button.sample(true,40),"falling edge not immediate bounce");
  check(!button.sample(false,47),"bounce up");
  check(!button.sample(true,51),"bounce down");
  check(!button.sample(true,85),"below 35ms");
  check(button.sample(true,86),"one deliberate press");
  for(uint32_t t=87;t<10000;t+=5) check(!button.sample(true,t),"hold never repeats");
  check(!button.sample(false,10000),"release begins");
  check(!button.sample(true,10005),"release bounce");
  check(!button.sample(false,10010),"stable release begins");
  check(!button.sample(false,10045),"released to rearm");
  check(!button.sample(true,10050),"later press begins");
  check(button.sample(true,10085),"later deliberate press");
  Button wrap;
  check(!wrap.sample(false,UINT32_MAX-100),"wrap initial release");
  check(!wrap.sample(false,UINT32_MAX-65),"wrap release arms");
  check(!wrap.sample(true,UINT32_MAX-10),"wrap start");
  check(wrap.sample(true,25),"debounce millis wrap");
  Button rebootHeld;
  check(!rebootHeld.sample(true,0) && !rebootHeld.sample(true,5000),"reboot held does not repeat");
  check(!rebootHeld.sample(false,5010) && !rebootHeld.sample(false,5045),"reboot stable release rearms");
  check(!rebootHeld.sample(true,5050) && rebootHeld.sample(true,5085),"later deliberate press after reboot works");
  MemoryStore store;
  Record original=record();
  check(append(store,original)==0,"durable append independent of vitals queue");
  MemoryStore restarted=store; Record recovered={};
  check(restarted.read(0,recovered)==1 && recovered.valid(),"offline restart recovers valid bytes");
  check(!strcmp(original.id,recovered.id) && original.capturedAt==recovered.capturedAt && recovered.generation==4,"UUID timestamp generation unchanged");
  Record future=record(2); future.generation=5; future.seal();
  check(!acknowledge(store,0,future),"other identity ACK cannot drop original");
  check(append(store,future)==1,"later patient event separate slot never retags old");
  check(store.records[0].generation==4,"wrong generation retained intact for rejection");
  Record unknown=record(3); unknown.capturedAt=0; unknown.generation=0; unknown.seal();
  check(append(store,unknown)==2 && store.records[2].capturedAt==0 && store.records[2].generation==0,"unknown clock and pairing stay unknown");
  for(size_t i=3;i<SLOTS;++i) check(append(store,record(int(i)+1))==int(i),"fill dedicated outbox");
  check(append(store,record(99))==-2,"full outbox refuses new without eviction");
  check(!strcmp(store.records[0].id,original.id),"full queue keeps oldest SOS");
  check(acknowledge(store,0,original),"server ACK removes exact record");
  check(!acknowledge(store,0,original),"duplicate ACK harmless");
  check(append(store,record(100))==0,"released slot permits later deliberate press");
  store.records[0].generation=99;
  check(append(store,record(101))==-1,"corrupt record fails closed without overwrite");
  MemoryStore failed; failed.fail=true;
  check(append(failed,original)==-1,"storage failure visible without claiming durable save");
  store=restarted; store.fail=true;
  check(!acknowledge(store,0,original) && store.occupied[0],"failed ACK deletion retains retry identity");
  printf("%u native SOS policy/storage checks passed\n",checks);
}
