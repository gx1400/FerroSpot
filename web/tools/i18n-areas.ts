// The English catalogue's source (#815, docs/i18n.md): one ARB file per
// feature area, web/src/i18n/en/<area>.json, keys sorted. `npm run i18n`
// merges them into web/src/i18n/en.json, which stays the file the app
// imports and Weblate's base, so the runtime and the key names don't change.
// Splitting keeps unrelated UI PRs from editing the same file. Pure
// functions; the CLIs are tools/i18n-keys.ts and tools/i18n-split.ts.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { generateKeys, type Arb } from './i18n.ts'

/** Which area file a key goes in: the longest prefix (whole dotted
 * segments) listed here. A key no prefix matches fails the check; add its
 * prefix here. The one place the rule lives. */
export const AREAS: Readonly<Record<string, string>> = {
  activity: 'activity',
  announce: 'activity',
  call: 'activity',
  lookup: 'activity',
  config: 'common',
  crash: 'common',
  format: 'common',
  help: 'common',
  live: 'common',
  request: 'common',
  services: 'common',
  sheet: 'common',
  sidebar: 'common',
  status: 'common',
  statusBar: 'common',
  dashboard: 'dashboard',
  dstar: 'dashboard',
  program: 'dashboard',
  simple: 'dashboard',
  display: 'display',
  duck: 'display',
  gps: 'gps',
  links: 'links',
  networks: 'links',
  settings: 'settings',
  'settings.api': 'settings-network',
  'settings.dmrFix': 'settings-network',
  'settings.hostfiles': 'settings-network',
  'settings.https': 'settings-network',
  'settings.mqtt': 'settings-network',
  'settings.networks': 'settings-network',
  'settings.ysfPick': 'settings-network',
  'settings.cwId': 'settings-radio',
  'settings.freq': 'settings-radio',
  'settings.mode': 'settings-radio',
  'settings.modes': 'settings-radio',
  'settings.radio': 'settings-radio',
  'settings.station': 'settings-radio',
  auth: 'setup',
  setup: 'setup',
  about: 'system',
  logs: 'system',
  system: 'system',
  version: 'system',
}

/** The area file (`en/<area>.json`) a message key or its `@key` note
 * belongs in, or undefined when no prefix in AREAS matches. */
export function areaOf(key: string): string | undefined {
  const parts = key.replace(/^@/, '').split('.')
  for (let n = parts.length; n > 0; n--) {
    const area = AREAS[parts.slice(0, n).join('.')]
    if (area !== undefined) return area
  }
  return undefined
}

/** Keys are unique, so never equal. */
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : 1)

/** Characters a reviewer can't see, written as `\uXXXX` (as en.json did for
 * the no-break space in `TG\u00a09`). */
const INVISIBLE = /[\u00a0\u00ad\u2000-\u200f\u2028-\u202f\u205f-\u2064\ufeff]/g
const str = (v: unknown) =>
  JSON.stringify(v).replace(INVISIBLE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
const value = (v: unknown) =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
    ? Object.keys(v).length === 0
      ? '{}'
      : `{ ${Object.entries(v).map(([k, x]) => `${str(k)}: ${str(x)}`).join(', ')} }`
    : str(v)

/** The canonical text of an ARB file: `@@` metadata first, then each message
 * sorted by key with its `@key` note on the next line, a blank line between
 * top-level prefixes. A note without its message sorts as its message. */
export function renderArb(arb: Arb): string {
  const meta = Object.keys(arb).filter((k) => k.startsWith('@@'))
  const names = Object.keys(arb).filter((k) => !k.startsWith('@@'))
  const keys = [...new Set(names.map((k) => k.replace(/^@/, '')))].sort(byCodeUnit)
  const lines: string[] = meta.map((k) => `  ${str(k)}: ${value(arb[k])}`)
  let group: string | undefined = meta.length > 0 ? '' : undefined
  for (const k of keys) {
    const top = k.split('.')[0]
    const blank = group !== undefined && group !== top
    group = top
    for (const name of [k, `@${k}`]) {
      if (!(name in arb)) continue
      if (blank && lines.length > 0 && lines[lines.length - 1] !== '') lines.push('')
      lines.push(`  ${str(name)}: ${value(arb[name])}`)
    }
  }
  if (lines.length === 0) return '{}\n'
  // Commas after every entry but the last, skipping the blank lines.
  const last = lines.findLastIndex((l) => l !== '')
  return `{\n${lines.map((l, i) => (l === '' || i === last ? l : `${l},`)).join('\n')}\n}\n`
}

/** The first two message keys of a file out of order, for the message. */
function unsorted(text: string): [string, string] | undefined {
  const keys = [...text.matchAll(/^\s*"((?:[^"\\]|\\.)*)"\s*:/gm)]
    .map((m) => JSON.parse(`"${m[1]}"`) as string)
    .filter((k) => !k.startsWith('@'))
  for (let i = 1; i < keys.length; i++) if (keys[i - 1]! > keys[i]!) return [keys[i - 1]!, keys[i]!]
  return undefined
}

export interface Built {
  /** Every area file as it should be, `en/<area>.json` → text. */
  areas: Record<string, string>
  /** Area files with no key left (an unknown area's file, emptied). */
  remove: string[]
  /** The merged catalogue (en.json), and its text. */
  en: Arb
  enText: string
  /** keys.gen.ts. */
  keys: string
  /** Problems no rewrite can fix (a key with no area, a key in two files
   * with different text, a file that isn't a JSON object). */
  errors: string[]
  /** What `--check` reports when the files aren't as written above (a key in
   * the wrong file, keys out of order); `npm run i18n` fixes them. */
  layout: string[]
}

/** Builds en.json, keys.gen.ts and the canonical area files from the area
 * files (`en/<area>.json` → text). */
export function buildFromAreas(files: Readonly<Record<string, string>>): Built {
  const errors: string[] = []
  const layout: string[] = []
  const merged: Arb = {}
  const from = new Map<string, string>()
  for (const name of Object.keys(files).sort()) {
    let arb: unknown
    try {
      arb = JSON.parse(files[name]!)
    } catch {
      // Reported below.
    }
    if (typeof arb !== 'object' || arb === null || Array.isArray(arb)) {
      errors.push(`${name} is not a JSON object (a merge conflict left in it?)`)
      continue
    }
    for (const [k, v] of Object.entries(arb)) {
      if (k.startsWith('@@')) {
        layout.push(`${name}: ${k} belongs only in the generated en.json; remove it`)
        continue
      }
      const area = areaOf(k)
      if (area === undefined) {
        errors.push(`${name}: ${k} has no area: add its prefix to AREAS in web/tools/i18n-areas.ts`)
        continue
      }
      if (`en/${area}.json` !== name) layout.push(`${name}: ${k} belongs in en/${area}.json`)
      const before = from.get(k)
      if (before !== undefined) {
        if (JSON.stringify(merged[k]) !== JSON.stringify(v)) {
          errors.push(`${k} is in ${before} and ${name} with different text; keep one`)
        } else {
          layout.push(`${k} is in ${before} and ${name}; it belongs only in en/${area}.json`)
        }
        continue
      }
      from.set(k, name)
      merged[k] = v
    }
    const pair = unsorted(files[name]!)
    if (pair) layout.push(`${name}: keys not sorted ("${pair[0]}" before "${pair[1]}")`)
    else if (files[name] !== renderArb(arb as Arb)) {
      layout.push(`${name}: not in the canonical layout (one line per entry, its @key note on the next line)`)
    }
  }
  const areas = splitByArea(merged).areas
  const remove = Object.keys(files).filter((name) => !(name in areas))
  for (const name of remove) {
    if (!layout.some((l) => l.startsWith(`${name}:`))) layout.push(`${name}: no key belongs here; remove the file`)
  }
  const en: Arb = { '@@locale': 'en', ...merged }
  return { areas, remove, en, enText: renderArb(en), keys: generateKeys(en), errors, layout }
}

/** A single catalogue split into area files (`en/<area>.json` → text), and
 * the keys no area takes. `@@` metadata is dropped (en.json gets its own). */
export function splitByArea(arb: Arb): { areas: Record<string, string>; homeless: string[] } {
  const parts: Record<string, Arb> = {}
  const homeless: string[] = []
  for (const [k, v] of Object.entries(arb)) {
    if (k.startsWith('@@')) continue
    const area = areaOf(k)
    if (area === undefined) homeless.push(k)
    else (parts[`en/${area}.json`] ??= {})[k] = v
  }
  const areas = Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, renderArb(part)]))
  return { areas, homeless }
}

/** A three-way merge of catalogue entries (each message and each note on its
 * own): `ours` is the en.json with this branch's edits, `base` the en.json
 * they started from, `theirs` the area files' merged catalogue. An entry
 * only one side changed takes that side; both changing it differently is a
 * conflict. A note is kept only with its message. With no base, `ours`
 * wins everywhere (a whole catalogue moved into the area files). `@@`
 * metadata is ignored. */
export function threeWay(ours: Arb, base: Arb | undefined, theirs: Arb): { merged: Arb; conflicts: string[] } {
  const merged: Arb = {}
  const conflicts: string[] = []
  const all = base ? new Set([...Object.keys(ours), ...Object.keys(base), ...Object.keys(theirs)]) : Object.keys(ours)
  // Messages first: a note goes only with its message, so a note one side
  // edited for a message the other removed goes too.
  const isNote = (k: string) => Number(k.startsWith('@'))
  const keys = [...all].filter((k) => !k.startsWith('@@')).sort((a, b) => isNote(a) - isNote(b))
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  for (const k of keys) {
    if (k.startsWith('@') && !(k.slice(1) in merged)) continue
    const o = ours[k]
    const t = base ? theirs[k] : o
    let v: unknown
    if (same(o, t) || same(t, base?.[k])) v = o
    else if (same(o, base?.[k])) v = t
    else {
      const say = (x: unknown) => (x === undefined ? 'removed it' : str(x))
      conflicts.push(`${k}: this branch has ${say(o)}, the area files have ${say(t)}`)
      continue
    }
    if (v !== undefined) merged[k] = v
  }
  return { merged, conflicts }
}

/** What the CLIs touch, so tests can run them on a scratch directory. Paths
 * are relative to web/src/i18n. */
export interface Io {
  /** A file's text, undefined when it doesn't exist. */
  read(rel: string): string | undefined
  write(rel: string, text: string): void
  remove(rel: string): void
  /** The area files, as `en/<area>.json`. */
  areaFiles(): string[]
  /** git's output, run in web/src/i18n; undefined when it fails. */
  git(args: readonly string[]): string | undefined
}

export function nodeIo(dir: string): Io {
  return {
    read: (rel) => (existsSync(join(dir, rel)) ? readFileSync(join(dir, rel), 'utf8') : undefined),
    write: (rel, text) => {
      mkdirSync(dirname(join(dir, rel)), { recursive: true })
      writeFileSync(join(dir, rel), text)
    },
    remove: (rel) => rmSync(join(dir, rel)),
    areaFiles: () =>
      existsSync(join(dir, 'en'))
        ? readdirSync(join(dir, 'en'))
            .filter((f) => f.endsWith('.json'))
            .sort()
            .map((f) => `en/${f}`)
        : [],
    git: (args) => {
      const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' })
      return r.status === 0 ? r.stdout : undefined
    },
  }
}

const objectOf = (text: string | undefined): Arb | undefined => {
  try {
    const v = JSON.parse(text ?? '') as unknown
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Arb) : undefined
  } catch {
    return undefined
  }
}

const readAreas = (io: Io) => Object.fromEntries(io.areaFiles().map((n) => [n, io.read(n)!]))

/** `npm run i18n` (`check` false): rewrites the area files in their layout
 * and en.json and keys.gen.ts from them. `--check` (`npm run lint`): the
 * problems instead. Either way the problems, and en.json's text as built,
 * for checking the translations against. */
export function runI18n(io: Io, check: boolean, fromSplit = false): { problems: string[]; enText: string } {
  const built = buildFromAreas(readAreas(io))
  const problems = built.errors.map((p) => `src/i18n/${p}`)
  if (io.areaFiles().length === 0) problems.push('src/i18n/en/ has no area files (docs/i18n.md)')
  const en = io.read('en.json')
  const result = (more: string[]) => ({ problems: [...problems, ...more], enText: built.enText })
  if (check) {
    const more = built.layout.map((p) => `src/i18n/${p}: run \`npm run i18n\``)
    if (en !== built.enText) {
      more.push(
        'src/i18n/en.json is not what src/i18n/en/*.json make: run `npm run i18n` (edits made in en.json itself: `npm run i18n:split`)',
      )
    }
    if (io.read('keys.gen.ts') !== built.keys) more.push('src/i18n/keys.gen.ts is out of date: run `npm run i18n`')
    return result(more)
  }
  if (problems.length > 0) return result([])
  if (!fromSplit && en !== undefined && en !== built.enText) {
    if (!objectOf(en)) {
      return result([
        "src/i18n/en.json has a merge conflict or isn't JSON. It is generated: run `npm run i18n:split`, which keeps this branch's edits",
      ])
    }
    // The area files as committed, en.json not: someone edited en.json.
    // With area files changed too (#879), a key en.json has otherwise than
    // HEAD's catalogue while the area files keep it as HEAD has it was
    // edited in en.json; one the area files changed is theirs (an earlier
    // run of this wrote it).
    const areasChanged = io.git(['status', '--porcelain', '--', 'en'])
    const head = areasChanged ? catalogueAt(io, 'HEAD') : undefined
    if (areasChanged === '' || (head && handEdited(objectOf(en)!, head, built.en))) {
      return result([
        'src/i18n/en.json was edited, but its keys live in src/i18n/en/<area>.json: run `npm run i18n:split` to move the edits there (or `git checkout src/i18n/en.json` to drop them)',
      ])
    }
  }
  for (const [name, text] of Object.entries(built.areas)) if (io.read(name) !== text) io.write(name, text)
  for (const name of built.remove) io.remove(name)
  if (en !== built.enText) io.write('en.json', built.enText)
  if (io.read('keys.gen.ts') !== built.keys) io.write('keys.gen.ts', built.keys)
  return result([])
}

/** Whether `en` has a key (or its `@` metadata) that differs from `head`
 * where `areas` left it as `head` has it: an edit made in en.json itself. */
function handEdited(en: Arb, head: Arb, areas: Arb): boolean {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  return [...new Set([...Object.keys(en), ...Object.keys(head)])].some((k) => !same(en[k], head[k]) && same(areas[k], head[k]))
}

/** The English catalogue at a commit: what its area files make, or its
 * en.json when it has none (before #815). */
function catalogueAt(io: Io, ref: string): Arb | undefined {
  const listed = io.git(['ls-tree', '--name-only', ref, '--', 'en/']) ?? ''
  const names = listed.split('\n').filter((n) => n.endsWith('.json'))
  if (names.length === 0) return objectOf(io.git(['show', `${ref}:./en.json`]))
  const built = buildFromAreas(Object.fromEntries(names.map((n) => [n, io.git(['show', `${ref}:./${n}`]) ?? ''])))
  return built.errors.length === 0 ? built.en : undefined
}

/** `npm run i18n:split`: moves the edits in en.json into the area files, then
 * runs `npm run i18n`. The edits are what en.json has that the catalogue it
 * started from doesn't: HEAD's (made from HEAD's area files, so an en.json
 * edit already committed still counts); in a merge, in progress or just
 * committed, the merge base's. The area files keep everything else, including what the
 * merged branch added. In a merge whose en.json conflicts, this branch's
 * en.json (HEAD's) is used. `--replace`: en.json becomes the whole
 * catalogue (no git needed). */
export function runSplit(io: Io, args: readonly string[]): string[] {
  const replace = args.includes('--replace')
  const merging = io.git(['rev-parse', '-q', '--verify', 'MERGE_HEAD']) !== undefined
  const ours = objectOf(io.read('en.json')) ?? (merging ? objectOf(io.git(['show', 'HEAD:./en.json'])) : undefined)
  if (!ours) return ["src/i18n/en.json isn't a JSON object (outside a merge, fix it or `git checkout` it first)"]
  let base: Arb | undefined
  let theirs: Arb = {}
  if (!replace) {
    // A merge in progress or just committed: the base the two sides share.
    const merged = io.git(['rev-parse', '-q', '--verify', 'HEAD^2']) !== undefined
    const ref = merging
      ? io.git(['merge-base', 'HEAD', 'MERGE_HEAD'])?.trim()
      : merged
        ? io.git(['merge-base', 'HEAD^1', 'HEAD^2'])?.trim()
        : 'HEAD'
    base = ref ? catalogueAt(io, ref) : undefined
    if (!base) {
      return [
        `no catalogue at ${ref ?? 'the merge base'} to compare with; ` +
          '`npm run i18n:split -- --replace` makes en.json the whole catalogue',
      ]
    }
    if (io.areaFiles().length === 0) return ['src/i18n/en/ has no area files: merge main first, or use `--replace`']
    const built = buildFromAreas(readAreas(io))
    if (built.errors.length > 0) return built.errors.map((p) => `src/i18n/${p}`)
    theirs = built.en
  }
  const { merged, conflicts } = threeWay(ours, base, theirs)
  if (conflicts.length > 0) {
    return [
      ...conflicts,
      'Both sides changed these. Make each the same in en.json and in its area file (or remove it from both), then run `npm run i18n:split` again. In a merge where en.json conflicts, `git checkout --ours src/i18n/en.json` first.',
    ]
  }
  const { areas, homeless } = splitByArea(merged)
  if (homeless.length > 0) {
    return homeless.map((k) => `${k} has no area: add its prefix to AREAS in web/tools/i18n-areas.ts`)
  }
  for (const name of io.areaFiles()) if (!(name in areas)) io.remove(name)
  for (const [name, text] of Object.entries(areas)) if (io.read(name) !== text) io.write(name, text)
  // The area files now hold en.json's edits: regenerate en.json from them.
  return runI18n(io, false, true).problems
}
