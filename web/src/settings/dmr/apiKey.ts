// A BrandMeister network's API key on Settings → Network logins (#508,
// decision 116): what its key check line says. The hotspot checks the key of
// the first enabled BrandMeister network while DMR is on (`bm_api::Settings`)
// and reports it in `GET /api/v1/links`, never the key itself.
import { isBrandMeister } from '../../dashboard/tiles.ts'
import type { KeyReport } from '../../links/api.ts'
import type { Tone } from '../../status.ts'
import { getIn, PLACEHOLDER } from '../model.ts'
import type { Key } from '../pages.ts'
import type { Path } from '../schema.ts'
import { isTable, type Doc } from '../toml.ts'

export type KeyCheck = 'valid' | 'refused' | 'unreachable' | 'notChecked'

export const KEY_CHECK_WORDS: Readonly<Record<KeyCheck, Key>> = {
  valid: 'settings.networks.apiKeyValid',
  refused: 'settings.networks.apiKeyRefused',
  unreachable: 'settings.networks.apiKeyUnreachable',
  notChecked: 'settings.networks.apiKeyNotChecked',
}

/** An icon per state, so the line never says it by colour alone. */
export const KEY_CHECK_TONE: Readonly<Record<KeyCheck, Tone>> = {
  valid: 'ok',
  refused: 'warn',
  unreachable: 'warn',
  notChecked: 'pending',
}

/** The network the hotspot checks the key of, by index in `saved`. */
function checkedNetwork(saved: Doc): number {
  const dmr = saved.dmr
  if (!isTable(dmr) || dmr.enabled !== true || !Array.isArray(dmr.networks)) return -1
  return dmr.networks.findIndex((n) => isTable(n) && n.enabled !== false && isBrandMeister(n.address))
}

/** What the key check line under the key at `path` (`dmr.networks[i].api_key`)
 * says, or `undefined` for none: only for a key that is saved and not being
 * changed or removed in the draft, on the network the hotspot checks. A
 * report about another network, or none yet (a changed key waits for its
 * check), is *Not checked yet*. */
export function keyCheck(saved: Doc, draft: Doc, path: Path, report?: KeyReport): KeyCheck | undefined {
  if (getIn(saved, path) !== PLACEHOLDER || getIn(draft, path) !== PLACEHOLDER) return undefined
  const i = path[path.length - 2]
  if (i !== checkedNetwork(saved)) return undefined
  const name = getIn(saved, path.slice(0, -1).concat('name'))
  if (!report || report.network !== name || report.status === 'not_set') return 'notChecked'
  return report.status
}
