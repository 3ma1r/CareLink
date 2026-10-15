import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { URL } from 'node:url'
const source = readFileSync(new URL('./CareLinkUploader.h', import.meta.url), 'utf8')
const policy = readFileSync(new URL('./CareLinkPairing.h', import.meta.url), 'utf8')
const response = readFileSync(new URL('./CareLinkResponse.h', import.meta.url), 'utf8')
const sketch = readFileSync(new URL('./CareLinkWearable.ino', import.meta.url), 'utf8')

// Deterministic protocol/queue contract model, not a claim of physical ESP32 execution.
class Device {
  constructor(saved = { generation: 0, required: false, paired: false }, rows = []) {
    this.saved = { ...saved }; this.rows = [...rows]; this.synced = false; this.capture = false
  }
  state({ generation, required, paired }) {
    assert.ok(Number.isInteger(generation) && generation > 0 && generation <= 2147483647)
    assert.ok(generation >= this.saved.generation)
    assert.ok(!this.saved.required || required)
    this.saved = { generation, required, paired }; this.synced = true
    this.rows = this.rows.filter((row) => {
      try { const value = JSON.parse(row); return paired && (!Object.hasOwn(value, 'pairing_generation')
        ? !required : value.pairing_generation === generation && Number.isInteger(value.pairing_generation)) } catch { return false }
    })
    this.capture = paired && required
  }
  get legacy() { return this.rows.filter(row => !Object.hasOwn(JSON.parse(row), 'pairing_generation')).length }
  get activate() { return this.synced && this.saved.paired && !this.saved.required && !this.legacy }
  ack(sent) { this.rows = this.rows.filter(row => !sent.includes(row)) }
  append(row) { if(!this.capture) return; if(this.rows.length === 64) this.rows.shift(); this.rows.push(row) }
  restart() { return new Device(this.saved, this.rows) }
}
const row = (id, generation) => JSON.stringify({message_id:id, measured_at:'2026-10-08T10:00:00Z',
  heart_rate:89.6, spo2:null, sensor_temperature:null, heart_rate_quality:'unstable', spo2_quality:'missing',
  temperature_quality:'missing', quality:'unstable', ...(generation === undefined ? {} : { pairing_generation:generation })})
const paired = {generation:1, required:false, paired:true}

test('boot/reset pauses capture until authenticated synchronization, including saved paired metadata', () => {
  let device = new Device(); assert.equal(device.capture,false)
  device.state(paired); assert.equal(device.capture,false)
  device.state({...paired,required:true}); assert.equal(device.capture,true)
  device = device.restart(); assert.equal(device.capture,false); assert.equal(device.activate,false)
  device.state({...paired,required:true}); assert.equal(device.capture,true)
})
test('legacy drain never retags IDs/times/values and never activates before every acknowledgement', () => {
  const rows = Array.from({length:7},(_,i)=>row(`legacy-${i}`))
  let device = new Device(undefined,rows); device.state(paired)
  assert.deepEqual(device.rows,rows); assert.equal(device.activate,false)
  const sent=device.rows.slice(0,5); device.ack(sent); device=device.restart()
  assert.equal(device.activate,false); device.state(paired); assert.equal(device.legacy,2)
  device.ack(device.rows.slice(0,5)); assert.equal(device.activate,true)
  device=device.restart(); device.state(paired); assert.equal(device.activate,true)
  // Server activated but reply was lost: next authenticated sync confirms permanently.
  device=device.restart(); device.state({...paired,required:true}); assert.equal(device.capture,true)
  assert.throws(()=>device.state(paired))
  assert.match(source,/protocol_\.activate\(legacyCountUnlocked\(\)\)/)
  assert.match(source,/if\(!protocol_\.accept\(state\) \|\| !persist\(\)\)/)
})
test('authenticated unpair/generation change removes only incompatible rows and never retags them', () => {
  const a=row('owner-a',1), legacy=row('legacy'), b=row('owner-b',2)
  const device=new Device(undefined,[a,legacy,b,'bad json'])
  device.state({generation:2,required:true,paired:true}); assert.deepEqual(device.rows,[b])
  assert.equal(device.capture,true); device.state({generation:3,required:true,paired:false})
  assert.equal(device.capture,false); assert.equal(device.rows.length,0)
  assert.match(source,/cycleGeneration!=captureGeneration/)
  assert.match(source,/gen!=state\.generation/)
})
test('offline paired records keep immutable generations; reconnect gates upload and rejects former-owner queue', () => {
  const device=new Device(); device.state({...paired,required:true}); device.append(row('offline',1))
  assert.equal(JSON.parse(device.rows[0]).pairing_generation,1)
  assert.match(source,/protocol_\.uploadVerified=false; clearCode\(\); give\(\); online=false/)
  device.state({generation:2,required:true,paired:false}); assert.equal(device.rows.length,0)
})
test('64-row overflow and in-flight acknowledgement never delete new/unacknowledged rows', () => {
  const device=new Device(); device.state({...paired,required:true})
  for(let i=0;i<64;i++) device.append(row(`id-${i}`,1))
  const sent=device.rows.slice(0,5); device.append(row('new',1)); assert.equal(device.rows.length,64)
  device.ack(sent); assert.equal(device.rows.length,60); assert.equal(JSON.parse(device.rows.at(-1)).message_id,'new')
  assert.match(source,/std::find\(acknowledged\.begin\(\),acknowledged\.end\(\),row\)/)
})
test('queue replacement interruption recovers old or acknowledged new queue without retagging', () => {
  const original=[row('a'),row('b')], acknowledged=[original[0]], committed=[original[1]]
  const cuts=[{queue:original}, {queue:original,tmp:committed},
    {backup:original,tmp:committed}, {queue:committed,backup:original}, {queue:committed}]
  for(const files of cuts) {
    const recovered=files.queue ?? files.backup
    const device=new Device(undefined,recovered); device.state(paired)
    assert.ok(device.rows.every(r=>original.includes(r)))
    device.ack(acknowledged)
    assert.deepEqual(device.rows,committed)
    assert.equal(device.activate,false)
  }
  assert.match(source,/if \(!LittleFS\.exists\(QUEUE_PATH\) && LittleFS\.exists\(BACKUP_PATH\)/)
  assert.match(source,/if \(!LittleFS\.rename\(temporaryPath, QUEUE_PATH\)\)/)
})
test('one malformed row cannot remove unrelated valid queue rows', () => {
  const valid=row('valid',1), device=new Device(undefined,['{malformed',valid])
  device.state({...paired,required:true}); assert.deepEqual(device.rows,[valid])
  assert.match(source,/if\(storageFailed_\) \{ give\(\); return false; \}/)
})
test('codes are server-only RAM/OLED data; persistence/logging excludes code and raw responses', () => {
  const durable=policy.slice(policy.indexOf('struct Durable'),policy.indexOf('struct Protocol')).replace(/\/\/[^\n]*/g,'')
  assert.doesNotMatch(durable,/char code|expires|credential/)
  assert.match(source,/putBytes\("protocol",&protocol_\.durable/)
  assert.doesNotMatch(source,/Serial[^;]*(?:code_|state\.code|response\.c_str|payload\.c_str)/)
  assert.doesNotMatch(source,/file\.(?:print|println)\([^)]*(?:code_|state\.code)/)
  assert.match(source,/codeLife_>elapsed && time\(nullptr\)<codeExpires_/)
  assert.match(policy,/strlen\(code\)!=6/)
  assert.match(policy,/state\.expires<=now/)
  assert.match(sketch,/u8g2_font_helvB14_tf.*centered\(view\.code,46\)/)
  assert.doesNotMatch(response,/Serial|LittleFS|Preferences|Authorization/)
  assert.ok(source.indexOf('CareLinkResponse::read(http,response,bodyError_)') < source.indexOf('http.end(); client.stop();'))
  const invalidBranch=source.slice(source.indexOf('if(!valid)'),source.indexOf('bool wasUnpaired'))
  assert.doesNotMatch(invalidBranch,/reconcileUnlocked|writeRowsUnlocked|dropAcknowledged/)
})
test('storage recovery fails closed without formatting; HTTPS worker stays separate from pulse/GPS/OLED loops', () => {
  assert.match(source,/LittleFS\.begin\(false\)/); assert.doesNotMatch(source,/LittleFS\.format|setInsecure/)
  assert.match(source,/xTaskCreatePinnedToCore.*16384.*nullptr, 0/)
  assert.match(source,/client\.setCACert\(CARELINK_ROOT_CA\)/)
  assert.match(source,/if\(!written\) return false/)
  assert.match(source,/captureAllowed_\.load\(\)/)
  assert.match(source,/std::atomic<bool> storageFailed_\{false\}/)
  assert.match(sketch,/GPSSerial\.available\(\) > 0\) gps\.encode/)
  assert.match(sketch,/pox\.update\(\)/)
})
test('expiry, leading zeroes, malformed protocol fields and 200/401/409/429 contract are fail-closed', () => {
  const valid={protocol_version:1,state:'unpaired',pairing_generation:2,generation_required:true,
    pairing_code:'000123',expires_at:'2026-10-08T10:10:00.123Z'}
  const parse=(v, now)=>v.protocol_version===1 && Number.isInteger(v.pairing_generation) && v.pairing_generation>0 &&
    v.pairing_generation<=2147483647 && typeof v.generation_required==='boolean' &&
    (v.state==='paired' ? v.pairing_code===undefined && v.expires_at===undefined :
      v.state==='unpaired' && v.generation_required && /^\d{6}$/.test(v.pairing_code) &&
      /Z$/.test(v.expires_at) && Date.parse(v.expires_at)>now && Date.parse(v.expires_at)-now<=610000)
  const now=Date.parse('2026-10-08T10:00:01Z')
  assert.equal(parse(valid,now),true)
  for(const patch of [{protocol_version:2},{pairing_generation:'2'},{pairing_generation:0},
    {generation_required:'true'},{state:'other'},{pairing_code:'12345'}, {expires_at:'2026-10-08T09:00:00Z'}])
    assert.equal(parse({...valid,...patch},now),false)
  assert.match(source,/http\.collectHeaders\(headers,1\)/)
  assert.match(source,/status==401/); assert.match(source,/status==409/)
  assert.match(source,/std::max\(backoff, retryAfter_\)/)
})
