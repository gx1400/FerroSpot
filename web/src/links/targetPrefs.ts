// The browse view's starting points (#424): each mode's *Favourites* (starred
// targets) and *Recent* (targets linked to, the newest first), kept per
// browser in localStorage like the display settings (prefs/store.ts), never
// on the hotspot. Stored as target keys (`links/targets.ts`), so a name the
// stream reports in another case is still the same target.
import { createPref, usePref, type Pref, type PrefStorage } from '../prefs/store.ts'

/** Most targets remembered as recent; older ones drop off. */
export const MAX_RECENT = 12
/** Most favourites: far more than anyone stars, a bound on what is read. */
export const MAX_FAVOURITES = 200
/** Longest key kept: a YSF name is 16 characters, an FCS room 8. */
export const MAX_KEY_LENGTH = 64

const KEY_RE = /^[^\p{Cc}]+$/u

/** A stored list: strings of 1 to 64 characters with no control
 * characters, each once, at most `max`. Anything else is dropped, and a
 * value that isn't a list is empty. */
export function parseKeys(stored: string | null, max: number): string[] {
  if (stored === null) return []
  let data: unknown
  try {
    data = JSON.parse(stored)
  } catch {
    return []
  }
  if (!Array.isArray(data)) return []
  const out: string[] = []
  for (const v of data) {
    if (typeof v !== 'string' || v.length > MAX_KEY_LENGTH || !KEY_RE.test(v) || out.includes(v)) continue
    out.push(v)
    if (out.length === max) break
  }
  return out
}

const serializeKeys = (keys: readonly string[]) => (keys.length === 0 ? null : JSON.stringify(keys))

type Kind = 'favourites' | 'recent'
const prefs = new Map<string, Pref<string[]>>()

/** The pref for `mode`'s `kind`, `ferrospot.links.<mode>.<kind>`. */
export function targetPref(mode: string, kind: Kind, storage?: () => PrefStorage): Pref<string[]> {
  const key = `ferrospot.links.${mode}.${kind}`
  let pref = prefs.get(key)
  if (!pref) {
    const max = kind === 'recent' ? MAX_RECENT : MAX_FAVOURITES
    pref = createPref<string[]>({ key, parse: (s) => parseKeys(s, max), serialize: serializeKeys, storage })
    prefs.set(key, pref)
  }
  return pref
}

/** Forget the prefs made so far (tests). */
export function resetTargetPrefs(): void {
  prefs.clear()
}

/** `key` first in `keys`, which keeps at most `max`. */
export const withRecent = (keys: readonly string[], key: string, max = MAX_RECENT): string[] =>
  [key, ...keys.filter((k) => k !== key)].slice(0, max)

/** `keys` with `key` added (at the end) or taken out. */
export const toggled = (keys: readonly string[], key: string): string[] =>
  keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key].slice(-MAX_FAVOURITES)

/** Remember that `mode` linked to the target with `key`. */
export function addRecent(mode: string, key: string): void {
  if (key === '' || key.length > MAX_KEY_LENGTH || !KEY_RE.test(key)) return
  const pref = targetPref(mode, 'recent')
  const now = pref.get()
  if (now[0] !== key) pref.set(withRecent(now, key))
}

/** `mode`'s favourites and recent targets, and a way to star one. */
export function useTargetMarks(mode: string): {
  favourites: string[]
  recent: string[]
  toggleFavourite: (key: string) => void
} {
  const [favourites, setFavourites] = usePref(targetPref(mode, 'favourites'))
  const [recent] = usePref(targetPref(mode, 'recent'))
  return { favourites, recent, toggleFavourite: (key) => setFavourites(toggled(favourites, key)) }
}
