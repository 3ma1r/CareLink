import { ExternalLink, MapPin, Navigation, ShieldCheck, Timer, WifiOff } from 'lucide-react'
import { useCare } from '../state'
import { stamp, validCoordinates } from '../data/demo'
import { Avatar, Badge, DeviceCard, PageHeading, SectionTitle } from '../components/UI'
import { LocationMap } from '../components/LocationMap'
import { useLocation } from '../location/useLocation'
import { coordinateLabel } from '../location/source'
import '../location/location.css'
import { useDevice } from '../device/DeviceProvider'
export default function Location() {
  const { patient, scenario, sampleMode } = useCare()
  const { connection, device } = useDevice()
  const { location, loading, error, refresh } = useLocation()
  const valid = validCoordinates(location.coordinates)
  return (
    <>
      <PageHeading
        title="Location"
        subtitle={<>{patient.name}’s last known location, with the details that matter.</>}
        action={
          <Badge tone={!valid || location.stale ? 'amber' : 'teal'}>
            <MapPin size={14} />
            {!valid
              ? loading
                ? 'Loading location'
                : error
                  ? 'Location retrieval error'
                  : device
                    ? 'Waiting for GPS fix'
                    : 'GPS unavailable'
              : location.stale
                ? 'Stale GPS fix'
                : sampleMode
                  ? 'Sample GPS fix'
                  : 'Recent GPS fix'}
          </Badge>
        }
      />
      <div className="location-refresh">
        <button className="button secondary" onClick={refresh} disabled={loading}>
          Refresh location
        </button>
        <span>Checks uploaded GPS records; does not request a new hardware fix.</span>
      </div>
      {loading && (
        <p role="status">
          Checking uploaded location?{valid ? ' Last recorded fix remains below.' : ''}
        </p>
      )}
      {error && (
        <p role="alert">
          {error}
          {valid ? ' Showing the last retrieved fix.' : ' No location can be confirmed.'}
        </p>
      )}
      <div className="location-layout">
        <section className="card map-card">
          <LocationMap location={location} loading={loading} retrievalError={!!error} />
          <div className="location-patient">
            <Avatar />
            <div>
              <h2>{patient.name}’s location</h2>
              <p>
                <MapPin size={15} />
                {valid
                  ? `${sampleMode ? 'Sample' : 'Wearable-reported'} location`
                  : 'Waiting for a valid location'}
              </p>
              <small>Last GPS fix · {stamp(location.time)}</small>
            </div>
            {valid && (
              <a
                className="button primary"
                target="_blank"
                rel="noopener noreferrer"
                href={`https://www.google.com/maps/search/?api=1&query=${location.coordinates![0]},${location.coordinates![1]}`}
              >
                Open in Maps
                <ExternalLink size={17} />
              </a>
            )}
          </div>
          <div className="map-device">
            <DeviceCard compact />
          </div>
        </section>
        <aside className="location-aside">
          <section className="card location-details">
            <SectionTitle title="Location details" icon={<Navigation size={21} />} />
            <div className="detail-item">
              <MapPin size={19} />
              <div>
                <span>Displayed coordinates</span>
                <strong>{valid ? coordinateLabel(location.coordinates!) : 'Unavailable'}</strong>
                <small>
                  {sampleMode ? 'Fictional sample location' : 'Reported by the paired wearable'}
                </small>
              </div>
            </div>
            <div className="detail-item">
              <Timer size={19} />
              <div>
                <span>Last GPS fix</span>
                <strong>{stamp(location.time)}</strong>
                <small>
                  {!valid
                    ? 'No valid GPS coordinates'
                    : location.stale
                      ? sampleMode
                        ? '3 hours before the sample clock · Stale'
                        : 'Older than 15 minutes · Stale'
                      : sampleMode
                        ? '2 minutes before the sample clock'
                        : 'Recent wearable fix'}
                </small>
              </div>
            </div>
            <div className="detail-item">
              {scenario === 'offline' ? <WifiOff size={19} /> : <ShieldCheck size={19} />}
              <div>
                <span>Wearable status</span>
                <strong>
                  {sampleMode
                    ? `${scenario === 'offline' ? 'Offline' : 'Connected'} · Demo`
                    : connection === 'online'
                      ? 'Connected'
                      : connection === 'offline'
                        ? 'Offline'
                        : 'Awaiting wearable'}
                </strong>
                <small>Connection does not confirm GPS freshness</small>
              </div>
            </div>
          </section>
          <section className="location-info">
            <span className="icon-tile">
              <ShieldCheck size={23} />
            </span>
            <h3>A location is a moment in time</h3>
            <p>
              {!valid
                ? error
                  ? 'Location retrieval failed. No position has been assumed.'
                  : loading
                    ? 'Checking for an uploaded GPS fix. No position has been assumed.'
                    : 'No valid GPS fix is available from the wearable. No position has been assumed.'
                : location.stale
                  ? 'This fix is stale. The patient may have moved since it was recorded.'
                  : sampleMode
                    ? 'This is a sample location from the displayed GPS-fix time. It does not track a real person.'
                    : 'This position was reported by the paired wearable at the displayed GPS-fix time.'}
            </p>
            <p>Always check when a location was recorded.</p>
          </section>
        </aside>
      </div>
    </>
  )
}
