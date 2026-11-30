# Temporary GPIO4 observation build

This is a compile-time diagnostic, **not a change to the SOS pin**. `SOS_BUTTON_PIN` remains GPIO2. `CareLinkSosDiagnostic.h` defines one new switch, `CARELINK_GPIO4_DIAGNOSTIC`, default `0`. The existing `CARELINK_SOS_BUTTON_DIAGNOSTIC` remains default `1`. To build the temporary GPIO4 mode, compile with `-DCARELINK_GPIO4_DIAGNOSTIC=1`; the header rejects a build that combines GPIO4 mode with normal physical SOS delivery.

```powershell
.tools/arduino-cli/arduino-cli.exe compile --config-file .arduino/arduino-cli.yaml --fqbn esp32:esp32:nodemcu-32s:EraseFlash=none --build-property "compiler.cpp.extra_flags=-DCARELINK_GPIO4_DIAGNOSTIC=1" --build-path .arduino/build/gpio4-diagnostic firmware/CareLinkWearable
```

The prepared QA build uses `secrets.example.h` in a separate ignored staging folder. **QA binaries contain placeholder credentials and must never be flashed.** The command above is documented for a later authorized owner build using the existing ignored real `secrets.h`; no such build or flash is part of this task.

In GPIO4 mode, `Serial1` is never initialized. `serviceGPS` and the light network service do not read or parse GPS bytes. GPIO4 is configured once as plain high-impedance `INPUT`: no pull-up, pull-down, output write, or interrupt is attached. GPIO5 is not configured or driven by this diagnostic. A dedicated core-0 task samples GPIO4 every nominal 5 ms, independently of the sensor loop. It prints the initial HIGH/LOW and coalesces sampled changes at most once per 100 ms at 115200 baud. Output is attempted only when the Serial transmit buffer has room. A report includes the latest sampled level and the number of sampled edges; rapid activity cannot identify its source. Sub-5-ms pulses can be missed, and a busy serial buffer can delay output.

The watch shows `GPS OFF`, and the Blynk GPS status/coordinate fields are set to `GPS TEMP DISABLED` on connection and on normal data publication. Diagnostic measurements explicitly omit GPS coordinates. Fall and SOS SMS omit GPS coordinates; non-SOS monitoring and alerts continue. Remote Blynk SOS requests are also ignored in GPIO4 mode. The physical SOS input/network/NVS tasks do not start, so no physical button event is captured or sent and existing pending records remain unchanged. Firmware cannot stop an SOS alert already accepted by the backend before this mode was installed; any such server-side push work is outside this build.

If a Blynk client or numeric datastream retains a cached old map value, treat the `GPS TEMP DISABLED` status as authoritative. The firmware does not publish a new numeric location in this mode; a cached map point is not a current fix.

## Safe observation after a separately authorized flash

Open Serial Monitor at 115200 baud and **observe the initial GPIO4 state and spontaneous changes only**. Keep the connected hardware and wiring untouched. Do not press a button that might share GPIO4, connect GPIO4 to ground, or use a jumper while the GPS TX connection is present or unknown. Disabling the UART in software does **not** electrically disconnect the GPS transmitter. A steady HIGH or LOW, or spontaneous transitions, cannot establish which pad the button uses: transitions may be GPS serial traffic, and a steady level may be an idle line or a wiring fault. The board revision and electrical connection must be established separately before any active button test. No physical SOS request or phone notification is a success criterion for this diagnostic.

## Restore GPS and the previous GPIO2 diagnostic

Rebuild with `CARELINK_GPIO4_DIAGNOSTIC=0` or simply remove its compiler override; `0` is the source default. Leave `CARELINK_SOS_BUTTON_DIAGNOSTIC=1`. This restores `Serial1` GPS initialization and reads, the usual GPS outputs, and the previous read-only GPIO2 diagnostic. Existing queues and pairing/credentials are not cleared or changed by the compile switch. After an authorized flash of the restored build, pending physical SOS records remain paused while the GPIO2 diagnostic stays on.

To later restore **normal physical SOS** rather than the GPIO2 diagnostic, set `CARELINK_SOS_BUTTON_DIAGNOSTIC=0` in a separate build after the hardware issue is resolved. That change resumes attempts for pending SOS records and is deliberately outside this task. Changing the source or compile flag alone does not alter the firmware already running on a device.

## Local verification

Full sanitized NodeMCU-32S builds passed with pinned Arduino CLI 1.5.1 / ESP32 core 2.0.17, default unchanged partitions and `EraseFlash=none`:

- GPIO4 mode on: program 1,077,333 / 1,310,720 bytes (82%); globals 50,744 / 327,680 bytes (15%). The compiled application contains GPIO4 logging and disabled GPS labels, and omits the GPS startup message, GPIO2 logger, physical SOS sender task and device-sos endpoint.
- GPIO4 mode off with GPIO2 diagnostic still on: program 1,080,309 / 1,310,720 bytes (82%); globals unchanged. The application again contains GPS startup and GPIO2 logging, and omits GPIO4 logging and physical SOS delivery.

Both builds produced application, bootloader and partition binaries; their partition CSVs match the pinned default byte for byte. Staged sources match the working sources and use placeholder secrets. Hashes and sizes are in ignored `qa/gpio4-diagnostic-build-receipt.json`; QA binaries must never be flashed. Four focused GPIO4 source/branch checks, 3,063 native SOS/diagnostic assertions, 14 existing pairing/queue contracts, 56 native parser checks, private-value scan and whitespace check pass. Actual GPIO4 levels, connected GPS electrical behavior and sensor responsiveness remain unverified without a physical observation after a separately authorized flash.
