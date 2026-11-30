// Native execution of the same debounce, durable record and outbox policy used on ESP32.
import { mkdirSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import process from 'node:process'
import console from 'node:console'
const output = resolve('qa/host-cpp')
mkdirSync(output, { recursive: true })
const compiler = process.env.CARELINK_HOST_CXX ?? resolve(output, 'zig-windows-x86_64-0.13.0/zig.exe')
const executable = resolve(output, 'sos-policy.exe')
const result = spawnSync(compiler, [...(compiler.endsWith('zig.exe') ? ['c++'] : []), '-std=c++11',
  '-Ifirmware/CareLinkWearable', 'firmware/CareLinkWearable/tests/sos-policy.cpp', '-o', executable], {
  stdio: 'inherit', env: { ...process.env, ZIG_GLOBAL_CACHE_DIR: resolve(output, 'cache'), ZIG_LOCAL_CACHE_DIR: resolve(output, 'local') },
})
if (result.error) throw result.error
if (result.status !== 0) process.exit(result.status ?? 1)
const run = spawnSync(executable, [], { stdio: 'inherit' })
if (run.error) throw run.error
if (run.status !== 0) process.exit(run.status ?? 1)
const sketch = readFileSync('firmware/CareLinkWearable/CareLinkWearable.ino', 'utf8')
assert.match(sketch, /#define SOS_BUTTON_PIN 2/)
assert.doesNotMatch(sketch, /sosRequested|attachInterrupt|Emergency sent/)
const handler = sketch.slice(sketch.indexOf('void handleSOS() {'), sketch.indexOf('// GSM SMS', sketch.indexOf('void handleSOS() {')))
assert.doesNotMatch(handler, /delay\(|shutdown\(|HTTPClient|LittleFS|putBytes/)
const service = readFileSync('firmware/CareLinkWearable/CareLinkSos.h', 'utf8')
const uploader = readFileSync('firmware/CareLinkWearable/CareLinkUploader.h', 'utf8')
assert.ok(uploader.indexOf('sosGeneration_=(saved.flags') < uploader.indexOf('if (!LittleFS.begin(false))'))
assert.match(service, /pinMode\(pin_,INPUT_PULLUP\)/)
assert.match(service, /digitalRead\(pin_\)==LOW/)
assert.match(service, /"carelink-sos-in"/)
assert.match(service, /"carelink-sos-net"/)
assert.doesNotMatch(service.replace(/\/\/[^\n]*/g, ''), /LittleFS|measurements|pairing_generation.*generation_\(/)
console.log('SOS pin, sensor-loop isolation and dedicated task source contracts passed')
const diagnosticBegin = service.slice(service.indexOf('#if CARELINK_SOS_BUTTON_DIAGNOSTIC'), service.indexOf('    pin_=pin; generation_=generation;')).replace(/\/\/[^\n]*/g, '')
assert.match(diagnosticBegin, /xTaskCreatePinnedToCore\(inputEntry/)
assert.doesNotMatch(diagnosticBegin, /networkEntry|preferences_|capture\(|auxiliary_|send\(/)
const gpio4Begin = diagnosticBegin.slice(diagnosticBegin.indexOf('#if CARELINK_GPIO4_DIAGNOSTIC'),diagnosticBegin.indexOf('#else',diagnosticBegin.indexOf('#if CARELINK_GPIO4_DIAGNOSTIC')))
assert.match(gpio4Begin, /pinMode\(4,INPUT\)/)
assert.doesNotMatch(gpio4Begin, /pinMode\(2|pinMode\(5|INPUT_PULL|OUTPUT|Serial1|networkEntry|preferences_/)
const diagnosticLoop = service.slice(service.indexOf('    CareLinkSos::DiagnosticInput input;'), service.indexOf('#else',service.indexOf('    CareLinkSos::DiagnosticInput input;'))).replace(/\/\/[^\n]*/g, '')
assert.match(diagnosticLoop, /digitalRead\(2\)==HIGH/)
assert.match(diagnosticLoop, /Serial.printf/)
assert.match(diagnosticLoop, /vTaskDelay\(pdMS_TO_TICKS\(5\)\)/)
assert.doesNotMatch(diagnosticLoop, /capture\(|auxiliary_|preferences_|pinMode|HTTP|Blynk|SMS/)
console.log('Diagnostic GPIO2-only read, capture suppression and outbox pause contracts passed')
const gpio4Loop = service.slice(service.indexOf('    CareLinkSos::RateLimitedDiagnosticInput input;'),service.indexOf('#else',service.indexOf('    CareLinkSos::RateLimitedDiagnosticInput input;'))).replace(/\/\/[^\n]*/g, '')
assert.match(gpio4Loop,/digitalRead\(4\)==HIGH/)
assert.match(gpio4Loop,/Serial.availableForWrite\(\)/)
assert.doesNotMatch(gpio4Loop,/digitalRead\(2|digitalRead\(5|pinMode|digitalWrite|attachInterrupt|capture\(|HTTP|preferences_/)
console.log('Temporary GPIO4 high-impedance diagnostic and bounded logging contracts passed')
