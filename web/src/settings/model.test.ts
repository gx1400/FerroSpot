import { describe, expect, it } from 'vitest'
import { plainLanguageProblems } from '../plain-language.ts'
import {
  byPath,
  changedPaths,
  checkText,
  deepEqual,
  diagnosticText,
  dropSecrets,
  maskSecrets,
  errorsAt,
  getIn,
  PLACEHOLDER,
  readNumber,
  setIn,
  shownNumber,
  shownOn,
  switchKeep,
} from './model.ts'
import { pathText } from './schema.ts'
import type { Setting } from './schema.ts'

const int = (over: Partial<Setting> = {}): Setting => ({ kind: 'integer', optional: false, secret: false, ...over })

describe('the draft', () => {
  it('reads and writes settings by path, sharing what did not change', () => {
    const doc = { a: { b: 1 }, list: [{ n: 'x' }], keep: { k: true } }
    expect(getIn(doc, ['a', 'b'])).toBe(1)
    expect(getIn(doc, ['list', 0, 'n'])).toBe('x')
    expect(getIn(doc, ['list', 'n'])).toBeUndefined()
    expect(getIn(doc, ['a', 0])).toBeUndefined()
    const next = setIn(doc, ['list', 0, 'n'], 'y')
    expect(getIn(next, ['list', 0, 'n'])).toBe('y')
    expect(next.keep).toBe(doc.keep)
    expect(doc.list[0]!.n).toBe('x')
    expect(setIn(doc, ['a', 'b'], undefined)).toEqual({ a: {}, list: [{ n: 'x' }], keep: { k: true } })
    expect(setIn({}, ['new', 'deep'], 2)).toEqual({ new: { deep: 2 } })
    expect(setIn({}, ['l', 1, 'v'], 3)).toEqual({ l: [undefined, { v: 3 }] })
  })

  it('compares documents by value, ignoring unset settings', () => {
    expect(deepEqual({ a: [1, { b: 2 }], c: undefined }, { a: [1, { b: 2 }] })).toBe(true)
    expect(deepEqual({ a: [1] }, { a: [2] })).toBe(false)
    expect(deepEqual({ a: [1] }, { a: [1, 2] })).toBe(false)
    expect(deepEqual({ a: 1 }, { b: 1 })).toBe(false)
    expect(deepEqual([1], { 0: 1 })).toBe(false)
    expect(deepEqual('a', 'a')).toBe(true)
  })

  it('keeps what a variant switch can use, per-variant settings only from their own variant (#348)', () => {
    // Without a list: every setting of the saved table and the draft.
    expect(switchKeep({ kind: 'serial', port: 'a' }, { kind: 'null' }, 'kind', 'sx1255')).toEqual({ kind: 'null', port: 'a' })
    const oled = { type: 'oled', brightness: 200 }
    const nextion = { type: 'nextion', brightness: 30, clock: false }
    // Away from the saved OLED: its contrast stays behind.
    expect(switchKeep(oled, oled, 'type', 'nextion', ['brightness'])).toEqual({ type: 'oled' })
    // Back to it from a Nextion draft: the saved contrast, the Nextion's other settings.
    expect(switchKeep(oled, nextion, 'type', 'oled', ['brightness'])).toEqual({ type: 'nextion', brightness: 200, clock: false })
    expect(switchKeep(undefined, 'x', 'type', 'oled', ['brightness'])).toEqual({})
  })
})

describe('secrets', () => {
  it('takes out every secret but the placeholder, in tables and list entries, leaving the document as it is', () => {
    const doc = {
      mqtt: { host: 'broker', password: 'typed' },
      dmr: { networks: [{ name: 'BM', password: 'typed', ids: [1, 2] }, { name: 'TGIF', password: PLACEHOLDER }] },
    }
    const before = structuredClone(doc)
    const isSecret = (p: (string | number)[]) => /password$/.test(pathText(p))
    expect(dropSecrets(doc, isSecret)).toEqual({
      mqtt: { host: 'broker' },
      dmr: { networks: [{ name: 'BM', ids: [1, 2] }, { name: 'TGIF', password: PLACEHOLDER }] },
    })
    expect(doc).toEqual(before)
  })

  it('shows every set secret as the placeholder, or only those sent, leaving the document as it is (#508)', () => {
    const doc = {
      mqtt: { host: 'broker', password: 'typed' },
      dmr: { networks: [{ name: 'BM', password: 'typed', api_key: 'fake-key', ids: [1, 2] }, { name: 'TGIF' }] },
    }
    const before = structuredClone(doc)
    const isSecret = (p: (string | number)[]) => /(password|api_key)$/.test(pathText(p))
    expect(maskSecrets(doc, isSecret)).toEqual({
      mqtt: { host: 'broker', password: PLACEHOLDER },
      dmr: { networks: [{ name: 'BM', password: PLACEHOLDER, api_key: PLACEHOLDER, ids: [1, 2] }, { name: 'TGIF' }] },
    })
    expect(doc).toEqual(before)
    // An edit made while the apply ran (a newer key) stays as typed.
    const sent = { ...doc, mqtt: { host: 'broker', password: 'older' } }
    expect(maskSecrets(doc, isSecret, sent)).toEqual({
      mqtt: { host: 'broker', password: 'typed' },
      dmr: { networks: [{ name: 'BM', password: PLACEHOLDER, api_key: PLACEHOLDER, ids: [1, 2] }, { name: 'TGIF' }] },
    })
  })
})

describe('what differs between two documents', () => {
  it('lists each changed setting once, a list as one setting', () => {
    const saved = { station: { callsign: 'N0CALL', location: 'A' }, dmr: { networks: [{ name: 'BM' }] } }
    expect(changedPaths(saved, saved)).toEqual([])
    expect(changedPaths(saved, { ...saved, station: { callsign: 'N0RC', location: 'A' } })).toEqual(['station.callsign'])
    expect(changedPaths(saved, { station: { callsign: 'N0CALL' }, dmr: { networks: [{ name: 'BM2' }] }, ysf: { enabled: true } })).toEqual([
      'station.location',
      'dmr.networks',
      'ysf.enabled',
    ])
  })
})

describe('numbers', () => {
  it('shows hertz as megahertz and reads them back', () => {
    expect(shownNumber(438_800_000, 'MHz')).toBe('438.8')
    expect(shownNumber(438_812_500, 'MHz')).toBe('438.8125')
    expect(shownNumber(undefined)).toBe('')
    expect(shownNumber(12)).toBe('12')
    expect(readNumber('438,8', int({ min: 1, max: 2e9 }), 'MHz')).toEqual({ value: 438_800_000 })
    expect(readNumber(' 7 ', int())).toEqual({ value: 7 })
  })

  it('says what is wrong with a typed number', () => {
    expect(readNumber('', int())).toEqual({ error: 'Enter a value: this setting is needed.' })
    expect(readNumber('', int({ optional: true }))).toEqual({})
    expect(readNumber('12a', int())).toEqual({ error: 'Enter a whole number, without a decimal point.' })
    expect(readNumber('x', int(), 'MHz')).toEqual({ error: 'Enter a number, e.g. 438.8.' })
    expect(readNumber('x', int({ kind: 'number' }))).toEqual({ error: 'Enter a number, e.g. 438.8.' })
    expect(readNumber('1.5', int())).toEqual({ error: 'Enter a whole number, without a decimal point.' })
    expect(readNumber('1.5', int({ kind: 'number' }))).toEqual({ value: 1.5 })
    expect(readNumber('16', int({ min: 0, max: 15 }))).toEqual({ error: 'Enter a number from 0 to 15.' })
    expect(readNumber('-1', int({ min: 0 }))).toEqual({ error: 'Enter 0 or more.' })
    expect(readNumber('300', int({ max: 255 }))).toEqual({ error: 'Enter 255 or less.' })
    expect(readNumber('3000', int({ min: 1, max: 2e9 }), 'MHz').error).toBe('Enter a number from 0.000001 to 2000.')
  })

  it('needs text where a setting is required', () => {
    expect(checkText(' ', { kind: 'string', optional: false, secret: false })).toBe('Enter a value: this setting is needed.')
    expect(checkText('', { kind: 'string', optional: true, secret: false })).toBeUndefined()
  })

  it('words every check plainly, with what to do', () => {
    for (const text of [
      readNumber('', int()).error!,
      readNumber('x', int()).error!,
      readNumber('9', int({ min: 0, max: 5 })).error!,
    ]) {
      expect(plainLanguageProblems({ text: 'Mistake', detail: text }, { problem: true }), text).toEqual([])
    }
  })
})

describe("the hotspot's diagnostics", () => {
  const d = { path: 'dmr.networks[0].name', message: 'must not be `empty`', kind: 'invalid_value', hint: 'Give it a name.' }

  it('read as one sentence with the hint', () => {
    expect(diagnosticText(d)).toBe('must not be “empty”. Give it a name.')
    expect(diagnosticText({ ...d, hint: undefined, message: 'Done.' })).toBe('Done.')
  })

  it('are found by the field they are about, and the page that shows it', () => {
    const map = byPath([d, { ...d, message: 'second' }, { ...d, path: 'station.callsign' }])
    expect(errorsAt(map, ['dmr', 'networks', 0, 'name'])).toHaveLength(2)
    expect(errorsAt(map, ['station', 'callsign'])).toHaveLength(1)
    expect(errorsAt(map, ['ysf'])).toEqual([])
    expect(shownOn('dmr.networks[0].name', [], ['dmr.networks'])).toBe(true)
    expect(shownOn('dmr.networks', [], ['dmr.networks'])).toBe(true)
    expect(shownOn('dmr.networks.x', [], ['dmr.networks'])).toBe(true)
    expect(shownOn('station.callsign', ['station.callsign'], [])).toBe(true)
    expect(shownOn('rf.region', ['station.callsign'], ['dmr.networks'])).toBe(false)
  })
})
