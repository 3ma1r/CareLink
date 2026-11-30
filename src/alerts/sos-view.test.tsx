import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import Alerts from '../pages/Alerts'
import { reportSections } from '../reports/report'
import type { StoredAlert } from '../device/DeviceProvider'
import { mapStoredAlert } from './alerts'

const row: StoredAlert = {
  id: 'synthetic-sos', patient_id: 'synthetic-patient', device_id: 'synthetic-device', source_measurement_id: null,
  rule_id: 'physical_sos', rule_version: 1, alert_type: 'sos', metric: 'sos', severity: 'critical',
  title: 'SOS request', message: 'Button pressed', observed_value: null, unit: null, measurement_quality: 'not_applicable',
  threshold_metadata: { time_source: 'server_received', captured_at: null }, measurement_at: '2026-11-09T09:00:00Z',
  first_triggered_at: '2026-11-09T09:00:00Z', last_seen_at: '2026-11-09T09:00:00Z', occurrence_count: 1,
  status: 'active', acknowledged_at: null, acknowledged_by: null, resolved_at: null,
  created_at: '2026-11-09T09:00:00Z', updated_at: '2026-11-09T09:00:00Z',
}
let fixture = { alerts: [] as ReturnType<typeof mapStoredAlert>[], readings: [], updateAlert: vi.fn(), patient: { name: 'Synthetic patient' }, sampleMode: false, alertsLoading: false, alertError: '' }
vi.mock('../state', () => ({ useCare: () => fixture }))

describe('SOS Alerts page and export', () => {
  it.each(['server_received', 'device_capture'] as const)('renders a stored %s SOS through the existing Alerts route', time_source => {
    fixture = { ...fixture, alerts: [mapStoredAlert({ ...row, threshold_metadata: { time_source } })] }
    const html = renderToStaticMarkup(<MemoryRouter initialEntries={['/alerts?event=synthetic-sos']}><Alerts /></MemoryRouter>)
    expect(html).toContain('SOS request')
    expect(html).toContain('This button event contains no vital measurements.')
    expect(html).toContain('Server acceptance does not confirm phone receipt')
    expect(html).not.toContain('outside the loaded history window')
    expect(html).not.toContain('Measurement time')
    expect(html).not.toContain('Recorded value:')
    expect(html).toContain(time_source === 'server_received' ? 'Server received' : 'Button pressed')
    expect(html.includes('wearable clock was unavailable')).toBe(time_source === 'server_received')
    expect(html).toContain('Acknowledge')
  })
  it('exports SOS as a button event, with an honest unknown capture time', () => {
    const end = Date.parse(row.created_at)
    const sections = reportSections({ patientName: 'Synthetic', start: end - 86400000, end, generatedAt: end,
      source: { patientId: row.patient_id, deviceId: row.device_id, measurements: [], alerts: [row], baselines: [], insights: [], asOf: end, updatedAt: end } })
    const text = sections.find(section => section.title === 'Health alerts')!.lines.join('\n')
    expect(text).toContain('SOS request')
    expect(text).toContain('Received ')
    expect(text).toContain('Capture time unavailable')
    expect(text).not.toContain('Recorded value:')
  })
})
