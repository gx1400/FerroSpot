// Display settings (#178): defaults, validation, storage, and the helpers
// the screens use.
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  cardRows,
  createDisplayPref,
  DISPLAY_DEFAULTS,
  DISPLAY_KEY,
  displayPref,
  distance,
  KERCHUNK_DEFAULT_S,
  parseDisplayPrefs,
  useLogClock,
  serializeDisplayPrefs,
  thresholdText,
  useClock,
  useDisplayPrefs,
  lookupSite,
  windowMs,
} from './display.ts'

afterEach(() => {
  act(() => displayPref.set(DISPLAY_DEFAULTS))
  window.localStorage.clear()
})

describe('display prefs', () => {
  it('defaults to a 24-hour clock, metric units, 24 hours of history, 1.5 s kerchunks and the station lookup default', () => {
    expect(parseDisplayPrefs(null)).toEqual({
      clock: '24h',
      zone: 'local',
      units: 'metric',
      window: '24h',
      rows: 'auto',
      kerchunkS: 1.5,
      lookup: 'station',
      help: 'brief',
    })
    // Brief by default (#509 addendum A1): a browser that never chose keeps
    // How this works closed; one that picks Detailed has it stored.
    expect(parseDisplayPrefs(JSON.stringify({ help: 'detailed' })).help).toBe('detailed')
    expect(parseDisplayPrefs(JSON.stringify({ help: 'loud' })).help).toBe('brief')
    expect(serializeDisplayPrefs({ ...DISPLAY_DEFAULTS, help: 'detailed' })).toBe('{"help":"detailed"}')
    expect(serializeDisplayPrefs({ ...DISPLAY_DEFAULTS, help: 'brief' })).toBeNull()
    // The Satellites card's old setting is a layout matter now (dashboard/migrate.ts).
    expect(parseDisplayPrefs(JSON.stringify({ satellites: 'hidden' }))).not.toHaveProperty('satellites')
    expect(KERCHUNK_DEFAULT_S).toBe(1.5)
  })

  it('keeps valid stored fields and drops invalid ones', () => {
    const stored = JSON.stringify({ clock: '12h', units: 'parsecs', window: '7d', rows: 12, kerchunkS: 99 })
    expect(parseDisplayPrefs(stored)).toEqual({ ...DISPLAY_DEFAULTS, clock: '12h', window: '7d', rows: 12 })
    expect(parseDisplayPrefs(JSON.stringify({ rows: '12', kerchunkS: '1' }))).toEqual(DISPLAY_DEFAULTS)
    expect(parseDisplayPrefs(JSON.stringify({ lookup: 'off' }))).toEqual({ ...DISPLAY_DEFAULTS, lookup: 'off' })
    expect(parseDisplayPrefs(JSON.stringify({ lookup: 'evil.example' }))).toEqual(DISPLAY_DEFAULTS)
    expect(parseDisplayPrefs(JSON.stringify({ zone: 'utc' }))).toEqual({ ...DISPLAY_DEFAULTS, zone: 'utc' })
    expect(parseDisplayPrefs(JSON.stringify({ zone: 'Mars/Olympus' }))).toEqual(DISPLAY_DEFAULTS)
  })

  it('follows the station lookup default until the browser picks its own (#304)', () => {
    // Nothing stored, or a stored value from before #304 without `lookup`.
    expect(parseDisplayPrefs(JSON.stringify({ clock: '12h' })).lookup).toBe('station')
    expect(lookupSite('station', 'hamqth')).toBe('hamqth')
    expect(lookupSite('station', 'off')).toBe('off')
    // The hotspot hasn't said (yet): QRZ.com, `[web] lookup`'s default.
    expect(lookupSite('station', undefined)).toBe('qrz')
    // The browser's own choice wins, QRZ.com too, and is stored.
    expect(lookupSite('qrz', 'off')).toBe('qrz')
    expect(lookupSite('off', 'radioid')).toBe('off')
    expect(serializeDisplayPrefs({ ...DISPLAY_DEFAULTS, lookup: 'qrz' })).toBe('{"lookup":"qrz"}')
    expect(parseDisplayPrefs('{"lookup":"qrz"}').lookup).toBe('qrz')
    // Following the station is the default, so it is never stored.
    expect(serializeDisplayPrefs({ ...DISPLAY_DEFAULTS, lookup: 'station' })).toBeNull()
    expect(parseDisplayPrefs('{"lookup":"station"}').lookup).toBe('station')
  })

  it('stores only the changes, under one key', () => {
    expect(serializeDisplayPrefs(DISPLAY_DEFAULTS)).toBeNull()
    expect(serializeDisplayPrefs({ ...DISPLAY_DEFAULTS, kerchunkS: 0 })).toBe('{"kerchunkS":0}')
    const data = new Map<string, string>()
    const pref = createDisplayPref(() => ({
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    }))
    pref.set({ ...DISPLAY_DEFAULTS, units: 'both' })
    expect(data.get(DISPLAY_KEY)).toBe('{"units":"both"}')
  })

  it('updates some fields at a time through the hook, and formats the clock', () => {
    const { result } = renderHook(() => ({ prefs: useDisplayPrefs(), clock: useClock() }))
    const iso = '2026-12-19T15:04:05Z'
    expect(result.current.clock(iso)).not.toMatch(/[AP]M/i)
    act(() => result.current.prefs[1]({ clock: '12h' }))
    act(() => result.current.prefs[1]({ units: 'us' }))
    expect(result.current.prefs[0]).toEqual({ ...DISPLAY_DEFAULTS, clock: '12h', units: 'us' })
    expect(result.current.clock(iso)).toMatch(/[AP]M/i)
    expect(window.localStorage.getItem(DISPLAY_KEY)).toBe('{"clock":"12h","units":"us"}')
  })

  it('shows times in UTC when chosen (#28)', () => {
    window.localStorage.removeItem(DISPLAY_KEY)
    const { result } = renderHook(() => ({ prefs: useDisplayPrefs(), clock: useClock(), log: useLogClock() }))
    const iso = '2026-12-19T15:04:05.678Z'
    act(() => result.current.prefs[1]({ zone: 'utc' }))
    expect(result.current.clock(iso)).toBe('15:04:05')
    const [logClock, utc] = result.current.log
    expect(utc).toBe(true)
    expect(logClock(Date.parse(iso))).toBe('15:04:05.678')
    act(() => result.current.prefs[1]({ zone: 'local' }))
    expect(result.current.log[1]).toBe(false)
    window.localStorage.removeItem(DISPLAY_KEY)
  })
})

describe('helpers', () => {
  it('turns the history window into milliseconds', () => {
    expect(windowMs('1h')).toBe(3_600_000)
    expect(windowMs('24h')).toBe(86_400_000)
    expect(windowMs('7d')).toBe(604_800_000)
    expect(windowMs('all')).toBe(Infinity)
  })

  it('picks the card rows: 8, or 6 on phone pages, unless chosen', () => {
    expect(cardRows('auto', 'full')).toBe(8)
    expect(cardRows('auto', 'compact')).toBe(6)
    expect(cardRows(12, 'compact')).toBe(12)
  })

  it('words thresholds and distances', () => {
    expect(thresholdText(1.5)).toBe('1.5 s')
    expect(distance(5, 'metric')).toBe('5.0 km')
    expect(distance(42, 'metric')).toBe('42 km')
    expect(distance(42, 'us')).toBe('26 mi')
    expect(distance(12, 'both')).toBe('12 km (7.5 mi)')
    expect(distance(-1, 'metric')).toBe('')
    expect(distance(Number.NaN, 'us')).toBe('')
  })
})
