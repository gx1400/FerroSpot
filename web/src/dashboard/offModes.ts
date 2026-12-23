// Which networked modes are off (#415): the Networks page and the dashboard's
// Networks card list them as one quiet row (OffModes.tsx).
import type { Snapshot } from '../feed.ts'
import { m17Radio } from '../status.ts'
import { MODE_ORDER } from './tiles.ts'

/** The modes with a network, in the status bar's order (POCSAG has none). */
const NETWORKED = MODE_ORDER.filter((m) => m !== 'POCSAG')

/** The networked modes the config turns off, in `MODE_ORDER`. Empty until
 * the config's modes are known, so the row never flashes *Off:* while
 * loading. An M17 radio (#275) lists only M17: it can't run DMR or YSF, so
 * they aren't a choice there. */
export function offModes(s: Pick<Snapshot, 'modes'> | undefined): string[] {
  const modes = s?.modes
  if (!modes) return []
  const m17Only = m17Radio(s)
  return NETWORKED.filter((m) => modes[m]?.enabled === false && (!m17Only || m === 'M17'))
}

/** Whether any mode with a network is on: false only once the config says
 * every one of them is off. */
export function anyNetworkOn(s: Pick<Snapshot, 'modes'> | undefined): boolean {
  const modes = s?.modes
  if (!modes) return true
  return NETWORKED.some((m) => modes[m]?.enabled === true)
}
