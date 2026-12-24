// What the `[display]` table holds, for the Screen page (#348). Pure.
import { isTable, type Doc } from '../toml.ts'

/** `[display] port` for a screen on the modem's Nextion header (model.rs). */
export const NEXTION_MODEM = 'modem'

/** The screen type; a config without `[display]` has none. */
export function displayType(doc: Doc): string {
  return isTable(doc.display) && typeof doc.display.type === 'string' ? doc.display.type : 'none'
}

export const isOled = (doc: Doc) => displayType(doc) === 'oled'
export const isNextion = (doc: Doc) => displayType(doc) === 'nextion'

/** A Nextion on a serial device of its own: only then do the device and its
 * speed mean anything (the hotspot ignores the speed with `modem`). */
export function ownPort(doc: Doc): boolean {
  if (!isNextion(doc) || !isTable(doc.display)) return false
  const port = doc.display.port
  return typeof port === 'string' && port !== NEXTION_MODEM
}

/** Screen layout 3 (ON7LDS DIY, the default): the only one that sleeps. */
export function layout3(doc: Doc): boolean {
  if (!isNextion(doc) || !isTable(doc.display)) return false
  const layout = doc.display.screen_layout
  return layout === undefined || layout === 3
}
