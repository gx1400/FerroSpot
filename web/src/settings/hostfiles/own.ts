// Your own entries (#740): the text of the box as the config's lines, and
// the findings on them as the page words them. The hotspot checks the draft
// as it changes and answers with the line and the kind of each mistake
// (`list_line`, own_hosts.rs), so nothing here reads its English; until it
// has answered, the browser checks the lines itself by the same rules.
import type { ConfigDiagnostic, ListLine } from '../../api.ts'
import { t } from '../../i18n/index.ts'
import { diagnosticText } from '../model.ts'
import type { OwnSpec } from './rows.ts'

/** Most mistakes listed under the box; the rest are counted. */
export const SHOWN_ERRORS = 5

/** The box's text as the config holds it: one line each, without the empty
 * lines at the end. */
export function toLines(text: string): string[] {
  const lines = text.split(/\r\n?|\n/)
  while (lines.length && lines[lines.length - 1]!.trim() === '') lines.pop()
  return lines
}

/** How many entries the lines hold: not the empty ones, nor the notes. */
export const entryCount = (lines: readonly string[]): number =>
  lines.filter((l) => l.trim() !== '' && !l.trim().startsWith('#')).length

export interface OwnError {
  /** The line it is on, from 1; none for the whole list. */
  line?: number
  text: string
}

export interface OwnErrors {
  /** In the hotspot's order, which is line order. */
  items: OwnError[]
  /** With the ones the hotspot only counted. */
  total: number
}

/** Most lines a list takes, and the longest line in bytes (`MAX_LINES`,
 * `MAX_LINE_BYTES` in own_hosts.rs). */
const MAX_LINES = 200
const MAX_LINE_BYTES = 200
/** A control character other than a tab (Rust's `char::is_control`). */
// oxlint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/
/** What separates a line's fields (Rust's `split_whitespace`). */
const SPACE = /[\t\v\f \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/
const bytes = new TextEncoder()

/** An IPv4 address as Rust reads one: four numbers to 255, no leading zeros. */
const ipv4 = (s: string): number[] | undefined => {
  const parts = s.split('.')
  return parts.length === 4 && parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255) ? parts.map(Number) : undefined
}

/** An IPv6 address's numbers, as Rust reads one: up to 8 groups of hex, one
 * `::` for a run of zeros, the last two groups as an IPv4 address if so
 * written. */
function ipv6(s: string): number[] | undefined {
  const halves = s.split('::')
  if (!s.includes(':') || halves.length > 2) return undefined
  const groups = (half: string, last: boolean): number[] | undefined => {
    if (half === '') return []
    const out: number[] = []
    const parts = half.split(':')
    for (const [i, p] of parts.entries()) {
      const tail = last && i === parts.length - 1 && p.includes('.') ? ipv4(p) : undefined
      if (tail) out.push(tail[0]! * 256 + tail[1]!, tail[2]! * 256 + tail[3]!)
      else if (/^[0-9a-f]{1,4}$/i.test(p)) out.push(parseInt(p, 16))
      else return undefined
    }
    return out
  }
  const head = groups(halves[0]!, halves.length === 1)
  const tail = halves.length === 2 ? groups(halves[1]!, true) : []
  if (!head || !tail) return undefined
  const n = head.length + tail.length
  return (halves.length === 2 ? n <= 7 : n === 8) ? [...head, ...tail] : undefined
}

/** Whether `s` can be a reflector's address (`check_address`): an IP address
 * that isn't all zeros, or a hostname that doesn't end in a number. */
function isAddress(s: string): boolean {
  const ip = ipv4(s) ?? ipv6(s)
  if (ip) return ip.some((n) => n !== 0)
  const labels = s.split('.')
  return s.length <= 253 && labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(l)) && !/^\d+$/.test(labels[labels.length - 1]!)
}

/** One line of an M17 list (`m17_line`): its name, or what is wrong with
 * it; neither for an empty line or a note. */
function m17Line(line: string): { name?: string; fault?: Pick<ListLine, 'kind' | 'value'> } {
  if (bytes.encode(line).length > MAX_LINE_BYTES || CONTROL.test(line)) return { fault: { kind: 'size' } }
  const [name, address, port, rest] = line.split(SPACE).filter(Boolean)
  if (name === undefined || name.startsWith('#')) return {}
  if (address === undefined || port === undefined || (rest !== undefined && !rest.startsWith('#'))) return { fault: { kind: 'shape' } }
  if (!/^[A-Z][A-Z0-9-]{5,6}$/.test(name)) return { fault: { kind: 'name', value: name } }
  if (!isAddress(address)) return { fault: { kind: 'address', value: address } }
  if (!/^\+?\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) return { fault: { kind: 'port', value: port } }
  return { name }
}

/** The browser's own check of a box's lines, by the hotspot's rules and in
 * its order (`parse_m17` in own_hosts.rs), so a mistake shows before the
 * hotspot has answered, on the line it is on now. The hotspot's answer
 * stays the truth (HostfileRows.tsx). */
export function checkLines(lines: readonly string[]): ListLine[] {
  if (lines.length > MAX_LINES) return [{ kind: 'too_many', count: MAX_LINES }]
  const first = new Map<string, number>()
  const found: ListLine[] = []
  lines.forEach((text, i) => {
    const line = i + 1
    const { name, fault } = m17Line(text)
    if (fault) found.push({ ...fault, line })
    else if (name === undefined) return
    else if (first.has(name)) found.push({ kind: 'repeat', line, value: name, other_line: first.get(name) })
    else first.set(name, line)
  })
  return found
}

/** One finding in the page's words; `undefined` for a kind this build
 * doesn't know. `lines` is the text the finding is about. */
function errorText(found: ListLine, own: OwnSpec, lines: readonly string[]): string | undefined {
  const { kind, line: n = 0, value = '', other_line: m = 0, count = 0 } = found
  switch (kind) {
    case 'shape':
      return t('settings.hostfiles.ownError.shape', { n, fields: t(own.fields) })
    case 'name':
      return t('settings.hostfiles.ownError.name', { n, value, rule: t(own.rule) })
    case 'address':
      return t('settings.hostfiles.ownError.address', { n, value })
    case 'port':
      return t('settings.hostfiles.ownError.port', { n })
    case 'repeat':
      return t('settings.hostfiles.ownError.repeat', { n, name: value, m })
    case 'size':
      // The hotspot has one kind for a line that is too long and for one
      // with a control character in it (a pasted form feed); the line's
      // text says which.
      return CONTROL.test(lines[n - 1] ?? '') ? t('settings.hostfiles.ownError.control', { n }) : t('settings.hostfiles.ownError.size', { n })
    case 'too_many':
      return t('settings.hostfiles.ownError.tooMany', { max: count })
    default:
      return undefined
  }
}

/** The hotspot's findings on a box whose text is `lines`; a kind this build
 * doesn't know keeps the hotspot's sentence. */
export function ownErrors(found: readonly ConfigDiagnostic[], own: OwnSpec, lines: readonly string[] = []): OwnErrors {
  const listed = found.filter((d) => d.list_line?.kind !== 'more')
  const more = found.reduce((n, d) => n + (d.list_line?.kind === 'more' ? (d.list_line.count ?? 0) : 0), 0)
  return {
    items: listed.map((d) => ({ line: d.list_line?.line, text: (d.list_line && errorText(d.list_line, own, lines)) ?? diagnosticText(d) })),
    total: listed.length + more,
  }
}

/** The browser's own findings on a box (`checkLines`), all of them listed.
 * `typing`: the line being typed in, left out until it is left or the
 * typing pauses. */
export function localErrors(lines: readonly string[], own: OwnSpec, typing?: number): OwnErrors {
  const items = checkLines(lines)
    .filter((f) => f.line === undefined || f.line !== typing)
    .map((f) => ({ line: f.line, text: errorText(f, own, lines)! }))
  return { items, total: items.length }
}
