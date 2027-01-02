// The M17 panel of the link control (#704, UI criteria lines 4–22): what it
// shows, what it checks before anything is sent, the requests it sends, the
// wait for a call on air, and the result from the live stream; and its
// module choice (#844 part B).
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import type { Call, M17GatewayLink, Snapshot } from '../feed.ts'
import LinkControl from './LinkControl.tsx'
import { M17_OWN_ENTRIES, M17_SETTLE_MS } from './M17Control.tsx'
import { loadM17List, M17_REFLECTORS_PATH, resetM17List } from './m17List.ts'
import { refreshLinks, resetLinks } from './store.ts'
import { resetTargetPrefs } from './targetPrefs.ts'

const conn = vi.hoisted(() => ({ snapshot: undefined as Partial<Snapshot> | undefined }))
vi.mock('../connection.ts', () => ({
  feedSlice: (...keys: string[]) => keys,
  useFeedSlice: () => ({ stream: 'open', snapshot: conn.snapshot }),
}))

const LIST = ['M17-DEMO', 'M17-M17', 'M17-XOR', 'M17-USA', 'M17-EUR', 'M17-A01', 'M17-A02', 'M17-A03', 'M17-A04', 'M17-A05']
const provider = (over: Record<string, unknown> = {}, targets: Record<string, unknown> = {}) => ({
  mode: 'm17',
  call_mode: 'M17',
  capabilities: {
    how: 'restart',
    actions: ['link', 'unlink'],
    targets: { kind: 'm17-reflectors', reflectors: LIST, current: { reflector: 'M17-DEMO', module: 'C' }, ...targets },
    ...over,
  },
  state: {},
})
const linked = (reflector: string, module: string, since = '2026-12-20T19:50:00Z'): M17GatewayLink => ({
  action: 'linking',
  reason: 'established',
  reflector,
  module,
  since,
})
const onAir: Call = { mode: 'M17', source: 'rf', from: 'N0CALL', to: 'ALL', started: '2026-12-20T20:00:00Z', state: 'start' }

type Reply = { status?: number; body?: unknown }
/** The reflector list's entries (`app/targets.rs`); none by default, so
 * every module is typed, as before the list. */
let entries: unknown[] = []
/** The reflector list request fails (offline, or the server refuses it). */
let listFails = false
/** The list's `state`: `missing` before the hotspot has downloaded it. */
let listState = 'ok'
/** Set to an array to hold reflector list requests: each is answered, with
 * the list as it is then, when its function is called. */
let listHeld: (() => void)[] | undefined
let providers: unknown[] = []
let posts: Record<string, unknown>[] = []
let replies: Reply[] = []
/** Set to hold the next POST as a hotspot holds it for a call on air. */
let hold: { signal?: AbortSignal | null; release: (r: Response) => void } | undefined
let holding = false

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const applied = { applied: true, report: { restarted: ['m17-gateway'], restart_errors: [] } }

beforeEach(() => {
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  conn.snapshot = { m17_gateway: linked('M17-DEMO', 'C'), last_heard: [] }
  providers = [provider()]
  entries = []
  listFails = false
  listState = 'ok'
  listHeld = undefined
  localStorage.clear()
  resetTargetPrefs()
  posts = []
  replies = []
  hold = undefined
  holding = false
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init?: RequestInit) => {
      if (path === '/api/v1/links') return Promise.resolve(json({ providers }))
      if (path === M17_REFLECTORS_PATH) {
        if (listFails) return Promise.reject(new TypeError('offline'))
        const answer = () => json({ state: listState, entries })
        return listHeld ? new Promise<Response>((resolve) => listHeld!.push(() => resolve(answer()))) : Promise.resolve(answer())
      }
      posts.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      if (holding) {
        return new Promise<Response>((resolve, reject) => {
          hold = { signal: init?.signal, release: resolve }
          init?.signal?.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')))
        })
      }
      const r = replies.shift() ?? { body: applied }
      return Promise.resolve(json(r.body ?? {}, r.status ?? 200))
    }),
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  resetLinks()
  resetM17List()
  resetAuth()
})

const ui = () => render(<LinkControl mode="m17" inTile />)
const reflector = () => screen.findByLabelText('Find an M17 reflector')
const moduleField = () => screen.getByLabelText('Module (A–Z)')
const progress = () => screen.getByTestId('link-progress-m17')
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const submit = () => fireEvent.submit(screen.getByTestId('link-m17-link').closest('form')!)
const feed = (rerender: (ui: React.ReactNode) => void, snapshot: Partial<Snapshot>) => {
  conn.snapshot = snapshot
  rerender(<LinkControl mode="m17" inTile />)
}

describe('what the panel shows', () => {
  it('opens with an empty search and no module control, the restart note and both buttons', async () => {
    ui()
    const field = await reflector()
    expect(field).toHaveValue('')
    expect(field).toHaveAttribute('type', 'search')
    expect(field).toHaveAttribute('translate', 'no')
    expect(field).toHaveAttribute('placeholder', 'Name, like M17-M17')
    expect(screen.getByText('Type to list matching reflectors.')).toHaveAttribute('role', 'status')
    // No module control until a reflector is chosen (#844 line 2).
    expect(screen.queryByLabelText('Module (A–Z)')).toBeNull()
    expect(screen.queryByRole('group', { name: /Module/ })).toBeNull()
    // Chosen, it starts with the module linked on it now.
    type(field, 'm17-demo')
    expect(moduleField()).toHaveValue('C')
    expect(moduleField()).toHaveAttribute('maxlength', '1')
    expect(moduleField()).toHaveAttribute('autocapitalize', 'characters')
    type(field, '')
    const note = screen.getByText('Linking or unlinking restarts m17-gateway, so M17 is off the air for a few seconds.')
    for (const name of ['Link', 'Unlink']) {
      expect(screen.getByRole('button', { name })).toHaveAccessibleDescription(note.textContent!)
      expect(screen.getByRole('button', { name })).toBeEnabled()
    }
    expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull()
    expect(screen.queryByRole('list')).toBeNull()
    // The tile's row is the only state line.
    expect(screen.queryByText(/Linked to/)).toBeNull()
    expect(progress()).toBeEmptyDOMElement()
    expect(screen.getByTestId('link-help-m17')).not.toHaveAttribute('open')
    expect(screen.getByTestId('link-help-m17')).toHaveTextContent('The hotspot links to one reflector module at a time')
    expect(screen.getByTestId('link-help-m17')).toHaveTextContent('Each reflector lists its modules; pick one. If a reflector lists none, type the letter.')
  })

  it('leaves the module empty with no link in the config, and offers no Unlink', async () => {
    providers = [provider({}, { current: { reflector: null, module: null } })]
    conn.snapshot = { last_heard: [] }
    ui()
    type(await reflector(), 'm17-demo')
    expect(moduleField()).toHaveValue('')
    expect(screen.queryByRole('button', { name: 'Unlink' })).toBeNull()
  })

  it('drops the restart note once the hotspot links without a restart', async () => {
    providers = [provider({ how: 'live' })]
    ui()
    await reflector()
    expect(screen.queryByText(/restarts m17-gateway/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Link' })).not.toHaveAccessibleDescription()
  })

  it('shows a viewer the sign-in line only', async () => {
    resetAuth({ status: 'viewer' })
    ui()
    expect(await screen.findByTestId('link-sign-in-m17')).toHaveTextContent('Sign in to change links.')
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.queryByText(/restarts m17-gateway/)).toBeNull()
  })

  it('says why when the hotspot cannot change the link', async () => {
    providers = [provider({ how: 'unavailable', reason: 'M17 is off.' })]
    ui()
    expect(await screen.findByText('M17 is off.')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('disables the fields and keeps Unlink while the reflector list has not arrived', async () => {
    providers = [provider({}, { reflectors: [] })]
    ui()
    expect(await reflector()).toBeDisabled()
    expect(screen.queryByLabelText('Module (A–Z)')).toBeNull()
    expect(screen.getByText("The hotspot hasn't downloaded the M17 reflector list yet. It usually arrives within a few minutes.")).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Link' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Unlink' })).toBeEnabled()
    submit()
    expect(posts).toEqual([])
  })
})

describe('choosing a target', () => {
  it('lists at most 8 matches, which only select: the name fills the field and focus goes to Module', async () => {
    ui()
    const field = await reflector()
    type(field, 'm17')
    const list = screen.getByRole('list', { name: 'Matching M17 reflectors' })
    expect(within(list).getAllByRole('button')).toHaveLength(8)
    expect(screen.getByText('8 of 10 matches shown')).toBeInTheDocument()
    const xor = within(list).getByRole('button', { name: 'M17-XOR' })
    expect(xor).toHaveAttribute('aria-pressed', 'false')
    expect(xor.querySelector('svg')).toBeNull()
    fireEvent.click(xor)
    expect(posts).toEqual([])
    expect(field).toHaveValue('M17-XOR')
    expect(moduleField()).toHaveFocus()
    const chosen = screen.getByRole('button', { name: 'M17-XOR' })
    expect(chosen).toHaveAttribute('aria-pressed', 'true')
    // Not colour alone: the chosen match carries a check mark.
    expect(chosen.querySelector('svg')).not.toBeNull()
    expect(screen.getByText('1 match')).toBeInTheDocument()
    type(moduleField(), 'a')
    expect(moduleField()).toHaveValue('A')
    expect(screen.getByTestId('link-m17-link')).toHaveAccessibleName('Link to M17-XOR A')
    expect(screen.getByTestId('link-m17-link').querySelector('bdi')).toHaveAttribute('translate', 'no')
  })

  it('selects an exact name typed in any case, and splits a typed reflector and module', async () => {
    ui()
    const field = await reflector()
    type(field, 'zzz')
    expect(screen.getByText('No reflector matches. Check the spelling.')).toBeInTheDocument()
    type(field, 'm17-usa')
    expect(screen.getByRole('button', { name: 'M17-USA' })).toHaveAttribute('aria-pressed', 'true')
    // Not linked there and never linked there: no module yet (#844 line 11).
    expect(moduleField()).toHaveValue('')
    expect(screen.getByTestId('link-m17-link')).toHaveAccessibleName('Link')
    type(field, 'm17-xor d')
    expect(field).toHaveValue('M17-XOR')
    expect(moduleField()).toHaveValue('D')
    expect(screen.getByTestId('link-m17-link')).toHaveAccessibleName('Link to M17-XOR D')
  })
})

describe('reflectors of your own (#740, UI criteria 23 to 27)', () => {
  const own = [
    { name: 'M17-SEC', address: 'm17.example.org', replaces: false },
    { name: 'M17-USA', address: '192.0.2.5', replaces: true },
  ]
  const withOwn = () => {
    providers = [provider({}, { reflectors: ['M17-DEMO', 'M17-M17', 'M17-SEC', 'M17-USA', 'M17-XOR'], own })]
  }

  it('tags them Yours in text, where the list has them, with the address of one only you have', async () => {
    withOwn()
    ui()
    type(await reflector(), 'm17-')
    const list = screen.getByRole('list', { name: 'Matching M17 reflectors' })
    expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual(['M17-DEMO', 'M17-M17', 'M17-SEC m17.example.org Yours', 'M17-USA Yours', 'M17-XOR'])
    // Only yours: the name, its address and the tag, in the order said; the name said ends ", yours".
    const mine = within(list).getByRole('button', { name: 'M17-SEC, m17.example.org, yours' })
    expect(mine.querySelector('.link-tag')).toHaveTextContent('Yours')
    expect(mine.querySelector('.m17-address')).toHaveAttribute('translate', 'no')
    // One that replaces a downloaded entry keeps its look, plus the tag.
    const replaced = within(list).getByRole('button', { name: 'M17-USA, yours' })
    expect(replaced.querySelector('.m17-address')).toBeNull()
    // The rest have no tag and their plain name.
    expect(within(list).getByRole('button', { name: 'M17-XOR' }).querySelector('.link-tag')).toBeNull()
  })

  it('finds one of yours by its address', async () => {
    withOwn()
    ui()
    type(await reflector(), 'example.org')
    expect(screen.getByText('1 match')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'M17-SEC, m17.example.org, yours' }))
    expect(await reflector()).toHaveValue('M17-SEC')
    expect(screen.getByRole('button', { name: 'M17-SEC, m17.example.org, yours' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('links to one like any listed reflector, with no warning', async () => {
    withOwn()
    conn.snapshot = { m17_gateway: linked('M17-DEMO', 'C'), last_heard: [] }
    const { rerender } = ui()
    type(await reflector(), 'm17-sec')
    type(moduleField(), 'a')
    submit()
    await waitFor(() => expect(posts).toEqual([{ action: 'link', target: 'M17-SEC A' }]))
    expect(screen.queryByTestId('link-error-m17-reflector')).toBeNull()
    await waitFor(() => expect(progress()).toHaveTextContent('Linking to M17-SEC A…'))
    feed(rerender, { m17_gateway: linked('M17-SEC', 'A', '2026-12-20T20:01:00Z'), last_heard: [] })
    expect(progress()).toHaveTextContent('Linked to M17-SEC A.')
    expect(progress()).toHaveAttribute('data-phase', 'done')
    expect(screen.queryByText(/your own entries/i)).toBeNull()
  })

  it('offers the way to your own entries under a name that is not listed', async () => {
    ui()
    const field = await reflector()
    type(field, 'm17-nope')
    submit()
    const error = screen.getByTestId('link-error-m17-reflector')
    expect(error).toHaveTextContent("M17-NOPE isn't in the M17 reflector list. Pick one from the matches. Add it to your own entries")
    expect(within(error).getByRole('link', { name: 'Add it to your own entries' })).toHaveAttribute('href', M17_OWN_ENTRIES)
    expect(M17_OWN_ENTRIES).toBe('/settings/hostfiles#m17')
    // The other mistakes have no such link.
    type(field, '')
    submit()
    expect(screen.queryByRole('link', { name: 'Add it to your own entries' })).toBeNull()
  })
})

describe('checking before anything is sent', () => {
  it('keeps a mistake on its field, focuses it, and sends nothing', async () => {
    ui()
    const field = await reflector()
    const button = screen.getByTestId('link-m17-link')
    submit()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field).toHaveAccessibleDescription(/Type a reflector's name, then pick it from the matches\./)
    expect(field).toHaveFocus()
    expect(button).toBeEnabled()

    type(field, 'm17-nope')
    expect(field).not.toHaveAttribute('aria-invalid')
    submit()
    expect(screen.getByTestId('link-error-m17-reflector')).toHaveTextContent(/^M17-NOPE isn't in the M17 reflector list\. Pick one from the matches\./)
    expect(field).toHaveAttribute('aria-invalid', 'true')

    type(field, 'M17-XOR')
    type(moduleField(), '7')
    submit()
    expect(screen.queryByTestId('link-error-m17-reflector')).toBeNull()
    expect(moduleField()).toHaveAttribute('aria-invalid', 'true')
    expect(moduleField()).toHaveAccessibleDescription('A module is one letter, A to Z.')
    expect(moduleField()).toHaveFocus()
    type(moduleField(), '')
    expect(moduleField()).not.toHaveAttribute('aria-invalid')
    submit()
    expect(moduleField()).toHaveAttribute('aria-invalid', 'true')
    expect(posts).toEqual([])
  })

  it('sends nothing for the reflector and module that are already linked', async () => {
    ui()
    type(await reflector(), 'm17-demo')
    submit()
    expect(progress()).toHaveTextContent('Already linked to M17-DEMO C.')
    expect(posts).toEqual([])
  })

  it('does send it again when the link to it failed', async () => {
    conn.snapshot = { m17_gateway: { ...linked('M17-DEMO', 'C'), action: 'failed', reason: 'rejected' }, last_heard: [] }
    const { rerender } = ui()
    type(await reflector(), 'm17-demo')
    submit()
    await waitFor(() => expect(posts).toEqual([{ action: 'link', target: 'M17-DEMO C' }]))
    // The failure from before the request isn't its result.
    await waitFor(() => expect(screen.getByTestId('link-m17-link')).toBeDisabled())
    expect(progress()).toHaveTextContent('Linking to M17-DEMO C…')
    feed(rerender, { m17_gateway: { ...linked('M17-DEMO', 'C', '2026-12-20T20:01:00Z'), action: 'failed', reason: 'rejected' }, last_heard: [] })
    // Refused (#847): the row says it; here it is only read out.
    expect(progress()).toHaveTextContent("M17-DEMO C refused the link. The hotspot isn't linked.")
    expect(progress()).toHaveAttribute('data-phase', 'failed')
    expect(progress()).toHaveClass('visually-hidden')
    expect(screen.getByTestId('link-m17-link')).toBeEnabled()
    // Nothing is linked, so there is nothing to unlink.
    expect(screen.queryByRole('button', { name: 'Unlink' })).toBeNull()
  })
})

describe('a refused link (#847)', () => {
  const refusedB = (previous?: { reflector: string; module: string }, since = '2026-12-20T20:01:00Z'): M17GatewayLink => ({
    action: 'failed',
    reason: 'rejected',
    reflector: 'M17-DEMO',
    module: 'B',
    since,
    ...(previous && { previous }),
  })
  const relink = () => screen.queryByTestId('link-m17-relink')

  it('offers Relink to the link that was up, first and primary, with Link secondary and no Unlink', async () => {
    conn.snapshot = { m17_gateway: refusedB({ reflector: 'M17-DEMO', module: 'C' }), last_heard: [] }
    ui()
    await reflector()
    const back = relink()!
    expect(back).toHaveAccessibleName('Relink to M17-DEMO C')
    expect(back).toHaveClass('primary')
    expect(back.querySelector('bdi')).toHaveAttribute('translate', 'no')
    expect(back).toHaveAttribute('aria-describedby', expect.stringContaining('networks-m17-detail'))
    const link = screen.getByTestId('link-m17-link')
    expect(link).not.toHaveClass('primary')
    expect(back.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Unlink' })).toBeNull()
    // A refusal from before this page asked for anything moves no focus.
    expect(document.activeElement).not.toBe(back)
  })

  it('shows no Relink without a previous link, or when it is the one refused', async () => {
    for (const previous of [undefined, { reflector: 'M17-DEMO', module: 'B' }]) {
      conn.snapshot = { m17_gateway: refusedB(previous), last_heard: [] }
      const { unmount } = ui()
      await reflector()
      expect(relink()).toBeNull()
      expect(screen.getByTestId('link-m17-link')).toHaveClass('primary')
      unmount()
      resetLinks()
    }
  })

  it('Relink sends link <previous> and settles like any link, which clears the refusal', async () => {
    conn.snapshot = { m17_gateway: refusedB({ reflector: 'M17-DEMO', module: 'C' }), last_heard: [] }
    const { rerender } = ui()
    await reflector()
    fireEvent.click(relink()!)
    await waitFor(() => expect(posts).toEqual([{ action: 'link', target: 'M17-DEMO C' }]))
    expect(progress()).toHaveTextContent('Linking to M17-DEMO C…')
    expect(relink()).toBeDisabled()
    feed(rerender, { m17_gateway: linked('M17-DEMO', 'C', '2026-12-20T20:02:00Z'), last_heard: [] })
    expect(progress()).toHaveTextContent('Linked to M17-DEMO C.')
    expect(relink()).toBeNull()
    expect(screen.getByRole('button', { name: 'Unlink' })).toBeEnabled()
  })

  it('moves focus to Relink when your own Link press is refused, else to Link', async () => {
    for (const previous of [{ reflector: 'M17-DEMO', module: 'C' }, undefined]) {
      conn.snapshot = { m17_gateway: previous ? linked('M17-DEMO', 'C') : { action: 'unlinked', since: '2026-12-20T19:50:00Z' }, last_heard: [] }
      const { rerender, unmount } = ui()
      type(await reflector(), 'm17-demo b')
      submit()
      await waitFor(() => expect(posts.at(-1)).toEqual({ action: 'link', target: 'M17-DEMO B' }))
      await waitFor(() => expect(progress()).toHaveTextContent('Linking to M17-DEMO B…'))
      feed(rerender, { m17_gateway: refusedB(previous), last_heard: [] })
      const want = previous ? relink() : screen.getByTestId('link-m17-link')
      await waitFor(() => expect(document.activeElement).toBe(want))
      expect(progress()).toHaveTextContent(previous ? 'M17-DEMO B refused the link. The hotspot is now not linked.' : "M17-DEMO B refused the link. The hotspot isn't linked.")
      // The fields keep what was typed, so the module can be fixed.
      expect(moduleField()).toHaveValue('B')
      unmount()
      resetLinks()
    }
  })

  it("keeps a refusal FerroSpot makes before sending as it was: Nothing was changed, and no Relink", async () => {
    replies = [{ status: 422, body: { error: 'M17-DEMO has no module B; it lists C. Nothing was changed: choose one of its modules.' } }]
    ui()
    type(await reflector(), 'm17-demo b')
    submit()
    await waitFor(() => expect(progress()).toHaveTextContent('Nothing was changed'))
    expect(progress()).not.toHaveClass('visually-hidden')
    expect(relink()).toBeNull()
    expect(screen.getByRole('button', { name: 'Unlink' })).toBeEnabled()
  })

  it('shows a viewer no Relink', async () => {
    resetAuth({ status: 'viewer' })
    conn.snapshot = { m17_gateway: refusedB({ reflector: 'M17-DEMO', module: 'C' }), last_heard: [] }
    ui()
    await screen.findByTestId('link-sign-in-m17')
    expect(relink()).toBeNull()
  })
})

describe('linking and unlinking', () => {
  it('links, disables the panel meanwhile, and reports the link the stream shows', async () => {
    const { rerender } = ui()
    const field = await reflector()
    type(field, 'm17-xor a')
    submit()
    await waitFor(() => expect(posts).toEqual([{ action: 'link', target: 'M17-XOR A' }]))
    expect(progress()).toHaveTextContent('Linking to M17-XOR A…')
    for (const el of [field, moduleField(), screen.getByTestId('link-m17-link'), screen.getByRole('button', { name: 'Unlink' })]) {
      expect(el).toBeDisabled()
    }
    expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull()
    // m17-gateway restarted and asks; the reflector hasn't answered yet.
    feed(rerender, { m17_gateway: { ...linked('M17-XOR', 'A'), reason: 'startup' }, last_heard: [] })
    expect(progress()).toHaveTextContent('Linking to M17-XOR A…')
    feed(rerender, { m17_gateway: linked('M17-XOR', 'A'), last_heard: [] })
    expect(progress()).toHaveTextContent('Linked to M17-XOR A.')
    expect(progress()).toHaveAttribute('data-phase', 'done')
    expect(field).toHaveValue('')
    expect(field).toBeEnabled()
    expect(screen.getByTestId('link-m17-link')).toHaveAccessibleName('Link')
  })

  it('unlinks and reports it once m17-gateway has no link', async () => {
    const { rerender } = ui()
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink' }))
    await waitFor(() => expect(posts).toEqual([{ action: 'unlink' }]))
    expect(progress()).toHaveTextContent('Unlinking…')
    feed(rerender, { last_heard: [] })
    expect(progress()).toHaveTextContent('Unlinked. The hotspot no longer relays a reflector.')
  })

  it('gives up when m17-gateway reports no new link', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    ui()
    type(await reflector(), 'm17-xor a')
    submit()
    await waitFor(() => expect(screen.getByTestId('link-m17-link')).toBeDisabled())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(M17_SETTLE_MS + 10)
    })
    expect(progress()).toHaveTextContent(/hasn't reported a new link yet/)
    expect(within(progress()).getByRole('link', { name: 'System → Logs' })).toHaveAttribute('href', '/system/logs')
    expect(progress()).toHaveAttribute('data-phase', 'failed')
    // The target is still there to try again.
    expect(screen.getByTestId('link-m17-link')).toHaveAccessibleName('Link to M17-XOR A')
  })

  it('says a change was saved when m17-gateway did not restart, with the way to System', async () => {
    replies = [{ body: { applied: true, report: { restart_errors: ['m17-gateway: failed'] } } }]
    ui()
    type(await reflector(), 'm17-xor a')
    submit()
    await waitFor(() => expect(progress()).toHaveTextContent("Saved, but m17-gateway didn't restart. Open System to check it."))
    expect(within(progress()).getByRole('link', { name: 'System' })).toHaveAttribute('href', '/system')
    expect(progress()).toHaveAttribute('data-phase', 'failed')
  })

  it("shows the hotspot's own words for a refusal, never a bare status", async () => {
    replies = [{ status: 422, body: { error: "M17-XOR isn't in the M17 reflector list. Choose a reflector from the list." } }]
    ui()
    type(await reflector(), 'm17-xor a')
    submit()
    await waitFor(() => expect(progress()).toHaveTextContent("M17-XOR isn't in the M17 reflector list. Choose a reflector from the list."))
    expect(progress()).not.toHaveTextContent('422')
    expect(screen.getByTestId('link-m17-link')).toBeEnabled()
  })
})

describe('a call on air', () => {
  it('waits for it, and Stop waiting ends the request with nothing more sent', async () => {
    holding = true
    conn.snapshot = { m17_gateway: linked('M17-DEMO', 'C'), last_heard: [onAir] }
    ui()
    type(await reflector(), 'm17-xor a')
    submit()
    const stop = await screen.findByRole('button', { name: 'Stop waiting' })
    expect(progress()).toHaveTextContent('Waiting for the call on M17 to end. Nothing changes until then.')
    expect(screen.getByTestId('link-m17-link')).toBeDisabled()
    stop.focus()
    fireEvent.click(stop)
    expect(hold?.signal?.aborted).toBe(true)
    await waitFor(() => expect(screen.getByTestId('link-m17-link')).toBeEnabled())
    expect(progress()).toBeEmptyDOMElement()
    expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull()
    expect(screen.getByTestId('link-m17-link')).toHaveFocus()
    expect(posts).toHaveLength(1)
    expect(await reflector()).toHaveValue('M17-XOR')
  })

  it('goes on to link once the call ends, without Stop waiting', async () => {
    holding = true
    conn.snapshot = { m17_gateway: linked('M17-DEMO', 'C'), last_heard: [onAir] }
    const { rerender } = ui()
    type(await reflector(), 'm17-xor a')
    submit()
    await screen.findByRole('button', { name: 'Stop waiting' })
    feed(rerender, { m17_gateway: linked('M17-DEMO', 'C'), last_heard: [{ ...onAir, state: 'end', duration_s: 4 }] })
    expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull()
    expect(progress()).toHaveTextContent('Linking to M17-XOR A…')
    await act(async () => hold!.release(json(applied)))
    feed(rerender, { m17_gateway: linked('M17-XOR', 'A'), last_heard: [] })
    expect(progress()).toHaveTextContent('Linked to M17-XOR A.')
  })

  it('takes no failure of the old link reported meanwhile as the result', async () => {
    holding = true
    const failedDemo = (since: string): Partial<Snapshot> => ({
      m17_gateway: { ...linked('M17-DEMO', 'C', since), action: 'failed', reason: 'rejected' },
      last_heard: [],
    })
    conn.snapshot = failedDemo('2026-12-20T19:50:00Z')
    const { rerender } = ui()
    const field = await reflector()
    type(field, 'm17-xor a')
    submit()
    await waitFor(() => expect(posts).toEqual([{ action: 'link', target: 'M17-XOR A' }]))
    // m17-gateway reports the old link failing again while the request is out.
    feed(rerender, failedDemo('2026-12-20T20:01:00Z'))
    await act(async () => hold!.release(json(applied)))
    expect(progress()).toHaveTextContent('Linking to M17-XOR A…')
    expect(progress()).not.toHaveTextContent('refused the link')
    feed(rerender, { m17_gateway: linked('M17-XOR', 'A', '2026-12-20T20:02:00Z'), last_heard: [] })
    expect(progress()).toHaveTextContent('Linked to M17-XOR A.')
    expect(field).toHaveValue('')
  })

  it('says nothing was changed when the call outlasts the wait', async () => {
    replies = [{ status: 409, body: { applied: false, error: 'A call is still in progress on M17.', busy: ['M17'] } }]
    ui()
    type(await reflector(), 'm17-xor a')
    submit()
    await waitFor(() =>
      expect(progress()).toHaveTextContent('The call on M17 is still going after 10 minutes, so nothing was changed. Try again once it ends.'),
    )
    expect(progress()).toHaveAttribute('data-phase', 'failed')
  })

  it('ends a held request when the panel goes away', async () => {
    holding = true
    const { unmount } = ui()
    type(await reflector(), 'm17-xor a')
    submit()
    await waitFor(() => expect(hold).toBeDefined())
    unmount()
    expect(hold?.signal?.aborted).toBe(true)
  })
})

describe('live link control (#819)', () => {
  const live = { body: { mode: 'm17', action: 'link', how: 'live', sent: ['link to M17-XOR A, live when idle'] }, status: 202 }

  it('says a live change is saved too, and offers Unlink while the stream shows a link the config lacks', async () => {
    providers = [provider({ how: 'live' }, { current: { reflector: null, module: null } })]
    conn.snapshot = { m17_gateway: { ...linked('M17-XOR', 'A'), reason: 'established' }, last_heard: [] }
    ui()
    await reflector()
    expect(screen.getByTestId('link-help-m17')).toHaveTextContent("It's saved too, so it's kept when the hotspot restarts.")
    expect(screen.getByRole('button', { name: 'Unlink' })).toBeEnabled()
  })

  it('sends a change again when only the config names it, since the live link differs', async () => {
    providers = [provider({ how: 'live' })]
    conn.snapshot = { m17_gateway: linked('M17-XOR', 'A'), last_heard: [] }
    replies = [live]
    ui()
    type(await reflector(), 'M17-DEMO C')
    submit()
    await waitFor(() => expect(posts).toEqual([{ action: 'link', target: 'M17-DEMO C' }]))
  })

  it('waits for a call without giving up or offering Stop waiting, then reports the link', async () => {
    providers = [provider({ how: 'live' })]
    replies = [live]
    const { rerender } = ui()
    type(await reflector(), 'm17-xor a')
    submit()
    await waitFor(() => expect(posts).toHaveLength(1))
    vi.useFakeTimers()
    feed(rerender, { m17_gateway: linked('M17-DEMO', 'C'), last_heard: [onAir] })
    expect(progress()).toHaveTextContent('Waiting for the call on M17 to end.')
    expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull()
    act(() => void vi.advanceTimersByTime(M17_SETTLE_MS * 3))
    expect(progress()).not.toHaveAttribute('data-phase', 'failed')
    // The call ends; m17-gateway switches (`remote`), then the reflector answers.
    feed(rerender, { m17_gateway: { ...linked('M17-XOR', 'A'), reason: 'remote' }, last_heard: [] })
    expect(progress()).toHaveTextContent('Linking to M17-XOR A…')
    feed(rerender, { m17_gateway: linked('M17-XOR', 'A'), last_heard: [] })
    expect(progress()).toHaveTextContent('Linked to M17-XOR A.')
  })

  it("says a live link that couldn't be saved holds only until a restart", async () => {
    providers = [provider({ how: 'live' })]
    replies = [{ ...live, body: { ...live.body, kept: false } }]
    const { rerender } = ui()
    type(await reflector(), 'm17-xor a')
    submit()
    await waitFor(() => expect(posts).toHaveLength(1))
    feed(rerender, { m17_gateway: linked('M17-XOR', 'A'), last_heard: [] })
    await waitFor(() => expect(progress()).toHaveAttribute('data-phase', 'done'))
    expect(progress()).toHaveTextContent("Linked to M17-XOR A. It couldn't be saved, so a restart goes back to the link in Settings.")
  })

  it('says nothing more when the live link was saved', async () => {
    providers = [provider({ how: 'live' })]
    replies = [{ ...live, body: { ...live.body, kept: true } }]
    const { rerender } = ui()
    type(await reflector(), 'm17-xor a')
    submit()
    await waitFor(() => expect(posts).toHaveLength(1))
    feed(rerender, { m17_gateway: linked('M17-XOR', 'A'), last_heard: [] })
    await waitFor(() => expect(progress()).toHaveAttribute('data-phase', 'done'))
    expect(progress()).toHaveTextContent(/^Linked to M17-XOR A\.$/)
  })

  it('offers no Stop waiting while the hotspot saves a live link after a call', async () => {
    providers = [provider({ how: 'live' })]
    holding = true
    const { rerender } = ui()
    type(await reflector(), 'm17-xor a')
    submit()
    await waitFor(() => expect(hold).toBeDefined())
    feed(rerender, { m17_gateway: linked('M17-DEMO', 'C'), last_heard: [onAir] })
    expect(progress()).toHaveTextContent('Waiting for the call on M17 to end.')
    expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull()
  })

  /** Link to M17-XOR A live; m17-gateway starts it (`remote`) and the
   * reflector doesn't answer for longer than the settle time. */
  const stuck = async () => {
    providers = [provider({ how: 'live' })]
    replies = [live]
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const view = ui()
    type(await reflector(), 'm17-xor a')
    submit()
    await waitFor(() => expect(posts).toHaveLength(1))
    feed(view.rerender, { m17_gateway: { ...linked('M17-XOR', 'A', '2026-12-20T20:00:00Z'), reason: 'remote' }, last_heard: [] })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(M17_SETTLE_MS + 10)
    })
    return view
  }

  it("says it is still linking, rather than that nothing changed, while the reflector doesn't answer (#819)", async () => {
    const { rerender } = await stuck()
    expect(progress()).toHaveTextContent("Still linking to M17-XOR A… the reflector hasn't answered yet.")
    expect(progress()).toHaveAttribute('data-phase', 'still-linking')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled()
    expect(screen.queryByTestId('link-m17-link')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Unlink' })).toBeNull()
    // It keeps following m17-gateway, with no second time limit.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(M17_SETTLE_MS * 5)
    })
    expect(progress()).toHaveAttribute('data-phase', 'still-linking')
    feed(rerender, { m17_gateway: linked('M17-XOR', 'A', '2026-12-20T20:01:30Z'), last_heard: [] })
    expect(progress()).toHaveTextContent('Linked to M17-XOR A.')
    expect(screen.getByTestId('link-m17-link')).toBeEnabled()
  })

  it('reports a failure that arrives while still linking', async () => {
    const { rerender } = await stuck()
    feed(rerender, { m17_gateway: { action: 'failed', reason: 'timer', reflector: 'M17-XOR', module: 'A', since: '2026-12-20T20:01:00Z' }, last_heard: [] })
    expect(progress()).toHaveAttribute('data-phase', 'failed')
  })

  const unlinkTaken = { ...live, body: { ...live.body, action: 'unlink' } }

  /** Press a button the way a keyboard user does: focus it, then press. */
  const press = (name: string) => {
    const button = screen.getByRole('button', { name })
    button.focus()
    expect(button).toHaveFocus()
    fireEvent.click(button)
  }

  it('Cancel unlinks, and focus goes to Link once the result is in (#704 criterion 24)', async () => {
    const { rerender } = await stuck()
    replies = [unlinkTaken]
    press('Cancel')
    await waitFor(() => expect(posts).toEqual([{ action: 'link', target: 'M17-XOR A' }, { action: 'unlink' }]))
    feed(rerender, { m17_gateway: { action: 'unlinked', reason: 'remote', since: '2026-12-20T20:01:00Z' }, last_heard: [] })
    expect(progress()).toHaveTextContent('Unlinked.')
    expect(screen.getByTestId('link-m17-link')).toHaveFocus()
    expect(screen.getByTestId('link-m17-link').closest('form')).toContainElement(document.activeElement as HTMLElement)
  })

  it('Try again drops the attempt and links again, since m17-gateway ignores a repeat', async () => {
    const { rerender } = await stuck()
    replies = [unlinkTaken, live]
    press('Try again')
    await waitFor(() => expect(posts.slice(1)).toEqual([{ action: 'unlink' }, { action: 'link', target: 'M17-XOR A' }]))
    expect(progress()).toHaveTextContent('Linking to M17-XOR A…')
    feed(rerender, { m17_gateway: linked('M17-XOR', 'A', '2026-12-20T20:02:00Z'), last_heard: [] })
    expect(progress()).toHaveTextContent('Linked to M17-XOR A.')
    expect(screen.getByTestId('link-m17-link')).toHaveFocus()
  })

  it('stops after a refused unlink on Try again', async () => {
    await stuck()
    replies = [{ status: 503, body: { error: "m17-gateway didn't answer, so nothing was changed." } }]
    press('Try again')
    await waitFor(() => expect(progress()).toHaveAttribute('data-phase', 'failed'))
    expect(posts).toHaveLength(2)
    // Focus moves in an effect after the failed phase is committed; this test
    // ends on a fetch, not a rerender, so wait for it rather than race it.
    await waitFor(() => expect(screen.getByTestId('link-m17-link')).toHaveFocus())
  })

  it('still gives up when m17-gateway never started the link', async () => {
    providers = [provider({ how: 'live' })]
    replies = [live]
    vi.useFakeTimers({ shouldAdvanceTime: true })
    ui()
    type(await reflector(), 'm17-xor a')
    submit()
    await waitFor(() => expect(posts).toHaveLength(1))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(M17_SETTLE_MS + 10)
    })
    expect(progress()).toHaveTextContent(/hasn't reported a new link yet/)
  })
})

describe('the module choice (#844 part B)', () => {
  const NINE = [...'ABCDEFGHT'].map((l) => [l, ''])
  /** The list's entries: `[name, title, country, description, modules, encrypted, type]`. */
  const withList = (current: { reflector: string | null; module: string | null } = { reflector: 'M17-DEMO', module: 'C' }) => {
    providers = [provider({}, { reflectors: ['M17-BYG', 'M17-DEMO', 'M17-ENC', 'M17-M17', 'M17-SEC', 'M17-YOU', 'URF018'], own: [{ name: 'M17-YOU', address: 'm17.example.org', replaces: false }], current })]
    entries = [
      ['M17-BYG', '', '', '', [['A', '']], '', 'm17'],
      ['M17-DEMO', '', '', '', [], '', 'm17'],
      ['M17-ENC', '', '', '', [], 'AB', 'm17'],
      ['M17-M17', '', '', '', NINE, '', 'm17'],
      ['M17-SEC', '', '', '', [['C', 'Tri-State'], ['K', 'Kansas']], 'E', 'm17'],
      ['URF018', '', '', '', [['A', 'All modes'], ['D', '']], '', 'urf'],
    ]
  }
  /** The panel with the list loaded. */
  const open = async () => {
    const view = ui()
    const field = await reflector()
    await act(() => loadM17List())
    return { ...view, field }
  }
  const pickMatch = (name: string) => fireEvent.click(within(screen.getByRole('list', { name: 'Matching M17 reflectors' })).getByRole('button', { name }))
  const group = () => screen.getByRole('group', { name: 'Module of M17-SEC' })
  const linkButton = () => screen.getByTestId('link-m17-link')
  const remember = (...keys: string[]) => localStorage.setItem('ferrospot.links.m17.recent', JSON.stringify(keys))

  it("types the module when the reflector list can't be loaded", async () => {
    withList()
    listFails = true
    const view = ui()
    const field = await reflector()
    await act(() => loadM17List().catch(() => undefined))
    type(field, 'M17-SEC')
    // No list, so no segments: the one-letter field, as for an unknown reflector.
    expect(screen.queryByRole('group', { name: 'Module of M17-SEC' })).toBeNull()
    expect(moduleField()).toBeInTheDocument()
    view.unmount()
  })

  describe('a list that arrives late or changes (review of #967)', () => {
    /** Answer every held list request, newest first, and let the panel take them. */
    const answerAll = async () => {
      await act(async () => {
        for (const answer of [...listHeld!].reverse()) answer()
        await loadM17List()
      })
    }
    const secOnly = (modules: unknown[]) => {
      entries = entries.map((e) => ((e as unknown[])[0] === 'M17-SEC' ? ['M17-SEC', '', '', '', modules, 'E', 'm17'] : e))
    }

    it('asks for the list again when the reflector names arrive, and offers its modules without a remount', async () => {
      withList()
      const later = { providers, entries }
      providers = [provider({}, { reflectors: [] })]
      entries = []
      listState = 'missing'
      ui()
      const field = await reflector()
      await act(() => loadM17List())
      expect(field).toBeDisabled()
      // The hotspot downloads it: the next answer about the targets has the names.
      ;({ providers, entries } = later)
      listState = 'ok'
      await act(() => refreshLinks())
      await act(() => loadM17List())
      expect(field).toBeEnabled()
      type(field, 'M17-BYG')
      expect(within(screen.getByRole('group', { name: 'Module of M17-BYG' })).getByRole('radio')).toBeChecked()
      expect(linkButton()).toHaveAccessibleName('Link to M17-BYG A')
      // An only-encrypted reflector is refused again (line 8).
      type(field, 'M17-ENC')
      expect(screen.getByText(/lists only encrypted modules/)).toBeInTheDocument()
    })

    it('follows the modules the list gives between two answers about the targets, with the same names', async () => {
      withList()
      const { field } = await open()
      type(field, 'M17-SEC')
      expect(within(group()).getAllByRole('radio')).toHaveLength(2)
      // The hourly download: M17-SEC now lists K only.
      secOnly([['K', 'Kansas']])
      await act(() => refreshLinks())
      await act(() => loadM17List())
      // Nothing picked yet, so it starts again: the only module (line 7).
      const only = within(group()).getAllByRole('radio')
      expect(only).toHaveLength(1)
      expect(only[0]).toBeChecked()
      expect(linkButton()).toHaveAccessibleName('Link to M17-SEC K')
      // It gains Q: a typed M17-SEC Q is no longer refused in the page.
      secOnly([['K', 'Kansas'], ['Q', '']])
      await act(() => refreshLinks())
      await act(() => loadM17List())
      type(field, 'm17-sec q')
      expect(within(group()).getByRole('radio', { name: 'Q' })).toBeChecked()
      expect(linkButton()).toHaveAccessibleName('Link to M17-SEC Q')
    })

    it('keeps a module the user picked when the list changes', async () => {
      withList()
      const { field } = await open()
      type(field, 'M17-SEC')
      fireEvent.click(within(group()).getByRole('radio', { name: 'C, Tri-State' }))
      secOnly([['C', 'Tri-State'], ['K', 'Kansas'], ['Q', '']])
      await act(() => refreshLinks())
      await act(() => loadM17List())
      expect(within(group()).getAllByRole('radio')).toHaveLength(3)
      expect(within(group()).getByRole('radio', { name: 'C, Tri-State' })).toBeChecked()
    })

    it('keeps the newest answer when an older one comes in after it', async () => {
      withList()
      listHeld = []
      ui()
      const field = await reflector()
      await waitFor(() => expect(listHeld).toHaveLength(1))
      await act(() => refreshLinks())
      expect(listHeld).toHaveLength(2)
      // The newer answer lists K only; the older one, coming in last, both.
      const both = entries
      secOnly([['K', 'Kansas']])
      await act(async () => {
        listHeld![1]!()
        await loadM17List()
      })
      entries = both
      await act(async () => {
        listHeld![0]!()
        await new Promise((r) => setTimeout(r, 0))
      })
      type(field, 'M17-SEC')
      expect(within(group()).getAllByRole('radio')).toHaveLength(1)
    })

    it('a reflector chosen before the list loaded starts with its module once it has, focus kept in the choice', async () => {
      withList()
      listHeld = []
      ui()
      const field = await reflector()
      type(field, 'm17-b')
      pickMatch('M17-BYG')
      // No list yet: the field, as for a reflector the list lacks.
      expect(moduleField()).toHaveFocus()
      submit()
      expect(screen.getByTestId('link-error-m17-module')).toHaveTextContent('A module is one letter, A to Z.')
      await answerAll()
      const only = within(screen.getByRole('group', { name: 'Module of M17-BYG' })).getAllByRole('radio')
      expect(only).toHaveLength(1)
      expect(only[0]).toBeChecked()
      // The field it was in is gone: focus goes to its place in the choice.
      expect(only[0]).toHaveFocus()
      expect(linkButton()).toHaveAccessibleName('Link to M17-BYG A')
      // The field's error was about the field.
      expect(screen.queryByTestId('link-error-m17-module')).toBeNull()
      expect(posts).toEqual([])
    })

    it('skips a remembered module the loaded list no longer has, with no error, and leaves focus where it was', async () => {
      withList()
      remember('M17-SEC B')
      listHeld = []
      ui()
      const field = await reflector()
      field.focus()
      type(field, 'M17-SEC')
      // Before the list, any letter fits the field.
      expect(moduleField()).toHaveValue('B')
      await answerAll()
      expect(within(group()).getAllByRole('radio').some((r) => (r as HTMLInputElement).checked)).toBe(false)
      expect(screen.queryByTestId('link-error-m17-module')).toBeNull()
      expect(field).toHaveFocus()
      submit()
      expect(screen.getByTestId('link-error-m17-module')).toHaveTextContent('Choose a module.')
      expect(posts).toEqual([])
    })

    it('keeps a module typed in the field before the list loaded', async () => {
      withList()
      listHeld = []
      ui()
      const field = await reflector()
      type(field, 'm17-s')
      pickMatch('M17-SEC')
      type(moduleField(), 'k')
      await answerAll()
      expect(within(group()).getByRole('radio', { name: 'K, Kansas' })).toBeChecked()
    })
  })

  it('offers two named modules as segments under the matches, none chosen, focus on the first', async () => {
    withList()
    const { field } = await open()
    type(field, 'm17-s')
    pickMatch('M17-SEC')
    const radios = within(group()).getAllByRole('radio')
    // Encrypted E isn't offered.
    expect(radios.map((r) => r.getAttribute('aria-label'))).toEqual(['C, Tri-State', 'K, Kansas'])
    expect(radios.some((r) => (r as HTMLInputElement).checked)).toBe(false)
    expect(radios[0]).toHaveFocus()
    expect(linkButton()).toHaveAccessibleName('Link')
    // Order: the matches, the choice, then Link.
    const list = screen.getByRole('list', { name: 'Matching M17 reflectors' })
    expect(list.compareDocumentPosition(group()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(group().compareDocumentPosition(linkButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(radios[1]!)
    expect(linkButton()).toHaveAccessibleName('Link to M17-SEC K')
  })

  it('on Link with none chosen says Choose a module. on the group, focuses its first option, and sends nothing (line 22)', async () => {
    withList()
    const { field } = await open()
    type(field, 'M17-SEC')
    submit()
    expect(screen.getByTestId('link-error-m17-module')).toHaveTextContent('Choose a module.')
    expect(group()).toHaveAccessibleDescription('Choose a module.')
    expect(within(group()).getAllByRole('radio')[0]).toHaveFocus()
    expect(linkButton()).toBeEnabled()
    expect(posts).toEqual([])
    // Choosing one clears it.
    fireEvent.click(within(group()).getByRole('radio', { name: 'K, Kansas' }))
    expect(screen.queryByTestId('link-error-m17-module')).toBeNull()
  })

  it("refuses a typed module an M17 reflector doesn't list, with none selected, and sends nothing (line 23)", async () => {
    withList()
    const { field } = await open()
    type(field, 'm17-sec b')
    expect(within(group()).getAllByRole('radio').some((r) => (r as HTMLInputElement).checked)).toBe(false)
    expect(screen.queryByRole('button', { name: 'Other module' })).toBeNull()
    submit()
    expect(screen.getByTestId('link-error-m17-module')).toHaveTextContent("M17-SEC doesn't list module B. Choose one of its modules.")
    expect(within(group()).getAllByRole('radio')[0]).toHaveFocus()
    expect(posts).toEqual([])
  })

  it('refuses a typed module the list has as encrypted in words of its own, and sends nothing', async () => {
    withList()
    const { field } = await open()
    type(field, 'm17-sec e')
    expect(within(group()).getAllByRole('radio').some((r) => (r as HTMLInputElement).checked)).toBe(false)
    submit()
    expect(screen.getByTestId('link-error-m17-module')).toHaveTextContent("M17-SEC's module E is encrypted, which the hotspot can't use. Choose one of its modules.")
    expect(posts).toEqual([])
  })

  it('says a module is one letter when Link is pressed in an empty Other module field (line 34)', async () => {
    withList()
    const { field } = await open()
    type(field, 'URF018')
    fireEvent.click(screen.getByRole('button', { name: 'Other module' }))
    submit()
    expect(screen.getByTestId('link-error-m17-module')).toHaveTextContent('A module is one letter, A to Z.')
    expect(moduleField()).toHaveAccessibleDescription('A module is one letter, A to Z.')
    expect(moduleField()).toHaveFocus()
    expect(posts).toEqual([])
  })

  describe('which module starts selected (line 11)', () => {
    it('1. the module typed with the name', async () => {
      withList({ reflector: 'M17-SEC', module: 'K' })
      remember('M17-SEC K')
      const { field } = await open()
      type(field, 'm17-sec c')
      expect(within(group()).getByRole('radio', { name: 'C, Tri-State' })).toBeChecked()
    })

    it('2. the current link, when it is on that reflector; focus goes to Link', async () => {
      withList({ reflector: 'M17-SEC', module: 'K' })
      conn.snapshot = { m17_gateway: linked('M17-SEC', 'K'), last_heard: [] }
      remember('M17-SEC C')
      const { field } = await open()
      type(field, 'm17-s')
      pickMatch('M17-SEC')
      expect(within(group()).getByRole('radio', { name: 'K, Kansas' })).toBeChecked()
      expect(linkButton()).toHaveAccessibleName('Link to M17-SEC K')
      expect(linkButton()).toHaveFocus()
    })

    it('3. the newest Recent entry for it, skipping a module it no longer lists', async () => {
      withList()
      remember('M17-SEC B', 'M17-BYG A', 'M17-SEC C', 'M17-SEC K')
      const { field } = await open()
      type(field, 'M17-SEC')
      expect(within(group()).getByRole('radio', { name: 'C, Tri-State' })).toBeChecked()
      // No error for the stale B.
      expect(screen.queryByTestId('link-error-m17-module')).toBeNull()
    })

    it('4. the only module, as a checked one-option group; focus goes to Link', async () => {
      withList()
      const { field } = await open()
      type(field, 'm17-b')
      pickMatch('M17-BYG')
      const only = within(screen.getByRole('group', { name: 'Module of M17-BYG' })).getAllByRole('radio')
      expect(only).toHaveLength(1)
      expect(only[0]).toBeChecked()
      expect(linkButton()).toHaveAccessibleName('Link to M17-BYG A')
      expect(linkButton()).toHaveFocus()
    })

    it('5. otherwise none', async () => {
      withList()
      remember('M17-BYG A')
      const { field } = await open()
      type(field, 'M17-SEC')
      expect(within(group()).getAllByRole('radio').some((r) => (r as HTMLInputElement).checked)).toBe(false)
    })
  })

  it('makes 9 modules a select with Choose a module first, focused after the pick', async () => {
    withList()
    const { field } = await open()
    type(field, 'm17-m')
    pickMatch('M17-M17')
    const select = screen.getByRole('combobox', { name: 'Module of M17-M17' })
    expect(select).toHaveFocus()
    expect(select.querySelector('option')).toHaveTextContent('Choose a module')
    fireEvent.change(select, { target: { value: 'T' } })
    expect(linkButton()).toHaveAccessibleName('Link to M17-M17 T')
  })

  it('says a reflector offers only encrypted modules, and Link refuses with that, sending nothing (line 8)', async () => {
    withList()
    const { field } = await open()
    type(field, 'M17-ENC')
    expect(screen.getByText(/lists only encrypted modules/)).toHaveTextContent("M17-ENC lists only encrypted modules, which the hotspot can't use.")
    expect(screen.queryByRole('radio')).toBeNull()
    submit()
    expect(progress()).toHaveTextContent("M17-ENC lists only encrypted modules, which the hotspot can't use.")
    expect(progress()).toHaveAttribute('data-phase', 'failed')
    expect(posts).toEqual([])
  })

  it('gives one listing none the field, focused after the pick, with the warning for a typed module', async () => {
    withList({ reflector: null, module: null })
    conn.snapshot = { last_heard: [] }
    const { field } = await open()
    type(field, 'm17-d')
    pickMatch('M17-DEMO')
    expect(moduleField()).toHaveFocus()
    expect(screen.queryByTestId('link-warning-m17-module')).toBeNull()
    type(moduleField(), 'c')
    expect(screen.getByTestId('link-warning-m17-module')).toHaveTextContent("M17-DEMO doesn't list module C.")
    submit()
    await waitFor(() => expect(posts).toEqual([{ action: 'link', target: 'M17-DEMO C' }]))
  })

  it('gives your own entries the field, with no warning', async () => {
    withList()
    const { field } = await open()
    type(field, 'm17-you')
    type(moduleField(), 'q')
    expect(screen.queryByTestId('link-warning-m17-module')).toBeNull()
    expect(screen.queryByRole('button', { name: 'About URF, multi-mode' })).toBeNull()
  })

  it('labels a URF in the matches and offers Other module, whose unlisted module is sent with the warning', async () => {
    withList()
    const { field } = await open()
    type(field, 'urf')
    const match = screen.getByRole('button', { name: 'URF018, URF, multi-mode' })
    expect(match.querySelector('.link-tag')).toHaveTextContent('URF, multi-mode')
    // An M17 reflector carries no such label.
    type(field, 'm17-sec')
    expect(screen.getByRole('button', { name: 'M17-SEC' }).querySelector('.link-tag')).toBeNull()
    type(field, 'urf')
    pickMatch('URF018, URF, multi-mode')
    expect(screen.getByRole('button', { name: 'About URF, multi-mode' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Other module' }))
    expect(moduleField()).toHaveFocus()
    type(moduleField(), 'q')
    expect(screen.getByTestId('link-warning-m17-module')).toHaveTextContent("URF018 doesn't list module Q. If it doesn't have one, the link fails and M17 stays unlinked.")
    expect(linkButton()).toHaveAccessibleName('Link to URF018 Q')
    submit()
    await waitFor(() => expect(posts).toEqual([{ action: 'link', target: 'URF018 Q' }]))
  })

  it('keeps the tab order: search, matches, the group, Other module, Link, Unlink, How this works (line 28)', async () => {
    withList()
    const { field } = await open()
    type(field, 'urf018')
    const order = [
      field,
      screen.getByRole('button', { name: 'URF018, URF, multi-mode' }),
      ...screen.getAllByRole('radio'),
      screen.getByRole('button', { name: 'Other module' }),
      linkButton(),
      screen.getByRole('button', { name: 'Unlink' }),
      screen.getByTestId('link-help-m17'),
    ]
    for (let i = 1; i < order.length; i++) expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // One tab stop: the radios share a name, so arrows move within them.
    expect(new Set(screen.getAllByRole('radio').map((r) => r.getAttribute('name'))).size).toBe(1)
  })

  it('disables the choice while busy', async () => {
    withList()
    holding = true
    const { field } = await open()
    type(field, 'm17-sec k')
    submit()
    await waitFor(() => expect(hold).toBeDefined())
    for (const r of within(group()).getAllByRole('radio')) expect(r).toBeDisabled()
  })

  it('records reflector and module in Recent only once the stream confirms the link (line 12)', async () => {
    withList()
    const recent = () => JSON.parse(localStorage.getItem('ferrospot.links.m17.recent') ?? '[]') as string[]
    const { field, rerender } = await open()
    type(field, 'm17-sec k')
    submit()
    await waitFor(() => expect(posts).toEqual([{ action: 'link', target: 'M17-SEC K' }]))
    await waitFor(() => expect(progress()).toHaveTextContent('Linking to M17-SEC K…'))
    expect(recent()).toEqual([])
    // A refusal isn't a link.
    feed(rerender, { m17_gateway: { ...linked('M17-SEC', 'K', '2026-12-20T20:01:00Z'), action: 'failed', reason: 'rejected' }, last_heard: [] })
    expect(progress()).toHaveAttribute('data-phase', 'failed')
    expect(recent()).toEqual([])
    submit()
    await waitFor(() => expect(posts).toHaveLength(2))
    await waitFor(() => expect(progress()).toHaveTextContent('Linking to M17-SEC K…'))
    feed(rerender, { m17_gateway: linked('M17-SEC', 'K', '2026-12-20T20:02:00Z'), last_heard: [] })
    expect(progress()).toHaveTextContent('Linked to M17-SEC K.')
    await waitFor(() => expect(recent()).toEqual(['M17-SEC K']))
    // Unlinking adds nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }))
    await waitFor(() => expect(posts).toHaveLength(3))
    feed(rerender, { last_heard: [] })
    expect(progress()).toHaveTextContent('Unlinked.')
    expect(recent()).toEqual(['M17-SEC K'])
  })
})
