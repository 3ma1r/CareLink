#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <WiFi.h>
#include <atomic>
#include <time.h>
#include "CareLinkSosPolicy.h"
#include "CareLinkSosDiagnostic.h"
#include "CareLinkResponse.h"
#include "CareLinkPublicConfig.h"
#include "carelink_root_ca.h"
#include "secrets.h"

// Dedicated NVS namespace, input/storage task and HTTPS task. Neither depends on
// LittleFS, the vitals queue, AI, pairing poll timing or the Arduino sensor loop.
class CareLinkSosService {
 public:
  using Generation=uint32_t (*)();
  using State=CareLinkSos::State;
  void begin(int pin,Generation generation) {
#if CARELINK_SOS_BUTTON_DIAGNOSTIC
    // Physical SOS capture/network/NVS stay off in either diagnostic mode.
    (void)pin; (void)generation;
#if CARELINK_GPIO4_DIAGNOSTIC
    pinMode(4,INPUT); // High impedance: never pull, drive or attach an ISR.
    Serial.println("[GPIO4 DIAG] GPS UART disabled; physical SOS capture and delivery paused.");
#else
    // setup() already configures GPIO2 INPUT_PULLUP.
    Serial.println("[SOS DIAG] ON: GPIO2 only; physical SOS capture and delivery paused.");
#endif
    if(xTaskCreatePinnedToCore(inputEntry,"carelink-sos-diag",4096,this,1,nullptr,0)!=pdPASS)
      Serial.println("[SOS DIAG] Task failed; physical SOS remains disabled.");
#else
    pin_=pin; generation_=generation; pinMode(pin_,INPUT_PULLUP);
    mutex_=xSemaphoreCreateMutex();
    if(!mutex_ || !preferences_.begin("carelink-sos",false)) { status_=State::StorageError; return; }
    ready_=true;
    if(xTaskCreatePinnedToCore(inputEntry,"carelink-sos-in",4096,this,1,nullptr,0)!=pdPASS ||
       xTaskCreatePinnedToCore(networkEntry,"carelink-sos-net",16384,this,1,nullptr,0)!=pdPASS) {
      ready_=false; status_=State::StorageError;
    }
#endif
  }
  State state() const { return status_.load(); }
  uint32_t revision() const { return revision_.load(); }
  unsigned auxiliaryRequests() { return auxiliary_.exchange(0); }
 private:
  struct Store {
    Preferences& prefs;
    static void key(size_t slot,char out[8]) { snprintf(out,8,"s%02u",unsigned(slot)); }
    int read(size_t slot,CareLinkSos::Record& record) {
      char name[8]; key(slot,name);
      if(!prefs.isKey(name)) return 0;
      return prefs.getBytesLength(name)==sizeof(record) && prefs.getBytes(name,&record,sizeof(record))==sizeof(record) ? 1 : -1;
    }
    bool write(size_t slot,const CareLinkSos::Record& record) {
      char name[8]; key(slot,name); return prefs.putBytes(name,&record,sizeof(record))==sizeof(record);
    }
    bool remove(size_t slot) { char name[8]; key(slot,name); return prefs.remove(name); }
  };
  Preferences preferences_;
  SemaphoreHandle_t mutex_=nullptr;
  std::atomic<bool> ready_{false};
  std::atomic<unsigned> auxiliary_{0};
  std::atomic<State> status_{State::Idle};
  std::atomic<uint32_t> revision_{0};
  portMUX_TYPE viewMux_=portMUX_INITIALIZER_UNLOCKED;
  uint32_t latest_=0,tokens_[CareLinkSos::SLOTS]={};
  uint32_t next_[CareLinkSos::SLOTS]={},backoff_[CareLinkSos::SLOTS]={};
  bool blocked_[CareLinkSos::SLOTS]={};
  int pin_=2;
  Generation generation_=nullptr;
  static void inputEntry(void* p) { static_cast<CareLinkSosService*>(p)->inputLoop(); }
  static void networkEntry(void* p) { static_cast<CareLinkSosService*>(p)->networkLoop(); }
  void feedback(State value,uint32_t token) {
    portENTER_CRITICAL(&viewMux_);
    if(token==latest_) status_=value;
    portEXIT_CRITICAL(&viewMux_);
  }
  void capture() {
    CareLinkSos::Record record={};
    uint8_t b[16]; esp_fill_random(b,sizeof(b)); b[6]=(b[6]&15)|64; b[8]=(b[8]&63)|128;
    snprintf(record.id,sizeof(record.id),"%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
      b[0],b[1],b[2],b[3],b[4],b[5],b[6],b[7],b[8],b[9],b[10],b[11],b[12],b[13],b[14],b[15]);
    const time_t now=time(nullptr); record.capturedAt=now>=1700000000 ? now : 0;
    record.generation=generation_ ? generation_() : 0;
    record.seal();
    portENTER_CRITICAL(&viewMux_); const uint32_t token=++latest_; ++revision_; status_=State::Recording; portEXIT_CRITICAL(&viewMux_);
    auxiliary_++;
    xSemaphoreTake(mutex_,portMAX_DELAY);
    Store store{preferences_}; const int slot=CareLinkSos::append(store,record);
    if(slot>=0) { tokens_[slot]=token; next_[slot]=0; backoff_[slot]=5000; blocked_[slot]=false; }
    xSemaphoreGive(mutex_);
    feedback(slot==-2 ? State::Full : slot<0 ? State::StorageError : record.generation ? State::Queued : State::NoPairing,token);
  }
  void inputLoop() {
#if CARELINK_SOS_BUTTON_DIAGNOSTIC
#if CARELINK_GPIO4_DIAGNOSTIC
    CareLinkSos::RateLimitedDiagnosticInput input;
    for(;;) {
      const bool high=digitalRead(4)==HIGH;
      if(input.sample(high,millis())) {
        const bool initial=input.needsInitial;
        const unsigned count=initial ? 0 : input.changes;
        char line[88];
        const int length=snprintf(line,sizeof(line),"[GPIO4 DIAG] %s: %s; %u sampled change(s)\n",
          initial ? "initial" : "state",(initial ? input.initialHigh : input.lastHigh) ? "HIGH" : "LOW",count);
        if(length>0 && length<int(sizeof(line)) && Serial.availableForWrite()>=length) {
          Serial.write(reinterpret_cast<const uint8_t*>(line),size_t(length));
          input.reported(millis());
        }
      }
      vTaskDelay(pdMS_TO_TICKS(5));
    }
#else
    CareLinkSos::DiagnosticInput input;
    for(;;) {
      const bool initial=!input.initialized;
      const bool high=digitalRead(2)==HIGH;
      if(input.sample(high))
        Serial.printf("[SOS DIAG] GPIO2 %s: %s\n",initial ? "initial" : "change",high ? "HIGH" : "LOW");
      // Dedicated task: runs throughout every screen and pulse/vitals stage.
      // Serial work is outside any ISR and outside the sensor loop.
      vTaskDelay(pdMS_TO_TICKS(5));
    }
#endif
#else
    CareLinkSos::Button button;
    for(;;) {
      if(ready_) {
        const bool pressed=button.sample(digitalRead(pin_)==LOW,millis());
        if(pressed) capture();
      }
      vTaskDelay(pdMS_TO_TICKS(5));
    }
#endif
  }
  int send(const CareLinkSos::Record& record) {
    JsonDocument body; body["event_id"]=record.id; body["pairing_generation"]=record.generation;
    if(record.capturedAt) {
      time_t captured=record.capturedAt; struct tm utc; gmtime_r(&captured,&utc);
      char stamp[25]; strftime(stamp,sizeof(stamp),"%Y-%m-%dT%H:%M:%SZ",&utc); body["captured_at"]=stamp;
    } else body["captured_at"]=nullptr;
    String payload,response; serializeJson(body,payload);
    CareLinkResponse::BodyClient<WiFiClientSecure> client; client.setCACert(CARELINK_ROOT_CA); client.setHandshakeTimeout(8);
    HTTPClient http; http.setConnectTimeout(5000); http.setTimeout(5000);
    if(!http.begin(client,CARELINK_SOS_URL)) return -1;
    http.addHeader("Content-Type","application/json");
    http.addHeader("x-carelink-device-id",CARELINK_DEVICE_ID);
    http.addHeader("Authorization",String("Device ")+CARELINK_DEVICE_CREDENTIAL);
    int result=http.POST(payload); client.beginBody();
    CareLinkResponse::Error error=CareLinkResponse::Error::None;
    if(result>0 && !CareLinkResponse::read(http,response,error)) result=-1;
    if(client.bodyTimedOut()) result=-1;
    http.end(); client.stop();
    if(result==200) {
      JsonDocument ack;
      if(deserializeJson(ack,response) || ack.overflowed() || !ack["acknowledged"].is<bool>() ||
        !ack["acknowledged"].as<bool>() || !ack["event_id"].is<const char*>() || strcmp(ack["event_id"],record.id)) return -1;
    }
    return result;
  }
  void networkLoop() {
    size_t cursor=0;
    for(;;) {
      if(ready_) {
        const size_t slot=cursor++%CareLinkSos::SLOTS;
        CareLinkSos::Record record={}; uint32_t token, due; bool blocked;
        xSemaphoreTake(mutex_,portMAX_DELAY);
        Store store{preferences_}; const int found=store.read(slot,record);
        token=tokens_[slot]; due=next_[slot]; blocked=blocked_[slot];
        xSemaphoreGive(mutex_);
        if(found<0 || (found==1 && !record.valid())) feedback(State::StorageError,token);
        else if(found==1 && !blocked) {
          if(!record.generation) feedback(State::NoPairing,token);
          else if(WiFi.status()!=WL_CONNECTED) feedback(State::Queued,token);
          else if(time(nullptr)<1700000000) feedback(State::WaitingClock,token);
          else if(!due || int32_t(millis()-due)>=0) {
            feedback(State::Sending,token);
            const int result=send(record); // No NVS lock while HTTPS can block.
            xSemaphoreTake(mutex_,portMAX_DELAY);
            if(result==200) {
              const bool removed=CareLinkSos::acknowledge(store,slot,record);
              feedback(removed ? State::Acknowledged : State::StorageError,token);
            } else {
              blocked_[slot]=result==409 || result==400;
              const uint32_t wait=result==401 ? 900000 : (backoff_[slot] ? backoff_[slot] : 5000);
              next_[slot]=millis()+wait+esp_random()%1000;
              backoff_[slot]=wait>=150000 ? 300000 : wait*2;
              feedback(blocked_[slot] ? State::Blocked : State::Retry,token);
            }
            xSemaphoreGive(mutex_);
          }
        }
      }
      vTaskDelay(pdMS_TO_TICKS(5));
    }
  }
};
