import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const sketch=readFileSync('firmware/CareLinkWearable/CareLinkWearable.ino','utf8')
const header=readFileSync('firmware/CareLinkWearable/CareLinkSosDiagnostic.h','utf8')
const service=readFileSync('firmware/CareLinkWearable/CareLinkSos.h','utf8')

function selectedSketch(gpio4) {
  const stack=[]
  let active=true
  const kept=[]
  for(const line of sketch.split(/\r?\n/)) {
    const directive=line.trim()
    const branch=directive.match(/^#if (!?)CARELINK_GPIO4_DIAGNOSTIC$/)
    if(branch) {
      const condition=branch[1] ? !gpio4 : gpio4
      stack.push({parent:active,condition})
      active=active && condition
    } else if(directive==='#else') {
      const top=stack.at(-1)
      assert.ok(top)
      active=top.parent && !top.condition
    } else if(directive==='#endif') {
      const top=stack.pop()
      assert.ok(top)
      active=top.parent
    } else if(active) kept.push(line)
  }
  assert.equal(stack.length,0)
  return kept.join('\n')
}

test('GPIO4 mode cannot enable physical SOS or drive a shared GPS pin',()=>{
  assert.match(header,/#define CARELINK_GPIO4_DIAGNOSTIC 0/)
  assert.match(header,/#if CARELINK_GPIO4_DIAGNOSTIC && !CARELINK_SOS_BUTTON_DIAGNOSTIC\s*#error/)
  assert.match(sketch,/#define SOS_BUTTON_PIN 2/)
  const begin=service.slice(service.indexOf('#if CARELINK_SOS_BUTTON_DIAGNOSTIC'),service.indexOf('    pin_=pin; generation_=generation;'))
  assert.match(begin,/#if CARELINK_GPIO4_DIAGNOSTIC\s*pinMode\(4,INPUT\)/)
  assert.doesNotMatch(begin,/networkEntry|preferences_\.begin|capture\(/)
  assert.doesNotMatch(service,/pinMode\(4,INPUT_PULL|pinMode\(4,OUTPUT|digitalWrite\(4|digitalWrite\(5|attachInterrupt\(4/)
})

test('GPS UART and parsing are disabled in GPIO4 mode while ordinary services continue',()=>{
  const setup=sketch.slice(sketch.lastIndexOf('#if !CARELINK_GPIO4_DIAGNOSTIC',sketch.indexOf('GPSSerial.begin(')),sketch.indexOf('  GSMSerial.begin('))
  assert.match(setup,/#else\s*gpsHasFix=false; latitude=0\.0; longitude=0\.0; gpsStatus="GPS TEMP DISABLED";/)
  assert.match(setup,/#endif/)
  const gpsService=sketch.slice(sketch.indexOf('void serviceGPS() {'),sketch.indexOf('void serviceNetworkLight() {'))
  assert.match(gpsService,/#if CARELINK_GPIO4_DIAGNOSTIC[\s\S]*#else[\s\S]*GPSSerial\.available\(\)/)
  const light=sketch.slice(sketch.indexOf('void serviceNetworkLight() {'),sketch.indexOf('void serviceNetwork() {'))
  assert.match(light,/#if !CARELINK_GPIO4_DIAGNOSTIC[\s\S]*#endif[\s\S]*Blynk\.run\(\)/)
})

test('diagnostic location and SOS outputs cannot claim a current fix',()=>{
  assert.match(sketch,/#if CARELINK_GPIO4_DIAGNOSTIC\s*false, \/\/ Explicitly omit GPS fields/)
  assert.match(sketch,/connectionLine \+= "   GPS OFF"/)
  assert.match(sketch,/Blynk\.virtualWrite\(VPIN_LATITUDE,"GPS TEMP DISABLED"\)/)
  assert.match(sketch,/Blynk\.virtualWrite\(VPIN_LONGITUDE,"GPS TEMP DISABLED"\)/)
  assert.match(sketch,/#if CARELINK_GPIO4_DIAGNOSTIC\s*const bool remote=false;/)
  assert.match(sketch,/BLYNK_WRITE\(VPIN_SOS\) \{\s*#if CARELINK_GPIO4_DIAGNOSTIC[\s\S]*blynkSosRequested=false;/)
  assert.match(sketch,/#if !CARELINK_GPIO4_DIAGNOSTIC\s*if \(\s*gpsHasFix[\s\S]*#endif[\s\S]*sendSMS\(/)
})

test('selected GPIO4 branch has no GPS UART use or parsed fix; restore branch has both',()=>{
  const diagnostic=selectedSketch(true)
  assert.doesNotMatch(diagnostic,/GPSSerial\.(?:begin|available|read)\(|gps\.encode\(|gps\.location\./)
  assert.match(diagnostic,/gpsStatus="GPS TEMP DISABLED"/)
  assert.match(diagnostic,/connectionLine \+= "   GPS OFF"/)
  assert.match(diagnostic,/false, \/\/ Explicitly omit GPS fields/)
  assert.doesNotMatch(diagnostic,/blynkSosRequested=true/)
  const restored=selectedSketch(false)
  assert.match(restored,/GPSSerial\.begin\(/)
  assert.match(restored,/gps\.encode\(/)
  assert.match(restored,/blynkSosRequested=true/)
  assert.match(restored,/"SEARCHING"/)
})
