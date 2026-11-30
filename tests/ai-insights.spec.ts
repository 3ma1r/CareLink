import { expect, test } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

test('AI Insights uses theme images, local controls, truthful coverage and accessible responsive layouts', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  const section = page.getByRole('region', { name: 'CareLink AI Insights', exact: true })
  await section.scrollIntoViewIfNeeded()
  await expect(section).toBeVisible()
  expect(
    await page
      .locator('.personalized-section')
      .evaluate((el) => el.nextElementSibling?.classList.contains('carelink-ai')),
  ).toBe(true)
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 950 })
    for (const theme of ['light', 'dark']) {
      await page.getByRole('button', { name: `Use ${theme} theme` }).click()
      await section.scrollIntoViewIfNeeded()
      await expect(section.locator('.ai-human')).toHaveAttribute(
        'src',
        `/images/carelink-human-${theme}.png`,
      )
      await expect
        .poll(() =>
          section
            .locator('.ai-human')
            .evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0),
        )
        .toBe(true)
      await section.locator('.ai-human').evaluate(async (el: HTMLImageElement) => {
        await el.decode()
      })
      await section.getByRole('heading', { name: 'CareLink AI Insights', exact: true }).click()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      if (width === 390 || width === 1440) {
        await section.screenshot({ path: `qa/ai-insights-${width}-${theme}.png` })
        await section
          .locator('.ai-body-panel')
          .screenshot({ path: `qa/ai-body-${width}-${theme}.png` })
      }
    }
  }
  for (const label of ['Heart Rate', 'SpO₂', 'Temperature', 'Movement', 'Fall Detection', 'SOS']) {
    await section.getByRole('button', { name: `Explore ${label}`, exact: true }).click()
    await expect(section.locator('#ai-selected-detail')).toContainText(label)
  }
  await expect(
    section.locator('#ai-selected-detail').getByRole('link', { name: 'Open Alerts' }),
  ).toHaveAttribute('href', '/alerts')
  await section
    .getByRole('group', { name: 'AI history period' })
    .getByRole('button', { name: '90D' })
    .click()
  await expect(section).toContainText('Limited coverage:')
  await section
    .getByRole('group', { name: 'AI history metric' })
    .getByRole('button', { name: 'Movement' })
    .click()
  await expect(section.locator('.ai-story h4')).toHaveText('Movement · sensor units')
  await section
    .getByRole('group', { name: 'AI history period' })
    .getByRole('button', { name: '30D' })
    .click()
  await section.locator('.ai-story .recharts-line-dot').last().hover()
  await expect(section.locator('.chart-tooltip')).toContainText('Daily average (GST)')
  await section.locator('.ai-key-card').first().locator('summary').click()
  await expect(section.locator('.ai-key-card').first().locator('details')).toHaveAttribute(
    'open',
    '',
  )
  const requests: string[] = []
  page.on('request', (request) => {
    if (['fetch', 'xhr'].includes(request.resourceType())) requests.push(request.url())
  })
  await section.getByRole('button', { name: 'Generate AI Analysis' }).click()
  await expect(section.getByRole('status')).toContainText('No model was called')
  await section.getByRole('button', { name: 'What does data quality mean?' }).click()
  await section.getByRole('button', { name: 'Preview question' }).click()
  await expect(section.getByRole('log')).toContainText('has not been sent or saved')
  expect(requests).toEqual([])
  await section.getByRole('button', { name: 'Clear conversation' }).click()
  const audit = await new AxeBuilder({ page }).include('.carelink-ai').analyze()
  expect(audit.violations).toEqual([])
  expect(errors).toEqual([])
})

test('empty history never invents a quality score or measurements', async ({ page }) => {
  await page.goto('/')
  const controls = page.getByRole('button', { name: /Demo controls/ })
  if ((await controls.getAttribute('aria-expanded')) !== 'true') await controls.click()
  await page.getByLabel('Device & data scenario').selectOption('empty')
  const section = page.getByRole('region', { name: 'CareLink AI Insights', exact: true })
  await expect(
    section.getByRole('img', { name: 'Loaded measurement completeness: unavailable' }),
  ).toHaveCount(2)
  await expect(section).toContainText('No measurements in this period')
  await expect(section.locator('.ai-story')).toContainText('No heart rate readings in this period.')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await section.scrollIntoViewIfNeeded()
  await expect(section.getByRole('button', { name: 'Explore SOS', exact: true })).toBeVisible()
})
