import { describe, expect, it } from 'vitest'
import { plainLanguageProblems } from '../plain-language.ts'
import type { Editor } from './store.ts'
import type { FieldSpec } from './pages.ts'
import type { Setting } from './schema.ts'
import {
  applyText,
  canApply,
  changedPages,
  changeText,
  fieldMeta,
  offAir,
  pageOf,
  restartText,
  serviceName,
  settingName,
  staysInEditor,
  summary,
  valueWords,
} from './words.ts'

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
    const freq: FieldSpec = { path: 'f', label: 'settings.radio.tx', unit: 'settings.unit.mhz', scale: 'MHz' }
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
    expect(['mosquitto', 'mmdvm-host', 'dmrgateway', 'ysfgateway', 'mmdvm-display', 'other'].map(serviceName)).toEqual([
      'the message bus',
      'MMDVM-Host',
      'DMRGateway',
      'YSFGateway',
      'MMDVM-Display',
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
    expect(settingName('rf.band_check', d)).toBe('rf.band_check')
  })

  it('say what changed, never a secret', () => {
    expect(changeText({ path: 'x', kind: 'changed', old: 'a', new: 'b', secret: false })).toBe('a → b')
    expect(changeText({ path: 'x', kind: 'changed', secret: true })).toBe('Changed (hidden)')
    expect(changeText({ path: 'x', kind: 'added', new: '3', secret: false })).toBe('Set to 3')
    expect(changeText({ path: 'x', kind: 'added', secret: false })).toBe('Set')
    expect(changeText({ path: 'x', kind: 'removed', old: '3', secret: false })).toBe('Left out (back to its default)')
    expect(changeText({ path: 'x', kind: 'changed', secret: false })).toBe(' → ')
  })

  it('sum the draft up in the bar', () => {
    expect(summary(base)).toBe('Checking the changes…')
    expect(summary({ ...base, local: { a: 'x' }, errors: [{ path: '', message: 'm', kind: 'syntax' }], more: 1 })).toBe('3 mistakes to fix before applying')
    expect(summary({ ...base, previewError: 'The hotspot did not answer.' })).toBe('The hotspot did not answer.')
    expect(summary({ ...base, preview: preview(0) })).toBe('No changes to apply')
    expect(summary({ ...base, preview: preview(1) })).toBe('1 change · nothing restarts')
    expect(summary({ ...base, preview: preview(2, ['dmrgateway', 'ysfgateway']) })).toBe('2 changes · restarts DMRGateway and YSFGateway')
    const on = { dmr: { enabled: true }, ysf: { enabled: true } }
    expect(summary({ ...base, saved: on, preview: preview(1, ['mmdvm-host']) })).toBe('1 change · DMR and YSF off the air for a few seconds')
    expect(summary({ ...base, saved: on, preview: preview(2, ['ysfgateway']) })).toBe('2 changes · YSF off the air for a few seconds')
  })

  it('name the modes the restarts cut: those that are on', () => {
    const on = { dmr: { enabled: true }, ysf: { enabled: false } }
    expect(offAir(['mmdvm-host'], on)).toEqual(['DMR'])
    expect(offAir(['ysfgateway', 'mosquitto'], on)).toEqual([])
    expect(offAir(['dmrgateway'], { dmr: { enabled: true }, ysf: { enabled: true } })).toEqual(['DMR'])
    expect(offAir(['mmdvm-host'], {})).toEqual([])
    expect(restartText([], on)).toBe('Nothing restarts; the change takes effect at once.')
    expect(restartText(['mmdvm-host', 'dmrgateway'], on)).toBe('MMDVM-Host and DMRGateway will restart, so DMR goes off the air for a few seconds.')
    expect(restartText(['mmdvm-host'], { dmr: { enabled: true }, ysf: { enabled: true } })).toBe('MMDVM-Host will restart, so DMR and YSF go off the air for a few seconds.')
    expect(restartText(['ysfgateway'], on)).toBe('YSFGateway will restart. No mode is on, so nothing goes off the air.')
  })

  it('find the pages with unsaved changes, and the links that stay in the editor', () => {
    const saved = { station: { callsign: 'N0CALL', cw_id: { enabled: false } }, dmr: { networks: [{ name: 'BM' }] } }
    expect(changedPages({ saved, draft: saved })).toEqual([])
    const draft = { station: { callsign: 'N0RC', cw_id: { enabled: true, interval_min: 5 } }, dmr: { networks: [] }, metrics: { enabled: true } }
    expect(changedPages({ saved, draft })).toEqual([
      { page: 'station', count: 3 },
      { page: 'networks', count: 1 },
    ])
    expect(pageOf('dmr.networks[0].password')?.page).toBe('networks')
    expect(pageOf('metrics.enabled')).toBeUndefined()
    for (const to of ['/settings', '/settings/', '/settings/radio', '/settings/modes?x=1#a']) expect(staysInEditor(to)).toBe(true)
    for (const to of ['/', '/settings/security', '/settings/screen', '/settings/radio/x', '/activity']) expect(staysInEditor(to)).toBe(false)
    expect(canApply({ ...base, preview: preview(1) })).toBe(true)
    expect(canApply({ ...base, preview: preview(0) })).toBe(false)
    expect(canApply(base)).toBe(false)
    expect(canApply({ ...base, preview: preview(1), local: { a: 'x' } })).toBe(false)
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
      'The call on DMR and YSF is still going after 10 minutes, so nothing was changed. Apply now to interrupt it, or try again later.',
      'Nope.',
    ])
    expect(applyText({ state: 'idle' })).toBeUndefined()
    // Problems say what to do next (NFR-11, #108).
    for (const text of [texts[5]!, texts[6]!]) {
      expect(plainLanguageProblems({ text: 'Apply', detail: text }, { problem: true }), text).toEqual([])
    }
  })
})
