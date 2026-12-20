// The settings being edited (#40): pure helpers over the config document,
// the checks the browser can make before asking the hotspot, and the
// mapping of the hotspot's diagnostics onto fields.
import type { ConfigDiagnostic } from '../api.ts'
import { t } from '../i18n/index.ts'
import { parsePath, pathText, type Path, type Setting } from './schema.ts'
import { isTable, type Doc, type Value } from './toml.ts'

/** What `GET /api/v1/config` shows for a stored secret; sent back, it keeps
 * the stored value (decision 36, `secrets.rs`). */
export const PLACEHOLDER = '********'

export function getIn(doc: Doc, path: Path): Value | undefined {
  let cur: unknown = doc
  for (const seg of path) {
    if (typeof seg === 'number') cur = Array.isArray(cur) ? cur[seg] : undefined
    else cur = isTable(cur) ? cur[seg] : undefined
  }
  return cur as Value | undefined
}

/** `doc` with `value` at `path` (`undefined` removes it), sharing what
 * didn't change. Missing tables on the way are created. */
export function setIn(doc: Doc, path: Path, value: Value | undefined): Doc {
  const put = (cur: unknown, i: number): unknown => {
    if (i === path.length) return value
    const seg = path[i]!
    if (typeof seg === 'number') {
      const list = Array.isArray(cur) ? [...(cur as Value[])] : []
      list[seg] = put(list[seg], i + 1) as Value
      return list
    }
    const table: Doc = isTable(cur) ? { ...cur } : {}
    const next = put(table[seg], i + 1) as Value | undefined
    if (next === undefined) delete table[seg]
    else table[seg] = next
    return table
  }
  return put(doc, 0) as Doc
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]))
  if (isTable(a) && isTable(b)) {
    const ka = Object.keys(a).filter((k) => a[k] !== undefined)
    const kb = Object.keys(b).filter((k) => b[k] !== undefined)
    return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]))
  }
  return false
}

/** The settings that differ between two documents, as path text: each
 * table's keys in turn, a list (`dmr.networks`) as one setting. */
export function changedPaths(a: unknown, b: unknown, path: Path = []): string[] {
  if (deepEqual(a, b)) return []
  if (isTable(a) && isTable(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
    return keys.flatMap((k) => changedPaths(a[k], b[k], [...path, k]))
  }
  if ((isTable(a) && b === undefined) || (a === undefined && isTable(b))) {
    const t = (isTable(a) ? a : b) as Doc
    return Object.keys(t).flatMap((k) => changedPaths(isTable(a) ? a[k] : undefined, isTable(b) ? b[k] : undefined, [...path, k]))
  }
  return [pathText(path)]
}

/** How a number is shown and typed: hertz as megahertz (`438.8`). */
export type Scale = 'MHz'
const FACTOR: Readonly<Record<Scale, number>> = { MHz: 1e6 }

export function shownNumber(value: Value | undefined, scale?: Scale): string {
  if (typeof value !== 'number') return ''
  return scale ? String(Number((value / FACTOR[scale]).toFixed(6))) : String(value)
}

/** The value typed into a number field, or an error message. Empty is
 * `undefined` (left out). */
export function readNumber(
  text: string,
  setting: Setting,
  scale?: Scale,
): { value?: number; error?: string } {
  const s = text.trim().replace(',', '.')
  if (s === '') return setting.optional ? {} : { error: t('settings.check.required') }
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) {
    return { error: t(setting.kind === 'integer' && !scale ? 'settings.check.wholeNumber' : 'settings.check.number') }
  }
  let n = Number(s)
  if (scale) n = Math.round(n * FACTOR[scale])
  if (setting.kind === 'integer' && !Number.isInteger(n)) return { error: t('settings.check.wholeNumber') }
  const { min, max } = setting
  if ((min !== undefined && n < min) || (max !== undefined && n > max)) {
    const show = (x: number | undefined) => shownNumber(x, scale)
    if (min !== undefined && max !== undefined) {
      return { error: t('settings.check.between', { min: show(min), max: show(max) }) }
    }
    return { error: min !== undefined ? t('settings.check.atLeast', { min: show(min) }) : t('settings.check.atMost', { max: show(max) }) }
  }
  return { value: n }
}

/** The check for a text setting the browser can make: present when needed. */
export function checkText(text: string, setting: Setting): string | undefined {
  return text.trim() === '' && !setting.optional ? t('settings.check.required') : undefined
}

/** A diagnostic in one sentence, with its hint (#108). The server's English
 * is shown until it sends codes (phase B, #308). */
export function diagnosticText(d: ConfigDiagnostic): string {
  const problem = /[.!?]$/.test(d.message) ? d.message : `${d.message}.`
  const unquoted = (s: string) => s.replace(/`([^`]*)`/g, '“$1”')
  return d.hint
    ? t('settings.check.withHint', { problem: unquoted(problem), hint: unquoted(d.hint) })
    : unquoted(problem)
}

/** The diagnostics by field: a diagnostic on `dmr.networks[0]` belongs to
 * every field under it that is shown, so it is listed for the path itself
 * and found by `errorFor` from its fields. */
export function byPath(errors: readonly ConfigDiagnostic[]): Map<string, ConfigDiagnostic[]> {
  const out = new Map<string, ConfigDiagnostic[]>()
  for (const d of errors) {
    const key = pathText(parsePath(d.path))
    out.set(key, [...(out.get(key) ?? []), d])
  }
  return out
}

/** The diagnostics for the field at `path`: its own. */
export function errorsAt(map: Map<string, ConfigDiagnostic[]>, path: Path): ConfigDiagnostic[] {
  return map.get(pathText(path)) ?? []
}

/** Whether the diagnostic at `errorPath` is on one of `fields` or inside
 * one of `tables` (a list entry): the page that shows it. */
export function shownOn(errorPath: string, fields: readonly string[], tables: readonly string[]): boolean {
  const p = pathText(parsePath(errorPath))
  return fields.includes(p) || tables.some((t) => p === t || p.startsWith(`${t}.`) || p.startsWith(`${t}[`))
}
