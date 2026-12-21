// The station's DMR IDs against RadioID's database (#441). The hotspot
// checks them against its own copy (`dmrid/check.rs`), so the browser never
// downloads the database; the snapshot's `station.radioid` says what it found,
// for the signed-in owner only (decision 53).
import type { IdCheck, IdResult, StationSettings } from './feed.ts'
import { t } from './i18n/index.ts'
import type { Status } from './status.ts'

/** The ID RadioID lists for a login ID: a 7-digit ID as it is, a 9-digit one
 * without its two-digit ESSID; the server checks no other (`radioid_base`). */
export function radioidBase(id: number): number | undefined {
  if (id >= 1_000_000 && id <= 9_999_999) return id
  if (id >= 100_000_000 && id <= 999_999_999) return Math.floor(id / 100)
  return undefined
}

/** What RadioID says is wrong with one ID, or `undefined` when it lists the
 * ID for the station's callsign. */
export function idProblem(r: IdResult, check: IdCheck): string | undefined {
  if (r.result === 'ok') return undefined
  const id = String(r.id)
  return r.result === 'other'
    ? t('settings.station.idListedOther', { id, listed: r.listed ?? '', callsign: check.callsign })
    : t('settings.station.idMissing', { id })
}

/** System health's DMR ID row, only while RadioID disagrees: label, status,
 * test id. */
export function stationIdRows(station: StationSettings | undefined): [string, Status, string][] {
  const check = station?.radioid
  const bad = check?.ids.filter((r) => r.result !== 'ok') ?? []
  if (!check || bad.length === 0) return []
  const detail = bad
    .map((r) => {
      const problem = idProblem(r, check)!
      return r.network ? t('settings.station.idOnNetwork', { network: r.network, problem }) : problem
    })
    .join(' ')
  const missing = bad.some((r) => r.result === 'missing')
  const text = t(missing ? 'settings.station.idHealthMissing' : 'settings.station.idHealthOther')
  return [[t('settings.station.idHealth'), { tone: 'warn', text, detail }, 'station-id']]
}

/** The check's word on a DMR ID field, the station's or a network's own,
 * while the draft still holds the ID and callsign that were checked. Edited,
 * the field says nothing until the new config is applied and checked. The
 * server checks each base ID once and names the first login with it (the
 * station before any network), so a field finds its result by base ID alone:
 * BM on `310000001` with the station on `3100000` is the station's result,
 * and refused for the same reason. */
export function fieldProblem(check: IdCheck | undefined, id: unknown, callsign: unknown): string | undefined {
  if (!check || typeof id !== 'number' || callsign !== check.callsign) return undefined
  const base = radioidBase(id)
  const r = check.ids.find((r) => r.id === base)
  return r && idProblem(r, check)
}
