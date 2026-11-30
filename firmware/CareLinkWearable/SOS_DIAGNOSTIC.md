# Temporary GPIO2 SOS button diagnostic

`CareLinkSosDiagnostic.h` currently defaults `CARELINK_SOS_BUTTON_DIAGNOSTIC` to **1 (enabled)**. This is a compile-time switch; no NVS setting or credential changes are needed.

With diagnostic firmware installed by the owner in a separately authorized step, open Serial Monitor at **115200 baud**. The existing setup still configures only the SOS pin as `INPUT_PULLUP`; the diagnostic itself only calls `digitalRead(2)` and never changes pin modes or scans pins.

Expected output for an initially released button:

```text
[SOS DIAG] ON: GPIO2 only; physical SOS capture and delivery paused.
[SOS DIAG] GPIO2 initial: HIGH
[SOS DIAG] GPIO2 change: LOW
[SOS DIAG] GPIO2 change: HIGH
```

HIGH normally means released; LOW means GPIO2 is connected to GND. An initially held button prints `initial: LOW`. Holding either level produces no repeated messages. Raw sampled bounce may print changes: this intentionally observes the pin before debounce. Pulses shorter than the nominal 5 ms polling interval may not be observed; this is not a logic analyzer. Output shares Serial with existing firmware diagnostics.

**Board-specific qualification after a real log showed initial LOW without changes:** the pinned NodeMCU-32S variant defines `LED_BUILTIN` as GPIO2, and the Ai-Thinker NodeMCU-32 v1.3 schematic connects an onboard blue LED from IO2 through 470 ohms to ground. The ESP32 internal pull-up is weak (about 45 kΩ); the LED circuit may prevent an unpressed GPIO2 from reading HIGH. Thus `initial: LOW` alone does not prove the button is pressed or shorted. The exact board revision and measured voltage are not verified. The sketch does not write to the LED or later reconfigure GPIO2 in diagnostic mode.

GPIO4 is assigned to `Serial1` GPS RX at 9600 baud before the GPIO2 diagnostic task starts; GPIO5 is GPS TX. The GPS character count is `TinyGPSPlus::charsProcessed()`, fed by `Serial1` in both normal and light servicing. A count stuck at 1 means no ongoing NMEA stream reaches the parser; it does not establish the cause. GPIO4 cannot serve as an independent button test while GPS remains connected and running: UART receive traffic may look like transitions, changing its pin mode would disrupt GPS, and grounding a connected GPS TX through a button could contend electrically. No GPIO4 diagnostic or wiring change was made. Board-specific schematic: https://www.e-komponent.com/Data/EditorFiles/Datasheet/AI-THINKER/NodeMCU-32S_v1.3.pdf ; pull-up reference: https://docs.espressif.com/projects/arduino-esp32/en/latest/api/gpio.html .

The Ai-Thinker pin diagram labels the intended physical header `P2` for GPIO2 and `P4` for GPIO4. It also shows a separate `SD2` flash header. Confirm the actual board revision and its printed labels before interpreting the earlier `D2` wording; no connection was changed as part of this inspection.

Sampling and Serial output run in a dedicated core-0 FreeRTOS task, outside any ISR and outside the sensor loop. The task continues during home, activity, pairing and all vitals stages, without screen hooks or sensor-loop delays. The normal physical SOS input/storage and networking tasks are not started. No button capture, UUID, NVS write, auxiliary SMS/Blynk request, or device-sos HTTP request is produced. Existing persisted physical SOS records are not read, removed, retagged or sent while enabled. Failure to create the diagnostic task prints a failure and still leaves physical SOS disabled.

Other monitoring, vitals uploads, pairing and credentials are unchanged. This is **not a global notification mute**: existing non-button alerts and the separate Blynk virtual SOS control retain their normal behavior. Use only the physical GPIO2 button for this diagnostic.

## Disable / restore normal operation

Change the default to `#define CARELINK_SOS_BUTTON_DIAGNOSTIC 0` and rebuild, or use this compile override:

```powershell
.tools/arduino-cli/arduino-cli.exe compile --config-file .arduino/arduino-cli.yaml --fqbn esp32:esp32:nodemcu-32s:EraseFlash=none --build-property "compiler.cpp.extra_flags=-DCARELINK_SOS_BUTTON_DIAGNOSTIC=0" --build-path .arduino/build/sos-normal firmware/CareLinkWearable
```

To enable again, use `1` instead. A compiled binary keeps the selected mode until it is replaced; changing the source alone does not change a running device. Restoring normal firmware resumes delivery attempts for pre-existing queued SOS records. Do not erase storage or change the existing partition layout. Removing the temporary mode is normally just setting this flag to 0; keep the header include intact.

## Local verification artifacts

Full sanitized builds use Arduino CLI 1.5.1, ESP32 core 2.0.17, existing libraries and `esp32:esp32:nodemcu-32s:EraseFlash=none`, with normal application/bootloader/partition generation. `qa/firmware-build/sos-diagnostic/CareLinkWearable` copies the firmware sources but substitutes `secrets.example.h` for `secrets.h`. QA outputs use placeholder secrets and **must never be flashed**.

The native SOS test runner exercises initial HIGH/LOW, unchanged samples, holds, release, raw bounce, and all existing normal debounce/outbox tests. Source checks verify diagnostic task isolation, literal GPIO2-only reads, no pin reconfiguration/capture, and no NVS/network task startup. Physical wiring, Serial Monitor output and sensor timing on the real watch remain unverified because no flashing or hardware operation was performed.

Verified: 3,053 native SOS/diagnostic checks, 56 parser/body/protocol checks, 15 existing pairing/payload/secret contracts. Diagnostic-enabled full build passed: program 1,080,309 / 1,310,720 bytes (82%); globals 50,744 / 327,680 bytes (15%). Application, bootloader and partition binaries were generated. Source/staging identity and placeholder secrets were verified; compiled diagnostic output contains the GPIO2 messages and omits the normal physical SOS task names and device-sos endpoint. Its partition CSV exactly matches the pinned default (SHA256 `3057e2f0b65ffb81f250ba592702c1512cea0ade043ed9baf869ec30987c1290`).

Diagnostic-disabled full build also passed using the `=0` compiler override: program 1,084,061 / 1,310,720 bytes (82%), globals 50,744 / 327,680 bytes (15%). Its application contains the normal SOS task/endpoint and omits diagnostic messages. Both complete output directories passed the private-value scan. Byte sizes and SHA256 hashes are recorded in ignored `qa/sos-diagnostic-build-receipt.json`. Neither build was flashed or deployed.
