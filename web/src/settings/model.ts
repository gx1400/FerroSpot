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

/** `doc` without the secrets `isSecret` names, but for the placeholder,
 * which only points at the stored one: what the hotspot keeps of a setup
 * draft (`drop_secrets` in secrets.rs, decision 96), and what the page
 * sends it. A copy: `doc` is left as it is. */
export function dropSecrets(doc: Doc, isSecret: (path: Path) => boolean, at: Path = []): Doc {
  const out: Doc = {}
  for (const [k, v] of Object.entries(doc)) {
    const p = [...at, k]
    if (isSecret(p)) {
      if (v === PLACEHOLDER) out[k] = v
    } else if (isTable(v)) out[k] = dropSecrets(v, isSecret, p)
    else if (Array.isArray(v)) out[k] = v.map((x, i) => (isTable(x) ? dropSecrets(x, isSecret, [...p, i]) : x))
    else out[k] = v
  }
  return out
}

/** `doc` with each secret `isSecret` names that holds a value as the
 * placeholder, the way `GET /api/v1/config` shows it: what the page keeps
 * of a draft once it is applied, so a typed key or password leaves the page
 * at once. With `sent`, only the values equal to `sent`'s at the same path
 * (an edit made during the apply stays). A copy: `doc` is left as it is. */
export function maskSecrets(doc: Doc, isSecret: (path: Path) => boolean, sent?: Doc, at: Path = []): Doc {
  const out: Doc = {}
  for (const [k, v] of Object.entries(doc)) {
    const p = [...at, k]
    if (isSecret(p)) out[k] = typeof v === 'string' && (!sent || getIn(sent, p) === v) ? PLACEHOLDER : v
    else if (isTable(v)) out[k] = maskSecrets(v, isSecret, sent, p)
    else if (Array.isArray(v)) out[k] = v.map((x, i) => (isTable(x) ? maskSecrets(x, isSecret, sent, [...p, i]) : x))
    else out[k] = v
  }
  return out
}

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

/** What a variant switch keeps (`modem.kind`, `display.type`): the settings
 * of the saved table and of the draft, the draft winning. Settings in
 * `perVariant` mean something else in each variant (`display.brightness`
 * is OLED contrast 0–255 but Nextion backlight %), so they come only from a
 * table of the variant switched to; otherwise its default applies. */
export function switchKeep(saved: Value | undefined, draft: Value | undefined, tag: string, to: string, perVariant: readonly string[] = []): Doc {
  const own = (v: Value | undefined): Doc => {
    if (!isTable(v)) return {}
    if (v[tag] === to) return v
    return Object.fromEntries(Object.entries(v).filter(([k]) => !perVariant.includes(k)))
  }
  return { ...own(saved), ...own(draft) }
}

/** The settings that differ between two documents, as path text: each
 * table's keys in turn, a list (`dmr.networks`) as one setting. */
export function changedPaths(a: unknown, b: unknown, path: Path = []): string[] {
  if (deepEqual(a, b)) return []
  if (isTable(a) || isTable(b)) {
    const ta = isTable(a) ? a : {}
    const tb = isTable(b) ? b : {}
    return [...new Set([...Object.keys(ta), ...Object.keys(tb)])].flatMap((k) => changedPaths(ta[k], tb[k], [...path, k]))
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
