// The optional Satellites card (#284, decision 67): the fix, satellites used
// and visible, DOPs, position, locator and the clock offset, with a small
// sky plot drawn here as SVG (no chart library). Shown while the hotspot
// offers it (`[gps] sky_card`) and this browser's display settings keep it
// (prefs/display.ts `satellites`). Until the card catalogue (#296) it sits
// after the desktop grid's cards; the catalogue would list it instead.
import { memo, useId } from 'react'
import { t } from '../i18n/index.ts'
import { useDisplayPrefs } from '../prefs/display.ts'
import Pill from '../tiles/Pill.tsx'
import StatusChip from '../tiles/StatusChip.tsx'
import Tile from '../tiles/Tile.tsx'
import TileBoundary from '../tiles/TileBoundary.tsx'
import {
  clockStatus,
  dotRadius,
  fixName,
  fixPill,
  fixStatus,
  gnssName,
  plotPoint,
  positionText,
  useGps,
  useSkyCardOffered,
  type Gps,
  type Satellite,
} from './gps.ts'
import './gps.css'

const R = 60

function SkyPlot({ satellites }: { satellites: readonly Satellite[] }) {
  const id = useId()
  const used = satellites.filter((s) => s.used).length
  const label = t('gps.card.sky', { used, unused: satellites.length - used })
  return (
    <figure className="sky" data-testid="sky-plot">
      <svg viewBox={`${-R - 12} ${-R - 12} ${2 * R + 24} ${2 * R + 24}`} role="img" aria-labelledby={`${id}-cap`}>
        {/* Elevation rings at 0°, 30° and 60°, and the N–S and E–W lines. */}
        <g className="sky-grid" aria-hidden="true">
          {[1, 2 / 3, 1 / 3].map((f) => (
            <circle key={f} r={R * f} />
          ))}
          <line x1={0} y1={-R} x2={0} y2={R} />
          <line x1={-R} y1={0} x2={R} y2={0} />
        </g>
        <g className="sky-compass" aria-hidden="true">
          <text x={0} y={-R - 3}>
            {t('gps.card.compass.n')}
          </text>
          <text x={R + 6} y={3}>
            {t('gps.card.compass.e')}
          </text>
          <text x={0} y={R + 10}>
            {t('gps.card.compass.s')}
          </text>
          <text x={-R - 6} y={3}>
            {t('gps.card.compass.w')}
          </text>
        </g>
        <g aria-hidden="true">
          {satellites.map((s) => {
            const p = plotPoint(s.az, s.el, R)
            return (
              <circle
                key={`${s.gnss ?? ''}-${s.prn}`}
                cx={p.x}
                cy={p.y}
                r={dotRadius(s.snr)}
                className={s.used ? 'sat sat-used' : 'sat sat-unused'}
              />
            )
          })}
        </g>
      </svg>
      <figcaption id={`${id}-cap`} className="visually-hidden">
        {label}
      </figcaption>
      {/* Filled versus ring: shape, not only colour, says used or not. */}
      <ul className="sky-legend detail">
        <li>
          <svg viewBox="-6 -6 12 12" aria-hidden="true" className="legend-dot">
            <circle r={4} className="sat sat-used" />
          </svg>
          {t('gps.card.legendUsed')}
        </li>
        <li>
          <svg viewBox="-6 -6 12 12" aria-hidden="true" className="legend-dot">
            <circle r={4} className="sat sat-unused" />
          </svg>
          {t('gps.card.legendUnused')}
        </li>
        <li>{t('gps.card.legendSize')}</li>
      </ul>
    </figure>
  )
}

function SatelliteTable({ satellites }: { satellites: readonly Satellite[] }) {
  const sorted = [...satellites].sort((a, b) => Number(b.used) - Number(a.used) || b.el - a.el)
  const id = useId()
  return (
    <details className="sat-list">
      <summary id={`${id}-list`}>{t('gps.card.list')}</summary>
      {/* Scrolls sideways in a narrow card: named and reachable by keyboard. */}
      <div className="table-scroll" role="region" aria-labelledby={`${id}-list`} tabIndex={0} data-testid="sat-table-scroll">
        <table data-testid="sat-table">
          <thead>
            <tr>
              <th scope="col">{t('gps.card.prn')}</th>
              <th scope="col">{t('gps.card.system')}</th>
              <th scope="col">{t('gps.card.elevation')}</th>
              <th scope="col">{t('gps.card.azimuth')}</th>
              <th scope="col">{t('gps.card.snr')}</th>
              <th scope="col">{t('gps.card.used')}</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((s) => (
              <tr key={`${s.gnss ?? ''}-${s.prn}`}>
                <td className="mono">{s.prn}</td>
                <td>{gnssName(s.gnss)}</td>
                <td>{t('gps.card.degrees', { value: String(s.el) })}</td>
                <td>{t('gps.card.degrees', { value: String(s.az) })}</td>
                <td>{s.snr === undefined ? '' : t('gps.card.dbhz', { value: String(s.snr) })}</td>
                <td>{s.used ? t('gps.card.yes') : t('gps.card.no')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

/** The position line: exact for signed-in users, else what the hotspot's
 * `location_precision` lets a visitor see. */
function position(gps: Gps): string {
  const f = gps.fix
  if (f?.lat !== undefined && f.lon !== undefined) return positionText(f.lat, f.lon)
  const loc = gps.location
  if (!loc) return t('gps.card.positionHidden')
  if (gps.precision === 'exact' || loc.locator === undefined) return positionText(loc.lat, loc.lon)
  return t('gps.card.positionGrid', { locator: loc.locator })
}

const dop = (n: number | undefined) => (n === undefined ? '—' : n.toFixed(1))

export function SatellitesCard({ gps, folded, toggle }: { gps: Gps; folded: boolean; toggle: () => void }) {
  const f = gps.fix
  const status = fixStatus(gps)
  const pill = fixPill(gps)
  const clock = clockStatus(gps)
  const sats = gps.satellites ?? []
  return (
    <Tile
      id="satellites"
      title={t('gps.card.title')}
      testId="satellites"
      collapse={{ collapsed: folded, toggle }}
      actions={<StatusChip tone={status.tone} text={status.text} testId="satellites-fix" />}
      summary={<Pill tone={pill.tone} text={pill.text} values={pill.values} state={pill.state} testId="satellites-pill" />}
    >
      {!gps.connection || gps.connection.state === 'connecting' ? (
        <p className="empty">{t('gps.card.waiting')}</p>
      ) : (
        <div className="sky-card">
          {sats.length > 0 ? <SkyPlot satellites={sats} /> : <p className="empty sky-empty">{t('gps.card.noSky')}</p>}
          <dl className="facts">
            <div className="fact">
              <dt>{t('gps.card.fix')}</dt>
              <dd data-testid="sat-fix">{f ? fixName(f.mode) : fixName('none')}</dd>
            </div>
            <div className="fact">
              <dt>{t('gps.card.satellites')}</dt>
              <dd data-testid="sat-count">{t('gps.card.satellitesValue', { used: f?.used ?? 0, visible: f?.visible ?? 0 })}</dd>
            </div>
            <div className="fact">
              <dt>{t('gps.card.dop')}</dt>
              <dd className="mono" data-testid="sat-dop">
                {dop(f?.hdop)} / {dop(f?.pdop)}
              </dd>
            </div>
            {gps.location?.locator && (
              <div className="fact">
                <dt>{t('gps.card.locator')}</dt>
                <dd className="mono" data-testid="sat-locator">
                  {gps.location.locator}
                </dd>
              </div>
            )}
            <div className="fact" data-fact="position">
              <dt>{t('gps.card.position')}</dt>
              <dd data-testid="sat-position" className="mono">
                <bdi>{position(gps)}</bdi>
              </dd>
            </div>
            <div className="fact" data-fact="clock">
              <dt>{t('gps.card.clock')}</dt>
              <dd data-testid="sat-clock">
                <StatusChip tone={clock.tone} text={clock.text} />
                {clock.detail && <span className="detail">{clock.detail}</span>}
              </dd>
            </div>
          </dl>
          {sats.length > 0 && <SatelliteTable satellites={sats} />}
        </div>
      )}
    </Tile>
  )
}

/** The card with its data, or nothing while the hotspot doesn't offer it or
 * this browser hides it. Renders only for `gps` changes. */
function LiveSatellites() {
  const offered = useSkyCardOffered()
  const [prefs, update] = useDisplayPrefs()
  const gps = useGps()
  if (!offered || prefs.satellites === 'hidden' || !gps) return null
  const folded = prefs.satellites === 'folded'
  return (
    <div className="card-slot slot-satellites" data-card="satellites">
      <TileBoundary title={t('gps.card.title')} resetKey={gps}>
        <SatellitesCard gps={gps} folded={folded} toggle={() => update({ satellites: folded ? 'shown' : 'folded' })} />
      </TileBoundary>
    </div>
  )
}

export default memo(LiveSatellites)
