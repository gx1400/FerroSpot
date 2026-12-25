// The M17 link control's rules (#704), apart from its screen: what was
// typed, which reflectors match it, whether it can be sent, and what the
// stream says once m17-gateway has restarted. A target is a reflector from
// the hotspot's list and a module letter, written `M17-XOR C` (`links/m17.rs`).
import type { M17GatewayLink } from '../feed.ts'
import type { M17Own, M17Targets } from './api.ts'

/** Most matches listed under the search field: typing more narrows them. */
export const M17_MAX_RESULTS = 8

/** `M17-XOR C`, as m17-gateway and the server write a target. */
export const m17TargetText = (reflector: string, module: string) => `${reflector} ${module}`

const norm = (s: string) => s.trim().toUpperCase()

/** What was typed in the reflector field, upper case. `m17-xor c` is the
 * reflector `M17-XOR` and the module `C`; anything else is a reflector. */
export function splitTarget(text: string): { reflector: string; module?: string } {
  const typed = /^(\S+)\s+([A-Za-z])$/.exec(text.trim())
  return typed ? { reflector: norm(typed[1]!), module: norm(typed[2]!) } : { reflector: norm(text) }
}

/** The listed name for `name` typed in any case, if it is in the list. */
export function listedReflector(list: readonly string[], name: string): string | undefined {
  const wanted = norm(name)
  return wanted === '' ? undefined : list.find((r) => norm(r) === wanted)
}

/** Your own entry for the listed reflector `name`, if it is one of yours. */
export const ownEntry = (own: readonly M17Own[], name: string): M17Own | undefined => own.find((o) => o.name === name)

/** The reflectors whose name contains `query` (any case), those that start
 * with it first, in list order; at most `max`. Nothing for an empty query.
 * One of yours (`own`) is found by its address too, as it shows it. */
export function matchReflectors(
  list: readonly string[],
  query: string,
  max = M17_MAX_RESULTS,
  own: readonly M17Own[] = [],
): { shown: string[]; total: number } {
  const q = norm(query)
  if (q === '') return { shown: [], total: 0 }
  const starts = list.filter((r) => norm(r).startsWith(q))
  const within = list.filter(
    (r) => !norm(r).startsWith(q) && (norm(r).includes(q) || norm(ownEntry(own, r)?.address ?? '').includes(q)),
  )
  return { shown: [...starts, ...within].slice(0, max), total: starts.length + within.length }
}

/** A module is one letter, A to Z. */
export const isModule = (module: string) => /^[A-Z]$/.test(norm(module))

/** What is wrong with the first field that can't be sent. */
export type M17Problem = { field: 'reflector'; problem: 'notListed' } | { field: 'module'; problem: 'badModule' }

export type M17Check =
  | { ok: true; reflector: string; module: string; target: string }
  | ({ ok: false } & M17Problem)

/** Whether `reflector` and `module` can be sent, checked reflector first, as
 * the server checks them again. */
export function checkTarget(list: readonly string[], reflector: string, module: string): M17Check {
  const listed = listedReflector(list, reflector)
  if (!listed) return { ok: false, field: 'reflector', problem: 'notListed' }
  if (!isModule(module)) return { ok: false, field: 'module', problem: 'badModule' }
  return { ok: true, reflector: listed, module: norm(module), target: m17TargetText(listed, norm(module)) }
}

/** Whether the config already links to this reflector and module: sending
 * it again would restart m17-gateway for nothing. */
export function alreadyLinked(current: M17Targets['current'], reflector: string, module: string): boolean {
  return current !== undefined && norm(current.reflector) === norm(reflector) && norm(current.module ?? '') === norm(module)
}

/** The stream reports the link to this reflector and module as accepted. */
export function linkedTo(link: M17GatewayLink | undefined, reflector: string, module: string): boolean {
  return (
    link?.action === 'linking' &&
    link.reason === 'established' &&
    norm(link.reflector ?? '') === norm(reflector) &&
    norm(link.module ?? '') === norm(module)
  )
}

/** The stream reports the link to this reflector and module as failed, after
 * the report that stood when it was asked for (`before`, its `since`). A
 * failure of another link (the old one, reported while the request is out)
 * isn't this one's result; a report naming no reflector goes by `since`. */
export function failedFor(link: M17GatewayLink | undefined, reflector: string, module: string, before: string | undefined): boolean {
  if (link?.action !== 'failed' || link.since === before) return false
  return link.reflector === undefined || (norm(link.reflector) === norm(reflector) && norm(link.module ?? '') === norm(module))
}

/** The stream reports no link: no report at all, or `unlinked`. */
export const notLinked = (link: M17GatewayLink | undefined) => link === undefined || link.action === 'unlinked'
