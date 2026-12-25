// Which modes a service restart interrupts (`apply/idle.rs`).
import { describe, expect, it } from 'vitest'
import { carries, interrupted } from './serviceModes.ts'

describe('serviceModes', () => {
  it('says what each service carries', () => {
    expect(carries('mmdvm-host')).toBe('air')
    expect(carries('dmrgateway')).toBe('network')
    expect(carries('m17-gateway')).toBe('network')
    expect(carries('mosquitto')).toBe('none')
    expect(carries('mmdvm-display')).toBe('none')
    // Unknown to this page: taken to carry everything, as the hotspot does.
    expect(carries('something-new')).toBe('air')
  })

  it('lists the modes that are on and carried by the restarting services', () => {
    const on = (names: string[]) => (m: { name: string }) => names.includes(m.name)
    expect(interrupted(['mmdvm-host'], on(['DMR', 'YSF']))).toEqual(['DMR', 'YSF'])
    expect(interrupted(['ysfgateway'], on(['DMR', 'YSF']))).toEqual(['YSF'])
    expect(interrupted(['dstargateway'], on(['DMR', 'YSF']))).toEqual([])
    expect(interrupted(['mosquitto', 'mmdvm-display'], on(['DMR']))).toEqual([])
    expect(interrupted(['mosquitto', 'dmrgateway'], on(['DMR', 'M17']))).toEqual(['DMR'])
    expect(interrupted([], on(['DMR']))).toEqual([])
  })
})
