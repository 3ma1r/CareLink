import { expect, test } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

test('real Leaflet map centers its marker on the isolated fixture coordinates', async ({
  page,
}) => {
  const tiles: string[] = []
  await page.route('https://tile.openstreetmap.org/**', (route) => {
    tiles.push(route.request().url())
    return route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#bbb"/></svg>',
    })
  })
  await page.goto('/location')
  await expect(page.locator('.patient-map-marker')).toBeVisible()
  const href = await page.getByRole('link', { name: 'Open in Maps' }).getAttribute('href')
  const [lat, lng] = new URL(href!).searchParams.get('query')!.split(',').map(Number)
  const x = Math.floor(((lng + 180) / 360) * 2 ** 14)
  const r = (lat * Math.PI) / 180
  const y = Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * 2 ** 14)
  expect(tiles.some((url) => url.endsWith(`/14/${x}/${y}.png`))).toBe(true)
  await page.getByRole('button', { name: 'Center map on sample patient' }).focus()
  await page.keyboard.press('Enter')
  const map = await page.locator('.leaflet-map').boundingBox()
  const marker = await page.locator('.patient-map-marker').boundingBox()
  expect(Math.abs(marker!.x + 31 - (map!.x + map!.width / 2))).toBeLessThan(2)
  expect(Math.abs(marker!.y + 70 - (map!.y + map!.height / 2))).toBeLessThan(2)
  await page.locator('.patient-map-marker').click()
  await expect(page.locator('.leaflet-popup')).toContainText('Fictional sample location')
  await expect(page.locator('.leaflet-control-attribution')).toContainText('OpenStreetMap')
})

test('Location retains fixture coordinates when tiles fail and browser goes offline', async ({
  page,
  context,
}) => {
  await page.route('https://tile.openstreetmap.org/**', (route) => route.abort())
  await page.goto('/location')
  await expect(page.getByText('Live map tiles unavailable', { exact: true })).toBeVisible()
  const link = page.getByRole('link', { name: 'Open in Maps' })
  const href = await link.getAttribute('href')
  const timestamp = await page.locator('.location-details .detail-item').nth(1).innerText()
  await page.getByRole('button', { name: 'Refresh location' }).focus()
  await page.keyboard.press('Enter')
  await expect(link).toHaveAttribute('href', href!)
  await expect(page.locator('.location-details .detail-item').nth(1)).toHaveText(timestamp, { useInnerText: true })
  await context.setOffline(true)
  await expect(page.getByText('Map unavailable offline', { exact: true })).toBeVisible()
  await expect(link).toHaveAttribute('href', href!)
  await context.setOffline(false)
})

test('Location no-fix wording and responsive theme accessibility', async ({ page }) => {
  await page.goto('/location')
  await page.getByRole('button', { name: /Demo controls/ }).click()
  await page.getByLabel('Device & data scenario').selectOption({ label: 'GPS unavailable' })
  await expect(page.locator('.location-info')).not.toContainText('This fix is stale')
  await expect(page.getByRole('link', { name: 'Open in Maps' })).toHaveCount(0)
  for (const theme of ['light', 'dark']) {
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme
    }, theme)
    for (const width of [320, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
    const results = await new AxeBuilder({ page }).include('.location-layout').analyze()
    expect(
      results.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? '')),
    ).toEqual([])
  }
})


