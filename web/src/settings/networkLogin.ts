// A DMR network's login on Settings → Network logins (#440): help that names the
// right secret for the network the draft's address points at, and warnings
// (never errors: the hotspot still takes the value) for passwords that
// BrandMeister is known to refuse. Messages never contain the password.
//
// The warnings live here, in the field, not in the server's `warnings()`
// (validate.rs): the Settings pages and the review don't show the hotspot's
// warnings yet, and these need the draft as it is typed.
import { useEffect, useRef } from 'react'
import { isBrandMeister } from '../dashboard/tiles.ts'
import { useSearch } from '../location.ts'
import { linkedField, linkedNetwork, linkedSection, linkedSlot } from './loginLink.ts'
import { PLACEHOLDER } from './model.ts'
import type { Key } from './pages.ts'
import { pathText } from './schema.ts'
import type { Editor } from './store.ts'
import { isTable, type Doc, type Value } from './toml.ts'

export type NetworkKind = 'brandmeister' | 'tgif'

/** A heuristic on the typed address: BrandMeister by the server's rule
 * (`isBrandMeister`, shared with the Networks card); TGIF by `tgif` anywhere
 * in it (`tgif.network`), which the server doesn't check. Anything else has
 * no kind. */
export function networkKind(address: unknown): NetworkKind | undefined {
  if (typeof address !== 'string') return undefined
  if (isBrandMeister(address)) return 'brandmeister'
  if (/tgif/i.test(address)) return 'tgif'
  return undefined
}

/** BrandMeister's limit for a hotspot password (help.brandmeister.network,
 * *Hotspot Security*): "20 characters or less". */
export const BM_PASSWORD_MAX = 20

/** The password help for the network `entry` points at. */
export function passwordHelp(entry?: Doc): Key {
  switch (networkKind(entry?.address)) {
    case 'brandmeister':
      return 'settings.networks.passwordHelpBm'
    case 'tgif':
      return 'settings.networks.passwordHelpTgif'
    default:
      return 'settings.networks.passwordHelp'
  }
}

/** The password's (i) for the network `entry` points at (#571): the rest
 * of what BrandMeister and TGIF call it; none for other networks. */
export function passwordTip(entry?: Doc): Key | undefined {
  switch (networkKind(entry?.address)) {
    case 'brandmeister':
      return 'settings.networks.passwordTipBm'
    case 'tgif':
      return 'settings.networks.passwordTipTgif'
    default:
      return undefined
  }
}

/** DMRGateway's rewrite rules, which the page doesn't edit (the per-slot
 * talkgroup choice, `tg_dyn_rewrite`, it does). */
const REWRITES = ['tg_rewrite', 'pc_rewrite', 'type_rewrite', 'src_rewrite', 'id_rewrite'] as const

/** Whether a network has rewrite rules the page keeps as they are. */
export const hasRewrites = (entry: Doc): boolean =>
  REWRITES.some((k) => {
    const rules = entry[k]
    return Array.isArray(rules) && rules.length > 0
  })

/** Warnings for a network's password: `value` is what the draft holds (the
 * placeholder for a saved one, which can't be read), `entry` its network.
 * A missing password gets none: the server refuses an enabled network
 * without one (#457), and that error shows under the field. */
export function passwordAdvice(value: Value | undefined, entry?: Doc): Key[] {
  if (typeof value !== 'string' || value === '' || value === PLACEHOLDER) return []
  const bm = networkKind(entry?.address) === 'brandmeister'
  const advice: Key[] = []
  if (value.trim() !== value) advice.push('settings.networks.passwordSpaces')
  if (bm && [...value].length > BM_PASSWORD_MAX) advice.push('settings.networks.bmPasswordLong')
  if (bm && /[^A-Za-z0-9]/.test(value.trim())) advice.push('settings.networks.bmPasswordSpecial')
  return advice
}

/** On Settings → Network logins opened from a link that names a network
 * (`?network=BM`, the Networks card's *Auth failed*): once the draft is in,
 * bring that network's password into view and focus it, once per link.
 * With a slot too (`&slot=2`, #510), that slot's talkgroup choice instead. */
export function useLoginFocus(e: Editor): void {
  const search = useSearch()
  const name = linkedNetwork(search)
  const slot = linkedSlot(search)
  const done = useRef<string>(undefined)
  const ready = e.load === 'ready'
  const networks = ready ? e.draft.dmr : undefined
  const list = isTable(networks) && Array.isArray(networks.networks) ? networks.networks : []
  const i = name === undefined ? -1 : list.findIndex((n) => isTable(n) && n.name === name)
  useEffect(() => {
    const key = `${name}/${slot}`
    if (i < 0 || done.current === key) return
    // After the shell has moved focus to the page heading (App.tsx).
    const timer = setTimeout(() => {
      done.current = key
      const at = (field: string) => `[data-path="${pathText(['dmr', 'networks', i, field])}"]`
      const group = slot === undefined ? null : document.querySelector<HTMLElement>(`${at('tg_dyn_rewrite')} [data-slot="${slot}"]`)
      const field = group ?? document.querySelector<HTMLElement>(at('password'))
      field?.scrollIntoView?.({ block: 'center' })
      // A radio group takes focus on its checked radio; a password its box
      // or *Change*, never the (i) beside its label (#571).
      const target = field?.querySelector<HTMLElement>('input:checked') ?? field?.querySelector<HTMLElement>('input, button:not(.toggletip-button)')
      target?.focus({ preventScroll: true })
    })
    return () => clearTimeout(timer)
  }, [i, name, slot])
  // A link that names a field (`?focus=station.dmr_id`, a network's *Edit
  // DMR ID*, #622): that field, once per link, with the draft kept.
  const focus = ready ? linkedField(search) : undefined
  const focused = useRef<string>(undefined)
  useEffect(() => {
    if (focus === undefined) focused.current = undefined
    if (focus === undefined || focused.current === focus) return
    const timer = setTimeout(() => {
      focused.current = focus
      const field = document.querySelector<HTMLElement>(`[data-path="${CSS.escape(focus)}"]`)
      field?.scrollIntoView?.({ block: 'center' })
      field?.querySelector<HTMLElement>('input, select')?.focus({ preventScroll: true })
    })
    return () => clearTimeout(timer)
  }, [focus])
  // A link that names a section (`?section=calibration`, a poor parrot
  // call, #447): its heading, once per link.
  const section = ready ? linkedSection(search) : undefined
  const shown = useRef<string>(undefined)
  useEffect(() => {
    if (section === undefined) shown.current = undefined
    if (section === undefined || shown.current === section) return
    const timer = setTimeout(() => {
      const heading = document.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(section)}"]`)
      if (!heading) return
      shown.current = section
      heading.scrollIntoView?.({ block: 'start' })
      heading.focus({ preventScroll: true })
    })
    return () => clearTimeout(timer)
  }, [section])
}
