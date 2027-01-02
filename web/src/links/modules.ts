// The module choice's rules (#844, UI criteria lines 5–11): how a
// reflector's module is offered, what can't be linked, and which module
// starts selected. The screen is `ModuleChoice.tsx`.
import type { M17Reflector } from './m17List.ts'

/** Most modules shown as segments; more are a select. */
export const MAX_SEGMENTS = 8
/** Longest module name shown whole; a longer one ends with an ellipsis. */
export const MAX_NAME = 24

/** What the list says about a reflector's modules. */
export type ModuleEntry = Pick<M17Reflector, 'modules' | 'encrypted' | 'type'>

/** How a reflector's module is chosen: `field` (one letter), `encrypted`
 * (it offers nothing the hotspot can use), `segments` or `select`. `entry`
 * is undefined when the list doesn't have it; `own` for your own entries,
 * whose modules nothing checks. */
export type Offer = 'field' | 'encrypted' | 'segments' | 'select'
export function offerFor(entry: ModuleEntry | undefined, own = false): Offer {
  if (own || !entry) return 'field'
  if (entry.modules.length === 0) return entry.encrypted.length > 0 ? 'encrypted' : 'field'
  return entry.modules.length > MAX_SEGMENTS ? 'select' : 'segments'
}

export const isListed = (entry: ModuleEntry | undefined, letter: string) => entry?.modules.some((m) => m.letter === letter) ?? false

/** Why `value` can't be linked on this reflector, if it can't: nothing
 * usable (`encrypted`), none chosen from the list (`choose`), one an M17
 * reflector lists as encrypted (`encryptedModule`) or doesn't list
 * (`notListed`: its server refuses it), or not one letter (`badModule`). A
 * URF's list is a hint: any letter goes. `typing`: the one-letter field is
 * shown in place of the list (*Other module*). */
export function moduleProblem(entry: ModuleEntry | undefined, own: boolean, value: string, typing = false): 'encrypted' | 'choose' | 'encryptedModule' | 'notListed' | 'badModule' | undefined {
  const offer = offerFor(entry, own)
  if (offer === 'encrypted') return 'encrypted'
  const letter = /^[A-Z]$/.test(value)
  if (offer === 'field' || typing || (entry?.type === 'urf' && letter)) return letter ? undefined : 'badModule'
  if (!letter) return 'choose'
  if (isListed(entry, value)) return undefined
  return entry?.encrypted.includes(value) ? 'encryptedModule' : 'notListed'
}

/** The module to start with (UI criteria line 11), first match wins: the
 * one typed with the name, the current link's, the last one linked there
 * (`remembered`, newest first), the only one offered. A remembered module
 * the list no longer has is skipped. */
export function preselect(entry: ModuleEntry | undefined, own: boolean, typed: string | undefined, remembered: readonly (string | undefined)[]): string {
  if (typed) return typed
  const offer = offerFor(entry, own)
  if (offer === 'encrypted') return ''
  const fits = (l: string) => /^[A-Z]$/.test(l) && (offer === 'field' || isListed(entry, l))
  const known = remembered.find((l): l is string => l !== undefined && fits(l))
  if (known) return known
  return entry?.modules.length === 1 && !own ? entry.modules[0]!.letter : ''
}

/** A module's name as shown: at most `MAX_NAME` characters. */
export function shortName(name: string): string {
  const chars = [...name]
  return chars.length > MAX_NAME ? `${chars.slice(0, MAX_NAME).join('')}…` : name
}
