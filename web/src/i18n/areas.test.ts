// @vitest-environment node
// The English area files (#815, tools/i18n-areas.ts): the rule, the layout,
// the check, and the split that moves en.json edits into the area files.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  areaOf,
  buildFromAreas,
  nodeIo,
  renderArb,
  runI18n,
  runSplit,
  splitByArea,
  threeWay,
  type Io,
} from '../../tools/i18n-areas.ts'

const web = fileURLToPath(new URL('../../', import.meta.url))

/** An Io on a map of files, with git answering from `git` (args joined by
 * spaces → output; missing means git fails). */
function memIo(files: Record<string, string>, git: Record<string, string> = {}): Io {
  return {
    read: (rel) => files[rel],
    write: (rel, text) => void (files[rel] = text),
    remove: (rel) => void delete files[rel],
    areaFiles: () => Object.keys(files).filter((f) => f.startsWith('en/')).sort(),
    git: (args) => git[args.join(' ')],
  }
}

describe('the real catalogue (CI)', () => {
  it('has every key in its area file, sorted, and en.json and keys.gen.ts made from them', () => {
    expect(runI18n(nodeIo(join(web, 'src/i18n')), true).problems).toEqual([])
  })
})

describe('areaOf', () => {
  it('takes the longest whole-segment prefix, for a key and its note', () => {
    expect(areaOf('settings.networks.dmr.title')).toBe('settings-network')
    expect(areaOf('@settings.networks.dmr.title')).toBe('settings-network')
    expect(areaOf('settings.networksX')).toBe('settings')
    expect(areaOf('settings')).toBe('settings')
    expect(areaOf('networks.ysfTitle')).toBe('links')
    expect(areaOf('version.named')).toBe('system')
    expect(areaOf('nope.key')).toBeUndefined()
  })
})

describe('renderArb', () => {
  it('sorts by key, puts each note after its message and a blank line between prefixes', () => {
    const arb = { 'b.y': 'Y', '@@locale': 'en', 'a.x': 'X', '@b.y': { description: 'Note' }, 'b.a': 'A' }
    expect(renderArb(arb)).toBe(
      '{\n  "@@locale": "en",\n\n  "a.x": "X",\n\n  "b.a": "A",\n  "b.y": "Y",\n  "@b.y": { "description": "Note" }\n}\n',
    )
  })

  it('escapes invisible spaces, writes other notes inline and an empty file as {}', () => {
    expect(renderArb({ 'a.a': 'TG\u00a09', '@a.a': {}, '@a.b': 'x', 'a.c': 1 })).toBe(
      '{\n  "a.a": "TG\\u00a09",\n  "@a.a": {},\n  "@a.b": "x",\n  "a.c": 1\n}\n',
    )
    expect(renderArb({ a: 'A', '@a': { description: 'd', x: [1] } })).toBe('{\n  "a": "A",\n  "@a": { "description": "d", "x": [1] }\n}\n')
    expect(renderArb({})).toBe('{}\n')
  })
})

describe('buildFromAreas', () => {
  const area = (arb: Record<string, unknown>) => renderArb(arb)

  it('merges the areas into en.json with @@locale, and keys.gen.ts', () => {
    const built = buildFromAreas({ 'en/gps.json': area({ 'gps.a': 'A' }), 'en/links.json': area({ 'links.b': '{n, number}' }) })
    expect(built.errors).toEqual([])
    expect(built.layout).toEqual([])
    expect(built.en).toEqual({ '@@locale': 'en', 'gps.a': 'A', 'links.b': '{n, number}' })
    expect(built.enText).toBe(renderArb(built.en))
    expect(built.keys).toContain("'links.b': { n: number }")
    expect(built.remove).toEqual([])
  })

  it('names the file a misplaced, duplicated or unsorted key belongs in', () => {
    const built = buildFromAreas({
      'en/gps.json': '{\n  "gps.b": "B",\n  "gps.a": "A",\n  "links.x": "X",\n  "@@locale": "en"\n}\n',
      'en/links.json': area({ 'links.x': 'X' }),
      'en/old.json': area({ 'gps.c': 'C' }),
      'en/setup.json': '{ "setup.a": "A" }',
    })
    expect(built.errors).toEqual([])
    expect(built.layout).toEqual([
      'en/gps.json: links.x belongs in en/links.json',
      'en/gps.json: @@locale belongs only in the generated en.json; remove it',
      'en/gps.json: keys not sorted ("gps.b" before "gps.a")',
      'links.x is in en/gps.json and en/links.json; it belongs only in en/links.json',
      'en/old.json: gps.c belongs in en/gps.json',
      'en/setup.json: not in the canonical layout (one line per entry, its @key note on the next line)',
    ])
    expect(built.areas['en/gps.json']).toBe(area({ 'gps.a': 'A', 'gps.b': 'B', 'gps.c': 'C' }))
    expect(built.remove).toEqual(['en/old.json'])
  })

  it('says to remove an area file nothing belongs in', () => {
    expect(buildFromAreas({ 'en/empty.json': '{}\n' }).layout).toEqual(['en/empty.json: no key belongs here; remove the file'])
  })

  it('fails on what a rewrite cannot fix', () => {
    const built = buildFromAreas({
      'en/gps.json': area({ 'gps.a': 'A', 'nope.b': 'B' }),
      'en/links.json': '<<<<<<< HEAD',
      'en/setup.json': area({ 'gps.a': 'other' }),
      'en/system.json': '[]',
    })
    expect(built.errors).toEqual([
      'en/gps.json: nope.b has no area: add its prefix to AREAS in web/tools/i18n-areas.ts',
      'en/links.json is not a JSON object (a merge conflict left in it?)',
      'gps.a is in en/gps.json and en/setup.json with different text; keep one',
      'en/system.json is not a JSON object (a merge conflict left in it?)',
    ])
  })
})

describe('splitByArea', () => {
  it('puts each key and note in its area, drops @@ metadata and lists keys without an area', () => {
    expect(splitByArea({ '@@locale': 'en', 'gps.a': 'A', '@gps.a': { description: 'd' }, 'nope.b': 'B' })).toEqual({
      areas: { 'en/gps.json': renderArb({ 'gps.a': 'A', '@gps.a': { description: 'd' } }) },
      homeless: ['nope.b'],
    })
  })
})

describe('threeWay', () => {
  const base = { a: 'A', b: 'B', c: 'C', d: 'D', e: 'E', '@@locale': 'en' }

  it('takes the side that changed an entry, and both when they agree', () => {
    const ours = { a: 'A2', b: 'B', c: 'C', e: 'E', f: 'F', g: 'G', '@@locale': 'en' }
    const theirs = { a: 'A', b: 'B3', d: 'D', e: 'E', g: 'G', h: 'H' }
    expect(threeWay(ours, base, theirs)).toEqual({ merged: { a: 'A2', b: 'B3', e: 'E', f: 'F', g: 'G', h: 'H' }, conflicts: [] })
  })

  it('reports an entry both sides changed differently', () => {
    expect(threeWay({ a: 'A2', b: 'B2' }, base, { a: 'A3', c: 'C3' }).conflicts).toEqual([
      'a: this branch has "A2", the area files have "A3"',
      'b: this branch has "B2", the area files have removed it',
      'c: this branch has removed it, the area files have "C3"',
    ])
  })

  it("drops a note one side edited when the other removed its message", () => {
    const b = { a: 'A', '@a': { description: 'd' }, k: 'K' }
    expect(threeWay({ ...b, '@a': { description: 'd2' } }, b, { k: 'K' })).toEqual({ merged: { k: 'K' }, conflicts: [] })
  })

  it('with no base, takes ours', () => {
    expect(threeWay({ a: 'A', '@@locale': 'en' }, undefined, { b: 'B' })).toEqual({ merged: { a: 'A' }, conflicts: [] })
  })
})

describe('runI18n', () => {
  const areas = () => ({ 'en/gps.json': '{\n  "gps.z": "A",\n  "gps.b": "B"\n}\n' })

  it('rewrites the area files, en.json and keys.gen.ts, and removes emptied files', () => {
    const files: Record<string, string> = { ...areas(), 'en/old.json': renderArb({ 'gps.c': 'C' }) }
    expect(runI18n(memIo(files, { 'status --porcelain -- en': ' M en/gps.json\n' }), false).problems).toEqual([])
    expect(files['en/gps.json']).toBe(renderArb({ 'gps.b': 'B', 'gps.c': 'C', 'gps.z': 'A' }))
    expect(files['en/old.json']).toBeUndefined()
    expect(JSON.parse(files['en.json']!)).toEqual({ '@@locale': 'en', 'gps.b': 'B', 'gps.c': 'C', 'gps.z': 'A' })
    expect(files['keys.gen.ts']).toContain("'gps.z'")
    expect(runI18n(memIo(files), true).problems).toEqual([])
    const io = memIo(files)
    let writes = 0
    io.write = () => void writes++
    io.remove = () => void writes++
    expect(runI18n(io, false).problems).toEqual([])
    expect(writes).toBe(0)
  })

  it('--check reports stale files without writing', () => {
    const files: Record<string, string> = { 'en/gps.json': '{ "gps.a": "A" }', 'en.json': '{}' }
    expect(runI18n(memIo(files), true).problems).toEqual([
      'src/i18n/en/gps.json: not in the canonical layout (one line per entry, its @key note on the next line): run `npm run i18n`',
      'src/i18n/en.json is not what src/i18n/en/*.json make: run `npm run i18n` (edits made in en.json itself: `npm run i18n:split`)',
      'src/i18n/keys.gen.ts is out of date: run `npm run i18n`',
    ])
    expect(files['en.json']).toBe('{}')
  })

  it('writes nothing while an area file is broken, or there is none', () => {
    const files: Record<string, string> = { 'en/gps.json': '{', 'en.json': '{}' }
    expect(runI18n(memIo(files), false).problems).toEqual(['src/i18n/en/gps.json is not a JSON object (a merge conflict left in it?)'])
    expect(files['en.json']).toBe('{}')
    expect(runI18n(memIo({}), true).problems).toContain('src/i18n/en/ has no area files (docs/i18n.md)')
  })

  it('keeps an en.json with edits or a merge conflict, pointing to i18n:split', () => {
    const conflict: Record<string, string> = { ...areas(), 'en.json': '<<<<<<< HEAD\n' }
    expect(runI18n(memIo(conflict), false).problems[0]).toMatch(/^src\/i18n\/en.json has a merge conflict .* `npm run i18n:split`/)
    const edited: Record<string, string> = { ...areas(), 'en.json': '{ "gps.new": "N" }' }
    expect(runI18n(memIo(edited, { 'status --porcelain -- en': '' }), false).problems[0]).toMatch(/^src\/i18n\/en.json was edited/)
    expect(edited['en.json']).toBe('{ "gps.new": "N" }')
    // Without git, the area files are taken as the source.
    expect(runI18n(memIo(edited), false).problems).toEqual([])
    expect(edited['en.json']).not.toContain('gps.new')
  })

  describe('with an area file changed too (#879)', () => {
    // HEAD: gps.a "A" in en/gps.json, and en.json made from it.
    const committed = renderArb({ 'gps.a': 'A' })
    const headEn = renderArb({ '@@locale': 'en', 'gps.a': 'A' })
    const git = {
      'status --porcelain -- en': ' M en/gps.json\n',
      'ls-tree --name-only HEAD -- en/': 'en/gps.json\n',
      'show HEAD:./en/gps.json': committed,
    }

    it('keeps a hand edit to en.json and says so', () => {
      // The area file adds gps.b; en.json was edited to add gps.new.
      const enEdited = renderArb({ '@@locale': 'en', 'gps.a': 'A', 'gps.new': 'N' })
      const files: Record<string, string> = { 'en/gps.json': renderArb({ 'gps.a': 'A', 'gps.b': 'B' }), 'en.json': enEdited }
      expect(runI18n(memIo(files, git), false).problems[0]).toMatch(/^src\/i18n\/en.json was edited/)
      expect(files['en.json']).toBe(enEdited)
      // A changed value counts too, and so does a removed key.
      const changed = { 'en/gps.json': renderArb({ 'gps.a': 'A', 'gps.b': 'B' }), 'en.json': renderArb({ '@@locale': 'en', 'gps.a': 'Edited' }) }
      expect(runI18n(memIo(changed, git), false).problems[0]).toMatch(/was edited/)
      const removed = { 'en/gps.json': renderArb({ 'gps.a': 'A', 'gps.b': 'B' }), 'en.json': renderArb({ '@@locale': 'en' }) }
      expect(runI18n(memIo(removed, git), false).problems[0]).toMatch(/was edited/)
    })

    it('regenerates en.json when its differences are the area files\' own, from an earlier run', () => {
      // gps.a was changed to A1 and `npm run i18n` ran, then to A2.
      const files: Record<string, string> = { 'en/gps.json': renderArb({ 'gps.a': 'A2' }), 'en.json': renderArb({ '@@locale': 'en', 'gps.a': 'A1' }) }
      expect(runI18n(memIo(files, git), false).problems).toEqual([])
      expect(JSON.parse(files['en.json']!)).toEqual({ '@@locale': 'en', 'gps.a': 'A2' })
      // en.json as HEAD made it: nothing edited there either.
      const fresh: Record<string, string> = { 'en/gps.json': renderArb({ 'gps.a': 'A', 'gps.b': 'B' }), 'en.json': headEn }
      expect(runI18n(memIo(fresh, git), false).problems).toEqual([])
      expect(JSON.parse(fresh['en.json']!)).toEqual({ '@@locale': 'en', 'gps.a': 'A', 'gps.b': 'B' })
    })

    it("takes the area files as the source when HEAD's catalogue can't be read", () => {
      const files: Record<string, string> = { 'en/gps.json': renderArb({ 'gps.a': 'A', 'gps.b': 'B' }), 'en.json': renderArb({ '@@locale': 'en', 'gps.new': 'N' }) }
      expect(runI18n(memIo(files, { 'status --porcelain -- en': ' M en/gps.json\n' }), false).problems).toEqual([])
      expect(files['en.json']).not.toContain('gps.new')
    })
  })
})

describe('runSplit', () => {
  const en = (arb: Record<string, unknown>) => renderArb({ '@@locale': 'en', ...arb })

  it('--replace makes en.json the whole catalogue', () => {
    const files: Record<string, string> = { 'en.json': '{ "gps.a": "A", "links.b": "B" }', 'en/old.json': '{}' }
    expect(runSplit(memIo(files), ['--replace'])).toEqual([])
    expect(Object.keys(files).sort()).toEqual(['en.json', 'en/gps.json', 'en/links.json', 'keys.gen.ts'])
    expect(files['en.json']).toBe(en({ 'gps.a': 'A', 'links.b': 'B' }))
  })

  it("moves en.json's edits since HEAD into the area files, keeping theirs", () => {
    const files: Record<string, string> = {
      'en.json': '{ "gps.a": "A2", "gps.b": "B" }',
      'en/gps.json': renderArb({ 'gps.a': 'A', 'gps.b': 'B', 'gps.c': 'C' }),
    }
    const git = { 'show HEAD:./en.json': en({ 'gps.a': 'A', 'gps.b': 'B' }) }
    expect(runSplit(memIo(files, git), [])).toEqual([])
    expect(files['en/gps.json']).toBe(renderArb({ 'gps.a': 'A2', 'gps.b': 'B', 'gps.c': 'C' }))
  })

  it("keeps an en.json edit already committed (a merge of main), against HEAD's area files", () => {
    const head = renderArb({ 'gps.a': 'A' })
    const files: Record<string, string> = { 'en.json': '{ "gps.a": "A", "gps.p": "P" }', 'en/gps.json': head }
    const git = { 'ls-tree --name-only HEAD -- en/': 'en/gps.json\n', 'show HEAD:./en/gps.json': head }
    expect(runSplit(memIo(files, git), [])).toEqual([])
    expect(files['en/gps.json']).toBe(renderArb({ 'gps.a': 'A', 'gps.p': 'P' }))
    // An area file git can't show at HEAD.
    const broken = { 'ls-tree --name-only HEAD -- en/': 'en/gps.json\n' }
    expect(runSplit(memIo({ 'en.json': '{}', 'en/gps.json': head }, broken), [])[0]).toMatch(/^no catalogue at HEAD/)
  })

  it('after a merge commit, compares with the merge base, so what main added stays', () => {
    const files: Record<string, string> = {
      // The branch's own en.json, kept in the merge: no gps.m, which main added.
      'en.json': '{ "gps.a": "A", "gps.p": "P" }',
      'en/gps.json': renderArb({ 'gps.a': 'A', 'gps.m': 'M' }),
    }
    const git = {
      'rev-parse -q --verify HEAD^2': 'def\n',
      'merge-base HEAD^1 HEAD^2': 'base\n',
      'show base:./en.json': '{ "gps.a": "A" }',
    }
    expect(runSplit(memIo(files, git), [])).toEqual([])
    expect(files['en/gps.json']).toBe(renderArb({ 'gps.a': 'A', 'gps.m': 'M', 'gps.p': 'P' }))
  })

  it("in a merge, takes this branch's en.json when it conflicts and the merge base's as the base", () => {
    const files: Record<string, string> = { 'en.json': '<<<<<<<', 'en/gps.json': renderArb({ 'gps.a': 'A', 'gps.m': 'M' }) }
    const git = {
      'rev-parse -q --verify MERGE_HEAD': 'abc\n',
      'merge-base HEAD MERGE_HEAD': 'base\n',
      'show HEAD:./en.json': '{ "gps.a": "A", "gps.p": "P" }',
      'show base:./en.json': '{ "gps.a": "A" }',
    }
    expect(runSplit(memIo(files, git), [])).toEqual([])
    expect(files['en/gps.json']).toBe(renderArb({ 'gps.a': 'A', 'gps.m': 'M', 'gps.p': 'P' }))
  })

  it('stops on a conflict, a key without an area, a broken area file or no base, writing nothing', () => {
    const git = { 'show HEAD:./en.json': '{ "gps.a": "A" }' }
    const area = { 'en/gps.json': renderArb({ 'gps.a': 'A3' }) }
    const both: Record<string, string> = { 'en.json': '{ "gps.a": "A2" }', ...area }
    expect(runSplit(memIo(both, git), [])).toEqual([
      'gps.a: this branch has "A2", the area files have "A3"',
      'Both sides changed these. Make each the same in en.json and in its area file (or remove it from both), then run `npm run i18n:split` again. In a merge where en.json conflicts, `git checkout --ours src/i18n/en.json` first.',
    ])
    expect(both['en/gps.json']).toBe(area['en/gps.json'])
    expect(runSplit(memIo({ 'en.json': '{ "nope.a": "A" }' }), ['--replace'])).toEqual([
      'nope.a has no area: add its prefix to AREAS in web/tools/i18n-areas.ts',
    ])
    expect(runSplit(memIo({ 'en.json': '{}', 'en/gps.json': '{' }, git), [])).toEqual([
      'src/i18n/en/gps.json is not a JSON object (a merge conflict left in it?)',
    ])
    const noAreas: Record<string, string> = { 'en.json': '{ "gps.a": "A" }' }
    expect(runSplit(memIo(noAreas, git), [])).toEqual(['src/i18n/en/ has no area files: merge main first, or use `--replace`'])
    expect(noAreas['en.json']).toBe('{ "gps.a": "A" }')
    expect(runSplit(memIo({ 'en.json': '{}', ...area }), [])[0]).toMatch(/^no catalogue at HEAD to compare with/)
    expect(runSplit(memIo({ 'en.json': '{}', ...area }, { 'rev-parse -q --verify MERGE_HEAD': 'x' }), [])[0]).toMatch(
      /^no catalogue at the merge base/,
    )
    for (const text of ['null', '[]', undefined]) {
      expect(runSplit(memIo(text === undefined ? {} : { 'en.json': text }), [])).toHaveLength(1)
    }
    expect(runSplit(memIo({ 'en.json': '<<<' }), [])).toEqual([
      "src/i18n/en.json isn't a JSON object (outside a merge, fix it or `git checkout` it first)",
    ])
  })
})

describe('a branch that edited en.json before the split (git)', () => {
  it('merges main and resolves the conflict with one `npm run i18n:split`', () => {
    mkdirSync(join(web, 'node_modules/.tmp'), { recursive: true })
    const dir = mkdtempSync(join(web, 'node_modules/.tmp/i18n-split-'))
    try {
      const git = (...args: string[]) => {
        const r = spawnSync(
          'git',
          ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args],
          { cwd: dir, encoding: 'utf8' },
        )
        return r.status
      }
      const io = nodeIo(dir)
      git('init', '-q', '-b', 'main')
      writeFileSync(join(dir, 'en.json'), '{\n  "@@locale": "en",\n  "settings.title": "Settings",\n  "dashboard.a": "A"\n}\n')
      git('add', '.')
      git('commit', '-qm', 'base')
      git('checkout', '-qb', 'pr')
      writeFileSync(join(dir, 'en.json'), '{\n  "@@locale": "en",\n  "settings.title": "Settings",\n  "dashboard.a": "A",\n  "dashboard.b": "B"\n}\n')
      git('commit', '-qam', 'pr edits en.json')
      git('checkout', '-q', 'main')
      expect(io.areaFiles()).toEqual([])
      io.write('en/stray.json', '{}\n')
      expect(runSplit(io, ['--replace'])).toEqual([])
      expect(io.areaFiles()).toEqual(['en/dashboard.json', 'en/settings.json'])
      io.write('en/links.json', renderArb({ 'links.c': 'C' }))
      expect(runI18n(io, false).problems).toEqual([])
      git('add', '.')
      git('commit', '-qm', 'split, then main adds a key')
      git('checkout', '-q', 'pr')
      expect(git('merge', '-q', 'main')).not.toBe(0)
      expect(runSplit(io, [])).toEqual([])
      expect(JSON.parse(io.read('en.json')!)).toEqual({
        '@@locale': 'en',
        'dashboard.a': 'A',
        'dashboard.b': 'B',
        'links.c': 'C',
        'settings.title': 'Settings',
      })
      expect(runI18n(io, true).problems).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
