// The setup's steps (#127): built from the settings pages' sections, and
// which step shows a mistake.
import { describe, expect, it } from 'vitest'
import { isStepId, STEPS, stepErrors, stepIndex, stepOf } from './steps.ts'

const DMR_ON = { dmr: { enabled: true } }

describe('setup steps', () => {
  it('takes each step’s sections from the settings pages', () => {
    expect(STEPS.map((s) => s.id)).toEqual(['station', 'modem', 'network', 'review'])
    expect(STEPS.map((s) => s.spec?.sections.length ?? 0)).toEqual([2, 2, 4, 0])
    expect(STEPS.filter((s) => s.secrets).map((s) => s.id)).toEqual(['network'])
    expect(stepIndex('review')).toBe(3)
    expect(isStepId('modem')).toBe(true)
    expect(isStepId('calibrate')).toBe(false)
    expect(isStepId(undefined)).toBe(false)
  })

  it('draws the modem type and port from the Radio page, so both screens share their words (#738)', () => {
    const fields = STEPS[1]!.spec!.sections.flatMap((s) => ('fields' in s ? s.fields : []))
    const kind = fields.find((f) => f.path === 'modem.kind')!
    expect(kind.options).toEqual({
      serial: 'settings.radio.modemSerial',
      sx1255: 'settings.radio.modemSx1255',
      null: 'settings.radio.modemNull',
    })
    expect(Object.keys(kind.options!)).toEqual(['serial', 'sx1255', 'null'])
    expect(fields.find((f) => f.path === 'modem.port')).toMatchObject({
      help: 'settings.radio.portHelp',
      tip: 'settings.radio.portTip',
    })
  })

  it('finds the step that shows a setting', () => {
    expect(stepOf('station.callsign', {})).toBe('station')
    expect(stepOf('rf.tx_frequency_hz', {})).toBe('modem')
    expect(stepOf('ysf.enabled', {})).toBe('network')
    // A network's settings show while DMR is on.
    expect(stepOf('dmr.networks[0].password', DMR_ON)).toBe('network')
    expect(stepOf('dmr.networks[0].password', {})).toBeUndefined()
    expect(stepOf('mqtt.host', {})).toBeUndefined()
    const errors = [
      { path: 'station.callsign', message: 'm', kind: 'k' },
      { path: 'mqtt.host', message: 'm', kind: 'k' },
    ]
    expect(stepErrors(STEPS[0]!, errors, {})).toEqual([errors[0]])
    expect(stepErrors(STEPS[3]!, errors, {})).toEqual([])
  })
})
