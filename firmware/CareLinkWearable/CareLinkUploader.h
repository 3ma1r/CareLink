#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <LittleFS.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <time.h>
#include <algorithm>
#include <vector>
#include <Preferences.h>
#include <atomic>
#include "CareLinkPairing.h"
#include "CareLinkResponse.h"
#include "CareLinkIngestDiagnostics.h"
#include "CareLinkPublicConfig.h"
#include "carelink_root_ca.h"
#include "secrets.h"

class CareLinkUploader {
 public:
  static constexpr const char* FIRMWARE_VERSION = "carelink-sos-1.0.0";
  struct Display { CareLinkPairing::Phase phase; uint32_t generation; char code[7]; uint32_t remaining; bool complete; };
  bool canCapture() {
    return captureAllowed_.load();
  }
  uint32_t captureGeneration() const { return captureGeneration_.load(); }
  uint32_t sosCaptureGeneration() const { return sosGeneration_.load(); }
  Display display() {
    Display view = {CareLinkPairing::Phase::Connecting,0,{},0,false};
    if (!ready_) { view.phase=CareLinkPairing::Phase::StorageError; return view; }
    if(xSemaphoreTake(mutex_,0)!=pdTRUE) {
      if(canCapture()) view.phase=CareLinkPairing::Phase::Paired;
      return view;
    }
    view.phase=protocol_.phase; view.generation=protocol_.durable.generation;
    uint32_t elapsed=millis()-codeReceived_;
    if (WiFi.status()==WL_CONNECTED && view.phase==CareLinkPairing::Phase::Unpaired &&
        codeLife_>elapsed && time(nullptr)<codeExpires_) {
      memcpy(view.code,code_,sizeof(code_)); view.remaining=(codeLife_-elapsed)/1000;
    }
    view.complete=completeAt_ && millis()-completeAt_<2000 && protocol_.capture();
    give(); return view;
  }

  void begin() {
    // SOS may use the last proven association even if the vitals filesystem fails.
    if (!preferences_.begin("carelink-pair",false)) { fault(); return; }
    if (preferences_.isKey("protocol")) {
      CareLinkPairing::Durable saved;
      if (preferences_.getBytesLength("protocol")!=sizeof(saved) ||
          preferences_.getBytes("protocol",&saved,sizeof(saved))!=sizeof(saved) || !saved.valid()) { fault(); return; }
      protocol_.durable=saved;
      sosGeneration_=(saved.flags & 1) ? saved.generation : 0;
    }
    if (!LittleFS.begin(false)) {
      Serial.println("[CareLink] LittleFS unavailable; uploads disabled.");
      return;
    }
    if (!LittleFS.exists(QUEUE_PATH) && LittleFS.exists(BACKUP_PATH) &&
        !LittleFS.rename(BACKUP_PATH, QUEUE_PATH)) return;
    mutex_ = xSemaphoreCreateMutex();
    ready_ = mutex_ != nullptr;
    if (!ready_) {
      Serial.println("[CareLink] Queue mutex unavailable; uploads disabled.");
      return;
    }
    Serial.printf("[CareLink] Durable queue ready: %u pending, %lu overflow drops.\n",
                  queueSize(), overflowDrops());
    if (xTaskCreatePinnedToCore(taskEntry, "carelink-upload", 16384, this, 1, nullptr, 0)!=pdPASS) fault();
  }

  void enqueue(float heartRate, bool heartRateCalculated, bool heartRateStable,
               float spo2, bool spo2Calculated, bool spo2Stable,
               float temperature, bool temperatureCalculated, bool temperatureStable,
               float movement, bool movementValid,
               bool gpsValid, double latitude, double longitude, uint32_t cycleGeneration) {
    if (!canCapture()) return;
    take(); const uint32_t captureGeneration=protocol_.durable.generation; give();
    if(cycleGeneration!=captureGeneration) return; // Never relabel a vitals cycle begun by the former owner.
    time_t captured = time(nullptr);
    if (captured < 1700000000) {
      Serial.println("[CareLink] Measurement not queued: clock is not synchronized.");
      return;
    }
    char timestamp[25];
    formatTime(captured, timestamp, sizeof(timestamp));
    char messageId[37];
    makeUuid(messageId);
    const bool heartRateObserved = isfinite(heartRate) && heartRate >= 20 && heartRate <= 250;
    const bool spo2Observed = isfinite(spo2) && spo2 >= 50 && spo2 <= 100;
    const bool temperatureObserved = isfinite(temperature) && temperature >= -20 && temperature <= 85;
    const bool heartRateAvailable = heartRateCalculated && heartRateObserved;
    const bool spo2Available = spo2Calculated && spo2Observed;
    const bool temperatureAvailable = temperatureCalculated && temperatureObserved;
    movementValid = movementValid && isfinite(movement) && movement >= 0 && movement <= 1000000;
    JsonDocument measurement;
    measurement["message_id"] = messageId;
    measurement["measured_at"] = timestamp;
    measurement["pairing_generation"] = captureGeneration;
    if (heartRateAvailable) measurement["heart_rate"] = heartRate;
    else measurement["heart_rate"] = nullptr;
    if (spo2Available) measurement["spo2"] = spo2;
    else measurement["spo2"] = nullptr;
    if (temperatureAvailable) measurement["sensor_temperature"] = temperature;
    else measurement["sensor_temperature"] = nullptr;
    if (movementValid) measurement["movement"] = max(0.0f, movement);
    else measurement["movement"] = nullptr;
    const char* heartRateQuality = !heartRateAvailable ? "missing" : heartRateStable ? "good" : "unstable";
    const char* spo2Quality = !spo2Available ? "missing" : spo2Stable ? "good" : "unstable";
    const char* temperatureQuality = !temperatureAvailable ? "missing" : temperatureStable ? "good" : "unstable";
    measurement["heart_rate_quality"] = heartRateQuality;
    measurement["spo2_quality"] = spo2Quality;
    measurement["temperature_quality"] = temperatureQuality;
    const bool allMissing = !heartRateAvailable && !spo2Available && !temperatureAvailable;
    measurement["quality"] = allMissing ? "missing" :
      heartRateAvailable && heartRateStable && spo2Available && spo2Stable &&
      temperatureAvailable && temperatureStable ? "good" : "unstable";
    if (gpsValid && isfinite(latitude) && isfinite(longitude) &&
        fabs(latitude) <= 90.0 && fabs(longitude) <= 180.0 &&
        !(latitude == 0.0 && longitude == 0.0)) {
      measurement["latitude"] = latitude;
      measurement["longitude"] = longitude;
      measurement["gps_fix_at"] = timestamp;
    }
    String line;
    serializeJson(measurement, line);
    appendBounded(line,captureGeneration);
  }

 private:
  static constexpr const char* QUEUE_PATH = "/carelink-queue.ndjson";
  static constexpr const char* BACKUP_PATH = "/carelink-queue.bak";
  static constexpr const char* DROP_PATH = "/carelink-drops.txt";
  static constexpr size_t MAX_QUEUE = 64;
  static constexpr size_t BATCH_SIZE = 5;
  static constexpr uint32_t INITIAL_RETRY_MS = 5000;
  static constexpr uint32_t MAX_RETRY_MS = 300000;
  static constexpr uint32_t AUTH_RETRY_MS = 900000;
  SemaphoreHandle_t mutex_ = nullptr;
  bool ready_ = false;
  Preferences preferences_;
  CareLinkPairing::Protocol protocol_;
  char code_[7] = {};
  uint32_t codeReceived_=0,codeLife_=0,completeAt_=0;
  time_t codeExpires_=0;
  uint32_t retryAfter_=0;
  CareLinkResponse::Error bodyError_=CareLinkResponse::Error::None;
  std::atomic<bool> storageFailed_{false};
  std::atomic<bool> captureAllowed_{false};
  std::atomic<uint32_t> captureGeneration_{0};
  // Last durably confirmed association, available to SOS even offline after restart.
  // A remotely changed association is rejected server-side; records are never retagged.
  std::atomic<uint32_t> sosGeneration_{0};
  static constexpr uint32_t POLL_MS=20000;

  void clearCode() { memset(code_,0,sizeof(code_)); codeLife_=0; codeExpires_=0; }
  void fault() { storageFailed_=true; captureAllowed_=false; protocol_.phase=CareLinkPairing::Phase::StorageError; protocol_.uploadVerified=false; clearCode(); }
  bool persist() {
    protocol_.durable.seal();
    CareLinkPairing::Durable saved;
    if (preferences_.getBytesLength("protocol")==sizeof(saved) &&
        preferences_.getBytes("protocol",&saved,sizeof(saved))==sizeof(saved) &&
        !memcmp(&saved,&protocol_.durable,sizeof(saved))) return true;
    return preferences_.putBytes("protocol",&protocol_.durable,sizeof(protocol_.durable))==sizeof(protocol_.durable);
  }

  static void taskEntry(void* argument) {
    static_cast<CareLinkUploader*>(argument)->taskLoop();
  }

  void taskLoop() {
    uint32_t backoff=INITIAL_RETRY_MS, nextState=0, nextUpload=0;
    bool online=false;
    for (;;) {
      if(storageFailed_) { vTaskDelay(pdMS_TO_TICKS(1000)); continue; }
      uint32_t now=millis(); bool connected=WiFi.status()==WL_CONNECTED;
      if(!connected) {
        take(); protocol_.uploadVerified=false; clearCode(); give(); online=false;
      } else if(time(nullptr)>=1700000000) {
        if(!online) { nextState=now; online=true; }
        if(static_cast<int32_t>(now-nextState)>=0) {
          int result=synchronize(false);
          uint32_t wait=result==200 ? POLL_MS : result==401 ? AUTH_RETRY_MS :
            std::max(backoff, retryAfter_) + esp_random()%1000;
          nextState=millis()+wait;
          backoff=result==200 ? INITIAL_RETRY_MS : std::min(backoff*2,MAX_RETRY_MS);
          if(result==200) {
            take(); bool activate=protocol_.activate(legacyCountUnlocked()); give();
            if(activate) {
              take(); protocol_.phase=CareLinkPairing::Phase::Activating; give();
              // Respect the server's two-second status bound without blocking the sensor loop.
              vTaskDelay(pdMS_TO_TICKS(2100));
              result=synchronize(true);
              nextState=millis()+(result==200 ? POLL_MS : std::max<uint32_t>(INITIAL_RETRY_MS,retryAfter_));
            }
          }
        }
        take(); bool upload=protocol_.uploadVerified && (protocol_.phase==CareLinkPairing::Phase::Paired ||
          protocol_.phase==CareLinkPairing::Phase::Legacy); give();
        if(upload && static_cast<int32_t>(millis()-nextUpload)>=0 && queueSize()) {
          int result=uploadBatch(); nextUpload=millis()+(result>0 ? 1000 : backoff);
          if(result<0) backoff=std::min(backoff*2,MAX_RETRY_MS);
          if(result==-409) nextState=millis();
          if(result==-401) nextState=millis()+AUTH_RETRY_MS;
        }
      }
      vTaskDelay(pdMS_TO_TICKS(250));
    }
  }

  int request(const char* url,const String& payload,String& response) {
    retryAfter_=0;
    bodyError_=CareLinkResponse::Error::None;
    CareLinkResponse::BodyClient<WiFiClientSecure> client; client.setCACert(CARELINK_ROOT_CA);
    client.setHandshakeTimeout(8);
    HTTPClient http; http.setConnectTimeout(5000); http.setTimeout(5000);
    if(!http.begin(client,url)) return -1;
    http.addHeader("Content-Type","application/json");
    http.addHeader("x-carelink-device-id",CARELINK_DEVICE_ID);
    http.addHeader("Authorization",String("Device ")+CARELINK_DEVICE_CREDENTIAL);
    const char* headers[]={"Retry-After"}; http.collectHeaders(headers,1);
    int status=http.POST(payload);
    retryAfter_=std::min<uint32_t>(900,std::max<long>(0,http.header("Retry-After").toInt()))*1000;
    // Read/validate before cleanup; own the String across the later schema parse.
    client.beginBody();
    if(status>0 && !CareLinkResponse::read(http,response,bodyError_)) status=-1;
    if(client.bodyTimedOut()) { bodyError_=CareLinkResponse::Error::Transfer; status=-1; }
    http.end(); client.stop(); return status;
  }

  int synchronize(bool activate) {
    JsonDocument body;
    if(activate) {
      take(); body["activate_generation_protocol"]=true;
      body["expected_generation"]=protocol_.durable.generation; give();
    } else body.to<JsonObject>();
    String payload,response; serializeJson(body,payload);
    const uint32_t started=millis();
    const int status=request(CARELINK_PAIRING_STATE_URL,payload,response);
    CareLinkPairing::Response state; JsonDocument decoded;
    bool valid=status==200 && !deserializeJson(decoded,response) && !decoded.overflowed() &&
      CareLinkPairing::parse(decoded.as<JsonObjectConst>(),time(nullptr),state);
    take();
    if(!valid) {
      clearCode(); protocol_.uploadVerified=false;
      if(status==401) { protocol_.phase=CareLinkPairing::Phase::AuthError; captureAllowed_=false; }
      else if(status==200 || status==409) { protocol_.phase=CareLinkPairing::Phase::Connecting; captureAllowed_=false; }
      Serial.printf("[CareLink] Pairing retry: HTTP %d; %s.\n",status,CareLinkResponse::reason(bodyError_));
      give(); return status==200 ? -1 : status;
    }
    bool wasUnpaired=protocol_.synchronized && !(protocol_.durable.flags & 1);
    if(!(canCapture() && state.paired && state.required && state.generation==protocol_.durable.generation))
      captureAllowed_=false;
    if(!protocol_.accept(state) || !persist()) { fault(); give(); return -1; }
    sosGeneration_=state.paired ? state.generation : 0;
    clearCode();
    // Storage and queue reconciliation precede enabling capture. Mutex prevents partial transitions.
    reconcileUnlocked(state);
    if(protocol_.phase!=CareLinkPairing::Phase::StorageError) {
      if(!state.paired) {
        time_t seconds=state.expires-time(nullptr);
        uint32_t ttl=seconds>0 ? static_cast<uint32_t>(seconds)*1000 : 0;
        uint32_t elapsed=millis()-started;
        codeLife_=ttl>elapsed+1000 ? std::min<uint32_t>(600000,ttl-elapsed-1000) : 0;
        codeReceived_=millis(); codeExpires_=state.expires; memcpy(code_,state.code,7);
        Serial.println("[CareLink] Pairing session available (RAM/OLED only).");
      } else if(wasUnpaired && protocol_.capture()) completeAt_=millis();
      Serial.printf("[CareLink] State synchronized: %s, generation %lu.\n",state.paired ? "paired" : "unpaired",state.generation);
      if(activate && state.required && state.paired) Serial.println("[CareLink] Protocol activation confirmed.");
    }
    bool healthy=protocol_.phase!=CareLinkPairing::Phase::StorageError;
    captureGeneration_=protocol_.durable.generation;
    captureAllowed_=healthy && protocol_.capture();
    give(); return healthy ? 200 : -1;
  }

  size_t legacyCountUnlocked() {
    size_t count=0;
    for(const String& row:readRowsUnlocked()) { JsonDocument doc; if(!deserializeJson(doc,row) && doc["pairing_generation"].isUnbound()) ++count; }
    return count;
  }
  void reconcileUnlocked(const CareLinkPairing::Response& state) {
    std::vector<String> rows=readRowsUnlocked(), keep;
    if(protocol_.phase==CareLinkPairing::Phase::StorageError) return;
    size_t legacy=0;
    for(const String& row:rows) {
      JsonDocument doc; uint32_t gen=0;
      if(deserializeJson(doc,row) || !doc.is<JsonObject>()) continue;
      JsonObjectConst obj=doc.as<JsonObjectConst>();
      bool old=obj["pairing_generation"].isUnbound();
      if(!state.paired || (old && state.required) || (!old && (!CareLinkPairing::generation(obj["pairing_generation"],gen) || gen!=state.generation))) continue;
      keep.push_back(row); if(old) ++legacy;
    }
    if(keep.size()!=rows.size()) {
      if(!writeRowsUnlocked(keep)) { fault(); return; }
      Serial.printf("[CareLink] Authenticated transition: %u incompatible/malformed row(s) discarded.\n",rows.size()-keep.size());
    }
    Serial.printf("[CareLink] Legacy rows remaining: %u.\n",legacy);
  }

  int uploadBatch() {
    std::vector<String> rows = firstRows(BATCH_SIZE);
    if (rows.empty()) return 1;
    JsonDocument body;
    body["firmware_version"] = FIRMWARE_VERSION;
    JsonArray measurements = body["measurements"].to<JsonArray>();
    for (size_t index = 0; index < rows.size(); ++index) {
      const String& row = rows[index];
      JsonDocument measurement;
      if (deserializeJson(measurement, row)) {
        return -409; // Reconcile only after a new authenticated state response.
      }
      if(const char* issue=validateQueuedMeasurement(measurement.as<JsonObjectConst>())) {
        // issue is a local constant, not a row value or a server-provided string.
        Serial.printf("[CareLink] Queue validation: row=%u count=%u; %s; retained for manual review.\n",index,rows.size(),issue);
        return -400;
      }
      uint32_t gen=0; bool legacy=measurement["pairing_generation"].isUnbound();
      bool validGen=legacy || CareLinkPairing::generation(measurement["pairing_generation"],gen);
      take(); bool eligible=validGen && protocol_.eligible(gen,legacy); give();
      if(!eligible) return -409;
      measurements.add(measurement.as<JsonObject>());
    }
    String payload;
    serializeJson(body, payload);
    String response;
    const int status = request(CARELINK_INGEST_URL,payload,response);
    if (status == 200) {
      JsonDocument result;
      if (!deserializeJson(result, response)) {
        if(!result["inserted"].is<unsigned int>() || !result["duplicates"].is<unsigned int>()) return -1;
        if(result["inserted"].as<unsigned int>()>rows.size() || result["duplicates"].as<unsigned int>()>rows.size()) return -1;
        const int inserted = result["inserted"].as<int>();
        const int duplicates = result["duplicates"].as<int>();
        const int accepted = inserted + duplicates;
        if (accepted == static_cast<int>(rows.size())) {
          if(!dropAcknowledged(rows)) return -1;
          Serial.printf("[CareLink] Acknowledged %u measurement(s): %d inserted, %d duplicate.\n",
                        rows.size(), inserted, duplicates);
          return accepted;
        }
      }
      Serial.println("[CareLink] Unexpected success response; queue retained.");
      return -1;
    }
    Serial.printf("[CareLink] Upload retry: HTTP %d; %u row(s) retained.\n",status,rows.size());
    if(status==400) {
      JsonDocument decoded;
      if(!deserializeJson(decoded,response) && !decoded.overflowed() && decoded.is<JsonObject>()) {
        const auto issue=CareLinkIngestDiagnostics::parse(decoded.as<JsonObjectConst>(),rows.size());
        Serial.printf("[CareLink] Ingest rejection: code=%s stage=%s field=%s reason=%s row=%d count=%u generation=%lu.\n",
          issue.code,issue.stage,issue.field,issue.reason,issue.row,rows.size(),captureGeneration_.load());
      }
    }
    if(status==401 || status==409) {
      take(); protocol_.uploadVerified=false; clearCode();
      protocol_.phase=status==401 ? CareLinkPairing::Phase::AuthError : CareLinkPairing::Phase::Connecting;
      captureAllowed_=false;
      give();
    }
    return status == 401 ? -401 : status==409 ? -409 : -1;
  }


  static bool nullableNumberInRange(JsonVariantConst value, double minimum, double maximum) {
    if (value.isNull()) return true;
    if (!value.is<double>()) return false;
    const double number = value.as<double>();
    return isfinite(number) && number >= minimum && number <= maximum;
  }

  static bool validMetricQuality(JsonObjectConst measurement, const char* qualityKey,
                                 const char* valueKey) {
    const JsonVariantConst qualityValue = measurement[qualityKey];
    if (qualityValue.isNull()) return true;  // Backward-compatible queued record.
    if (!qualityValue.is<const char*>()) return false;
    const String quality = qualityValue.as<const char*>();
    if (quality != "good" && quality != "unstable" && quality != "missing") return false;
    return measurement[valueKey].isNull() == (quality == "missing");
  }

  static bool validUtcTimestamp(const String& value) {
    if (value.length() != 20 || value[4] != '-' || value[7] != '-' ||
        value[10] != 'T' || value[13] != ':' || value[16] != ':' || value[19] != 'Z') return false;
    int year, month, day, hour, minute, second;
    if (sscanf(value.c_str(), "%4d-%2d-%2dT%2d:%2d:%2dZ",
               &year, &month, &day, &hour, &minute, &second) != 6) return false;
    if (year < 1970 || month < 1 || month > 12 || hour < 0 || hour > 23 ||
        minute < 0 || minute > 59 || second < 0 || second > 60) return false;
    static const uint8_t daysPerMonth[] = {31,28,31,30,31,30,31,31,30,31,30,31};
    int maximumDay = daysPerMonth[month - 1];
    const bool leapYear = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    if (month == 2 && leapYear) maximumDay = 29;
    return day >= 1 && day <= maximumDay;
  }

  static const char* validateQueuedMeasurement(JsonObjectConst measurement) {
    const JsonVariantConst messageId = measurement["message_id"];
    const JsonVariantConst measuredAt = measurement["measured_at"];
    if (!messageId.is<const char*>()) return "message_id is missing or not a string";
    const size_t messageIdLength = strlen(messageId.as<const char*>());
    if (messageIdLength < 8 || messageIdLength > 80) return "message_id length is invalid";
    if (!measuredAt.is<const char*>()) return "measured_at is missing or not a string";
    const String captured = measuredAt.as<const char*>();
    if (!validUtcTimestamp(captured)) return "measured_at is malformed";
    const time_t now = time(nullptr);
    if (now >= 1700000000) {
      char earliest[25], latest[25];
      formatTime(now - 30 * 86400, earliest, sizeof(earliest));
      formatTime(now + 5 * 60, latest, sizeof(latest));
      if (captured < earliest || captured > latest) return "measured_at is outside the server window";
    }
    const String quality = measurement["quality"] | "missing";
    if (quality != "good" && quality != "unstable" && quality != "missing") return "quality is invalid";
    if (!nullableNumberInRange(measurement["heart_rate"], 20, 250)) return "heart_rate is invalid";
    if (!nullableNumberInRange(measurement["spo2"], 50, 100)) return "spo2 is invalid";
    if (!nullableNumberInRange(measurement["sensor_temperature"], -20, 85)) return "sensor_temperature is invalid";
    if (!nullableNumberInRange(measurement["movement"], 0, 1000000)) return "movement is invalid";
    if (!nullableNumberInRange(measurement["battery_percent"], 0, 100)) return "battery_percent is invalid";
    if (!validMetricQuality(measurement, "heart_rate_quality", "heart_rate")) return "heart_rate quality is invalid";
    if (!validMetricQuality(measurement, "spo2_quality", "spo2")) return "spo2 quality is invalid";
    if (!validMetricQuality(measurement, "temperature_quality", "sensor_temperature")) return "temperature quality is invalid";
    const bool hasLatitude = !measurement["latitude"].isNull();
    const bool hasLongitude = !measurement["longitude"].isNull();
    const bool hasGpsTime = !measurement["gps_fix_at"].isNull();
    if (hasLatitude || hasLongitude || hasGpsTime) {
      if (!(hasLatitude && hasLongitude && hasGpsTime)) return "GPS fields are incomplete";
      if (!nullableNumberInRange(measurement["latitude"], -90, 90) ||
          !nullableNumberInRange(measurement["longitude"], -180, 180) ||
          !measurement["gps_fix_at"].is<const char*>()) return "GPS fields are invalid";
    }
    return nullptr;
  }


  void appendBounded(const String& row,uint32_t captureGeneration) {
    take();
    if(!protocol_.capture() || protocol_.durable.generation!=captureGeneration) { give(); return; }
    std::vector<String> rows = readRowsUnlocked();
    if(storageFailed_) { give(); return; }
    if (rows.size() >= MAX_QUEUE) {
      rows.erase(rows.begin());
      incrementDropsUnlocked();
      Serial.println("[CareLink] Queue full; oldest measurement dropped.");
    }
    rows.push_back(row);
    if(!writeRowsUnlocked(rows)) { fault(); give(); return; }
    Serial.printf("[CareLink] Measurement queued: %u/%u.\n", rows.size(), MAX_QUEUE);
    give();
  }

  size_t queueSize() {
    if (!ready_) return 0;
    take(); const size_t count = readRowsUnlocked().size(); give(); return count;
  }

  std::vector<String> firstRows(size_t count) {
    take();
    std::vector<String> rows = readRowsUnlocked();
    give();
    if (rows.size() > count) rows.resize(count);
    return rows;
  }

  bool dropAcknowledged(const std::vector<String>& acknowledged) {
    take();
    std::vector<String> rows = readRowsUnlocked();
    if(storageFailed_) { give(); return false; }
    // Capture/overflow may run during HTTPS. Delete only the exact acknowledged rows,
    // never an unrelated new prefix after an overflow shifted the queue.
    rows.erase(std::remove_if(rows.begin(),rows.end(),[&](const String& row) {
      return std::find(acknowledged.begin(),acknowledged.end(),row)!=acknowledged.end();
    }),rows.end());
    bool success=writeRowsUnlocked(rows); if(!success) fault();
    give();
    return success;
  }


  std::vector<String> readRowsUnlocked() {
    std::vector<String> rows;
    File file = LittleFS.open(QUEUE_PATH, FILE_READ);
    if(!file && LittleFS.exists(QUEUE_PATH)) { fault(); return rows; }
    while (file && file.available()) {
      String row;
      while(file.available()) {
        char next=static_cast<char>(file.read()); if(next=='\n') break;
        if(row.length()>=2048) { fault(); file.close(); return rows; }
        row+=next;
      }
      row.trim();
      if (!row.isEmpty()) rows.push_back(row);
      if(rows.size()>MAX_QUEUE) { fault(); file.close(); return rows; }
    }
    if (file) file.close();
    return rows;
  }

  bool writeRowsUnlocked(const std::vector<String>& rows) {
    if(storageFailed_) return false;
    constexpr const char* temporaryPath = "/carelink-queue.tmp";
    File file = LittleFS.open(temporaryPath, FILE_WRITE);
    if (!file) { Serial.println("[CareLink] Queue write failed."); return false; }
    bool written=true;
    for (const String& row : rows) if(file.println(row)!=row.length()+2) written=false;
    file.flush(); file.close();
    if(!written) return false;
    if(LittleFS.exists(BACKUP_PATH) && !LittleFS.remove(BACKUP_PATH)) return false;
    if (LittleFS.exists(QUEUE_PATH) && !LittleFS.rename(QUEUE_PATH, BACKUP_PATH)) return false;
    if (!LittleFS.rename(temporaryPath, QUEUE_PATH)) {
      Serial.println("[CareLink] Queue commit failed.");
      if (LittleFS.exists(BACKUP_PATH)) LittleFS.rename(BACKUP_PATH, QUEUE_PATH);
      return false;
    } else LittleFS.remove(BACKUP_PATH);
    return true;
  }

  unsigned long overflowDrops() {
    File file = LittleFS.open(DROP_PATH, FILE_READ);
    const unsigned long value = file ? file.parseInt() : 0;
    if (file) file.close();
    return value;
  }

  void incrementDropsUnlocked() {
    const unsigned long next = overflowDrops() + 1;
    File file = LittleFS.open(DROP_PATH, FILE_WRITE);
    if (file) { file.print(next); file.close(); }
  }

  void take() { xSemaphoreTake(mutex_, portMAX_DELAY); }
  void give() { xSemaphoreGive(mutex_); }

  static void formatTime(time_t value, char* output, size_t size) {
    struct tm utc;
    gmtime_r(&value, &utc);
    strftime(output, size, "%Y-%m-%dT%H:%M:%SZ", &utc);
  }

  static void makeUuid(char output[37]) {
    uint8_t bytes[16];
    esp_fill_random(bytes, sizeof(bytes));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    snprintf(output, 37,
      "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
      bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
      bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]);
  }
};
