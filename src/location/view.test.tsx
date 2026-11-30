import { beforeEach, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import Location from '../pages/Location'
import { emptyLocation, parseFix } from './source'
import { stamp } from '../data/demo'

let state = {
  location: emptyLocation,
  loading: false,
  error: null as string | null,
  refresh: vi.fn(),
}
let connection = 'online'
vi.mock('./useLocation', () => ({ useLocation: () => state }))
vi.mock('../state', () => ({
  useCare: () => ({ patient: { name: 'Fixture patient' }, scenario: 'live', sampleMode: false }),
}))
vi.mock('../device/DeviceProvider', () => ({
  useDevice: () => ({ connection, device: { id: 'fixture' } }),
}))
vi.mock('../components/LocationMap', () => ({ LocationMap: () => <div>Map</div> }))
vi.mock('../components/UI', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  Avatar: () => null,
  DeviceCard: () => null,
}))
beforeEach(() => {
  state = { location: emptyLocation, loading: false, error: null, refresh: vi.fn() }
  connection = 'online'
})
const render = () => renderToStaticMarkup(<Location />)
it('never labels a missing fix as stale or renders a Maps link', () => {
  const html = render()
  expect(html).toContain('Waiting for GPS fix')
  expect(html).not.toContain('This fix is stale')
  expect(html).not.toContain('google.com/maps')
})
it('distinguishes loading and retrieval failure from a confirmed empty result', () => {
  state.loading = true
  expect(render()).toContain('Loading location')
  state.loading = false
  state.error = 'Unable to retrieve the wearable location.'
  expect(render()).toContain('role="alert"')
  expect(render()).toContain('Location retrieval error')
})
it('retains timestamp, real coordinates and stale status with offline wearable or retrieval error', () => {
  const time = '2026-11-09T10:00:00Z'
  state.location = parseFix(
    { latitude: -23.5, longitude: -46.6, gps_fix_at: time },
    Date.parse('2026-11-09T12:00:00Z'),
  )
  connection = 'offline'
  state.error = 'Unable to retrieve the wearable location.'
  const html = render()
  expect(html).toContain('Stale GPS fix')
  expect(html).toContain('Offline')
  expect(html).toContain('query=-23.5,-46.6')
  expect(html).toContain(stamp(Date.parse(time)))
  expect(html).toContain('Showing the last retrieved fix')
  expect(html).not.toContain('Muscat')
})
it('shows recent GPS independently of wearable connectivity', () => {
  state.location = parseFix(
    { latitude: 51.5, longitude: -0.1, gps_fix_at: '2026-11-09T11:59:00Z' },
    Date.parse('2026-11-09T12:00:00Z'),
  )
  connection = 'offline'
  expect(render()).toContain('Recent GPS fix')
  expect(render()).toContain('Offline')
})
