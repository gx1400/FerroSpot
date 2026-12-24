// The Satellites card's old display setting (#284: Open, Folded or Hidden,
// in `ferrospot.display`) becomes the card's place in the layout once the
// card joins it (#296 part B): Hidden hides it in the desktop layout and the
// phone and tablet pages (the pager honoured it too, decision 81), Folded
// folds it. The setting is then dropped. Runs once per browser: after it the
// field is gone. A layout only taken from the station default (owner
// `@default`) becomes this browser's own when the migration changes it, so
// the default doesn't replace it on the same load. Signed in, the account's
// layout saved on the hotspot wins over the migrated one (accepted in the
// #371 review).
import { DISPLAY_KEY } from '../prefs/display.ts'
import { cardPref, toggled } from './collapse.ts'
import { hidePaged, loadLayout, loadPaged, saveLayout, savePaged, type PagedDevice } from './layout.ts'
import { DEFAULT_OWNER, OWNER_KEY } from './layoutSync.ts'

type Storage_ = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function migrateSatellitesPref(storage: Storage_ = window.localStorage, cards = cardPref): void {
  let data: unknown
  try {
    const raw = storage.getItem(DISPLAY_KEY)
    if (raw === null) return
    data = JSON.parse(raw)
  } catch {
    return
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data) || !Object.hasOwn(data, 'satellites')) return
  const { satellites, ...rest } = data as Record<string, unknown>
  let changed = false
  if (satellites === 'hidden') {
    const layout = loadLayout(storage)
    if (!layout.hidden.includes('satellites')) {
      saveLayout(storage, { ...layout, hidden: [...layout.hidden, 'satellites'] })
      changed = true
    }
    for (const device of ['phone', 'tablet'] as const satisfies readonly PagedDevice[]) {
      const paged = loadPaged(storage, device)
      if (paged.hidden.includes('satellites')) continue
      savePaged(storage, device, hidePaged(paged, 'satellites', device))
      changed = true
    }
  } else if (satellites === 'folded') {
    const prefs = cards.get()
    cards.set({ ...prefs, collapsed: toggled(prefs.collapsed, 'satellites', true) })
    changed = true
  }
  try {
    if (changed && storage.getItem(OWNER_KEY) === DEFAULT_OWNER) storage.removeItem(OWNER_KEY)
    if (Object.keys(rest).length === 0) storage.removeItem(DISPLAY_KEY)
    else storage.setItem(DISPLAY_KEY, JSON.stringify(rest))
  } catch {
    // Not remembered: it runs again next time, to the same effect.
  }
}
