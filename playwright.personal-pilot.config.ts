import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

// Milestone 1 local pilot: synthetic replay only. Starts the Python service and a test
// build with the pilot enabled. The default playwright.config.ts never sets this flag,
// so tests/personal-baseline-pilot.spec.ts is skipped there and the existing suite is
// unchanged.
process.env.CARELINK_PERSONAL_PILOT_E2E = '1'

export const SERVICE_URL = 'http://127.0.0.1:8787'
const APP_PORT = 4174
const serviceDir = resolve('services', 'personal-analysis')
const venvPython = resolve(
  serviceDir,
  '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
)
const python = process.env.CARELINK_PILOT_PYTHON ?? (existsSync(venvPython) ? venvPython : 'python')
const distDir = 'qa/personal-pilot/dist'
const env = Object.fromEntries(
  Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
)

export default defineConfig({
  testDir: './tests',
  testMatch: /personal-baseline-pilot\.spec\.ts/,
  outputDir: './qa/personal-pilot/test-results',
  fullyParallel: false,
  workers: 1,
  timeout: 240_000,
  reporter: [['list'], ['json', { outputFile: 'qa/personal-pilot/results.json' }]],
  use: {
    baseURL: `http://127.0.0.1:${APP_PORT}`,
    channel: 'chrome',
    headless: true,
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 2,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: `"${python}" -B run_local_pilot.py --config config/local-pilot.json`,
      cwd: serviceDir,
      url: `${SERVICE_URL}/healthz`,
      env: { ...env, PYTHONDONTWRITEBYTECODE: '1' },
      reuseExistingServer: false,
      stdout: 'pipe',
      timeout: 30_000,
    },
    {
      command: `npm run build:test -- --outDir ${distDir} && npm run preview -- --port ${APP_PORT} --strictPort --outDir ${distDir}`,
      url: `http://127.0.0.1:${APP_PORT}`,
      env: { ...env, VITE_PERSONAL_ANALYSIS_URL: SERVICE_URL },
      reuseExistingServer: false,
      timeout: 240_000,
    },
  ],
})
