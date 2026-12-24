// What a setting is, from the config's JSON Schema (`GET /api/v1/config/
// schema`, generated from the Rust model): its type, range, choices,
// default, and whether it is a secret. The forms are built from this, so a
// new setting or a changed range in `model.rs` reaches the editor without a
// change here (#40). Pure.
import { isTable, type Doc, type Value } from './toml.ts'

export interface Schema {
  $ref?: string
  type?: string | string[]
  properties?: Record<string, Schema>
  required?: string[]
  items?: Schema
  oneOf?: Schema[]
  anyOf?: Schema[]
  enum?: unknown[]
  const?: unknown
  default?: unknown
  minimum?: number
  maximum?: number
  minItems?: number
  maxItems?: number
  writeOnly?: boolean
  format?: string
  $defs?: Record<string, Schema>
}

export type Kind = 'boolean' | 'integer' | 'number' | 'string' | 'choice' | 'list' | 'table'

/** One setting, as the form needs it. */
export interface Setting {
  kind: Kind
  /** May be left out (`Option` in the model, or it has a default). */
  optional: boolean
  /** Written to only, never shown: the API sends a placeholder. */
  secret: boolean
  min?: number
  max?: number
  /** The values of a `choice`. */
  choices?: string[]
  default?: unknown
  /** It picks a `oneOf` table's variant (`modem.kind`): changing it
   * rebuilds the table, so it has no *Reset to default* of its own. */
  tag?: boolean
  /** The schema of a `list`'s entries. */
  items?: Schema
}

/** A dotted path into the config, with list indices: `dmr.networks[1].name`
 * (the paths the server's diagnostics and preview use). */
export type Path = (string | number)[]

export const pathText = (p: Path) =>
  p.reduce<string>((s, seg) => (typeof seg === 'number' ? `${s}[${seg}]` : s ? `${s}.${seg}` : seg), '')

export function parsePath(text: string): Path {
  const out: Path = []
  for (const m of text.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) out.push(m[2] === undefined ? m[1]! : Number(m[2]))
  return out
}

/** Integer ranges the schema gives as a storage format only. */
const FORMAT_MAX: Readonly<Record<string, number>> = { uint8: 255, uint16: 65535, uint32: 4294967295 }

export function resolve(s: Schema | undefined, root: Schema): Schema | undefined {
  for (let depth = 0; s?.$ref && depth < 16; depth++) {
    s = root.$defs?.[s.$ref.replace('#/$defs/', '')]
  }
  return s
}

/** The variant of a `oneOf` table that `value` is: the one whose constant
 * field (`kind`, `mode`, `type`) matches, else the first. */
export function variant(s: Schema, root: Schema, value: unknown): Schema {
  const tag = tagOf(s, root)
  const options = (s.oneOf ?? []).map((o) => resolve(o, root) ?? o)
  if (!tag) return options[0] ?? s
  const want = isTable(value) ? value[tag] : undefined
  return options.find((o) => o.properties?.[tag]?.const === want) ?? options[0] ?? s
}

/** The field that tells a `oneOf` table's variants apart, if it is one. */
export function tagOf(s: Schema, root: Schema): string | undefined {
  const first = resolve(s.oneOf?.[0], root)
  if (!first?.properties) return undefined
  return Object.keys(first.properties).find((k) => first.properties?.[k]?.const !== undefined)
}

/** The schema at `path`, following variants by what `doc` holds. */
export function schemaAt(root: Schema, path: Path, doc: Doc): { schema?: Schema; optional: boolean } {
  let s: Schema | undefined = root
  let value: unknown = doc
  let optional = false
  for (const seg of path) {
    s = resolve(s, root)
    if (s?.oneOf && s.oneOf.some((o) => resolve(o, root)?.type === 'object')) s = variant(s, root, value)
    if (!s) return { optional }
    if (typeof seg === 'number') {
      s = s.items
      value = Array.isArray(value) ? value[seg] : undefined
      optional = false
    } else {
      optional = !(s.required ?? []).includes(seg) || s.properties?.[seg]?.default !== undefined
      s = s.properties?.[seg]
      value = isTable(value) ? value[seg] : undefined
    }
  }
  return { schema: s, optional }
}

const types = (s: Schema) => (Array.isArray(s.type) ? s.type : s.type ? [s.type] : [])

/** The choices of a string enum (`enum`, or `oneOf` of constants). */
function choicesOf(s: Schema, root: Schema): string[] | undefined {
  if (Array.isArray(s.enum)) return s.enum.filter((v): v is string => typeof v === 'string')
  const opts = s.oneOf?.map((o) => resolve(o, root))
  if (!opts?.length || !opts.every((o) => o && (o.const !== undefined || o.enum))) return undefined
  return opts.flatMap((o) => (o?.const !== undefined ? [String(o.const)] : (o?.enum ?? []).map(String)))
}

/** What the setting at `path` is, or `undefined` if the schema has none. */
export function settingAt(root: Schema, path: Path, doc: Doc): Setting | undefined {
  // The field that picks a variant (`modem.kind`) chooses among all of them.
  const outer = schemaAt(root, path.slice(0, -1), doc).schema
  const parent = resolve(outer, root)
  if (parent?.oneOf && path.length > 0 && tagOf(parent, root) === path[path.length - 1]) {
    const tag = path[path.length - 1] as string
    const choices = parent.oneOf.map((o) => String(resolve(o, root)?.properties?.[tag]?.const))
    // A table left out takes its default's variant (`[display]`: none).
    const fallback = outer?.default ?? parent.default
    const dflt = isTable(fallback) ? fallback[tag] : undefined
    return { kind: 'choice', optional: false, secret: false, tag: true, choices, ...(dflt !== undefined && { default: dflt }) }
  }
  const at = schemaAt(root, path, doc)
  let s = resolve(at.schema, root)
  if (!s) return undefined
  let nullable = types(s).includes('null')
  // `Option<Enum>`: anyOf [the enum, null].
  if (s.anyOf) {
    nullable ||= s.anyOf.some((o) => o.type === 'null')
    const inner = resolve(
      s.anyOf.find((o) => o.type !== 'null'),
      root,
    )
    s = inner ? { ...inner, default: s.default } : s
  }
  const base = {
    optional: at.optional || nullable,
    secret: s.writeOnly === true,
    default: s.default ?? at.schema?.default,
  }
  const choices = choicesOf(s, root)
  if (choices) return { ...base, kind: 'choice', choices }
  const t = types(s).filter((x) => x !== 'null')
  if (t.includes('boolean')) return { ...base, kind: 'boolean' }
  if (t.includes('integer')) {
    return { ...base, kind: 'integer', min: s.minimum, max: s.maximum ?? FORMAT_MAX[s.format ?? ''] }
  }
  if (t.includes('number')) return { ...base, kind: 'number', min: s.minimum, max: s.maximum }
  if (t.includes('string')) return { ...base, kind: 'string' }
  if (t.includes('array')) return { ...base, kind: 'list', items: resolve(s.items, root) }
  return { ...base, kind: 'table' }
}

/** Whether the setting at a dotted path without indices is a float (so a
 * whole number is written `1.0`): for `stringifyToml`. */
export function floatPaths(root: Schema): (path: string) => boolean {
  const memo = new Map<string, boolean>()
  return (path) => {
    let hit = memo.get(path)
    if (hit === undefined) {
      hit = false
      // Indices don't matter for the type: walk with entry 0 of each list.
      let s: Schema | undefined = root
      for (const seg of path.split('.')) {
        s = resolve(s, root)
        if (s?.type === 'array') s = resolve(s.items, root)
        const options = s?.oneOf?.map((o) => resolve(o, root)) ?? [s]
        s = options.map((o) => o?.properties?.[seg]).find(Boolean)
      }
      hit = types(resolve(s, root) ?? {}).includes('number')
      memo.set(path, hit)
    }
    return hit
  }
}

/** A new table for `s` (a list entry, a variant): its required settings,
 * with their defaults where they have one, else empty. */
export function newTable(s: Schema | undefined, root: Schema, keep: Doc = {}): Doc {
  const r = resolve(s, root)
  const out: Doc = {}
  for (const [k, p] of Object.entries(r?.properties ?? {})) {
    const sub = resolve(p, root)
    if (keep[k] !== undefined && sub?.const === undefined) out[k] = keep[k]
    else if (sub?.const !== undefined) out[k] = sub.const as Value
    else if (p.default !== undefined && p.default !== null) out[k] = p.default as Value
    else if (r?.required?.includes(k)) out[k] = types(sub ?? {}).includes('string') ? '' : undefined
  }
  return out
}
