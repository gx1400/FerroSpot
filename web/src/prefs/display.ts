// Display settings (#178, docs/ux.md "Display settings"): how this browser
// shows things. Stored in localStorage under one key, never on the hotspot.
// The theme keeps its own key (`theme.ts`, read before the first paint) and
// is offered in the same sheet.
import { useCallback } from 'react'
import { clock, logClock } from '../format.ts'
import { STATION_LOOKUP_FALLBACK, type LookupSite } from '../lookup.ts'
import { createPref, oneOf, parseJsonPref, serializeJsonPref, usePref, type PrefStorage } from './store.ts'

export type ClockPref = '24h' | '12h'
/** Which time zone times are shown in: this device's, or UTC (#28; hams
 * often log in UTC, docs/ux.md "Requirements found" 4). */
export type ZonePref = 'local' | 'utc'
export type UnitsPref = 'metric' | 'us' | 'both'
export type WindowPref = '1h' | '24h' | '7d' | 'all'
export type RowsPref = 'auto' | 5 | 8 | 12 | 20
/** Help text: `detailed` opens each *How this works* disclosure, `brief`
 * keeps them closed. Generic; only link control reads it so far
 * (docs/ux.md → Display settings). */
export type HelpPref = 'detailed' | 'brief'
/** Where this browser's callsign lookup links go: a site, `off`, or
 * `station`, the station default from Settings → Station (`[web] lookup`,
 * #304). `station` is the default, so it is never stored: a browser follows
 * the station until it picks its own, and *Reset to defaults* follows it
 * again. */
export type LookupPref = LookupSite | 'station'

export interface DisplayPrefs {
  clock: ClockPref
  zone: ZonePref
  /** Distances (the station map): kilometres, miles or both. */
  units: UnitsPref
  /** How far back history goes: the Activity page now, the station map and
   * messages once they land. */
  window: WindowPref
  /** Calls on the dashboard's Activity card. */
  rows: RowsPref
  /** Voice calls shorter than this many seconds are kerchunks (key-ups),
   * hidden from the card and, by default, the Activity page; 0 = off. */
  kerchunkS: number
  /** Where callsign lookup links go, or off (#297); `station` follows the
   * station default (#304). */
  lookup: LookupPref
  /** Help text: disclosures closed (`brief`, the default since #509) or
   * open (`detailed`). */
  help: HelpPref
}

export const DISPLAY_KEY = 'ferrospot.display'

/** Cygnet's m17-web threshold: a key-up to check the repeater, not a call. */
export const KERCHUNK_DEFAULT_S = 1.5

export const DISPLAY_DEFAULTS: DisplayPrefs = {
  clock: '24h',
  zone: 'local',
  units: 'metric',
  window: '24h',
  rows: 'auto',
  kerchunkS: KERCHUNK_DEFAULT_S,
  lookup: 'station',
  help: 'brief',
}

// The choices; the sheet (DisplaySettings.tsx) words them from the
// catalogue (`display.*`, #572).
export const CLOCKS: readonly ClockPref[] = ['24h', '12h']
export const ZONES: readonly ZonePref[] = ['local', 'utc']
export const UNITS: readonly UnitsPref[] = ['metric', 'us', 'both']
export const WINDOWS: readonly [WindowPref, string, number][] = [
  ['1h', 'Last hour', 3_600_000],
  ['24h', 'Last 24 hours', 86_400_000],
  ['7d', 'Last 7 days', 7 * 86_400_000],
  ['all', 'Everything kept', Infinity],
]
export const ROWS: readonly RowsPref[] = ['auto', 5, 8, 12, 20]
export const KERCHUNKS: readonly number[] = [0, 1, 1.5, 2, 3]
/** The sites by their own names, never translated (the sheet words *Off*). */
export const LOOKUPS: readonly [LookupSite, string][] = [
  ['qrz', 'QRZ.com'],
  ['hamqth', 'HamQTH'],
  ['radioid', 'RadioID.net'],
  ['off', 'Off'],
]

/** Where lookup links go for `pref`: the browser's own choice, else the
 * station default `station` (from the status), else QRZ.com while the
 * hotspot hasn't said. */
export const lookupSite = (pref: LookupPref, station: LookupSite | undefined): LookupSite =>
  pref === 'station' ? (station ?? STATION_LOOKUP_FALLBACK) : pref

export const HELPS: readonly HelpPref[] = ['detailed', 'brief']

const first = <V>(list: readonly (readonly [V, ...unknown[]])[]) => list.map(([v]) => v)

const FIELDS = {
  clock: oneOf(CLOCKS),
  zone: oneOf(ZONES),
  units: oneOf(UNITS),
  window: oneOf(first(WINDOWS)),
  rows: oneOf(ROWS),
  kerchunkS: oneOf(KERCHUNKS),
  lookup: oneOf(first(LOOKUPS)),
  help: oneOf(HELPS),
}

export const parseDisplayPrefs = (stored: string | null): DisplayPrefs =>
  parseJsonPref(stored, DISPLAY_DEFAULTS, FIELDS)

export const serializeDisplayPrefs = (p: DisplayPrefs): string | null => serializeJsonPref(p, DISPLAY_DEFAULTS)

/** The display settings pref, for `storage` (tests) or this page's. */
export const createDisplayPref = (storage?: () => PrefStorage) =>
  createPref({ key: DISPLAY_KEY, parse: parseDisplayPrefs, serialize: serializeDisplayPrefs, storage })

export const displayPref = createDisplayPref()

/** The display settings and a setter for some of them. */
export function useDisplayPrefs(): [DisplayPrefs, (patch: Partial<DisplayPrefs>) => void] {
  const [prefs, set] = usePref(displayPref)
  const update = useCallback((patch: Partial<DisplayPrefs>) => set({ ...displayPref.get(), ...patch }), [set])
  return [prefs, update]
}

/** `clock()` in the chosen 12- or 24-hour style and time zone. */
export function useClock(): (iso: string) => string {
  const [{ clock: style, zone }] = useDisplayPrefs()
  return useCallback((iso: string) => clock(iso, style === '12h', zone === 'utc'), [style, zone])
}

/** `logClock()` in the chosen style and time zone, and whether that is UTC. */
export function useLogClock(): [(t: number) => string, boolean] {
  const [{ clock: style, zone }] = useDisplayPrefs()
  const utc = zone === 'utc'
  return [useCallback((t: number) => logClock(t, style === '12h', utc), [style, utc]), utc]
}

/** How long the history window is, in ms (`Infinity` for everything kept). */
export const windowMs = (w: WindowPref): number => WINDOWS.find(([id]) => id === w)![2]

/** Calls on the Activity card for a layout variant. */
export function cardRows(rows: RowsPref, variant: 'full' | 'compact'): number {
  const auto = variant === 'compact' ? 6 : 8
  return rows === 'auto' ? auto : rows
}

/** "1.5 s" for a threshold, as the filters word it. */
export const thresholdText = (s: number) => `${s} s`

const KM_PER_MI = 1.609344

/** A distance in the chosen units: `12 km`, `7.5 mi`, `12 km (7.5 mi)`.
 * One decimal below 10, whole numbers above. */
export function distance(km: number, units: UnitsPref): string {
  if (!Number.isFinite(km) || km < 0) return ''
  const fmt = (n: number, unit: string) => `${n < 10 ? n.toFixed(1) : Math.round(n)} ${unit}`
  const metric = fmt(km, 'km')
  const us = fmt(km / KM_PER_MI, 'mi')
  return units === 'metric' ? metric : units === 'us' ? us : `${metric} (${us})`
}
