// A DMR network's login on Settings → Network logins (#622): the hotspot
// suffix (ESSID) a network adds to the station's DMR ID, or a login ID of
// its own. The config holds `essid` (1 to 99, the login is worked out when
// the INI is rendered) or `id` (the whole login, kept as stored). A stored
// `id` of the station ID plus 01–99 opens as that suffix, and is replaced
// by `essid` only when the user changes the suffix. Drawn by LoginId.tsx;
// the review's row is `loginRows` (words.ts).
import { isBrandMeister } from '../../dashboard/tiles.ts'
import { t } from '../../i18n/index.ts'
import { getIn } from '../model.ts'
import { isTable, type Doc } from '../toml.ts'

/** The select's choice: no suffix, a suffix 1 to 99, or a login of its own. */
export type LoginChoice = 'none' | 'custom' | number

/** The station's DMR ID in the draft, when it is one a login builds on: 7
 * digits, or 6 for a repeater (which takes no suffix). */
export interface Base {
  id: number
  repeater: boolean
}

export function stationBase(doc: Doc): Base | undefined {
  const id = getIn(doc, ['station', 'dmr_id'])
  if (typeof id !== 'number' || !Number.isInteger(id)) return undefined
  if (id >= 1_000_000 && id <= 9_999_999) return { id, repeater: false }
  if (id >= 100_000 && id <= 999_999) return { id, repeater: true }
  return undefined
}

/** The choice a network entry opens with. */
export function loginChoice(entry: Doc, base: Base | undefined): LoginChoice {
  if (typeof entry.essid === 'number') return entry.essid
  if (entry.id === undefined) return 'none'
  const n = typeof entry.id === 'number' && base && !base.repeater ? entry.id - base.id * 100 : 0
  return Number.isInteger(n) && n >= 1 && n <= 99 ? n : 'custom'
}

/** The ID the network logs in with, as the INI would get it. */
export function loginOf(entry: Doc, base: Base | undefined): number | undefined {
  const c = loginChoice(entry, base)
  if (c === 'custom') return typeof entry.id === 'number' ? entry.id : undefined
  if (!base) return undefined
  return c === 'none' ? base.id : base.id * 100 + c
}

/** The entry with `choice` made. Back to the saved choice, the saved fields
 * come back, so nothing shows as changed; *Other login ID…* starts from the
 * login the network has now. */
export function withLogin(entry: Doc, saved: unknown, base: Base | undefined, choice: LoginChoice): Doc {
  const next: Doc = { ...entry }
  delete next.id
  delete next.essid
  if (isTable(saved) && loginChoice(saved, base) === choice) {
    if (saved.id !== undefined) next.id = saved.id
    if (saved.essid !== undefined) next.essid = saved.essid
    return next
  }
  if (choice === 'custom') {
    const login = loginOf(entry, base)
    if (login !== undefined) next.id = login
  } else if (choice !== 'none') {
    next.essid = choice
  }
  return next
}

/** The one warning under a login of its own (fs-ux's line 11), the first
 * that applies, or `undefined`. */
export function customWarning(entry: Doc, base: Base | undefined): string | undefined {
  if (typeof entry.id !== 'number' || !base) return undefined
  if (!String(entry.id).startsWith(String(base.id))) return t('settings.networks.idOtherBase', { id: String(base.id) })
  if (isBrandMeister(entry.address) && entry.id === base.id * 100) return t('settings.networks.idSuffix00')
  return undefined
}

/** A suffix as the select shows it: always two digits. */
export const suffixText = (n: number) => String(n).padStart(2, '0')
