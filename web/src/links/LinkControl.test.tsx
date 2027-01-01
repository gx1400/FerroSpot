// Link control (#241): what each provider shows, the requests it sends, the
// question while a call is on air, and the result from the live stream.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import type { Call, Snapshot } from '../feed.ts'
import { DISPLAY_DEFAULTS, displayPref, parseDisplayPrefs } from '../prefs/display.ts'
import { setLocale } from '../i18n/locale.ts'
import { resetReflectors } from '../settings/ysf/reflectors.ts'
import LinkControl, { SETTLE_MS } from './LinkControl.tsx'
import { resetLinks } from './store.ts'

const conn = vi.hoisted(() => ({ snapshot: undefined as Partial<Snapshot> | undefined }))
vi.mock('../connection.ts', () => ({
  feedSlice: (...keys: string[]) => keys,
  useFeedSlice: () => ({ stream: 'open', snapshot: conn.snapshot }),
}))

const YSF = {
  mode: 'ysf',
  call_mode: 'YSF',
  capabilities: { how: 'live', actions: ['link', 'unlink'], targets: { kind: 'ysf-reflectors' }, parrot: { how: 'link', search: 'parrot' } },
  state: { linked: null, gateway: null },
}
const DMR = {
  mode: 'dmr',
  call_mode: 'DMR',
  capabilities: {
    how: 'live',
    actions: ['link', 'unlink'],
    targets: {
      kind: 'talkgroups',
      slots: [
        { slot: 1, how: 'radio' },
        { slot: 2, how: 'live', ranges: [[1, 3999], [5000, 5000]], networks: ['BM'] },
      ],
    },
    parrot: { how: 'radio', private_call: 9990, slots: [1, 2], network: 'BM' },
  },
  state: { networks: {}, selected: {} },
}
const REFLECTORS = {
  ysf: {
    state: 'ok',
    entries: [
      ['32453', 'US-KCWide', 'Kansas City Wide'],
      ['00002', 'XX-Parrot', 'Parrot / test'],
      ['27015', 'DE-Germany', ''],
    ],
  },
  fcs: { state: 'ok', entries: [['FCS00290', 'Room 90']] },
}

type Reply = { status?: number; body?: unknown }
let providers: unknown[] = [YSF, DMR]
let posts: { path: string; body: Record<string, unknown> }[] = []
let replies: Reply[] = []

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  conn.snapshot = { ysf_link: 'DEMO-REFLECTOR', last_heard: [] }
  providers = [YSF, DMR]
  posts = []
  replies = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === '/api/v1/links') return json({ providers })
      if (path === '/api/v1/hostfiles/ysf-reflectors') return json(REFLECTORS)
      if (init?.method === 'POST') {
        posts.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> })
        const r = replies.shift() ?? { status: 202, body: { sent: ['x'] } }
        return json(r.body ?? {}, r.status ?? 202)
      }
      return json({ error: 'nope' }, 404)
    }),
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  resetLinks()
  resetReflectors()
  resetAuth()
})

/** Press a button as the keyboard does: it has the focus. */
const press = (button: HTMLElement) => {
  button.focus()
  fireEvent.click(button)
}
const ui = (mode: 'ysf' | 'dmr') => render(<LinkControl mode={mode} />)

describe('YSF', () => {
  it('finds a reflector, links to it and reports the link the stream shows', async () => {
    const { rerender } = ui('ysf')
    expect(await screen.findByText('Linked to DEMO-REFLECTOR')).toBeInTheDocument()
    expect(screen.getByText('Type to list matching reflectors and rooms.')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Find a reflector or FCS room'), { target: { value: 'kc' } })
    const results = await screen.findByRole('list', { name: 'Matching reflectors and rooms' })
    expect(screen.getByText('1 match')).toBeInTheDocument()
    const button = within(results).getByRole('button', { name: /Link to US-KCWide/ })
    expect(button).toHaveAccessibleName('Link to US-KCWide 32453 · Kansas City Wide')
    press(button)
    await waitFor(() => expect(posts).toEqual([{ path: '/api/v1/links/ysf', body: { action: 'link', target: 'US-KCWide' } }]))
    expect(screen.getByTestId('link-progress')).toHaveTextContent('Linking to US-KCWide…')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveFocus()
    conn.snapshot = { ysf_link: 'us-kcwide ', last_heard: [] }
    rerender(<LinkControl mode="ysf" />)
    expect(screen.getByTestId('link-progress')).toHaveTextContent('Linked to US-KCWide.')
    expect(button).toHaveFocus()
  })

  it('hands the focus of Unlink to the search once nothing is linked (#872)', async () => {
    const { rerender } = ui('ysf')
    const unlink = await screen.findByRole('button', { name: 'Unlink' })
    press(unlink)
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(unlink).toHaveFocus()
    conn.snapshot = { last_heard: [] }
    rerender(<LinkControl mode="ysf" />)
    expect(screen.queryByRole('button', { name: 'Unlink' })).toBeNull()
    expect(screen.getByLabelText('Find a reflector or FCS room')).toHaveFocus()
  })

  it('lists FCS rooms, says when nothing matches, and finds the parrots', async () => {
    ui('ysf')
    const field = await screen.findByLabelText('Find a reflector or FCS room')
    fireEvent.change(field, { target: { value: 'zzz' } })
    expect(await screen.findByText(/No reflector or room matches/)).toBeInTheDocument()
    fireEvent.change(field, { target: { value: 'fcs002' } })
    expect(await screen.findByRole('button', { name: /Link to FCS00290/ })).toHaveAccessibleName('Link to FCS00290 FCS002 · Room 90')
    fireEvent.change(field, { target: { value: 'e' } })
    expect(await screen.findByText('3 of 3 matches shown')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Find a parrot' }))
    expect(field).toHaveValue('parrot')
    expect(await screen.findByRole('button', { name: /Link to XX-Parrot/ })).toBeInTheDocument()
  })

  it('unlinks, and gives up waiting when the gateway reports nothing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    ui('ysf')
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink' }))
    await waitFor(() => expect(posts.map((p) => p.body)).toEqual([{ action: 'unlink' }]))
    expect(screen.getByTestId('link-progress')).toHaveTextContent('Unlinking…')
    act(() => {
      vi.advanceTimersByTime(SETTLE_MS + 10)
    })
    expect(screen.getByTestId('link-progress')).toHaveTextContent(/hasn't reported a new link yet/)
    expect(within(screen.getByTestId('link-progress')).getByRole('link', { name: 'System → Logs' })).toHaveAttribute('href', '/system/logs')
  })

  it('asks before cutting off a call on air, and goes ahead when told to', async () => {
    replies = [{ status: 409, body: { error: 'busy', confirm_required: true, busy: ['YSF'] } }]
    ui('ysf')
    press(await screen.findByRole('button', { name: 'Unlink' }))
    const ask = await screen.findByRole('group', { name: /A call is on air/ })
    // Focus moves in an effect after the group renders, so wait for it (as #460 did for scroll).
    await waitFor(() => expect(within(ask).getByText(/cuts it off for everyone listening/)).toHaveFocus())
    press(within(ask).getByRole('button', { name: 'Change it anyway' }))
    expect(screen.getByRole('button', { name: 'Unlink' })).toHaveFocus()
    await waitFor(() => expect(posts.map((p) => p.body)).toEqual([{ action: 'unlink' }, { action: 'unlink', confirm: true }]))
    expect(screen.queryByRole('group', { name: /A call is on air/ })).toBeNull()
  })

  it('can be told to wait instead', async () => {
    replies = [{ status: 409, body: { confirm_required: true } }]
    ui('ysf')
    press(await screen.findByRole('button', { name: 'Unlink' }))
    press(await screen.findByRole('button', { name: 'Wait' }))
    expect(screen.getByRole('button', { name: 'Unlink' })).toHaveFocus()
    expect(screen.queryByRole('group', { name: /call is on air/ })).toBeNull()
    expect(posts).toHaveLength(1)
  })

  it("shows the hotspot's own words when it refuses", async () => {
    replies = [{ status: 422, body: { error: "US-KCWide isn't in the YSF reflector list. Choose a reflector from the list." } }]
    ui('ysf')
    fireEvent.change(await screen.findByLabelText('Find a reflector or FCS room'), { target: { value: 'kc' } })
    fireEvent.click(await screen.findByRole('button', { name: /Link to US-KCWide/ }))
    expect(await screen.findByText(/isn't in the YSF reflector list/)).toBeInTheDocument()
  })

  it('says why it is unavailable, and shows no controls', async () => {
    providers = [{ ...YSF, capabilities: { how: 'unavailable', reason: 'Live link changes need the built-in one.' } }]
    conn.snapshot = { last_heard: [] }
    ui('ysf')
    expect(await screen.findByText('Live link changes need the built-in one.')).toBeInTheDocument()
    expect(screen.getByText('Not linked to a reflector')).toBeInTheDocument()
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Unlink' })).toBeNull()
  })

  it('says when the reflector list is not there', async () => {
    vi.mocked(fetch).mockImplementation(async (path) =>
      path === '/api/v1/links' ? json({ providers }) : json({ error: 'nope' }, 500),
    )
    ui('ysf')
    expect(await screen.findByText(/hotspot ran into a problem|went wrong|System → Logs/)).toBeInTheDocument()
  })
})

describe('DMR', () => {
  it('switches and clears the talkgroup on a live slot', async () => {
    ui('dmr')
    const slot2 = await screen.findByRole('group', { name: 'Slot 2' })
    expect(within(slot2).getByText('No talkgroup switched from here')).toBeInTheDocument()
    expect(within(slot2).getByText('Talkgroups this slot can switch to: 1 to 3999, 5000.')).toBeInTheDocument()
    const field = within(slot2).getByLabelText('Talkgroup')
    const go = within(slot2).getByRole('button', { name: 'Switch' })
    expect(go).toBeDisabled()
    fireEvent.change(field, { target: { value: 'nine' } })
    expect(go).toBeDisabled()
    fireEvent.submit(field.closest('form')!)
    expect(posts).toEqual([])
    fireEvent.change(field, { target: { value: ' 91 ' } })
    press(go)
    expect(go).toHaveAttribute('aria-disabled', 'true')
    expect(go).toHaveFocus()
    await waitFor(() => expect(posts).toEqual([{ path: '/api/v1/links/dmr', body: { action: 'link', slot: 2, target: '91' } }]))
    expect(await screen.findByText(/Slot 2 now carries talkgroup 91/)).toBeInTheDocument()

  })

  it('clears a talkgroup the hotspot says it switched', async () => {
    providers = [YSF, { ...DMR, state: { networks: {}, selected: { 2: 91 } } }]
    ui('dmr')
    expect(await screen.findByText('Switched to talkgroup 91 from here')).toBeInTheDocument()
    press(screen.getByRole('button', { name: 'Clear' }))
    providers = [YSF, DMR]
    await waitFor(() => expect(posts.at(-1)?.body).toEqual({ action: 'unlink', slot: 2 }))
    expect(await screen.findByText('Slot 2 no longer carries a switched talkgroup.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull())
    expect(screen.getByLabelText('Talkgroup')).toHaveFocus()
  })

  it('says in one line that slot 1 is picked from the radio, and briefly how to run the parrot test', async () => {
    ui('dmr')
    const slot1 = await screen.findByTestId('link-slot-1')
    expect(slot1).toHaveTextContent('Slot 1 · Talkgroups: key up from your radio')
    expect(within(slot1).queryByLabelText('Talkgroup')).toBeNull()
    const parrot = screen.getByRole('region', { name: 'Parrot: private call 9990 from your radio' })
    expect(within(parrot).queryByTestId('parrot-result')).toBeNull()
    // No parrot call yet: the live region is there, empty (#447).
    expect(within(parrot).getByTestId('parrot-verdict')).toBeEmptyDOMElement()
    // The details: closed by default (Help text: Brief, #509 addendum A1).
    const help = screen.getByTestId('link-help-dmr')
    expect(help).toHaveProperty('open', false)
    expect(help).not.toHaveAttribute('open')
    expect(help).toHaveTextContent('Make a private call to 9990 on slot 1 or 2 from your radio')
    expect(help).toHaveTextContent('A private call to 4000 drops a dynamic talkgroup; statics stay.')
    expect(help).not.toHaveTextContent('static talkgroup stays')
    expect(help).not.toHaveTextContent('Statics as')
  })

  it("shows each slot's BrandMeister statics, with their names and where they came from", async () => {
    providers = [
      YSF,
      {
        ...DMR,
        capabilities: {
          ...DMR.capabilities,
          targets: {
            kind: 'talkgroups',
            slots: [
              { slot: 1, how: 'radio', statics: [{ talkgroup: 312752, name: null }] },
              { slot: 2, how: 'live', ranges: [[1, 3999]], networks: ['BM'], statics: [{ talkgroup: 313136, name: 'Missouri' }, { talkgroup: 91 }] },
            ],
            profile: { network: 'BM', source: 'brandmeister_api', fetched_at: 1_766_000_000, editable: false },
          },
        },
      },
    ]
    ui('dmr')
    expect(await screen.findByTestId('link-slot-1')).toHaveTextContent('Slot 1 · Static: TG 312752 · Other talkgroups: key up from your radio')
    const slot2 = screen.getByRole('group', { name: 'Slot 2' })
    expect(slot2).toHaveTextContent('Static: TG 313136 Missouri, TG 91')
    const help = screen.getByTestId('link-help-dmr')
    expect(help).toHaveTextContent('A static talkgroup stays on its slot whatever your radio does.')
    expect(help).toHaveTextContent(/Statics as BM lists them, read at \d\d:\d\d/)
  })

  it('opens every How this works with Help text: Detailed, and closes them again with Brief', async () => {
    localStorage.setItem('ferrospot.display', JSON.stringify({ help: 'detailed' }))
    displayPref.set(parseDisplayPrefs(localStorage.getItem('ferrospot.display')))
    try {
      ui('dmr')
      expect(await screen.findByTestId('link-help-dmr')).toHaveProperty('open', true)
      ui('ysf')
      expect(await screen.findByTestId('link-help-ysf')).toHaveProperty('open', true)
      act(() => displayPref.set({ ...displayPref.get(), help: 'brief' }))
      expect(screen.getByTestId('link-help-dmr')).toHaveProperty('open', false)
      expect(screen.getByTestId('link-help-ysf')).toHaveProperty('open', false)
    } finally {
      displayPref.set(DISPLAY_DEFAULTS)
      localStorage.clear()
    }
  })

  describe('the parrot result (#447)', () => {
    const call = (over: Partial<Call>): Call => ({
      mode: 'DMR',
      source: 'rf',
      slot: 2,
      from: 'N0CALL',
      to: '9990',
      started: '2026-12-20T20:00:00Z',
      state: 'end',
      duration_s: 3.2,
      ...over,
    })
    const echo = (over: Partial<Call> = {}) =>
      call({ source: 'network', from: '9990', to: 'N0CALL', started: '2026-12-20T20:00:09Z', loss_pct: 1, ber_pct: 0, ...over })
    const station = { dmr_id: 1234567, modem: 'serial' }
    const verdict = () => screen.getByTestId('parrot-verdict')

    afterEach(() => setLocale('en'))

    it('says Good first, then the signal, then the echo once it is back', async () => {
      conn.snapshot = { station, last_heard: [call({ ber_pct: 0.42, rssi_dbm: -71 })] }
      const { rerender } = ui('dmr')
      expect(await screen.findByTestId('parrot-result')).toHaveTextContent('\u221271 dBm · Waiting for the echo.')
      expect(verdict()).toHaveTextContent('Good: 0.4 % bit errors (aim for under 1 %).')
      expect(verdict()).toHaveAttribute('role', 'status')
      expect(verdict().querySelector('[data-verdict="good"] svg')).toHaveAttribute('aria-hidden', 'true')
      // Good needs no fix.
      expect(screen.queryByTestId('ber-fix')).toBeNull()
      conn.snapshot = { station, last_heard: [echo(), call({ ber_pct: 0.42, rssi_dbm: -71 })] }
      rerender(<LinkControl mode="dmr" />)
      // The echo's figures are a network measurement: no verdict on them.
      expect(screen.getByTestId('parrot-result')).toHaveTextContent(/^\u221271 dBm · Echo: 1 % lost$/)
    })

    it('says Usable for a figure that reads 1.0 %', async () => {
      conn.snapshot = { station, last_heard: [call({ ber_pct: 0.96 })] }
      ui('dmr')
      expect(await screen.findByText('Usable: 1.0 % bit errors (aim for under 1 %).')).toBeInTheDocument()
      expect(verdict().querySelector('[data-tone="warn"]')).not.toBeNull()
    })

    it('says Poor and links to the calibration, for someone signed in', async () => {
      conn.snapshot = { station, last_heard: [call({ ber_pct: 3 })] }
      ui('dmr')
      expect(await screen.findByText('Poor: 3.0 % bit errors (aim for under 1 %). Calls may break up.')).toBeInTheDocument()
      const fix = screen.getByRole('link', { name: "Check the radio's calibration" })
      expect(fix).toHaveAttribute('href', '/settings/radio?section=calibration')
      // Tab order: the fix, then How this works.
      const help = screen.getByTestId('link-help-dmr')
      expect(fix.compareDocumentPosition(help) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('shows a viewer the verdict without the link, and a null modem no link', async () => {
      resetAuth({ status: 'viewer' })
      conn.snapshot = { station, last_heard: [call({ ber_pct: 4.5 })] }
      const { unmount } = ui('dmr')
      expect(await screen.findByText(/^Poor: 4.5 %/)).toBeInTheDocument()
      expect(screen.queryByRole('link', { name: "Check the radio's calibration" })).toBeNull()
      unmount()
      resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
      conn.snapshot = { station: { ...station, modem: 'null' }, last_heard: [call({ ber_pct: 4.5 })] }
      ui('dmr')
      expect(await screen.findByText(/^Poor: 4.5 %/)).toBeInTheDocument()
      expect(screen.queryByTestId('ber-fix')).toBeNull()
    })

    it('says a call under a second is too short to judge, with no figures', async () => {
      conn.snapshot = { station, last_heard: [call({ ber_pct: 9, rssi_dbm: -60, duration_s: 0.6 })] }
      ui('dmr')
      expect(await screen.findByText('Too short to judge: talk for a few seconds, then let go.')).toBeInTheDocument()
      expect(screen.queryByTestId('parrot-result')).toBeNull()
      expect(screen.queryByTestId('ber-fix')).toBeNull()
    })

    it('leaves out what was not measured: no BER, no verdict; never "unknown"', async () => {
      conn.snapshot = { station, last_heard: [echo({ loss_pct: undefined }), call({})] }
      ui('dmr')
      await screen.findByTestId('link-control-dmr')
      expect(verdict()).toBeEmptyDOMElement()
      expect(screen.queryByTestId('parrot-result')).toBeNull()
      expect(screen.getByTestId('link-control-dmr')).not.toHaveTextContent(/unknown/)
    })

    it('announces the verdict once per call, never while it is on air', async () => {
      conn.snapshot = { station, last_heard: [call({ state: 'start', ber_pct: 0.4, duration_s: undefined })] }
      const { rerender } = ui('dmr')
      await screen.findByTestId('link-control-dmr')
      expect(verdict()).toBeEmptyDOMElement()
      const changes: MutationRecord[] = []
      const watch = new MutationObserver((m) => changes.push(...m))
      watch.observe(verdict(), { childList: true, subtree: true, characterData: true })
      for (let i = 0; i < 3; i++) {
        // Three frames of the same ended call, the last with the echo.
        conn.snapshot = { station, last_heard: i < 2 ? [call({ ber_pct: 0.4 })] : [echo(), call({ ber_pct: 0.4 })] }
        rerender(<LinkControl mode="dmr" />)
        await act(async () => {})
      }
      watch.disconnect()
      expect(verdict()).toHaveTextContent('Good: 0.4 %')
      // One change: the verdict appearing. The later frames touch nothing.
      expect(changes.filter((m) => m.type === 'childList' && m.addedNodes.length > 0)).toHaveLength(1)
    })

    it('reads the numbers in the page language: German has a decimal comma', async () => {
      act(() => setLocale('de'))
      conn.snapshot = { station, last_heard: [echo({ loss_pct: 2.4 }), call({ ber_pct: 0.42, rssi_dbm: -71 })] }
      ui('dmr')
      expect(await screen.findByTestId('parrot-verdict')).toHaveTextContent('0,4 %')
    })
  })

  it('without a dynamic rule shows each slot as picked from the radio, not a reason', async () => {
    providers = [
      {
        ...DMR,
        capabilities: { how: 'unavailable', reason: 'Picked from the radio.', targets: { slots: [{ slot: 2, how: 'radio' }] } },
      },
    ]
    ui('dmr')
    expect(await screen.findByTestId('link-slot-2')).toHaveTextContent('Slot 2 · Talkgroups: key up from your radio')
    expect(screen.queryByText('Picked from the radio.')).toBeNull()
    expect(screen.queryByTestId('link-progress')).toBeNull()
  })

  it('with an outside broker says so and hides the slots', async () => {
    providers = [{ ...DMR, capabilities: { how: 'unavailable', reason: 'Use the built-in one.', targets: DMR.capabilities.targets } }]
    ui('dmr')
    expect(await screen.findByText('Use the built-in one.')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Slot 2' })).toBeNull()
  })
})

describe('who sees it', () => {
  it("shows a viewer YSF's link, with a sign-in line instead of the controls", async () => {
    resetAuth({ status: 'viewer' })
    ui('ysf')
    expect(await screen.findByText('Linked to DEMO-REFLECTOR')).toBeInTheDocument()
    const line = screen.getByTestId('link-sign-in-ysf')
    expect(line).toHaveTextContent('Sign in to change links.')
    expect(within(line).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login')
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByTestId('link-help-ysf')).toBeInTheDocument()
    // The reflector list is a signed-in route: a viewer never asks for it.
    expect(vi.mocked(fetch).mock.calls.map(([path]) => path)).not.toContain('/api/v1/hostfiles/ysf-reflectors')
  })

  it("shows a viewer DMR's slots, the talkgroup set and the parrot, without the form", async () => {
    resetAuth({ status: 'viewer' })
    providers = [YSF, { ...DMR, state: { networks: {}, selected: { '2': 3100 } } }]
    ui('dmr')
    const slot2 = await screen.findByRole('group', { name: 'Slot 2' })
    expect(slot2).toHaveTextContent('Switched to talkgroup 3100 from here')
    expect(within(slot2).queryByRole('textbox')).toBeNull()
    expect(within(slot2).queryByRole('button')).toBeNull()
    expect(screen.getByTestId('link-slot-1')).toHaveTextContent('key up from your radio')
    expect(screen.getByTestId('link-sign-in-dmr')).toHaveTextContent('Sign in to change links.')
    expect(screen.queryByTestId('link-progress')).toBeNull()
    expect(screen.getByText(/9990/, { selector: '.link-parrot p' })).toBeInTheDocument()
  })

  it('has no sign-in line for a viewer where nothing could be changed anyway', async () => {
    resetAuth({ status: 'viewer' })
    providers = [{ ...YSF, capabilities: { how: 'unavailable', reason: 'YSF is off.', actions: [], targets: null } }]
    ui('ysf')
    expect(await screen.findByText('YSF is off.')).toBeInTheDocument()
    expect(screen.queryByTestId('link-sign-in-ysf')).toBeNull()
  })

  it('asks for nothing while signed out without the anonymous view', () => {
    resetAuth({ status: 'signed-out' })
    ui('ysf')
    expect(screen.getByText('Checking what this hotspot can change…')).toBeInTheDocument()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('says it is loading, then why the list failed', async () => {
    vi.mocked(fetch).mockImplementation(async () => json({}, 500))
    ui('dmr')
    expect(screen.getByText('Checking what this hotspot can change…')).toBeInTheDocument()
    expect(await screen.findByText(/System → Logs|problem/)).toBeInTheDocument()
  })

  it('a hotspot without the mode shows the loading line only', async () => {
    providers = [YSF]
    ui('dmr')
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    expect(screen.getByText('Checking what this hotspot can change…')).toBeInTheDocument()
  })
})
