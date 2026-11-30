// Disposable localhost database ONLY. Never connects to a hosted project and
// never sends push: Auth/Cron/Vault/pg_net registration uses local SQL shims.
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import process from 'node:process'
import console from 'node:console'
const psql = process.env.CARELINK_PSQL ?? 'C:/Program Files/PostgreSQL/17/bin/psql.exe'
const port = process.env.CARELINK_QA_PORT ?? '55441'
if (!/^\d{4,5}$/.test(port)) throw Error('Invalid localhost QA port')
const database = `carelink_sos_${Date.now()}`
function sql(db, input, singleCommand = false) {
  // One protocol command preserves statement_timestamp across each entire suite.
  const result = spawnSync(psql, ['-X', '-h', '127.0.0.1', '-p', port, '-U', 'postgres', '-d', db,
    '-v', 'ON_ERROR_STOP=1', '-q', ...(singleCommand ? ['-c', input] : [])], {
      input: singleCommand ? undefined : input, encoding: 'utf8', windowsHide: true,
      // Windows psql converts wide command-line arguments to its ANSI codepage.
      // The existing SQL's degree labels use Windows-1252; inform libpq explicitly.
      env: { ...process.env, PGCLIENTENCODING: singleCommand && process.platform === 'win32' ? 'WIN1252' : 'UTF8' } })
  if (result.status !== 0) throw Error(result.stderr || String(result.error))
  return result.stdout
}
sql('postgres', `create database ${database} template template0 strategy wal_log`)
console.log(`Disposable LOCAL database: ${database} (retained for review)`)
sql(database, readFileSync('supabase/tests/support/local-bootstrap.sql', 'utf8'))
for (const name of readdirSync('supabase/migrations').filter(name => name.endsWith('.sql')).sort()) {
  const source = readFileSync(`supabase/migrations/${name}`, 'utf8')
    .replace(/^create extension if not exists pg_(cron|net).*;\r?\n/gm, '')
  sql(database, `begin;\n${source}\ncommit;`)
  console.log(`PASS migration ${name}`)
}
for (const name of readdirSync('supabase/tests').filter(name => name.endsWith('.sql')).sort()) {
  const output = sql(database, readFileSync(`supabase/tests/${name}`, 'utf8'), true)
  console.log(`PASS regression ${name}`)
  if (name === 'physical_sos.sql') console.log(output)
}
const security = sql(database, `select count(*) as public_tables_without_rls from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind='r' and not c.relrowsecurity;
  select count(*) as remaining_sos_fixtures from public.devices where device_identifier='CL-SOSTEST00001';`)
console.log(security)
