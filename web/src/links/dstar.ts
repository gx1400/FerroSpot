// The D-Star link control's rules (#723), apart from its screen: what was
// typed, which listed reflectors match it, whether it can be sent, and what
// DStarGateway's links say afterwards. A target is a reflector name (three
// letters, then three letters or digits) and a module letter, written
// `XRF757 C` (`links/dstar.rs`).
import type { DstarLink } from '../feed.ts'
import type { DstarReflector } from './dstarList.ts'

/** Most matches listed under the search field: typing more narrows them. */
export const DSTAR_MAX_RESULTS = 8

/** Reflector kinds with a downloaded list; REF and XLX names are typed. */
const LISTED_KINDS = ['XRF', 'DCS']

const norm = (s: string) => s.trim().toUpperCase()
const NAME = /^[A-Z]{3}[A-Z0-9]{3}$/

/** `XRF757 C`, as DStarGateway and the server write a target. */
export const dstarTarget = (reflector: string, module: string) => `${reflector} ${module}`

/** What was typed in the reflector field. `xrf757c` or `xrf757 c` typed
 * whole is the reflector and its module; anything else is left as typed
 * (a country like `Germany` is seven letters too, so the kind must match). */
export function splitDstar(text: string): { reflector: string; module?: string } {
  const whole = /^((?:REF|XRF|DCS|XLX)[A-Z0-9]{3})\s*([A-Z])$/.exec(norm(text))
  return whole ? { reflector: whole[1]!, module: whole[2]! } : { reflector: text }
}

/** The name typed, when it is a whole reflector name of a kind this hotspot
 * links to (`prefixes`): it counts as chosen, listed or not. */
export function exactName(prefixes: readonly string[], text: string): string | undefined {
  const name = norm(text)
  return NAME.test(name) && prefixes.includes(name.slice(0, 3)) ? name : undefined
}

/** The listed reflectors whose name, listed title or country contains
 * `query` (any case), names that start with it first, in list order; at
 * most `max`. Nothing for an empty query. */
export function matchDstar(
  list: readonly DstarReflector[],
  query: string,
  max = DSTAR_MAX_RESULTS,
): { shown: DstarReflector[]; total: number } {
  const q = norm(query)
  if (q === '') return { shown: [], total: 0 }
  const starts = list.filter((r) => r.name.startsWith(q))
  const within = list.filter((r) => !r.name.startsWith(q) && [r.name, r.title, r.country].some((s) => norm(s).includes(q)))
  return { shown: [...starts, ...within].slice(0, max), total: starts.length + within.length }
}

/** A name of a listed kind (XRF, DCS) that a loaded list doesn't have:
 * worth a warning, not a refusal, since the list may be behind. */
export const unlisted = (list: readonly DstarReflector[], name: string) =>
  list.length > 0 && LISTED_KINDS.includes(name.slice(0, 3)) && !list.some((r) => r.name === name)

export type DstarProblem =
  | { field: 'reflector'; problem: 'badName' | 'refOff' }
  | { field: 'module'; problem: 'badModule' }

export type DstarCheck = { ok: true; reflector: string; module: string; target: string } | ({ ok: false } & DstarProblem)

/** Whether `reflector` and `module` can be sent, checked reflector first, as
 * the server checks them again. */
export function checkDstar(prefixes: readonly string[], reflector: string, module: string): DstarCheck {
  const name = exactName(prefixes, reflector)
  if (!name) {
    const ref = /^REF[A-Z0-9]{3}$/.test(norm(reflector))
    return { ok: false, field: 'reflector', problem: ref ? 'refOff' : 'badName' }
  }
  const letter = norm(module)
  if (!/^[A-Z]$/.test(letter)) return { ok: false, field: 'module', problem: 'badModule' }
  return { ok: true, reflector: name, module: letter, target: dstarTarget(name, letter) }
}

/** DStarGateway's link to `target`, however it spaces the name. */
export const linkFor = (links: readonly DstarLink[] | undefined, target: string): DstarLink | undefined =>
  links?.find((l) => norm(l.reflector).replace(/\s+/g, ' ') === target)

/** The module linked (or linking) now on the reflector `name`, if any. */
export function moduleOn(links: readonly DstarLink[] | undefined, name: string): string | undefined {
  const on = links?.map((l) => splitDstar(l.reflector)).find((l) => l.reflector === name)
  return on?.module
}
