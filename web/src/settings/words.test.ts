import { describe, expect, it } from 'vitest'
import { plainLanguageProblems } from '../plain-language.ts'
import type { Editor } from './store.ts'
import type { FieldSpec } from './pages.ts'
import type { Setting } from './schema.ts'
import type { Doc } from './toml.ts'
import { applyText, canApply, changesByPage, changeText, fieldAt, fieldMeta, leaveText, offAir, ownLines, pageOf, restartText, serviceName, settingName, SHOWN_OWN_LINES, summary, unsavedByPage, valueWords } from './words.ts'

const base: Editor = {
  load: 'ready',
  saved: {},
  missing: false,
  draft: { dmr: { networks: [{ name: 'BM' }, {}] } },
  local: {},
  errors: [],
  more: 0,
  warnings: [],
  checking: false,
  apply: { state: 'idle' },
}
const preview = (n: number, restarts: string[] = []) => ({
  changes: Array.from({ length: n }, (_, i) => ({ path: `p${i}`, kind: 'changed' as const, secret: false })),
  more: 0,
  restarts,
  busy: [],
})

describe('what a field says under its help', () => {
  const num: Setting = { kind: 'integer', optional: true, secret: false, default: 10 }
  const spec: FieldSpec = { path: 'x', label: 'settings.modes.inactivity', unit: 'settings.unit.min' }
  const meta = (value: unknown, saved: unknown, o: Partial<Parameters<typeof fieldMeta>[0]> = {}) =>
    fieldMeta({ spec, setting: num, kind: 'integer', value, saved, fresh: false, ...o })

  it('words values as the field shows them', () => {
    const freq: FieldSpec = { path: 'f', label: 'settings.freq.tx', unit: 'settings.unit.mhz', scale: 'MHz' }
    expect(valueWords(438_800_000, { ...num, kind: 'integer' }, freq)).toBe('438.8 MHz')
    expect(valueWords(true, num, spec)).toBe('On')
    expect(valueWords(false, num, spec)).toBe('Off')
    expect(valueWords(undefined, num, spec)).toBe('Not set')
    expect(valueWords('', num, spec)).toBe('Not set')
    expect(valueWords([], num, spec)).toBe('None')
    expect(valueWords([1, 2], num, spec)).toBe('1 and 2')
    const choice: Setting = { kind: 'choice', optional: false, secret: false, choices: ['a', 'b'] }
    expect(valueWords('a', choice, { ...spec, options: { a: 'settings.modes.beaconsOff' } })).toBe('Off')
    expect(valueWords('b', choice, spec)).toBe('b')
    expect(valueWords('N0CALL', { ...num, kind: 'string' }, { path: 'c', label: 'settings.station.callsign' })).toBe('N0CALL')
  })

  it('says what a changed field was, and its default while it differs', () => {
    expect(meta(10, 10)).toEqual({})
    expect(meta(5, 5)).toEqual({ default: '10 min' })
    expect(meta(5, 10)).toEqual({ was: '10 min', default: '10 min' })
    expect(meta(10, 5)).toEqual({ was: '5 min' })
    // Left out is the default.
    expect(meta(10, undefined)).toEqual({})
    expect(meta(undefined, 5)).toEqual({ was: '5 min' })
  })

  it('says the default of an empty box that means it (#571), with nothing to reset', () => {
    const url: Setting = { kind: 'string', optional: true, secret: false, default: 'https://radioid.net/static/user.csv' }
    const source: FieldSpec = { path: 'u', label: 'settings.hostfiles.dmrIdsUrl', emptyDefault: true }
    const of = (value: unknown, s: Setting = url, f: FieldSpec = source) => fieldMeta({ spec: f, setting: s, kind: 'string', value, saved: value, fresh: false })
    expect(of(undefined)).toEqual({ default: 'https://radioid.net/static/user.csv', empty: true })
    expect(of('')).toEqual({ default: 'https://radioid.net/static/user.csv', empty: true })
    // Filled in: as any field, with *Reset to default* while it differs.
    expect(of('https://mirror.example/user.csv')).toEqual({ default: 'https://radioid.net/static/user.csv' })
    expect(of('https://radioid.net/static/user.csv')).toEqual({})
    // A schema without a default to say: nothing.
    expect(of(undefined, { ...url, default: undefined })).toEqual({})
    // The default in words where the schema has none (no MQTT topic prefix).
    const prefix: FieldSpec = { path: 'p', label: 'settings.mqtt.topicPrefix', emptyDefault: 'settings.mqtt.topicPrefixNone' }
    const none: Setting = { kind: 'string', optional: true, secret: false, default: null }
    expect(of(undefined, none, prefix)).toEqual({ default: 'no prefix', empty: true })
    expect(of('ferrospot/N0CALL', none, prefix)).toEqual({ default: 'no prefix' })
    // Without it, an empty box says nothing (as before).
    expect(of(undefined, url, { ...source, emptyDefault: undefined })).toEqual({})
  })

  it('says neither for secrets or new entries, and no default where it means nothing', () => {
    expect(meta('x', 'y', { kind: 'secret' })).toEqual({})
    expect(meta(5, undefined, { fresh: true })).toEqual({ default: '10 min' })
    expect(meta(5, 5, { spec: { ...spec, noDefault: true } })).toEqual({})
    expect(meta(true, false, { kind: 'boolean', setting: { ...num, default: false } })).toEqual({ was: 'Off' })
    expect(meta([1], [1, 2], { kind: 'slots', setting: { ...num, default: [1, 2] } })).toEqual({ was: '1 and 2' })
    for (const d of [null, '', []]) expect(meta('x', 'x', { setting: { ...num, default: d } })).toEqual({})
  })
})

describe('the review words', () => {
  it('name the services, the broker in words', () => {
    expect(['mosquitto', 'mmdvm-host', 'dmrgateway', 'ysfgateway', 'mmdvm-display', 'dstargateway', 'other'].map(serviceName)).toEqual([
      'the message bus',
      'MMDVM-Host',
      'DMRGateway',
      'YSFGateway',
      'MMDVM-Display',
      'DStarGateway',
      'other',
    ])
  })

  it('name settings as their pages do', () => {
    const d = base.draft
    expect(settingName('station.callsign', d)).toBe('Callsign')
    expect(settingName('dmr.networks[0].password', d)).toBe('BM: Password')
    expect(settingName('dmr.networks[1].port', d)).toBe('2: Port')
    expect(settingName('dmr.networks[0]', d)).toBe('BM: the whole entry')
    expect(settingName('dmr.networks[0].tg_rewrite', d)).toBe('BM: tg_rewrite')
    expect(settingName('rf.band_check', d)).toBe('Band check')
    expect(settingName('rf.nope', d)).toBe('rf.nope')
  })

  it('say what changed, never a secret', () => {
    expect(changeText({ path: 'x', kind: 'changed', old: 'a', new: 'b', secret: false })).toBe('a → b')
    expect(changeText({ path: 'x', kind: 'changed', secret: true })).toBe('Changed (hidden)')
    expect(changeText({ path: 'x', kind: 'added', new: '3', secret: false })).toBe('Set to 3')
    expect(changeText({ path: 'x', kind: 'added', secret: false })).toBe('Set')
    expect(changeText({ path: 'x', kind: 'removed', old: '3', secret: false })).toBe('Left out (back to its default)')
    expect(changeText({ path: 'x', kind: 'changed', secret: false })).toBe(' → ')
  })

  it('say a choice in its words, numbers too (#348)', () => {
    const spec: FieldSpec = { path: 'x', label: 'settings.radio.region', options: { 3: 'settings.radio.itu1', qrz: 'settings.station.lookupQrz' } }
    expect(changeText({ path: 'x', kind: 'changed', old: '3', new: 'qrz', secret: false }, spec)).toBe(
      'Region 1: Europe, Africa, the Middle East, northern Asia → QRZ.com',
    )
    expect(changeText({ path: 'x', kind: 'added', new: '3', secret: false }, spec)).toBe('Set to Region 1: Europe, Africa, the Middle East, northern Asia')
    expect(changeText({ path: 'x', kind: 'changed', old: '4', new: '3', secret: false }, spec)).toMatch(/^4 → Region 1/)
    const int: Setting = { kind: 'integer', optional: true, secret: false, default: 3 }
    expect(valueWords(3, int, spec)).toBe('Region 1: Europe, Africa, the Middle East, northern Asia')
    expect(valueWords(4, int, spec)).toBe('4')
    // The field that picks a variant has no reset of its own.
    const tag: Setting = { kind: 'choice', optional: false, secret: false, default: 'none', tag: true, choices: ['none', 'oled'] }
    expect(fieldMeta({ spec, setting: tag, kind: 'choice', value: 'oled', saved: 'oled', fresh: false })).toEqual({})
  })

  it('say a box of your own entries as its added and removed lines (#740)', () => {
    const own = (m17: string | string[]): Doc => ({ hostfiles: { own: { m17 } } })
    const c = { path: 'hostfiles.own.m17' }
    expect(ownLines({ path: 'hostfiles.dmr_ids.url' }, {}, {})).toBeUndefined()
    // Added first, then removed; a note is a line too. The unchanged line isn't said.
    expect(ownLines(c, own(['M17-OLD 192.0.2.1 17000', 'M17-ABC a.example 17000']), own(['M17-ABC a.example 17000', '# mine', 'M17-NEW 192.0.2.9 17000']))).toEqual({
      name: 'M17 reflectors: Your own entries',
      lines: [
        { kind: 'added', text: '# mine' },
        { kind: 'added', text: 'M17-NEW 192.0.2.9 17000' },
        { kind: 'removed', text: 'M17-OLD 192.0.2.1 17000' },
      ],
      more: 0,
    })
    // No box in the saved config, or none left in the draft.
    expect(ownLines(c, {}, own(['A b 1']))?.lines).toEqual([{ kind: 'added', text: 'A b 1' }])
    expect(ownLines(c, own(['A b 1']), {})?.lines).toEqual([{ kind: 'removed', text: 'A b 1' }])
    expect(ownLines(c, own('not a list'), own(['A b 1']))?.lines).toEqual([{ kind: 'added', text: 'A b 1' }])
    // A line there twice counts twice; order, empty lines and spaces at the ends don't count.
    expect(ownLines(c, own(['A b 1']), own(['A b 1', 'A b 1']))?.lines).toEqual([{ kind: 'added', text: 'A b 1' }])
    expect(ownLines(c, own(['A b 1', 'A b 1']), own(['A b 1']))?.lines).toEqual([{ kind: 'removed', text: 'A b 1' }])
    expect(ownLines(c, own(['A b 1', 'C d 2']), own(['  C d 2 ', '', 'A b 1']))).toMatchObject({ lines: [], more: 0 })
    // The first 10, the rest counted.
    const many = Array.from({ length: SHOWN_OWN_LINES + 3 }, (_, i) => `N${i} h 1`)
    const cut = ownLines(c, own(['A b 1']), own(many))!
    expect(cut.lines).toHaveLength(SHOWN_OWN_LINES)
    expect(cut.lines.at(-1)).toEqual({ kind: 'added', text: 'N9 h 1' })
    expect(cut.more).toBe(4)
  })

  it('find the field at a path, the one that applies to the draft (#348)', () => {
    expect(fieldAt('station.callsign', {})?.label).toBe('settings.station.callsign')
    // `when` doesn't hold: still the field, so a review row keeps its name.
    expect(fieldAt('station.cw_id.interval_min', {})?.label).toBe('settings.cwId.interval')
    expect(fieldAt('nope', {})).toBeUndefined()
  })

  it('sum the draft up in the bar', () => {
    expect(summary(base)).toBe('Checking the changes…')
    expect(summary({ ...base, local: { a: 'x' }, errors: [{ path: '', message: 'm', kind: 'syntax' }], more: 1 })).toBe('3 mistakes to fix before applying')
    // A value the browser checked whole counts its own lines, in place of the hotspot's on it.
    const stale = [1, 2].map(() => ({ path: 'hostfiles.own.m17', message: 'm', kind: 'invalid_value' as const }))
    const held = { ...base, local: { 'hostfiles.own.m17': 'x' }, localCount: { 'hostfiles.own.m17': 3 }, errors: [...stale, { path: 'a', message: 'm', kind: 'syntax' as const }] }
    expect(summary(held)).toBe('4 mistakes to fix before applying')
    expect(summary({ ...base, previewError: 'The hotspot did not answer.' })).toBe('The hotspot did not answer.')
    expect(summary({ ...base, preview: preview(0) })).toBe('No changes to apply')
    expect(summary({ ...base, preview: preview(1) })).toBe('1 change · nothing restarts')
    expect(summary({ ...base, preview: preview(2, ['dmrgateway', 'ysfgateway']) })).toBe('2 changes · restarts DMRGateway and YSFGateway')
    // The modes that go off the air come before the programs (#337); a phone gets the count alone.
    const on = { ...base, saved: { dmr: { enabled: true }, ysf: { enabled: true } } }
    expect(summary({ ...on, preview: preview(3, ['mmdvm-host', 'dmrgateway', 'ysfgateway']) })).toBe('3 changes · DMR and YSF go off the air')
    expect(summary({ ...on, preview: preview(1, ['ysfgateway']) })).toBe('1 change · YSF goes off the air')
    expect(summary({ ...on, preview: preview(3, ['mosquitto']) })).toBe('3 changes · restarts the message bus')
    expect(summary({ ...on, preview: preview(3, ['mmdvm-host']) }, false)).toBe('3 changes')
    expect(summary({ ...on, preview: preview(1) }, false)).toBe('1 change')
    expect(summary({ ...on, preview: preview(1), local: { a: 'x' } }, false)).toBe('1 mistake to fix before applying')
    expect(canApply({ ...base, preview: preview(1) })).toBe(true)
    expect(canApply({ ...base, preview: preview(0) })).toBe(false)
    expect(canApply(base)).toBe(false)
    expect(canApply({ ...base, preview: preview(1), local: { a: 'x' } })).toBe(false)
  })

  it('say which modes go off the air: those on, carried by a program that restarts (#337)', () => {
    const saved = { dmr: { enabled: true }, ysf: { enabled: true }, dstar: { enabled: false } }
    expect(offAir(['mmdvm-host', 'dmrgateway', 'ysfgateway'], saved)).toEqual(['DMR', 'YSF'])
    expect(offAir(['dmrgateway'], saved)).toEqual(['DMR'])
    expect(offAir(['dstargateway'], saved)).toEqual([])
    expect(offAir(['mosquitto', 'mmdvm-display'], saved)).toEqual([])
    // A program this page doesn't know: every mode, as the hotspot takes it.
    expect(offAir(['something-new'], { ...saved, m17: { enabled: true } })).toEqual(['DMR', 'YSF', 'M17'])
    expect(offAir(['mmdvm-host'], {})).toEqual([])
    expect(restartText(['mmdvm-host', 'dmrgateway', 'ysfgateway'], saved)).toBe(
      'DMR and YSF go off the air for a few seconds while MMDVM-Host, DMRGateway, and YSFGateway restart.',
    )
    expect(restartText(['dmrgateway'], saved)).toBe('DMR goes off the air for a few seconds while DMRGateway restarts.')
    expect(restartText(['mosquitto'], saved)).toBe('The message bus restarts. Nothing goes off the air.')
    expect(restartText(['mosquitto', 'mmdvm-display'], saved)).toBe('The message bus and MMDVM-Display restart. Nothing goes off the air.')
    expect(restartText([], saved)).toBe('Nothing restarts; the change takes effect at once.')
  })

  it('group the changes by page, in the Settings list order (#337)', () => {
    expect(pageOf('station.callsign')).toBe('station')
    expect(pageOf('dmr.networks[0].password')).toBe('networks')
    expect(pageOf('nope.at_all')).toBeUndefined()
    const change = (path: string) => ({ path, kind: 'changed' as const, secret: false })
    const groups = changesByPage(['nope.at_all', 'dmr.networks[0].name', 'station.location', 'dmr.color_code', 'station.callsign'].map(change))
    expect(groups.map((g) => [g.page, g.changes.map((c) => c.path)])).toEqual([
      ['station', ['station.location', 'station.callsign']],
      ['modes', ['dmr.color_code']],
      ['networks', ['dmr.networks[0].name']],
      [undefined, ['nope.at_all']],
    ])
  })

  it('count the unsaved changes per page, and name the pages when leaving (#337 part 2)', () => {
    // Before the hotspot has answered: the browser's own count.
    const own: Editor = { ...base, saved: { station: { callsign: 'N0CALL' } }, draft: { station: { callsign: 'N0RC' } } }
    expect(unsavedByPage(own)).toEqual([{ page: 'station', count: 1 }])
    expect(leaveText(own)).toBe('1 change on Station is not applied yet.')
    // Once it has: its changes, a setting no page shows under Other settings.
    const change = (path: string) => ({ path, kind: 'changed' as const, secret: false })
    const checked: Editor = { ...own, preview: { changes: ['dmr.color_code', 'nope.at_all', 'station.callsign'].map(change), more: 0, restarts: [], busy: [] } }
    expect(unsavedByPage(checked)).toEqual([
      { page: 'station', count: 1 },
      { page: 'modes', count: 1 },
      { page: undefined, count: 1 },
    ])
    expect(leaveText(checked)).toBe('3 changes on Station, Modes, and Other settings are not applied yet.')
  })

  it('say what the apply is doing, plainly', () => {
    const texts = [
      applyText({ state: 'applying' }),
      applyText({ state: 'waiting', busy: ['DMR'] }),
      applyText({ state: 'waiting', busy: [] }),
      applyText({ state: 'done', restarted: [], restartFailed: 0 }),
      applyText({ state: 'done', restarted: ['dmrgateway'], restartFailed: 0 }),
      applyText({ state: 'done', restarted: ['dmrgateway'], restartFailed: 2 }),
      applyText({ state: 'busy', busy: ['DMR', 'YSF'] }),
      applyText({ state: 'error', message: 'Nope.' }),
    ]
    expect(texts).toEqual([
      'Applying…',
      'Waiting for the call on DMR to end. Nothing is changed until then.',
      'Waiting for the call to end. Nothing is changed until then.',
      'Applied. Nothing needed a restart.',
      'Applied. Restarted DMRGateway.',
      'Applied, but 2 services did not restart. Open System to check them; they pick up the new settings when they start again.',
      'The call on DMR and YSF is still going after 10 minutes, so nothing was changed. Apply now to interrupt it, or try again once the call ends.',
      'Nope.',
    ])
    expect(applyText({ state: 'idle' })).toBeUndefined()
    // M17 alone, where only m17-gateway restarts (#740, UI criterion 15).
    expect(restartText(['m17-gateway'], { m17: { enabled: true }, dmr: { enabled: true } })).toBe('M17 goes off the air for a few seconds while m17-gateway restarts.')
    // Problems say what to do next (NFR-11, #108).
    for (const text of [texts[5]!, texts[6]!]) {
      expect(plainLanguageProblems({ text: 'Apply', detail: text }, { problem: true }), text).toEqual([])
    }
  })
})
