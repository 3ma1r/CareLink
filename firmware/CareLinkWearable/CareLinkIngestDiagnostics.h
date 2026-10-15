#pragma once
#include <ArduinoJson.h>
#include <string.h>

// Return ONLY compiled-in labels, never an untrusted response string.
namespace CareLinkIngestDiagnostics {
inline const char* label(JsonVariantConst value, const char* const* allowed, size_t count) {
  if(value.is<const char*>()) for(size_t i=0;i<count;++i)
    if(!strcmp(value.as<const char*>(),allowed[i])) return allowed[i];
  return "UNSPECIFIED";
}
struct Diagnostic { const char* code; const char* stage; const char* field; const char* reason; int row; };
inline Diagnostic parse(JsonObjectConst object, size_t batchSize) {
  static const char* const codes[]={"INVALID_MEASUREMENT","INVALID_BATCH","INVALID_JSON","MEASUREMENT_REJECTED"};
  static const char* const stages[]={"edge","database"};
  static const char* const fields[]={"measurement","measurements","firmware_version","message_id","measured_at",
    "pairing_generation","quality","metric_qualities","confirmed_fall","heart_rate","spo2",
    "sensor_temperature","movement","battery_percent","gps"};
  static const char* const reasons[]={"TYPE","RANGE","QUALITY_CONSISTENCY","TIMESTAMP_WINDOW","DATABASE_CONSTRAINT"};
  const JsonVariantConst row=object["row_index"];
  return {label(object["error_code"],codes,sizeof(codes)/sizeof(*codes)),
    label(object["stage"],stages,sizeof(stages)/sizeof(*stages)),
    label(object["field"],fields,sizeof(fields)/sizeof(*fields)),
    label(object["reason"],reasons,sizeof(reasons)/sizeof(*reasons)),
    row.is<int>() && row.as<int>()>=0 && static_cast<size_t>(row.as<int>())<batchSize ? row.as<int>() : -1};
}
}
