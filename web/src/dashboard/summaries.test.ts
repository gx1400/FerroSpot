import { describe, expect, it } from 'vitest'
import { healthPill, modePills, networkPills, radioLine, servicePills, shortMhz } from './summaries.ts'

describe('folded card summaries (#260)', () => {
  it('names each service shortly, with its state in words', () => {
    expect(
      servicePills([
        { id: 'mmdvm-host', name: 'MMDVM-Host', status: { tone: 'ok', text: 'Running' } },
        { id: 'dmr-gateway', name: 'DMRGateway', status: { tone: 'error', text: 'Stopped' } },
        { id: 'mqtt-broker', name: 'MQTT broker', status: { tone: 'pending', text: 'Restarting' } },
        { id: 'other', name: 'other', status: { tone: 'ok', text: 'Reporting' } },
        { id: 'm17-gateway', name: 'm17-gateway', status: { tone: 'ok', text: 'Reporting' } },
      ]),
    ).toEqual([
      { id: 'mmdvm-host', tone: 'ok', text: 'host', state: 'MMDVM-Host: Running' },
      { id: 'dmr-gateway', tone: 'error', text: 'dmrgw', state: 'DMRGateway: Stopped' },
      { id: 'mqtt-broker', tone: 'pending', text: 'mqtt', state: 'MQTT broker: Restarting' },
      { id: 'other', tone: 'ok', text: 'other', state: 'other: Reporting' },
      { id: 'm17-gateway', tone: 'ok', text: 'm17gw', state: 'm17-gateway: Reporting' },
    ])
  })

  it('shows each network, the reflector once linked, and a problem in words', () => {
    expect(
      networkPills([
        { id: 'dmr-BM', label: 'DMR BM', status: { tone: 'ok', text: 'Logged in' } },
        { id: 'dmr-TGIF', label: 'DMR TGIF', status: { tone: 'error', text: 'Auth failed', detail: 'Check the password.' } },
        { id: 'ysf', label: 'YSF', status: { tone: 'ok', text: 'Linked to US-KCWide' } },
        { id: 'dmr', label: 'DMR', status: { tone: 'pending', text: 'Waiting' } },
        { id: 'm17', label: 'M17', status: { tone: 'ok', text: 'Linked to M17-M17 C' } },
      ]),
    ).toEqual([
      { id: 'dmr-BM', tone: 'ok', text: 'BM', state: 'DMR BM: Logged in' },
      { id: 'dmr-TGIF', tone: 'error', text: 'TGIF Auth failed', state: 'DMR TGIF: Auth failed. Check the password.' },
      { id: 'ysf', tone: 'ok', text: 'YSF US-KCWide', state: 'YSF: Linked to US-KCWide' },
      { id: 'dmr', tone: 'pending', text: 'DMR', state: 'DMR: Waiting' },
      { id: 'm17', tone: 'ok', text: 'M17 M17-M17 C', state: 'M17: Linked to M17-M17 C' },
    ])
  })

  it('lists the modes that are on, with a fault and its reason', () => {
    expect(
      modePills([
        { mode: 'DMR', key: 'dmr', state: 'enabled', tone: 'ok', text: 'Enabled', detail: 'In use' },
        { mode: 'YSF', key: 'ysf', state: 'fault', tone: 'error', text: 'Fault', detail: 'The modem is closed.' },
        { mode: 'P25', key: 'p25', state: 'disabled', tone: 'pending', text: 'Disabled' },
        { mode: 'NXDN', key: 'nxdn', state: 'fault', tone: 'error', text: 'Fault' },
      ]),
    ).toEqual([
      { id: 'dmr', tone: 'ok', text: 'DMR', state: 'DMR: Enabled' },
      { id: 'ysf', tone: 'error', text: 'YSF', state: 'YSF: Fault. The modem is closed.' },
      { id: 'nxdn', tone: 'error', text: 'NXDN', state: 'NXDN: Fault' },
    ])
    expect(modePills([{ mode: 'DMR', key: 'dmr', state: 'disabled', tone: 'pending', text: 'Disabled' }])).toEqual([
      { id: 'none', tone: 'pending', text: 'None on', state: 'No modes are on' },
    ])
  })

  it('sums System health up: OK, Checking, or how many need a look', () => {
    expect(healthPill([['Backend', { tone: 'ok', text: 'OK' }]])).toEqual({ id: 'health', tone: 'ok', text: 'OK', state: 'All OK' })
    expect(healthPill([['Backend', { tone: 'pending', text: 'Checking' }]])).toMatchObject({ text: 'Checking' })
    expect(
      healthPill([
        ['Backend', { tone: 'error', text: 'Unreachable' }],
        ['Configuration', { tone: 'ok', text: 'Valid' }],
        ['Live feed', { tone: 'warn', text: 'Reconnecting' }],
      ]),
    ).toEqual({ id: 'health', tone: 'error', text: '2', state: '2 problems: Backend, Live feed' })
  })

  it('writes the radio as frequencies and duplex, simplex or split', () => {
    expect(shortMhz(438_650_000)).toBe('438.650')
    expect(shortMhz(438_812_500)).toBe('438.8125')
    expect(radioLine(undefined)).toBeUndefined()
    expect(radioLine({ rx_frequency_hz: 438_650_000, tx_frequency_hz: 433_650_000, duplex: true })).toEqual({
      text: '438.650/433.650 · duplex',
      state: 'RX 438.650 MHz, TX 433.650 MHz, duplex',
    })
    expect(radioLine({ rx_frequency_hz: 438_800_000, tx_frequency_hz: 438_800_000, duplex: false })).toEqual({
      text: '438.800 · simplex',
      state: '438.800 MHz, simplex',
    })
    expect(radioLine({ rx_frequency_hz: 438_800_000, tx_frequency_hz: 433_800_000, duplex: false })?.text).toBe(
      '438.800/433.800 · split',
    )
  })
})
