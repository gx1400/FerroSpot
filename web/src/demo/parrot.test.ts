// `?demo-parrot` (#447): a parrot call per verdict, its echo and the route.
import { afterEach, describe, expect, it } from 'vitest'
import { berVerdict } from '../ber.ts'
import { parrotWait } from '../dashboard/parrotReply.ts'
import type { Snapshot } from '../feed.ts'
import { DEMO_PARROT_BER, ECHO_AFTER_MS, setDemoParrot, withDemoParrot } from './parrot.ts'
import { DEMO_STATION } from './scenario.ts'

const T0 = Date.parse('2026-12-19T12:02:30Z')
const base: Snapshot = { connected: true, services: {}, station: DEMO_STATION, last_heard: [] }

afterEach(() => setDemoParrot(null))

describe('withDemoParrot', () => {
  it('leaves the snapshot alone without the switch, or with a value it does not know', () => {
    expect(withDemoParrot(base, T0)).toBe(base)
    setDemoParrot('great', T0)
    expect(withDemoParrot(base, T0)).toBe(base)
  })

  it.each(['good', 'usable', 'poor'] as const)('gives %s a parrot call with that verdict and a route', (verdict) => {
    setDemoParrot(verdict, T0)
    const s = withDemoParrot(base, T0)
    const sent = s.last_heard.find((c) => c.source === 'rf')!
    expect(sent).toMatchObject({ to: '9990', slot: 2, state: 'end' })
    expect(berVerdict(sent.ber_pct!)).toBe(verdict)
    expect(berVerdict(DEMO_PARROT_BER[verdict])).toBe(verdict)
    expect(s.station?.dmr?.parrot).toEqual([{ slot: 2, private_call: 9990, network: 'BM' }])
  })

  it('has the echo of good and poor already, and usable waits for it', () => {
    setDemoParrot('poor', T0)
    expect(withDemoParrot(base, T0).last_heard.map((c) => c.source)).toEqual(['network', 'rf'])
    setDemoParrot('usable', T0)
    expect(withDemoParrot(base, T0).last_heard.map((c) => c.source)).toEqual(['rf'])
    expect(withDemoParrot(base, T0 + ECHO_AFTER_MS).last_heard.map((c) => c.source)).toEqual(['network', 'rf'])
  })

  it("keeps usable's wait inside the Networks card's reply window", () => {
    setDemoParrot('usable', T0)
    const s = withDemoParrot({ ...base, dmr_networks: { BM: { action: 'linking', state: 'logged_in', since: '2026-12-19T11:00:00Z' } } }, T0)
    const wait = parrotWait(s)
    expect(wait?.network).toBe('BM')
    expect(wait!.due).toBeGreaterThan(T0 + ECHO_AFTER_MS)
  })

  it('keeps the list newest first', () => {
    setDemoParrot('good', T0)
    const later = { mode: 'DMR', source: 'network', from: 'K0DEMO', to: 'TG 91', started: '2026-12-19T12:02:25Z', state: 'end' } as const
    const s = withDemoParrot({ ...base, last_heard: [later] }, T0)
    const times = s.last_heard.map((c) => Date.parse(c.started))
    expect([...times].sort((a, b) => b - a)).toEqual(times)
    expect(s.last_heard[0]).toBe(later)
  })
})
