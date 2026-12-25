// D-Star on the Networks card and the status bar (#634, fs-ux's UI criteria).
import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { resetAuth } from './auth/session.ts'
import { NetworksCard } from './dashboard/cards.tsx'
import { networkPills } from './dashboard/summaries.ts'
import { networkRows } from './dashboard/tiles.ts'
import { decodeSnapshot } from './decode.ts'
import { DSTAR_HELP, dstarRows, dstarRowStatus, dstarSummary } from './dstarStatus.ts'
import type { DstarGateway, DstarLink, Snapshot } from './feed.ts'
import { dstarPill } from './radioPills.ts'
import { splitHealthy, statusBarModel } from './statusBar.ts'

const AT = Date.parse('2026-12-22T19:29:28Z')
const time = (iso: string) => `T${iso.slice(11, 16)}`
const link = (linked: boolean, protocol = 'dplus', reflector = 'REF030 C'): DstarLink => ({ reflector, protocol, linked, outgoing: true })
const tried = (result: string, reflector = 'REF030 C'): DstarGateway => ({ last_attempt: { reflector, result, at_ms: AT } })

const snap = (over: Partial<Snapshot> = {}): Snapshot =>
  ({
    connected: true,
    services: {},
    modes: { 'D-Star': { enabled: true }, DMR: { enabled: false }, YSF: { enabled: true } },
    ysf_link: 'US-KCWide',
    dstar_links: [],
    ...over,
  }) as Snapshot

describe('dstar_gateway in the status', () => {
  it('is read and checked', () => {
    const g = { ref_hosts: 0, dplus_reply: 'OKRO', last_attempt: { reflector: 'REF030 C', result: 'refused', at_ms: AT } }
    expect(decodeSnapshot({ connected: true, services: {}, last_heard: [], dstar_gateway: g }).dstar_gateway).toEqual(g)
    expect(() => decodeSnapshot({ connected: true, services: {}, last_heard: [], dstar_gateway: { ref_hosts: -1 } })).toThrow()
  })

  it('takes only attempt times a date can hold', () => {
    const at = (at_ms: number) => ({ connected: true, services: {}, last_heard: [], dstar_gateway: { last_attempt: { reflector: 'REF030 C', result: 'refused', at_ms } } })
    expect(decodeSnapshot(at(8.64e15)).dstar_gateway?.last_attempt?.at_ms).toBe(8.64e15)
    expect(() => decodeSnapshot(at(8.64e15 + 1))).toThrow('at_ms')
    expect(() => decodeSnapshot(at(Number.MAX_SAFE_INTEGER))).toThrow('at_ms')
  })
})

describe('the D-Star row (criteria lines 3-7)', () => {
  it('takes the first state that matches', () => {
    expect(dstarRowStatus([link(true)], tried('refused'), time)).toEqual({
      tone: 'ok',
      text: 'Linked to REF030 C',
      detail: 'Over DPlus',
      name: 'REF030 C',
    })
    expect(dstarRowStatus([link(true, 'dextra', 'XRF757 A')], undefined).detail).toBe('Over DExtra')
    expect(dstarRowStatus([link(true, 'dcs', 'DCS001 B')], undefined).detail).toBe('Over DCS')
    // Linking: the remote control's link, or the log's newer attempt (line 5).
    expect(dstarRowStatus([link(false)], tried('refused'), time)).toMatchObject({ tone: 'pending', text: 'Linking to REF030 C' })
    expect(dstarRowStatus([], tried('linking', 'REF001 A'), time).text).toBe('Linking to REF001 A')
    expect(dstarRowStatus([], tried('refused'), time)).toEqual({
      tone: 'error',
      text: 'Link refused',
      detail: 'REF030 C refused the link at T19:29.',
      name: 'REF030 C',
    })
    expect(dstarRowStatus([], tried('unreachable'), time)).toMatchObject({
      tone: 'warn',
      text: 'Unreachable',
      detail: "REF030 C didn't answer at T19:29.",
    })
    // A link that came up and later went is not linked, settled (line 4).
    expect(dstarRowStatus([], tried('linked'), time)).toEqual({ tone: 'pending', text: 'Not linked', settled: true })
    expect(dstarRowStatus(undefined, undefined)).toEqual({
      tone: 'pending',
      text: 'No report',
      detail: 'DStarGateway has not reported yet',
    })
  })

  it('formats the time in the display clock by default', () => {
    expect(dstarRowStatus([], tried('refused')).detail).toMatch(/^REF030 C refused the link at \d{2}:\d{2}:\d{2}\.$/)
  })
})

describe('the REF rows (criteria lines 8-12)', () => {
  it('show only while they are a problem, hosts first', () => {
    expect(dstarRows(snap({ dstar_gateway: { ref_hosts: 3, dplus_reply: 'OKRW' } })).map((r) => r.id)).toEqual(['dstar'])
    // Unknown (dplus off, or still waiting) and other replies say nothing (line 11).
    expect(dstarRows(snap({ dstar_gateway: { dplus_reply: 'FAIL' } })).map((r) => r.id)).toEqual(['dstar'])
    const both = dstarRows(snap({ dstar_gateway: { ref_hosts: 0, dplus_reply: 'OKRO' } }))
    expect(both.map((r) => [r.label, r.status.text, r.help])).toEqual([
      ['D-Star', 'Not linked', undefined],
      ['D-Star REF hosts', 'No host list', 'hosts'],
      ['D-Star REF login', 'Read-only', 'registration'],
    ])
  })

  it('none with D-Star off, and D-Star comes first among the networks', () => {
    expect(dstarRows(snap({ modes: { 'D-Star': { enabled: false } } }))).toEqual([])
    expect(dstarRows(snap({ modes: undefined }))).toEqual([])
    expect(networkRows(snap()).map((r) => r.id)).toEqual(['dstar', 'ysf'])
  })
})

describe('the D-Star pill (criteria lines 15-16)', () => {
  const rows = (g: DstarGateway, links: DstarLink[] = []) => dstarRows(snap({ dstar_links: links, dstar_gateway: g }), time)

  it("is the row's state, or the first REF trouble while the row is fine", () => {
    expect(dstarSummary(rows({ ref_hosts: 0, dplus_reply: 'OKRO' }))?.text).toBe('No host list')
    expect(dstarSummary(rows({ dplus_reply: 'OKRO' }))?.text).toBe('Read-only')
    expect(dstarSummary(rows({ ...tried('refused'), dplus_reply: 'OKRO' }))?.text).toBe('Link refused')
    expect(dstarSummary(rows({}, [link(true)]))?.text).toBe('Linked to REF030 C')
    expect(dstarSummary([])).toBeUndefined()
  })

  it('folds into one card pill', () => {
    const pills = networkPills(networkRows(snap({ dstar_links: [link(true)], dstar_gateway: { dplus_reply: 'OKRO' } })))
    expect(pills.map((p) => [p.id, p.text, p.tone])).toEqual([
      ['dstar', 'D-Star Read-only', 'warn'],
      ['ysf', 'YSF US-KCWide', 'ok'],
    ])
    expect(networkPills(networkRows(snap({ dstar_links: [link(true)] })))[0]?.text).toBe('D-Star REF030 C')
  })

  it('counts in the status bar when degraded, and Not linked counts as normal', () => {
    const quiet = dstarPill(snap())
    expect(quiet?.status).toMatchObject({ text: 'Not linked', settled: true })
    expect(splitHealthy([quiet!]).normal).toHaveLength(1)
    const refused = dstarPill(snap({ dstar_gateway: tried('refused') }), time)
    expect(refused?.rows).toEqual([['D-Star', 'Link refused. REF030 C refused the link at T19:29.']])
    expect(splitHealthy([refused!]).problems).toHaveLength(1)
    const bar = statusBarModel({ stream: 'open', snapshot: snap({ dstar_gateway: tried('unreachable') }) }, AT)
    expect(bar.links[0]).toMatchObject({ id: 'dstar', status: { tone: 'warn', text: 'Unreachable' } })
    expect(bar.health.tone).toBe('warn')
    expect(dstarPill(snap({ modes: { DMR: { enabled: true } } }))).toBeUndefined()
  })
})

describe('the Networks card', () => {
  const card = (over: Partial<Snapshot>) => render(<NetworksCard feed={{ stream: 'open', snapshot: snap(over) }} />)

  it('reads label, state, detail and help, the reflector kept out of translation', () => {
    card({ dstar_gateway: { ...tried('refused'), ref_hosts: 0, dplus_reply: 'OKRO' } })
    const row = screen.getByTestId('dstar-link')
    expect(row).toHaveTextContent(/^Link refused\s*REF030 C refused the link at \d\d:\d\d:\d\d\.$/)
    expect(row).toHaveAttribute('aria-busy', 'false')
    expect(row.querySelector('bdi[translate="no"]')).toHaveTextContent('REF030 C')
    const hosts = within(screen.getByTestId('dstar-ref-hosts-link')).getByRole('link', { name: /^Host file help\s*\(opens in a new tab\)$/ })
    expect(hosts).toHaveAttribute('href', DSTAR_HELP.hosts.href)
    const login = screen.getByTestId('dstar-ref-login-link')
    expect(login).toHaveTextContent('Read-only')
    expect(within(login).getByRole('link', { name: /^Registration help/ })).toHaveAttribute('href', DSTAR_HELP.registration.href)
    expect(within(login).getByRole('link')).toHaveAttribute('target', '_blank')
    // Tab order: the REF links come before the DMR and YSF rows' controls.
    const links = screen.getAllByRole('link').map((a) => a.textContent)
    expect(links.indexOf('Host file help (opens in a new tab)')).toBeLessThan(links.indexOf('Registration help (opens in a new tab)'))
  })

  it('is busy only while linking or not reported', () => {
    card({ dstar_links: [link(false)] })
    expect(screen.getByTestId('dstar-link')).toHaveAttribute('aria-busy', 'true')
  })

  it('puts the REF links before a DMR row\'s password link in tab order (line 21)', () => {
    resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
    try {
      card({
        modes: { 'D-Star': { enabled: true }, DMR: { enabled: true, supported: true } },
        services: { 'dmr-gateway': 't' },
        station: { dmr_id: 1234567, modem: 'serial', dmr: { networks: [{ name: 'BM', enabled: true, address: 'master.brandmeister.network', port: 62031 }] } } as Snapshot['station'],
        dmr_networks: { BM: { action: 'failed', reason: 'auth', since: 't' } },
        dstar_gateway: { ref_hosts: 0, dplus_reply: 'OKRO' },
      })
      expect(screen.getByTestId('dmr-link-BM')).toHaveTextContent('Auth failed')
      expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual([
        'Host file help (opens in a new tab)',
        'Registration help (opens in a new tab)',
        'Check the password for BM',
        'Open Networks',
      ])
    } finally {
      resetAuth()
    }
  })

  it('is busy while DStarGateway has not reported', () => {
    card({ dstar_links: undefined })
    expect(screen.getByTestId('dstar-link')).toHaveTextContent('No report')
    expect(screen.getByTestId('dstar-link')).toHaveAttribute('aria-busy', 'true')
  })

  it('says Not linked quietly, with no REF rows', () => {
    card({ dstar_gateway: { ref_hosts: 12, dplus_reply: 'OKRW' } })
    expect(screen.getByTestId('dstar-link')).toHaveTextContent('Not linked')
    expect(screen.getByTestId('dstar-link')).toHaveAttribute('aria-busy', 'false')
    expect(screen.queryByTestId('dstar-ref-hosts-link')).toBeNull()
    expect(screen.queryByTestId('dstar-ref-login-link')).toBeNull()
  })
})
