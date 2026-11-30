#pragma once

// TEMPORARY: 1 = GPIO2 read-only diagnostic; 0 = normal physical SOS operation.
// Override with -DCARELINK_SOS_BUTTON_DIAGNOSTIC=0, or change this default.
#ifndef CARELINK_SOS_BUTTON_DIAGNOSTIC
#define CARELINK_SOS_BUTTON_DIAGNOSTIC 0
#endif
#if CARELINK_SOS_BUTTON_DIAGNOSTIC != 0 && CARELINK_SOS_BUTTON_DIAGNOSTIC != 1
#error CARELINK_SOS_BUTTON_DIAGNOSTIC must be 0 or 1
#endif

// TEMPORARY: observe the unpowered-as-GPIO GPS RX pad without starting Serial1.
// Requires the existing physical SOS diagnostic so no SOS can be captured/sent.
#ifndef CARELINK_GPIO4_DIAGNOSTIC
#define CARELINK_GPIO4_DIAGNOSTIC 0
#endif
#if CARELINK_GPIO4_DIAGNOSTIC != 0 && CARELINK_GPIO4_DIAGNOSTIC != 1
#error CARELINK_GPIO4_DIAGNOSTIC must be 0 or 1
#endif
#if CARELINK_GPIO4_DIAGNOSTIC && !CARELINK_SOS_BUTTON_DIAGNOSTIC
#error GPIO4 diagnostic requires physical SOS capture and delivery paused
#endif

namespace CareLinkSos {
// Raw sampled transitions, deliberately not debounced: useful for wiring/bounce
// diagnosis. This observer cannot generate an SOS or modify persistent storage.
struct DiagnosticInput {
  bool initialized=false;
  bool lastHigh=false;
  bool sample(bool high) {
    if(initialized && high==lastHigh) return false;
    initialized=true; lastHigh=high; return true;
  }
};

// Coalesce sampled edges at most once per 100 ms. Never use this for a button
// decision: UART traffic on a connected GPS TX can look like transitions.
struct RateLimitedDiagnosticInput {
  bool initialized=false;
  bool lastHigh=false;
  bool initialHigh=false;
  bool needsInitial=true;
  unsigned changes=0;
  uint32_t lastReport=0;
  bool sample(bool high,uint32_t now) {
    if(!initialized) { initialized=true; initialHigh=lastHigh=high; lastReport=now; return true; }
    if(high!=lastHigh) { lastHigh=high; if(changes<65535) ++changes; }
    if(needsInitial) return true;
    if(changes && uint32_t(now-lastReport)>=100) { lastReport=now; return true; }
    return false;
  }
  void reported(uint32_t now) {
    if(!needsInitial) changes=0;
    needsInitial=false; lastReport=now;
  }
};
}
