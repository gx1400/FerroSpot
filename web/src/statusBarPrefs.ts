// Which status bar pills this browser shows (#186, docs/ux.md "Status bar").
// A display preference, so it lives in localStorage on this device: no server
// state, no auth scope. All pills are on by default.
import { useSyncExternalStore } from 'react'
import type { DeviceClass } from './deviceClass.ts'

export const STATUS_BAR_KEY = 'ferrospot.statusbar.hidden'

/** The pills a user can turn off, in the bar's order. Problems (the feed
 * pill) always show. */
export const PILL_IDS = ['live', 'host', 'freq', 'modem', 'dmr', 'ysf'] as const
export type PillId = (typeof PILL_IDS)[number]

export const PILL_NAMES: Record<PillId, string> = {
  live: 'Live connection',
  host: 'Hotspot name',
  freq: 'Frequency',
  modem: 'Modem',
  dmr: 'DMR (network, colour code, talkgroups)',
  ysf: 'YSF (room)',
}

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

const isPill = (v: unknown): v is PillId => (PILL_IDS as readonly unknown[]).includes(v)

/** The hidden pills saved on this device; anything unreadable counts as none. */
export function loadHidden(storage: Pick<Storage, 'getItem'>): ReadonlySet<PillId> {
  try {
    const raw: unknown = JSON.parse(storage.getItem(STATUS_BAR_KEY) ?? '[]')
    return new Set(Array.isArray(raw) ? raw.filter(isPill) : [])
  } catch {
    return new Set()
  }
}

export function saveHidden(
  storage: Pick<Storage, 'setItem' | 'removeItem'>,
  hidden: ReadonlySet<PillId>,
) {
  try {
    if (hidden.size === 0) storage.removeItem(STATUS_BAR_KEY)
    else storage.setItem(STATUS_BAR_KEY, JSON.stringify(PILL_IDS.filter((id) => hidden.has(id))))
  } catch {
    // Not remembered; the choice still applies to this page.
  }
}

// One shared copy for the page, so every reader updates at once; the
// `storage` event brings in changes from other tabs.
let current: ReadonlySet<PillId> | undefined
const listeners = new Set<() => void>()

const storage = (): Storage | undefined => {
  try {
    return window.localStorage
  } catch {
    return undefined
  }
}

function get(): ReadonlySet<PillId> {
  current ??= storage() ? loadHidden(storage()!) : new Set()
  return current
}

function onStorage(e: StorageEvent) {
  if (e.key !== null && e.key !== STATUS_BAR_KEY) return
  current = undefined
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener('storage', onStorage)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) window.removeEventListener('storage', onStorage)
  }
}

/** Show or hide one pill on this device, at once. */
export function setPillShown(id: PillId, shown: boolean) {
  const next = new Set(get())
  if (shown) next.delete(id)
  else next.add(id)
  current = next
  const s = storage()
  if (s) saveHidden(s, next)
  listeners.forEach((l) => l())
}

/** Show every pill again. */
export function resetPills() {
  current = new Set()
  const s = storage()
  if (s) saveHidden(s, current)
  listeners.forEach((l) => l())
}

/** The pills hidden on this device. */
export function useHiddenPills(): ReadonlySet<PillId> {
  return useSyncExternalStore(subscribe, get)
}

/** For tests: forget the cached copy. */
export function resetPillCache() {
  current = undefined
}
