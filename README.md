# CareLink

CareLink is a capstone prototype that connects an ESP32 wearable to a caregiver web app. The wearable collects heart rate, blood oxygen saturation (SpO₂), infrared target temperature and movement. Caregivers can review readings and their quality, see alerts and the last uploaded GPS fix, and export a PDF report.

## What it does

| Feature | How it works |
| --- | --- |
| Wearable monitoring | The NodeMCU-32S uses a MAX30100 for fingertip heart rate and SpO₂, an MLX90614 for infrared temperature, and an MPU-6050 for movement. An OLED guides the wearer through a measurement. |
| Pairing and uploads | A caregiver pairs the watch using a temporary code shown on the OLED. The firmware queues measurements in LittleFS and retries authenticated HTTPS uploads when connectivity returns. |
| Caregiver dashboard | The React app shows current readings, measurement quality, charts, history and device contact status. |
| Alerts and SOS | Supabase processes threshold alerts and queues Web Push delivery. The wearable has a manual SOS button and local fall monitoring. |
| Location | The map shows the last valid GPS fix uploaded by the paired wearable and when it was captured. |
| Personalized Insights | The app summarizes recorded measurements. An optional local Python pilot compares good-quality readings with the wearer's own baseline. |

The project demonstrates measurement transfer and caregiver review. Sensor accuracy against reference instruments, field performance of fall detection and end-to-end SOS delivery from the physical wearable still require validation. CareLink is a research prototype for caregiver review.

## Run the caregiver app locally

Install **Node.js 22.12 or later** and npm. From the repository root in PowerShell:

```powershell
npm ci
if (-not (Test-Path .env.local)) { Copy-Item .env.example .env.local }
```

Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in `.env.local` using your CareLink Supabase environment. Use the publishable key for the browser and keep backend keys and wearable credentials in private configuration.

```powershell
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). For optional Web Push or personal analysis configuration, see the technical notes below.

## Project structure

| Path | What's inside |
| --- | --- |
| [`src/`](src/) | React, TypeScript and Vite caregiver app, including dashboard, history, alerts and PDF export |
| [`firmware/CareLinkWearable/`](firmware/CareLinkWearable/) | Arduino sketch, sensor and OLED logic, local queue, pairing and SOS |
| [`supabase/`](supabase/) | PostgreSQL migrations, access policies, Edge Functions and database tests |
| [`services/personal-analysis/`](services/personal-analysis/) | Local Python service, replay tools and analysis tests |
| [`tests/`](tests/) | Playwright browser tests and capture scripts |

## Development checks

```powershell
npm run typecheck
npm run lint
npm test
npm run build
npm run test:e2e
```

The default Playwright configuration uses Google Chrome and starts a separate test build.

## Technical notes

- [Wearable build instructions](https://github.com/3ma1r/CareLink/blob/b85ba6c72387c7ecbe54cee0ad425d8100d271d8/README.md#firmware-build-and-libraries) list the NodeMCU-32S target and Arduino dependencies. [SOS implementation](CARELINK_SOS_IMPLEMENTATION.md) covers the newer SOS firmware and physical verification.
- [AI Insights interface](CARELINK_AI_INSIGHTS.md) describes the dashboard design. [Personal analysis service](services/personal-analysis/README.md) covers the local pilot setup and tests.
- [Location view](src/location/README.md) explains how GPS fixes are selected, displayed and marked stale.
- [Project context](PROJECT_CONTEXT.md) records implementation decisions and handoff notes.
- [Original technical README](https://github.com/3ma1r/CareLink/blob/b85ba6c72387c7ecbe54cee0ad425d8100d271d8/README.md) preserves the provisioning instructions, Web Push configuration, troubleshooting and deployment history.