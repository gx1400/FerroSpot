// Which status bar pills this browser shows (#186, docs/ux.md "Status bar").
// A display preference (prefs/store.ts): kept in localStorage on this device,
// no server state, no auth scope, edited in the display settings sheet. All
// pills are on by default.
import { useMemo, useSyncExternalStore } from 'react'
import type { DeviceClass } from './deviceClass.ts'
import type { MessageKey } from './i18n/index.ts'
import { createPref, usePref, type PrefStorage } from './prefs/store.ts'

export const STATUS_BAR_KEY = 'ferrospot.statusbar.hidden'

/** The pills a user can turn off, in the bar's order. Problems (the feed
 * pill, the lost-contact banner) always show. */
export const PILL_IDS = ['live', 'host', 'freq', 'modem', 'dstar', 'dmr', 'ysf', 'm17'] as const
export type PillId = (typeof PILL_IDS)[number]

/** Each pill's name in Display settings, as a catalogue key. */
export const PILL_NAMES = {
  live: 'display.pill.live',
  host: 'display.pill.host',
  freq: 'display.pill.freq',
  modem: 'display.pill.modem',
  dstar: 'statusBar.pillName.dstar',
  dmr: 'display.pill.dmr',
  ysf: 'display.pill.ysf',
  m17: 'statusBar.pillName.m17',
} as const satisfies Record<PillId, MessageKey>

/** Pills shown in the bar itself at each size; the rest fold into the
 * health pill's `+N` and its sheet (phones: never sideways scrolling). */
export const IN_BAR: Record<DeviceClass, ReadonlySet<PillId>> = {
  phone: new Set(['live', 'host']),
  tablet: new Set(['live', 'host', 'freq']),
  desktop: new Set(PILL_IDS),
}

/** How many of the `present` pills fold into `+N` on `device`. */
export const foldedCount = (present: readonly PillId[], device: DeviceClass): number =>
  present.filter((id) => !IN_BAR[device].has(id)).length

/** The pills in the bar on `device` that fold by measurement when the bar
 * is too narrow for them (#324): the last first. Live and the host pill
 * stay (the host shrinks with an ellipsis instead). */
export const foldOrder = (present: readonly PillId[], device: DeviceClass): PillId[] =>
  present.filter((id) => id !== 'host' && id !== 'live' && IN_BAR[device].has(id)).reverse()

/** The full bar (every pill in a row) needs this much: from 1024 px the
 * sidebar takes 220 px, so 1024-1279 px lays the bar out as on a tablet. */
export const FULL_BAR_QUERY = '(min-width: 1280px)'

/** The status bar's size class: the page's, except that a desktop narrower
 * than `FULL_BAR_QUERY` gets the tablet bar. */
export const barClass = (device: DeviceClass, full: boolean): DeviceClass =>
  device === 'desktop' && !full ? 'tablet' : device

const hasMatchMedia = () => typeof window.matchMedia === 'function'

function subscribeFull(onChange: () => void): () => void {
  if (!hasMatchMedia()) return () => {}
  const list = window.matchMedia(FULL_BAR_QUERY)
  list.addEventListener('change', onChange)
  return () => list.removeEventListener('change', onChange)
}

/** Without `matchMedia` (old browsers, tests) the full bar is used. */
const getFull = () => !hasMatchMedia() || window.matchMedia(FULL_BAR_QUERY).matches

/** Whether the window is wide enough for the full bar. */
export const useFullBar = (): boolean => useSyncExternalStore(subscribeFull, getFull)

const isPill = (v: unknown): v is PillId => (PILL_IDS as readonly unknown[]).includes(v)

/** `ids` in the bar's order, without repeats. */
const inBarOrder = (ids: Iterable<unknown>): readonly PillId[] => {
  const set = new Set(ids)
  return PILL_IDS.filter((id) => set.has(id))
}

/** The stored list (a JSON array of pill ids); anything unreadable or
 * unknown counts as nothing hidden. */
export function parseHidden(stored: string | null): readonly PillId[] {
  if (stored === null) return []
  try {
    const raw: unknown = JSON.parse(stored)
    return Array.isArray(raw) ? inBarOrder(raw.filter(isPill)) : []
  } catch {
    return []
  }
}

/** What to store: the hidden pills in bar order, or nothing (remove the
 * key) when every pill shows. */
export const serializeHidden = (hidden: readonly PillId[]): string | null =>
  hidden.length === 0 ? null : JSON.stringify(inBarOrder(hidden))

/** The hidden-pills pref, for `storage` (tests) or this page's. */
export const createStatusBarPref = (storage?: () => PrefStorage) =>
  createPref({ key: STATUS_BAR_KEY, parse: parseHidden, serialize: serializeHidden, storage })

export const statusBarPref = createStatusBarPref()

/** Show or hide one pill on this device, at once. */
export function setPillShown(id: PillId, shown: boolean) {
  const current = statusBarPref.get()
  statusBarPref.set(inBarOrder(shown ? current.filter((p) => p !== id) : [...current, id]))
}

/** Show every pill again. */
export const resetPills = () => statusBarPref.set([])

/** The pills hidden on this device; re-renders when that changes here or
 * in another tab. */
export function useHiddenPills(): ReadonlySet<PillId> {
  const [hidden] = usePref(statusBarPref)
  return useMemo(() => new Set(hidden), [hidden])
}
