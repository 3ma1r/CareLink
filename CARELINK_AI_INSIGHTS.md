# CareLink AI Insights - frontend implementation

Implemented locally in the main CareLink project on 9 November 2026. No backend, Edge Function, database, ML, authentication, firmware, or dependency changes are part of this work. No deployment, commit, or push.

## Files

- `src/pages/Dashboard.tsx`: two-line integration immediately after the existing Personalized Insights component.
- `src/components/ai/CareLinkAIInsights.tsx`: summary, four expandable metric cards, historical controls, reliability disclosure, and local conversation preview. Patient/device changes reset local questions and selections.
- `src/components/ai/BodyMonitor.tsx`: themed supplied PNG, six interactive monitoring controls, SVG orbit overlay and reusable completeness ring.
- `src/components/ai/InsightChart.tsx`: bounded, nonanimated Recharts charts, metric-specific scales, keyboard exploration and tooltips.
- `src/components/ai/model.ts`: pure finite-value/quality filtering, completeness calculation, GST calendar-day history aggregation and explicit gaps.
- `src/components/ai/icons.ts`: shared monitoring icons from existing Lucide dependency.
- `src/components/ai/insights.css`: scoped responsive styles, existing theme tokens, hover/focus states and reduced-motion support.
- `src/components/ai/model.test.ts`: missing/invalid/unstable/zero/empty values and history boundary regression tests.
- `tests/ai-insights.spec.ts`: synthetic browser interaction, layout, theme-image, accessibility, empty-state, tooltip and no-AI-network checks.

Existing `public/images/carelink-human-dark.png` and `carelink-human-light.png` are reused unchanged. The existing resolved theme selects the image, including system theme handling. All pre-existing SOS changes remain intact.

## Data and integration boundaries

Uses existing `useCare` and `useDevice` data. Production has no new sample fallback, API requests or subscriptions. The summary is explicitly a descriptive overview, not an AI result. Generate AI Analysis explains that integration is coming later. Chat accepts a local question and shows a fixed availability message; it does not invent an AI answer or send/save questions. Conversation is bounded to five exchanges and can be cleared.

Completeness = available fields / (loaded records x four metrics), rounded to the nearest percentage. Finite zero movement counts as present. Missing quality, missing values, nonfinite values and invalid vital ranges do not count as present. Unstable but available vitals count toward completeness and are separately disclosed. Good/unstable counts apply only to vital fields; movement has no independent quality flag. No completeness score appears without records. This is not clinical reliability, monitoring uptime, model confidence, or an event-delivery score.

7D, 30D and 90D filter the existing loaded readings by GST calendar day. Charts aggregate daily averages with at most 90 points per metric, explicitly retain missing days, include unstable readings with disclosure, and use actual units. The existing provider loads up to 30 days / 2,000 history records plus the latest reading. The 90D option explicitly states its limited coverage; no historical completeness is implied. No additional fetch or provider change was introduced.

Fall/SOS controls show loaded active alert status and link to the existing `/alerts` route. No event generation, alert mutation or push dispatch occurs. No anatomical inference is made from the decorative human image.

## Verification

- TypeScript and ESLint pass without warnings.
- Normal production `npm run build` passes, including Vite and the PWA service worker; the final `dist` is a production build, not a test-mode build. Formatting and whitespace checks pass.
- All 129 unit tests across 20 files pass.
- The new two-browser-test suite and 14 existing dashboard/device regressions pass using synthetic test mode. No real patient events or notifications were created.
- Browser checks cover 320/390/768/1440px, both themes and image loading, section placement, all six monitoring controls, expandable cards, history filters, metric selection, tooltip content, local chat and analysis availability, empty data and reduced motion. Axe checks cover the new section; existing route/accessibility/PWA regressions also pass.
- Visual captures are in ignored `qa/ai-insights-*.png` and `qa/ai-body-*.png`. Browser screenshots contain explicitly labelled test data, never production patient data.

No Three.js, WebGL, simulation, rendering loop or dependency was added. The PNGs load lazily; SVG/CSS decoration is static, chart animation is disabled, and each metric's history is bounded to 90 chart points. Hardware-specific low-end phone performance and real patient data presentation still need an authorized manual check. AI/model integration and frontend deployment are separate future work.
