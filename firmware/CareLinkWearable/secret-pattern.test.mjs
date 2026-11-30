import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { URL } from 'node:url'
const root = new URL('.', import.meta.url)
test('firmware source and sanitized build output contain no real private values or administrative keys', () => {
  const privatePath=new URL('secrets.h',root)
  const secrets=existsSync(privatePath) ? readFileSync(privatePath,'utf8') : ''
  const values=[]
  for(const name of ['CARELINK_DEVICE_CREDENTIAL','BLYNK_AUTH_TOKEN','WIFI_PASSWORD','CAREGIVER_PHONE']) {
    const match=secrets.match(new RegExp(name+'(?:\\[\\])?\\s*(?:=)?\\s*"([^"]+)"'))
    if(match && match[1].length>=5) values.push(match[1])
  }
  const files=[]
  function walk(folder) {
    if(!existsSync(folder)) return
    for(const entry of readdirSync(folder,{withFileTypes:true})) {
      const file=join(folder,entry.name)
      if(entry.isDirectory()) walk(file)
      else if(entry.name!=='secrets.h') files.push(file)
    }
  }
  walk('firmware/CareLinkWearable'); walk('qa/firmware-build/output'); walk('qa/firmware-build/elf-check')
  walk('qa/firmware-build/sos-output')
  walk('qa/firmware-build/sos-diagnostic-output')
  walk('qa/firmware-build/sos-diagnostic-off-output')
  walk('qa/firmware-build/gpio4-diagnostic')
  walk('qa/firmware-build/gpio4-diagnostic-output')
  if(existsSync('qa/host-cpp/response-parsing.exe')) files.push('qa/host-cpp/response-parsing.exe')
  if(existsSync('qa/host-cpp/sos-policy.exe')) files.push('qa/host-cpp/sos-policy.exe')
  const findings=[]
  for(const file of files) {
    const content=readFileSync(file)
    if(values.some(value=>content.includes(BufferFrom(value))) || /sb_secret_[A-Za-z0-9_-]{20,}/.test(content.toString('utf8')))
      findings.push(file)
  }
  // Diagnostics reveal only filenames/counts, never the matching value.
  assert.deepEqual(findings,[], 'Private value detected; do not publish build artifacts.')
  assert.ok(files.length>=7)
})
import { Buffer } from 'node:buffer'
function BufferFrom(value) { return Buffer.from(value,'utf8') }
