/// <reference types="node" />
// Status bar (docs/ux.md, "Status bar"): derivation from the feed, and the bar itself.
import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Link } from './connection.ts'
import type { Call, Feed, Snapshot } from './feed.ts'
import { DisplaySettingsHost } from './DisplaySettings.tsx'
import { displaySheet } from './displaySheet.ts'
import StatusBar from './StatusBar.tsx'
import { linkPills, modeKey, normalChipText, nowSlot, splitHealthy, statusBarModel } from './statusBar.ts'
import { barClass, foldOrder, resetPills, setPillShown, STATUS_BAR_KEY } from './statusBarPrefs.ts'

// The shared connection (connection.ts) is replaced by a fixed feed.
const conn = vi.hoisted(() => ({
  feed: { stream: 'connecting' } as Feed,
  lost: false,
  link: { beats: 0, intervalMs: 5000, reconnects: 0, stale: false, silent: false } as Link,
  retries: 0,
}))
vi.mock('./connection.ts', () => ({
  useStatusFeed: () => conn.feed,
  // The Program your radio sheet and the link providers read slices of it.
  feedSlice: (...keys: string[]) => keys,
  useFeedSlice: () => conn.feed,
  useConnectionLost: () => conn.lost,
  useLink: () => conn.link,
  retryNow: () => {
    conn.retries++
  },
}))

const NOW = Date.parse('2026-12-17T12:00:00.000Z')

const active = (source: 'rf' | 'network'): Call => ({
  mode: 'DMR',
  source,
  slot: 2,
  from: 'N0CALL',
  to: 'TG 91',
  started: new Date(NOW - 12_000).toISOString(),
  state: 'start',
})

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  connected: true,
  mode: 'idle',
  modem_open: true,
  ysf_link: 'DEMO-REFLECTOR',
  services: { 'dmr-gateway': new Date(NOW).toISOString() },
  last_heard: [],
  ...over,
})

const open = (s: Snapshot): Feed => ({ stream: 'open', snapshot: s })

afterEach(() => {
  vi.useRealTimers()
  conn.lost = false
  conn.link = { beats: 0, intervalMs: 5000, reconnects: 0, stale: false, silent: false }
  conn.retries = 0
})

describe('status bar model', () => {
  it('is idle with nothing on air', () => {
    const m = statusBarModel(open(snap()), NOW)
    expect(m.now).toEqual({ active: false, text: 'Idle' })
    expect(m.modem).toMatchObject({ tone: 'ok', text: 'Open' })
    expect(m.connection).toMatchObject({ tone: 'ok', text: 'Live' })
    expect(m.health).toEqual({ tone: 'ok', text: 'Normal' })
  })

  it('shows an RF call as RX (green) and a network call as TX (red), with a running timer', () => {
    expect(nowSlot(open(snap({ last_heard: [active('rf')] })), NOW)).toEqual({
      active: true,
      dir: 'RX',
      mode: 'DMR TS2',
      modeKey: 'dmr',
      from: 'N0CALL',
      to: 'TG 91',
      timer: '12.0 s',
    })
    expect(nowSlot(open(snap({ last_heard: [active('network')] })), NOW)).toMatchObject({ dir: 'TX' })
  })

  it('reports a modem problem in the health pill', () => {
    const m = statusBarModel(open(snap({ modem_open: false, modem_problem: 'No reply' })), NOW)
    expect(m.modem).toMatchObject({ tone: 'error', text: 'Closed', detail: expect.stringMatching(/^No reply\. Check the modem board/) })
    expect(m.health).toEqual({ tone: 'error', text: '1 problem' })
  })

  it('warns about an unlinked reflector, and waits for a link with no report yet (#130)', () => {
    const m = statusBarModel(open(snap({ ysf_link: undefined, services: {} })), NOW)
    expect(m.links).toEqual([
      { id: 'dmr', label: 'DMR', status: { tone: 'pending', text: 'No report' } },
      { id: 'ysf', label: 'YSF', status: { tone: 'warn', text: 'Unlinked' } },
    ])
    expect(m.health).toEqual({ tone: 'warn', text: '1 problem' })
    expect(statusBarModel(open(snap()), NOW).links[1]!.status).toEqual({ tone: 'ok', text: 'Linked' })
  })

  it('leaves a mode that is off out of the links and the health (#130)', () => {
    const dmrOnly = snap({ ysf_link: undefined, modes: { DMR: { enabled: true }, YSF: { enabled: false } } })
    const m = statusBarModel(open(dmrOnly), NOW)
    expect(m.health).toEqual({ tone: 'ok', text: 'Normal' })
    // The phone health line is built from `links`, so it has no YSF entry either.
    expect(m.links.map((l) => l.id)).toEqual(['dmr'])
    const ysfOnly = statusBarModel(open(snap({ modes: { DMR: { enabled: false } } })), NOW)
    expect(ysfOnly.links.map((l) => l.id)).toEqual(['ysf'])
  })

  it('waits while YSF is linking, the same as the YSF pill, and does not count it (#130)', () => {
    const linking = snap({
      ysf_link: undefined,
      ysf_gateway: { action: 'linking', reflector: 'FCS00120', since: new Date(NOW).toISOString() },
    })
    const m = statusBarModel(open(linking), NOW)
    expect(m.links[1]!.status).toEqual({ tone: 'pending', text: 'Linking' })
    expect(m.health).toEqual({ tone: 'ok', text: 'Normal' })
  })

  it('says when idle who was heard last, and how long ago (#130)', () => {
    const heard = { ...active('rf'), state: 'end' as const, started: new Date(NOW - 125_000).toISOString() }
    expect(nowSlot(open(snap({ last_heard: [heard] })), NOW)).toEqual({
      active: false,
      text: 'Idle · last heard N0CALL 2 min ago',
      last: { from: 'N0CALL', ago: '2 min ago' },
    })
    // Nothing heard yet: just Idle.
    expect(nowSlot(open(snap()), NOW)).toEqual({ active: false, text: 'Idle' })
  })

  it('splits the pills into problems and the healthy rest, and words the chip (#130)', () => {
    const ok = { status: { tone: 'ok', text: 'Open' } } as const
    const warn = { status: { tone: 'warn', text: 'Unlinked' } } as const
    const wait = { status: { tone: 'pending', text: 'Waiting' } } as const
    expect(splitHealthy([ok, warn, wait, ok])).toEqual({ problems: [warn, wait], normal: [ok, ok] })
    expect(normalChipText(3, true)).toBe('All systems normal')
    expect(normalChipText(3, false)).toBe('3 normal')
    expect(normalChipText(1, false)).toBe('1 normal')
    expect(normalChipText(0, false)).toBeUndefined()
  })

  it('shows the DMR network login state (#193)', () => {
    const link = (state: string, reason?: string) => ({
      dmr_networks: { BM: { action: state === 'logged_in' ? 'linking' : state, state, since: 't', ...(reason && { reason }) } },
    })
    const dmr = (over: Partial<Snapshot>) => statusBarModel(open(snap(over)), NOW).links[0]!.status
    expect(dmr(link('logged_in'))).toEqual({ tone: 'ok', text: 'Logged in' })
    const failed = statusBarModel(open(snap(link('failed', 'auth'))), NOW)
    expect(failed.links[0]!.status).toMatchObject({ tone: 'error', text: 'Login failed' })
    expect(failed.links[0]!.status.detail).toMatch(/refused the password/)
    expect(failed.health).toEqual({ tone: 'error', text: '1 problem' })
    expect(dmr(link('unlinked', 'stopped'))).toMatchObject({ tone: 'warn', text: 'Not logged in' })
    // A server from before #193 sends only upstream's action.
    expect(dmr({ dmr_networks: { BM: { action: 'linking', since: 't' } } })).toEqual({ tone: 'ok', text: 'Logged in' })
  })

  it('adds the M17 reflector on an M17 hotspot only (#275)', () => {
    expect(linkPills(open(snap())).map((l) => l.id)).toEqual(['dmr', 'ysf'])
    const m17 = linkPills(
      open(
        snap({
          services: { 'm17-gateway': 't' },
          m17_gateway: { action: 'linking', reason: 'established', reflector: 'M17-M17', module: 'C', since: 't' },
        }),
      ),
    )
    expect(m17[2]).toEqual({ id: 'm17', label: 'M17', status: { tone: 'ok', text: 'Linked' } })
  })

  it('waits before the first snapshot', () => {
    expect(linkPills({ stream: 'connecting' }).map((l) => l.status.text)).toEqual(['Waiting', 'Waiting'])
    expect(statusBarModel({ stream: 'connecting' }, NOW).health.text).toBe('Checking')
    expect(nowSlot({ stream: 'connecting' }, NOW).active).toBe(false)
  })

  it('takes the connection slot from the shared connection state (#111)', () => {
    // Within the grace period: reconnecting, not yet lost.
    expect(statusBarModel({ stream: 'error' }, NOW).connection).toMatchObject({ tone: 'warn', text: 'Reconnecting' })
    const lost = statusBarModel(open(snap()), NOW, true)
    expect(lost.connection).toMatchObject({ tone: 'error', text: 'Not live' })
    expect(lost.health.tone).toBe('error')
    expect(statusBarModel(open(snap()), NOW).connection.text).toBe('Live')
    expect(statusBarModel(open(snap({ connected: false })), NOW).connection.text).toBe('Radio not reporting')
  })

  it('is not live while the heartbeat is stale, and says what to do (#514)', () => {
    const stale = statusBarModel(open(snap()), NOW, false, true)
    expect(stale.connection).toMatchObject({ tone: 'warn', text: 'Stale' })
    expect(stale.connection.detail).toMatch(/out of date.*check/)
    expect(stale.health.tone).toBe('warn')
    // Lost contact says more than stale; back on the heartbeat, healthy again.
    expect(statusBarModel(open(snap()), NOW, true, true).connection.text).toBe('Not live')
    expect(statusBarModel(open(snap()), NOW, false, false).health.text).toBe('Normal')
  })

  it('keys mode hues by name', () => {
    expect(modeKey('D-Star')).toBe('dstar')
    expect(modeKey('M17')).toBe('m17')
  })
})

describe('StatusBar', () => {
  const renderBar = (feed: Feed, props: { callsign?: string } = {}) => {
    const onSearch = vi.fn()
    conn.feed = feed
    render(<StatusBar onSearch={onSearch} {...props} />)
    return onSearch
  }

  it('shows the station, Now, modem, links and connection', () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    renderBar(open(snap({ last_heard: [active('network')] })), { callsign: 'N0CALL' })
    expect(screen.getByTestId('station-callsign')).toHaveTextContent('N0CALL')
    const now = screen.getByTestId('now')
    expect(now).toHaveAttribute('data-active', 'TX')
    expect(now).toHaveTextContent('TX')
    expect(now).toHaveTextContent('DMR TS2')
    expect(now).toHaveTextContent('N0CALL')
    expect(now).toHaveTextContent(/to → TG 91/)
    // One pattern for every pill (#130): label · state, then values.
    expect(screen.getByTestId('sb-modem')).toHaveTextContent('Modem · Open')
    expect(screen.getByTestId('sb-link-ysf')).toHaveTextContent('YSF · Linked · DEMO-REFLECTOR')
    expect(screen.getByTestId('sb-link-dmr')).toHaveTextContent('DMR · Gateway up')
    expect(screen.getByTestId('sb-feed-live')).toHaveTextContent('Feed · Live')
    // All healthy: they wait behind one quiet chip.
    expect(screen.getByTestId('sb-normal')).toHaveTextContent('All systems normal')
    expect(screen.getByTestId('sb-normal-list')).not.toBeVisible()
    expect(screen.getByTestId('sb-live')).toHaveTextContent('Live')
    // A live stream needs no Feed pill; a broker problem behind it does.
    expect(screen.queryByTestId('sb-feed')).toBeNull()
    expect(screen.getByRole('banner')).toBeInTheDocument()
  })

  it('leaves the station slot out until the callsign is known; idle does not pulse', () => {
    renderBar(open(snap()))
    expect(screen.queryByTestId('station')).toBeNull()
    expect(screen.getByTestId('now')).not.toHaveAttribute('data-active')
    expect(screen.getByTestId('now')).toHaveTextContent(/^Idle$/)
  })

  it('shows the last caller in the idle slot, with an icon, never translated (#130)', () => {
    const heard = { ...active('network'), state: 'end' as const, started: new Date(Date.now() - 125_000).toISOString() }
    renderBar(open(snap({ last_heard: [heard] })))
    const now = screen.getByTestId('now')
    // Both forms are drawn; a container query shows the long one when Now has room.
    expect(now.querySelector('.sb-now-idle-short')).toHaveTextContent(/^Idle$/)
    expect(now.querySelector('.sb-now-idle-text')).toHaveTextContent('Idle · last heard N0CALL 2 min ago')
    expect(within(now).getByText('N0CALL')).toHaveAttribute('translate', 'no')
    expect(now.querySelector('svg.icon')).toHaveAttribute('aria-hidden', 'true')
    fireEvent.click(screen.getByTestId('health-pill'))
    const sheet = screen.getByRole('dialog')
    expect(within(sheet).getByText('Now').nextSibling).toHaveTextContent('Idle · last heard N0CALL 2 min ago')
  })

  it('opens the healthy chip on hover, tap or keys, and closes it again (#130)', () => {
    renderBar(open(snap()))
    const chip = screen.getByTestId('sb-normal')
    const list = screen.getByTestId('sb-normal-list')
    expect(chip).toHaveAttribute('aria-controls', list.id)
    expect(chip).toHaveAttribute('aria-expanded', 'false')
    // A mouse hovering shows the pills; leaving hides them.
    fireEvent.pointerEnter(chip.parentElement!, { pointerType: 'mouse' })
    expect(chip).toHaveAttribute('aria-expanded', 'true')
    expect(list).toBeVisible()
    fireEvent.pointerLeave(chip.parentElement!, { pointerType: 'mouse' })
    expect(list).not.toBeVisible()
    // A touch is not a hover: the tap (a click) opens it, and stays.
    fireEvent.pointerEnter(chip.parentElement!, { pointerType: 'touch' })
    expect(chip).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(chip)
    expect(chip).toHaveAttribute('aria-expanded', 'true')
    expect(within(list).getByRole('button', { name: /^YSF Linked/ })).toBeInTheDocument()
    fireEvent.click(chip)
    expect(chip).toHaveAttribute('aria-expanded', 'false')
    // Escape from inside closes it and puts focus back on the chip.
    fireEvent.click(chip)
    within(list).getByRole('button', { name: /^DMR/ }).focus()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(chip).toHaveAttribute('aria-expanded', 'false')
    expect(chip).toHaveFocus()
    // Escape while closed does nothing.
    fireEvent.keyDown(chip, { key: 'Escape' })
    expect(chip).toHaveAttribute('aria-expanded', 'false')
  })

  it('pins on a click after a hover, and Escape closes it wherever focus is (#515, WCAG 1.4.13)', () => {
    renderBar(open(snap()))
    const chip = screen.getByTestId('sb-normal')
    const list = screen.getByTestId('sb-normal-list')
    const box = chip.parentElement!
    // Hover opens it; a click while it's open from the hover pins it, so it
    // stays open after the pointer leaves. A second click closes it.
    fireEvent.pointerEnter(box, { pointerType: 'mouse' })
    fireEvent.click(chip)
    fireEvent.pointerLeave(box, { pointerType: 'mouse' })
    expect(chip).toHaveAttribute('aria-expanded', 'true')
    expect(list).toBeVisible()
    fireEvent.click(chip)
    expect(chip).toHaveAttribute('aria-expanded', 'false')
    expect(list).not.toBeVisible()
    // Open from a hover with focus elsewhere: Escape closes it and leaves focus be.
    fireEvent.pointerEnter(box, { pointerType: 'mouse' })
    expect(document.body).toHaveFocus()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(chip).toHaveAttribute('aria-expanded', 'false')
    expect(document.body).toHaveFocus()
    // Pinned, focus on another control: other keys leave it open, Escape closes it.
    fireEvent.pointerLeave(box, { pointerType: 'mouse' })
    fireEvent.click(chip)
    const search = screen.getByRole('button', { name: 'Search, Ctrl K' })
    search.focus()
    fireEvent.keyDown(search, { key: 'Tab' })
    expect(chip).toHaveAttribute('aria-expanded', 'true')
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(chip).toHaveAttribute('aria-expanded', 'false')
    expect(search).toHaveFocus()
    // A sheet opened from the panel takes the first Escape; the next closes
    // the panel and, focus being inside it, returns focus to the chip.
    fireEvent.click(chip)
    const dmr = within(list).getByRole('button', { name: /^DMR/ })
    dmr.focus()
    fireEvent.click(dmr)
    expect(screen.getByRole('dialog', { name: 'DMR' })).toBeInTheDocument()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(chip).toHaveAttribute('aria-expanded', 'true')
    expect(dmr).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(chip).toHaveAttribute('aria-expanded', 'false')
    expect(chip).toHaveFocus()
  })

  it('shows only what needs a look, in its warning colour, and counts the rest (#130)', () => {
    renderBar(open(snap({ ysf_link: undefined })))
    const ysf = screen.getByTestId('sb-link-ysf')
    expect(ysf).toHaveTextContent('YSF · Unlinked')
    expect(ysf).toHaveAttribute('data-tone', 'warn')
    expect(ysf.closest('[data-testid="sb-normal-list"]')).toBeNull()
    expect(screen.getByTestId('sb-normal')).toHaveTextContent('3 normal')
    expect(within(screen.getByTestId('sb-normal-list')).getByTestId('sb-modem')).toBeInTheDocument()
  })

  it('mutes the chip\'s tick beside a problem; the green tick is for All systems normal (#130)', () => {
    const chipPill = () => screen.getByTestId('sb-normal').querySelector('.pill')
    renderBar(open(snap({ ysf_link: undefined })))
    expect(chipPill()).toHaveAttribute('data-partial', 'true')
    cleanup()
    renderBar(open(snap()))
    expect(screen.getByTestId('sb-normal')).toHaveTextContent('All systems normal')
    expect(chipPill()).not.toHaveAttribute('data-partial')
    // The rule that mutes it comes after the ok tick's colour.
    const css = readFileSync('src/shell.css', 'utf8')
    const ok = css.indexOf(".pill[data-tone='ok'] > .badge-icon {")
    const partial = css.indexOf('.pill[data-partial] > .badge-icon {\n  color: var(--muted);')
    expect(ok).toBeGreaterThan(-1)
    expect(partial).toBeGreaterThan(ok)
  })

  it('never says all is normal while the page is not live (#130)', () => {
    conn.lost = true
    renderBar(open(snap()))
    expect(screen.queryByTestId('sb-feed-live')).toBeNull()
    expect(screen.getByTestId('sb-normal')).toHaveTextContent('3 normal')
  })

  it('opens the palette from the search button', () => {
    const onSearch = renderBar(open(snap()))
    fireEvent.click(screen.getByRole('button', { name: 'Search, Ctrl K' }))
    expect(onSearch).toHaveBeenCalledOnce()
  })

  it('opens a sheet with every slot from the combined health pill, and closes it', () => {
    renderBar(open(snap({ modem_open: false, last_heard: [active('rf')] })))
    const pill = screen.getByTestId('health-pill')
    expect(pill).toHaveTextContent('1 problem')
    expect(pill.firstElementChild).toHaveAttribute('data-tone', 'error')
    pill.focus()
    fireEvent.click(pill)
    const sheet = screen.getByRole('dialog', { name: 'Hotspot status' })
    expect(sheet).toHaveAttribute('aria-modal', 'true')
    expect(within(sheet).getByText('Now').nextSibling).toHaveTextContent('RX DMR TS2 N0CALL → TG 91')
    expect(within(sheet).getByText('Closed')).toBeInTheDocument()
    expect(within(sheet).getByText('DEMO-REFLECTOR')).toBeInTheDocument()
    expect(within(sheet).getByTestId('theme-toggle')).toBeInTheDocument()
    // Focus starts in the sheet and Escape closes it, returning focus.
    expect(sheet.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(pill).toHaveFocus()
  })

  it('closes the sheet from its backdrop but not from inside', () => {
    renderBar(open(snap()))
    fireEvent.click(screen.getByTestId('health-pill'))
    expect(within(screen.getByRole('dialog')).getByText('Idle')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('dialog'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('sheet-backdrop'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows a Feed pill only for a problem behind a live stream', () => {
    renderBar(open(snap({ connected: false })))
    expect(screen.getByTestId('sb-feed')).toHaveTextContent('Feed · Radio not reporting')
    expect(statusBarModel({ stream: 'error', snapshot: snap() }, NOW).feedProblem).toBeUndefined()
    expect(statusBarModel({ stream: 'open', snapshot: snap(), unreadable: true }, NOW).feedProblem?.text).toBe(
      'Unreadable update',
    )
  })

  it('shows problem details on the pill as a tooltip', () => {
    renderBar(open(snap({ modem_open: true, modem_problem: 'TX timeout' })))
    expect(screen.getByTestId('sb-modem')).toHaveAttribute('title', 'TX timeout. See System → Logs for what the modem reported.')
  })
})

describe('the healthy chip never gives a false all-clear (#514)', () => {
  afterEach(() => {
    act(() => resetPills())
    window.localStorage.clear()
  })
  const bar = () => render(<StatusBar onSearch={() => {}} />)
  const chip = () => screen.getByTestId('sb-normal')
  const health = () => screen.getByTestId('health-pill')
  const sheetRow = (name: string) => within(screen.getByRole('dialog')).queryByText(name)?.nextSibling

  it('counts a hidden pill with a problem, which the status sheet lists', () => {
    act(() => {
      for (const id of ['modem', 'dmr', 'ysf'] as const) setPillShown(id, false)
    })
    conn.feed = open(snap({ modem_open: false, ysf_link: undefined }))
    bar()
    expect(screen.queryByTestId('sb-modem')).toBeNull()
    expect(chip()).toHaveTextContent('1 normal')
    expect(health()).toHaveTextContent('2 problems')
    fireEvent.click(health())
    expect(sheetRow('Modem')).toHaveTextContent('Closed')
    expect(sheetRow('YSF')).toHaveTextContent('Unlinked')
    // A hidden pill that is fine stays hidden.
    expect(sheetRow('DMR')).toBeUndefined()
  })

  it('counts a hidden M17 pill with a problem, which the status sheet lists (#275)', () => {
    act(() => setPillShown('m17', false))
    const m17 = (m17_gateway: Snapshot['m17_gateway']) =>
      open(
        snap({
          modes: { DMR: { enabled: false }, YSF: { enabled: false }, M17: { enabled: true } },
          services: { 'm17-gateway': new Date(NOW).toISOString() },
          m17_gateway,
        }),
      )
    conn.feed = m17({ action: 'failed', reason: 'rejected', reflector: 'M17-M17', module: 'C', since: 't' })
    const { unmount } = bar()
    expect(screen.queryByTestId('sb-link-m17')).toBeNull()
    expect(health()).toHaveTextContent('1 problem')
    fireEvent.click(health())
    expect(sheetRow('M17')).toHaveTextContent('Link failed')
    unmount()
    // Linked, it is fine, so it stays hidden.
    conn.feed = m17({ action: 'linking', reason: 'established', reflector: 'M17-M17', module: 'C', since: 't' })
    bar()
    expect(health()).toHaveTextContent('Normal')
    fireEvent.click(health())
    expect(sheetRow('M17')).toBeUndefined()
  })

  it.each([
    ['shown', true],
    ['hidden', false],
  ])('is not all normal while the heartbeat is stale, Live pill %s', (_, live) => {
    act(() => setPillShown('live', live))
    conn.feed = open(snap())
    conn.link = { ...conn.link, stale: true }
    const { rerender } = bar()
    expect(screen.queryByTestId('sb-feed-live')).toBeNull()
    expect(chip()).toHaveTextContent('3 normal')
    expect(health()).not.toHaveTextContent('Normal')
    expect(health().firstElementChild).toHaveAttribute('data-tone', 'warn')
    fireEvent.click(health())
    expect(sheetRow('Live feed')).toHaveTextContent(/^Stale.*out of date/)
    fireEvent.keyDown(document, { key: 'Escape' })
    // The heartbeat comes back: Feed, the chip and the health pill are healthy again.
    conn.link = { ...conn.link, stale: false }
    rerender(<StatusBar onSearch={() => {}} />)
    expect(chip()).toHaveTextContent('All systems normal')
    expect(health()).toHaveTextContent('Normal')
    expect(screen.getByTestId('sb-feed-live')).toHaveTextContent('Feed · Live')
  })
})

describe('Live pill (#187)', () => {
  const show = (feed: Feed, link: Partial<Link> = {}, lost = false) => {
    conn.feed = feed
    conn.lost = lost
    conn.link = { ...conn.link, ...link }
    return render(<StatusBar onSearch={() => {}} />)
  }

  it('is live with a dot that pulses once per heartbeat, and says how fresh it is', () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    const { rerender } = show(open(snap()), { beats: 3, lastEvent: NOW - 2000, lastBeat: NOW - 2000 })
    const pill = screen.getByTestId('sb-live')
    expect(pill).toHaveAccessibleName('Live connection, last update 2 seconds ago')
    expect(pill).toHaveTextContent('Live')
    expect(pill.firstElementChild).toHaveAttribute('data-state', 'live')
    const dot = pill.querySelector('.beat-dot')!
    expect(dot).toHaveAttribute('data-beat')
    // A frame that isn't a heartbeat keeps the dot (no pulse)...
    rerender(<StatusBar onSearch={() => {}} />)
    expect(pill.querySelector('.beat-dot')).toBe(dot)
    // ...a heartbeat replaces it, so its one-shot CSS pulse plays again.
    conn.link = { ...conn.link, beats: 4 }
    rerender(<StatusBar onSearch={() => {}} />)
    expect(pill.querySelector('.beat-dot')).not.toBe(dot)
    // Before the first heartbeat nothing pulses.
    conn.link = { ...conn.link, beats: 0 }
    rerender(<StatusBar onSearch={() => {}} />)
    expect(pill.querySelector('.beat-dot')).not.toHaveAttribute('data-beat')
  })

  it('goes stale, offline and reconnecting with words and icons, and announces only stale and back', () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    const { rerender } = show(open(snap()), { beats: 1, lastEvent: NOW - 1000 })
    const announcement = screen.getByTestId('live-announcement')
    expect(announcement).toBeEmptyDOMElement()
    const pill = screen.getByTestId('sb-live')
    const again = (link: Partial<Link>, feed: Feed = open(snap()), lost = false) => {
      conn.link = { ...conn.link, ...link }
      conn.feed = feed
      conn.lost = lost
      rerender(<StatusBar onSearch={() => {}} />)
    }
    again({ stale: true, lastEvent: NOW - 12_000 })
    expect(pill).toHaveTextContent('Stale')
    expect(pill).toHaveAccessibleName('Stale connection, last update 12 seconds ago')
    expect(pill.querySelector('.beat-dot')).toBeNull()
    expect(announcement).toHaveTextContent('Connection stale: values may be out of date')
    again({ stale: false, lastEvent: NOW })
    expect(announcement).toHaveTextContent('Connection live again')
    again({ silent: true, stale: true, lastEvent: NOW - 31_000 })
    expect(pill).toHaveTextContent('Offline')
    expect(pill).toHaveAccessibleName('Offline, last update 31 seconds ago')
    expect(announcement).toBeEmptyDOMElement()
    again({ silent: false, stale: false }, { stream: 'error', snapshot: snap() })
    expect(pill).toHaveTextContent('Reconnecting')
    again({}, { stream: 'connecting' })
    expect(pill).toHaveAccessibleName('Connecting to the hotspot')
    again({}, open(snap()), true)
    expect(pill).toHaveTextContent('Offline')
  })

  it('opens a sheet with the heartbeat details and a Retry now action', () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    show(open(snap()), {
      beats: 9,
      lastEvent: NOW - 3000,
      lastBeat: NOW - 3000,
      since: NOW - 60_000,
      reconnects: 2,
      skewMs: 2500,
      version: '0.1.0-dev.42+gfbe8c29',
      revision: 'fbe8c29d0a1b',
      stale: true,
    })
    fireEvent.click(screen.getByTestId('sb-live'))
    const sheet = screen.getByRole('dialog', { name: 'Connection' })
    const row = (k: string) => within(sheet).getByText(k).nextSibling
    expect(row('State')).toHaveTextContent(/^Stale/)
    expect(row('Last heartbeat')).toHaveTextContent(/^3 seconds ago \(/)
    expect(row('Connected since')).not.toHaveTextContent('Not connected yet')
    expect(row('Reconnects')).toHaveTextContent('2')
    expect(row('Clock')).toHaveTextContent('Hotspot clock 2.5 s ahead of this device')
    expect(row('Hotspot version')).toHaveTextContent(/^FerroSpot 0\.1\.0-dev\.42 \(fbe8c29\)$/)
    expect(row('Heartbeat')).toHaveTextContent('Every 5 seconds')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Retry now' }))
    expect(conn.retries).toBe(1)
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('has no Retry now while live, and says what it does not know yet', () => {
    show(open(snap()))
    fireEvent.click(screen.getByTestId('sb-live'))
    const sheet = screen.getByRole('dialog', { name: 'Connection' })
    expect(within(sheet).queryByRole('button', { name: 'Retry now' })).toBeNull()
    expect(within(sheet).getByText('Last heartbeat').nextSibling).toHaveTextContent('None yet')
    expect(within(sheet).getByText('Connected since').nextSibling).toHaveTextContent('Not connected yet')
    expect(within(sheet).getByText('Clock').nextSibling).toHaveTextContent('Not known yet')
    expect(within(sheet).getByText('Hotspot version').nextSibling).toHaveTextContent('Not known yet')
  })
})

describe('radio pills (#186)', () => {
  const radio = { rx_frequency_hz: 438_650_000, tx_frequency_hz: 433_650_000, duplex: true }
  const station = { dmr_id: 1234567, modem: 'serial', dmr: { color_code: 1, slots: [1, 2], networks: [] } }
  const full = () =>
    open(
      snap({
        host: 'ferro-pi5',
        radio,
        station,
        dmr_networks: { BM: { action: 'linking', state: 'logged_in', since: 't' } },
        last_heard: [{ ...active('network'), to: 'TG 313136', state: 'end' }],
      }),
    )
  /** `full()` with every pill needing a look, so all of them are in the bar (#130). */
  const broken = () =>
    open(
      snap({
        ...full().snapshot,
        modem_open: false,
        ysf_link: undefined,
        dmr_networks: { BM: { action: 'unlinked', state: 'unlinked', since: 't' } },
      }),
    )
  const show = (feed: Feed) => {
    conn.feed = feed
    return render(
      <>
        <StatusBar onSearch={() => {}} />
        <DisplaySettingsHost />
      </>,
    )
  }
  const jsdomMatchMedia = window.matchMedia
  const setWidth = (px: number | undefined) => {
    if (px === undefined) {
      window.matchMedia = jsdomMatchMedia
      return
    }
    window.matchMedia = ((q: string) => ({
      matches: Number(/min-width: (\d+)px/.exec(q)?.[1] ?? 0) <= px,
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia
  }
  afterEach(() => {
    setWidth(undefined)
    act(() => {
      resetPills()
      displaySheet.set(false)
    })
    window.localStorage.clear()
  })

  it('shows host, frequency and mode values, each with a detail sheet', () => {
    // jsdom's window is 1024 px wide: the full bar needs 1280.
    setWidth(1440)
    show(full())
    const host = screen.getByRole('button', { name: 'Hotspot ferro-pi5' })
    expect(host).toHaveTextContent('ferro-pi5')
    const freq = screen.getByRole('button', { name: 'Frequency TX 433.650 · RX 438.650 MHz' })
    expect(freq).toHaveTextContent('TX 433.650 · RX 438.650 MHz')
    expect(screen.getByTestId('sb-link-dmr')).toHaveTextContent('DMR · Logged in · BM · CC1 · TS2 313136')
    expect(screen.getByTestId('sb-link-ysf')).toHaveTextContent('YSF · Linked · DEMO-REFLECTOR')
    expect(screen.queryByTestId('sb-more')).toBeNull()
    // Healthy, so behind the chip: open it to reach them.
    fireEvent.click(screen.getByTestId('sb-normal'))

    fireEvent.click(freq)
    const sheet = screen.getByRole('dialog', { name: 'Frequency' })
    expect(within(sheet).getByText('Your radio transmits').nextSibling).toHaveTextContent('438.650 MHz')
    fireEvent.keyDown(document, { key: 'Escape' })
    const dmrButton = screen.getByRole('button', { name: /^DMR\s*Logged in\s*BM/ })
    expect(dmrButton).not.toHaveAttribute('aria-label')
    expect(screen.getByTestId('sb-link-dmr')).toHaveAttribute(
      'title',
      'DMR Logged in to BM, colour code 1, time slot 2 talkgroup 313136',
    )
    fireEvent.click(dmrButton)
    const dmr = screen.getByRole('dialog', { name: 'DMR' })
    expect(within(dmr).getByText('Time slot 2').nextSibling).toHaveTextContent('TG 313136')
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(host)
    expect(within(screen.getByRole('dialog', { name: 'This hotspot' })).getByText('ferro-pi5')).toBeInTheDocument()
  })

  it('opens Program your radio from the frequency sheet, in its place, and focus returns to the pill (#439)', async () => {
    setWidth(1440)
    show(full())
    const freq = screen.getByRole('button', { name: 'Frequency TX 433.650 · RX 438.650 MHz' })
    freq.focus()
    fireEvent.click(freq)
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Frequency' })).getByRole('button', { name: 'Program your radio' }))
    const sheet = await screen.findByRole('dialog', { name: 'Program your radio' })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(within(sheet).getByText('Your radio receives').nextSibling).toHaveTextContent('433.650 MHz')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(freq).toHaveFocus()
    // Only the frequency's sheet offers it.
    fireEvent.click(screen.getByRole('button', { name: 'Hotspot ferro-pi5' }))
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: 'Program your radio' })).toBeNull()
  })

  it('leaves pills out that it has nothing for', () => {
    show(open(snap({ modes: { DMR: { enabled: true }, YSF: { enabled: false } } })))
    expect(screen.queryByTestId('sb-host')).toBeNull()
    expect(screen.queryByTestId('sb-freq')).toBeNull()
    expect(screen.queryByTestId('sb-link-ysf')).toBeNull()
    expect(screen.getByTestId('sb-link-dmr')).toBeInTheDocument()
  })

  it('shows the M17 reflector pill with its sheet on an M17 hotspot, and turns it off (#275)', () => {
    setWidth(1440)
    show(
      open(
        snap({
          modes: { DMR: { enabled: false }, YSF: { enabled: false }, M17: { enabled: true } },
          services: { 'm17-gateway': 't' },
          m17_gateway: { action: 'linking', reason: 'established', reflector: 'M17-M17', module: 'C', since: 't' },
        }),
      ),
    )
    expect(screen.queryByTestId('sb-link-dmr')).toBeNull()
    const pill = screen.getByTestId('sb-link-m17')
    expect(pill).toHaveTextContent('M17 · Linked · M17-M17 C')
    expect(pill).toHaveAttribute('title', 'M17 linked to M17-M17 C')
    // Healthy, so behind the chip (#130): open it to reach the pill.
    expect(pill.closest('[data-testid="sb-normal-list"]')).not.toBeNull()
    fireEvent.click(screen.getByTestId('sb-normal'))
    fireEvent.click(screen.getByRole('button', { name: /^M17\s*Linked\s*M17-M17 C/ }))
    const sheet = screen.getByRole('dialog', { name: 'M17' })
    expect(within(sheet).getByText('Reflector').nextSibling).toHaveTextContent('M17-M17 C')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Customise status bar' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'M17 (reflector)' }))
    expect(screen.queryByTestId('sb-link-m17')).toBeNull()
    expect(window.localStorage.getItem(STATUS_BAR_KEY)).toBe('["m17"]')
  })

  it('turns pills off per browser in the display settings, from the bar and from a pill sheet', () => {
    show(full())
    fireEvent.click(screen.getByRole('button', { name: 'Customise status bar' }))
    const prefs = screen.getByRole('dialog', { name: 'Display settings' })
    fireEvent.click(within(prefs).getByRole('checkbox', { name: 'Frequency' }))
    fireEvent.click(within(prefs).getByRole('checkbox', { name: 'Live connection' }))
    fireEvent.click(within(prefs).getByRole('checkbox', { name: 'Modem' }))
    expect(screen.queryByTestId('sb-freq')).toBeNull()
    expect(screen.queryByTestId('sb-live')).toBeNull()
    expect(screen.queryByTestId('sb-modem')).toBeNull()
    expect(window.localStorage.getItem(STATUS_BAR_KEY)).toBe('["live","freq","modem"]')
    fireEvent.click(within(prefs).getByRole('button', { name: 'Reset to defaults' }))
    expect(screen.getByTestId('sb-freq')).toBeInTheDocument()
    expect(window.localStorage.getItem(STATUS_BAR_KEY)).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()

    // A pill's sheet leads to the same place, and closes first.
    fireEvent.click(screen.getByTestId('sb-host'))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Customise status bar' }))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hotspot name' }))
    expect(screen.queryByTestId('sb-host')).toBeNull()
  })

  it('folds what a phone cannot show into +N on the health pill, whose sheet lists it', () => {
    setWidth(360)
    show(full())
    expect(screen.getByTestId('sb-host')).toBeInTheDocument()
    // Frequency, modem, DMR and YSF.
    expect(screen.getByTestId('sb-more')).toHaveTextContent('+4')
    const pill = screen.getByTestId('health-pill')
    expect(pill).toHaveTextContent(/, 4 more/)
    fireEvent.click(pill)
    const sheet = screen.getByRole('dialog', { name: 'Hotspot status' })
    expect(within(sheet).getByText('Hotspot').nextSibling).toHaveTextContent('ferro-pi5')
    expect(within(sheet).getByText('Frequency').nextSibling).toHaveTextContent('TX 433.650 · RX 438.650 MHz')
    expect(within(sheet).getByText('DMR').nextSibling).toHaveTextContent('CC1 · TS2 313136')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Customise status bar' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'YSF (room)' }))
    expect(screen.getByTestId('sb-more')).toHaveTextContent('+3')
  })

  it('gives a phone\'s bar to Now while a call is on air, folding the host pill', () => {
    setWidth(360)
    show(
      open(
        snap({
          host: 'ferro-pi5',
          radio,
          station,
          last_heard: [active('rf')],
        }),
      ),
    )
    expect(screen.queryByTestId('sb-host')).toBeNull()
    expect(screen.getByTestId('now')).toHaveAttribute('data-active', 'RX')
    // Host, frequency, modem, DMR and YSF.
    expect(screen.getByTestId('sb-more')).toHaveTextContent('+5')
  })

  it('folds the host pill on the tablet bar too while a call is on air (#269)', () => {
    setWidth(800)
    show(open(snap({ host: 'ferro-pi5', radio, station, last_heard: [active('rf')] })))
    expect(screen.queryByTestId('sb-host')).toBeNull()
    expect(screen.getByRole('banner')).toHaveAttribute('data-on-air')
    // A healthy pill can show just its tick: the words are still its name.
    expect(screen.getByTestId('health-pill')).toHaveAccessibleName(/^Status: Normal, 4 more$/)
    // Host, modem, DMR and YSF.
    expect(screen.getByTestId('sb-more')).toHaveTextContent('+4')
  })

  it('renders both frequency forms on the full bar while on air, for the CSS to pick by width', () => {
    setWidth(1440)
    const { container } = show(open(snap({ host: 'ferro-pi5', radio, station, last_heard: [active('rf')] })))
    expect(screen.getByTestId('sb-host')).toBeInTheDocument()
    expect(container.querySelector('.sb-freq-long')).toHaveTextContent('TX 433.650 · RX 438.650 MHz')
    expect(container.querySelector('.sb-freq-short')).toHaveTextContent('433.650 ↔ 438.650')
  })

  it('is not on air when idle, with one frequency form', () => {
    setWidth(1440)
    const { container } = show(full())
    expect(screen.getByRole('banner')).not.toHaveAttribute('data-on-air')
    expect(container.querySelector('.sb-freq-short')).toBeNull()
  })

  it('folds less on a tablet', () => {
    setWidth(800)
    show(full())
    expect(screen.getByTestId('sb-more')).toHaveTextContent('+3')
    expect(screen.getByTestId('sb-freq')).toHaveTextContent('433.650 ↔ 438.650')
  })

  it('keeps the tablet bar on a desktop narrower than 1280 px, where the sidebar takes room', () => {
    setWidth(1100)
    show(full())
    expect(screen.getByTestId('sb-more')).toHaveTextContent('+3')
    expect(barClass('desktop', false)).toBe('tablet')
    expect(barClass('phone', false)).toBe('phone')
    expect(barClass('desktop', true)).toBe('desktop')
  })

  it('follows the window across the full-bar width', () => {
    let matches = false
    const listeners = new Set<() => void>()
    window.matchMedia = ((q: string) => ({
      matches: q === '(min-width: 1280px)' ? matches : true,
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    })) as unknown as typeof window.matchMedia
    const { unmount } = show(full())
    expect(screen.getByTestId('sb-more')).toHaveTextContent('+3')
    matches = true
    act(() => listeners.forEach((fn) => fn()))
    expect(screen.queryByTestId('sb-more')).toBeNull()
    unmount()
    expect(listeners.size).toBe(0)
  })

  it('folds the last pills into +N when they would push Search out of the full bar (#324)', async () => {
    setWidth(1440)
    // jsdom has no layout: the bar is 40 px too narrow while DMR and YSF
    // both show, and fits with one of them folded.
    const shownPills = (bar: HTMLElement) =>
      [...bar.querySelectorAll('[data-testid^="sb-link-"]')].filter((p) => !p.closest('[data-fold]')).length
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('status-bar') ? 960 + 20 * shownPills(this) : 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('status-bar') ? 990 : 0
    })
    try {
      show(broken())
      const bar = screen.getByRole('banner')
      expect(bar).not.toHaveAttribute('data-folded')
      // Measured in the next animation frame, not in React's commit.
      await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
      expect(bar).toHaveAttribute('data-folded')
      // YSF, the last pill, folds first; DMR stays.
      expect(screen.getByRole('button', { name: /^YSF/, hidden: true })).toHaveAttribute('data-fold')
      expect(screen.getByRole('button', { name: /^DMR/ })).not.toHaveAttribute('data-fold')
      expect(screen.getByTestId('health-pill')).toHaveAccessibleName('Status: 3 problems, 1 more')
      fireEvent.click(screen.getByTestId('health-pill'))
      const sheet = screen.getByRole('dialog', { name: 'Hotspot status' })
      expect(within(sheet).getByText('YSF').nextSibling).toHaveTextContent('Unlinked')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('folds the M17 reflector pill into +N when it would push Search out (#275, #324)', async () => {
    setWidth(1440)
    // Too narrow by one pill: the M17 pill, unlinked so in the bar and the last, folds.
    const shownPills = (bar: HTMLElement) =>
      [...bar.querySelectorAll('[data-testid^="sb-link-"]')].filter((p) => !p.closest('[data-fold]')).length
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('status-bar') ? 960 + 40 * shownPills(this) : 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('status-bar') ? 990 : 0
    })
    try {
      show(
        open(
          snap({
            modes: { DMR: { enabled: false }, YSF: { enabled: false }, M17: { enabled: true } },
            services: { 'm17-gateway': 't' },
            m17_gateway: { action: 'unlinked', reason: 'timer', since: 't' },
          }),
        ),
      )
      await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
      expect(screen.getByRole('banner')).toHaveAttribute('data-folded')
      expect(screen.getByRole('button', { name: /^M17/, hidden: true })).toHaveAttribute('data-fold')
      fireEvent.click(screen.getByTestId('health-pill'))
      const sheet = screen.getByRole('dialog', { name: 'Hotspot status' })
      expect(within(sheet).getByText('M17').nextSibling).toHaveTextContent('Unlinked')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('folds the modem pill and the frequency too when the bar is narrower still (#324)', async () => {
    setWidth(1440)
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('status-bar') ? 2000 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('status-bar') ? 990 : 0
    })
    try {
      show(broken())
      await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
      expect(screen.getByTestId('sb-modem')).toHaveAttribute('data-fold')
      expect(screen.getByTestId('sb-freq')).toHaveAttribute('data-fold')
      expect(screen.getByTestId('sb-host')).not.toHaveAttribute('data-fold')
      // Frequency, modem, DMR and YSF.
      expect(screen.getByTestId('sb-more')).toHaveTextContent('+4')
    } finally {
      vi.restoreAllMocks()
    }
  })
})

describe('fold behind the healthy chip (#130)', () => {
  it('folds only the pills in the bar, never those behind the chip', async () => {
    const jsdomMatchMedia = window.matchMedia
    window.matchMedia = ((q: string) => ({
      matches: Number(/min-width: (\d+)px/.exec(q)?.[1] ?? 0) <= 1440,
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('status-bar') ? 2000 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('status-bar') ? 990 : 0
    })
    try {
      conn.feed = open(snap({ radio: { rx_frequency_hz: 438_750_000, tx_frequency_hz: 438_750_000, duplex: false } }))
      render(<StatusBar onSearch={() => {}} />)
      await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
      expect(screen.getByTestId('sb-freq')).toHaveAttribute('data-fold')
      expect(screen.getByTestId('sb-modem')).not.toHaveAttribute('data-fold')
      expect(screen.getByTestId('sb-more')).toHaveTextContent('+1')
    } finally {
      vi.restoreAllMocks()
      window.matchMedia = jsdomMatchMedia
    }
  })
})

describe('foldOrder (#324)', () => {
  it('folds the bar\'s own pills, the last first, never Live or the host', () => {
    const all = ['live', 'host', 'freq', 'modem', 'dmr', 'ysf'] as const
    expect(foldOrder(all, 'desktop')).toEqual(['ysf', 'dmr', 'modem', 'freq'])
    expect(foldOrder(all, 'tablet')).toEqual(['freq'])
    expect(foldOrder(all, 'phone')).toEqual([])
    // On an M17 hotspot its reflector pill is the last, so it folds first.
    expect(foldOrder([...all, 'm17'], 'desktop')).toEqual(['m17', 'ysf', 'dmr', 'modem', 'freq'])
  })
})
