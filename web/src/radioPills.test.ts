// The status bar's radio pills (#186): formats and detail rows.
import { describe, expect, it } from 'vitest'
import { radioName, LOCAL_RADIO } from './currentRadio.ts'
import type { Call, Snapshot } from './feed.ts'
import { dmrPill, freqPill, hostPill, m17Pill, mhz, slotTalkgroups, ysfPill } from './radioPills.ts'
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
    expect(p.label).toBe('Hotspot')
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
    expect(p.label).toBe('Frequency')
    expect(p.rows).toEqual([
      ['Hotspot', '438.750 MHz (simplex)'],
      ['Your radio receives', '438.750 MHz'],
      ['Your radio transmits', '438.750 MHz'],
      ['Radio offset', 'None'],
    ])
  })

  it('shows duplex from the hotspot side and what to program in a radio', () => {
    const p = freqPill({
      rx_frequency_hz: 438_650_000,
      tx_frequency_hz: 433_650_000,
      duplex: true,
    })!
    expect(p.text).toBe('TX 433.650 · RX 438.650 MHz')
    expect(p.short).toBe('433.650 ↔ 438.650')
    expect(p.label).toBe('Frequency')
    expect(p.rows).toEqual([
      ['Hotspot transmits', '433.650 MHz'],
      ['Hotspot receives', '438.650 MHz'],
      ['Your radio receives', '433.650 MHz'],
      ['Your radio transmits', '438.650 MHz'],
      ['Radio offset', '+5.000 MHz (Transmit is 5.000 MHz above receive.)'],
    ])
    expect(p.note).toMatch(/Duplex/)
  })

  it('gives a negative offset and calls a simplex split a split', () => {
    const p = freqPill({
      rx_frequency_hz: 433_650_000,
      tx_frequency_hz: 438_650_000,
      duplex: false,
    })!
    expect(p.rows).toContainEqual(['Radio offset', '−5.000 MHz (Transmit is 5.000 MHz below receive.)'])
    expect(p.note).toMatch(/Split/)
  })

  it('gives the sheet every frequency exactly, on a 6.25 kHz step, and keeps the pill short', () => {
    const p = freqPill({
      rx_frequency_hz: 438_806_250,
      tx_frequency_hz: 433_806_250,
      duplex: true,
    })!
    expect(p.short).toBe('433.8062 ↔ 438.8062')
    expect(p.rows.slice(0, 4)).toEqual([
      ['Hotspot transmits', '433.80625 MHz'],
      ['Hotspot receives', '438.80625 MHz'],
      ['Your radio receives', '433.80625 MHz'],
      ['Your radio transmits', '438.80625 MHz'],
    ])
    const simplex = freqPill({ rx_frequency_hz: 438_806_250, tx_frequency_hz: 438_806_250, duplex: false })!
    expect(simplex.text).toBe('438.8062 MHz')
    expect(simplex.rows[0]).toEqual(['Hotspot', '438.80625 MHz (simplex)'])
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
      station: { dmr_id: 1234567, modem: 'serial', dmr: { color_code: 1, slots: [2], networks: [] } },
      dmr_networks: { BM: { action: 'linking', state: 'logged_in', since: 't' } },
      last_heard: [call(2, 'TG 313136'), call(2, 'TG 3100')],
    })
    const p = dmrPill(s, WAITING)!
    // One wording for every pill (#130): the state, then the network.
    expect(p.status).toEqual({ tone: 'ok', text: 'Logged in' })
    expect(p.values).toEqual(['BM', 'CC1', 'TS2 313136 +1'])
    expect(p.name).toBe('DMR Logged in to BM, colour code 1, time slot 2 talkgroup 313136, 3100')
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
    expect(p.status).toEqual({ tone: 'ok', text: 'Linked' })
    expect(p.values).toEqual(['US-KCWide'])
    expect(p.name).toBe('YSF linked to US-KCWide')
    expect(p.rows).toEqual([
      ['Room', 'US-KCWide'],
      ['Protocol', 'YSF'],
    ])
  })

  it('waits while the gateway links, and warns when unlinked (#130)', () => {
    const linking = ysfPill(
      snap({ ysf_gateway: { action: 'linking', reflector: 'FCS00120', since: 't' } }),
      WAITING,
    )!
    expect(linking.status).toEqual({ tone: 'pending', text: 'Linking' })
    expect(linking.values).toEqual(['FCS00120'])
    expect(linking.name).toBe('YSF Linking to FCS00120')
    const p = ysfPill(snap({ ysf_gateway: { action: 'unlinked', since: 't' } }), WAITING)!
    expect(p.status).toEqual({ tone: 'warn', text: 'Unlinked' })
    expect(p.name).toBe('YSF Unlinked')
    expect(p.rows).toEqual([['Room', 'Not linked']])
    expect(ysfPill(undefined, WAITING)!.status).toBe(WAITING)
    expect(ysfPill(snap({ modes: { YSF: { enabled: false } } }), WAITING)).toBeUndefined()
  })
})

describe('m17Pill (#275)', () => {
  const link = (action: string, reason?: string) => ({
    action,
    since: 't',
    reflector: 'M17-M17',
    module: 'C',
    ...(reason && { reason }),
  })
  const m17 = (over: Partial<Snapshot>) => snap({ services: { 'm17-gateway': 't' }, ...over })

  it('shows the linked reflector and module after Linked', () => {
    const p = m17Pill(m17({ m17_gateway: link('linking', 'established') }))!
    expect(p).toEqual({
      id: 'm17',
      label: 'M17',
      status: { tone: 'ok', text: 'Linked' },
      values: ['M17-M17 C'],
      name: 'M17 linked to M17-M17 C',
      rows: [['Reflector', 'M17-M17 C']],
    })
    // Linked without a name (a report missing the reflector): no value.
    const bare = m17Pill(m17({ m17_gateway: { action: 'linking', reason: 'established', since: 't' } }))!
    expect(bare).toMatchObject({ status: { tone: 'ok', text: 'Linked' }, values: [], name: 'M17 Linked' })
  })

  it('says unlinked (amber, as YSF) while not linked, and the trouble when the link has some', () => {
    const idle = m17Pill(m17({}))!
    expect(idle.status).toEqual({ tone: 'warn', text: 'Unlinked' })
    expect(idle.name).toBe('M17 Unlinked')
    expect(idle.rows).toEqual([['Reflector', 'Not linked']])
    expect(m17Pill(m17({ m17_gateway: link('unlinked', 'shutdown') }))!.status).toEqual({ tone: 'warn', text: 'Unlinked' })
    // Asked for, not yet answered: linking (grey, not a fault), with the reflector named.
    const linking = m17Pill(m17({ m17_gateway: link('linking', 'startup') }))!
    expect(linking).toMatchObject({
      status: { tone: 'pending', text: 'Linking' },
      values: ['M17-M17 C'],
      name: 'M17 Linking to M17-M17 C',
    })
    const failed = m17Pill(m17({ m17_gateway: link('failed', 'rejected') }))!
    expect(failed.status).toMatchObject({ tone: 'error', text: 'Link failed' })
    expect(failed.values).toEqual([])
    expect(failed.name).toBe('M17 Link failed')
    expect(m17Pill(m17({ m17_gateway: link('relinking') }))!.status.tone).toBe('warn')
  })

  it('says what the Networks row says before m17-gateway has reported', () => {
    const p = m17Pill(snap({ modes: { M17: { enabled: true } } }))!
    expect(p.status).toMatchObject({ tone: 'pending', text: 'No report' })
    expect(p.name).toBe('M17 No report')
  })

  it('is absent without M17: no snapshot, no m17-gateway, or turned off', () => {
    expect(m17Pill(undefined)).toBeUndefined()
    expect(m17Pill(snap())).toBeUndefined()
    expect(m17Pill(m17({ modes: { M17: { enabled: false } } }))).toBeUndefined()
  })
})
