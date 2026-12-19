// The status bar's radio pills (#186): formats and detail rows.
import { describe, expect, it } from 'vitest'
import { radioName, LOCAL_RADIO } from './currentRadio.ts'
import type { Call, Snapshot } from './feed.ts'
import { dmrPill, freqPill, hostPill, mhz, slotTalkgroups, ysfPill } from './radioPills.ts'
import type { Status } from './status.ts'

const WAITING: Status = { tone: 'pending', text: 'Waiting' }

const call = (slot: number, to: string, over: Partial<Call> = {}): Call => ({
  mode: 'DMR',
  source: 'network',
  slot,
  from: 'N0CALL',
  to,
  started: '2026-12-19T12:00:00.000Z',
  state: 'end',
  ...over,
})

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  connected: true,
  services: {},
  last_heard: [],
  ...over,
})

describe('mhz', () => {
  it('keeps three decimals, four for 12.5 kHz steps', () => {
    expect(mhz(438_750_000)).toBe('438.750')
    expect(mhz(438_812_500)).toBe('438.8125')
    expect(mhz(5_000_000)).toBe('5.000')
  })
})

describe('host pill', () => {
  it('names the hotspot, or is left out without a name', () => {
    expect(hostPill(undefined)).toBeUndefined()
    expect(hostPill('')).toBeUndefined()
    const p = hostPill('ferro-pi5')!
    expect(p.text).toBe('ferro-pi5')
    expect(p.label).toBe('Hotspot ferro-pi5')
    expect(p.rows).toEqual([['Name', 'ferro-pi5']])
  })

  it('prefers the radio display name from the current radio (decision 32)', () => {
    expect(radioName(LOCAL_RADIO, 'ferro-pi5')).toBe('ferro-pi5')
    expect(radioName({ id: 'r2', name: 'Shack' }, 'ferro-pi5')).toBe('Shack')
  })
})

describe('frequency pill', () => {
  it('is left out before the config is known', () => {
    expect(freqPill(undefined)).toBeUndefined()
  })

  it('shows a simplex frequency once', () => {
    const p = freqPill({
      rx_frequency_hz: 438_750_000,
      tx_frequency_hz: 438_750_000,
      duplex: false,
    })!
    expect(p.text).toBe('438.750 MHz')
    expect(p.short).toBe('438.750')
    expect(p.label).toBe('Frequency 438.750 MHz')
    expect(p.rows).toContainEqual(['Your radio', '438.750 MHz, no offset'])
  })

  it('shows duplex from the hotspot side and what to program in a radio', () => {
    const p = freqPill({
      rx_frequency_hz: 438_650_000,
      tx_frequency_hz: 433_650_000,
      duplex: true,
    })!
    expect(p.text).toBe('TX 433.650 · RX 438.650 MHz')
    expect(p.short).toBe('433.650 ↔ 438.650')
    expect(p.label).toBe('Transmit 433.650 MHz, receive 438.650 MHz')
    expect(p.rows).toEqual([
      ['Hotspot transmits', '433.650 MHz'],
      ['Hotspot receives', '438.650 MHz'],
      ['Your radio receives', '433.650 MHz'],
      ['Your radio transmits', '438.650 MHz'],
      ['Radio offset', '+5.000 MHz'],
    ])
    expect(p.note).toMatch(/Duplex/)
  })

  it('gives a negative offset and calls a simplex split a split', () => {
    const p = freqPill({
      rx_frequency_hz: 433_650_000,
      tx_frequency_hz: 438_650_000,
      duplex: false,
    })!
    expect(p.rows).toContainEqual(['Radio offset', '−5.000 MHz'])
    expect(p.note).toMatch(/Split/)
  })
})

describe('DMR pill', () => {
  it('collects talkgroups per slot, newest first, without repeats', () => {
    const calls = [
      call(2, 'TG 313136'),
      call(1, 'TG 91'),
      call(2, 'TG 3100'),
      call(2, 'TG 313136'),
      call(2, '1234567'),
      call(2, 'TG 9', { mode: 'YSF' }),
      call(0, 'TG 8'),
    ]
    expect(slotTalkgroups(calls)).toEqual([
      { slot: 1, talkgroups: ['91'] },
      { slot: 2, talkgroups: ['313136', '3100'] },
    ])
  })

  it('shows the login, colour code and talkgroups', () => {
    const s = snap({
      radio: { rx_frequency_hz: 1, tx_frequency_hz: 1, duplex: false, dmr_color_code: 1 },
      dmr_networks: { BM: { action: 'linking', state: 'logged_in', since: 't' } },
      last_heard: [call(2, 'TG 313136'), call(2, 'TG 3100')],
    })
    const p = dmrPill(s, WAITING)!
    expect(p.status).toEqual({ tone: 'ok', text: 'BM' })
    expect(p.values).toEqual(['CC1', 'TS2 313136 +1'])
    expect(p.name).toBe('DMR BM, colour code 1, time slot 2 talkgroup 313136, 3100')
    expect(p.rows).toEqual([
      ['Network', 'BM, logged in'],
      ['Colour code', '1'],
      ['Time slot 2', 'TG 313136, TG 3100'],
    ])
    expect(p.note).toMatch(/SelfCare/)
  })

  it('says what is not known yet, and waits for the first snapshot', () => {
    const p = dmrPill(snap({ services: { 'dmr-gateway': 't' } }), WAITING)!
    expect(p.values).toEqual([])
    expect(p.rows).toEqual([
      ['Network', 'Gateway up'],
      ['Colour code', 'Not known'],
      ['Talkgroups', 'None heard yet'],
    ])
    expect(dmrPill(undefined, WAITING)!.status).toBe(WAITING)
  })

  it('is left out when DMR is off', () => {
    expect(dmrPill(snap({ modes: { DMR: { enabled: false } } }), WAITING)).toBeUndefined()
  })
})

describe('YSF pill', () => {
  it('shows the linked room', () => {
    const p = ysfPill(
      snap({
        ysf_link: 'US-KCWide',
        ysf_gateway: { action: 'linking', reflector: 'US-KCWide', protocol: 'ysf', since: 't' },
      }),
      WAITING,
    )!
    expect(p.status).toEqual({ tone: 'ok', text: 'US-KCWide' })
    expect(p.name).toBe('YSF linked to US-KCWide')
    expect(p.rows).toEqual([
      ['Room', 'US-KCWide'],
      ['Protocol', 'YSF'],
    ])
  })

  it('falls back to the gateway link, and says unlinked', () => {
    const linked = ysfPill(
      snap({ ysf_gateway: { action: 'linking', reflector: 'FCS00120', since: 't' } }),
      WAITING,
    )!
    expect(linked.status.text).toBe('FCS00120')
    const p = ysfPill(snap({ ysf_gateway: { action: 'unlinked', since: 't' } }), WAITING)!
    expect(p.status).toEqual({ tone: 'pending', text: 'Unlinked' })
    expect(p.name).toBe('YSF Unlinked')
    expect(p.rows).toEqual([['Room', 'Not linked']])
    expect(ysfPill(undefined, WAITING)!.status).toBe(WAITING)
    expect(ysfPill(snap({ modes: { YSF: { enabled: false } } }), WAITING)).toBeUndefined()
  })
})
