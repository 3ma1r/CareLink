// Reproducible host C++ check; generated artifacts stay in ignored qa/, no real secrets.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import process from 'node:process'
const output=resolve('qa/host-cpp')
mkdirSync(output,{recursive:true})
const core=readFileSync('.arduino/data/packages/esp32/hardware/esp32/2.0.17/libraries/HTTPClient/src/HTTPClient.cpp','utf8')
function method(signature) {
  const start=core.indexOf(signature), brace=core.indexOf('{',start)
  if(start<0) throw Error('Pinned HTTP method not found')
  let depth=1,end=brace+1
  while(depth && end<core.length) { if(core[end]==='{') ++depth; if(core[end]==='}') --depth; ++end }
  return core.slice(start,end)
}
writeFileSync(resolve(output,'PinnedHttpMethods.inc'),method('int HTTPClient::writeToStream(Stream * stream)')+'\n'+method('int HTTPClient::writeToStreamDataBlock(Stream * stream, int size)'))
const executable=resolve(output,process.platform==='win32'?'response-parsing.exe':'response-parsing')
const compiler=process.env.CARELINK_HOST_CXX ?? resolve(output,'zig-windows-x86_64-0.13.0/zig.exe')
const args=[...(compiler.toLowerCase().endsWith('zig.exe')?['c++']:[]),'-std=c++11',
  '-I.arduino/user/libraries/ArduinoJson/src','-Ifirmware/CareLinkWearable','-Ifirmware/CareLinkWearable/tests/stubs',
  `-I${output}`,'firmware/CareLinkWearable/tests/response-parsing.cpp','-o',executable]
const result=spawnSync(compiler,args,{stdio:'inherit',env:{...process.env,
  ZIG_GLOBAL_CACHE_DIR:resolve(output,'cache'),ZIG_LOCAL_CACHE_DIR:resolve(output,'local')}})
if(result.error) throw result.error
if(result.status!==0) process.exit(result.status??1)
const run=spawnSync(executable,[],{stdio:'inherit'})
if(run.error) throw run.error
process.exit(run.status??1)
