// The M17 panel of the link control (#704, UI criteria lines 4–22): what it
// shows, what it checks before anything is sent, the requests it sends, the
// wait for a call on air, and the result from the live stream.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import type { Call, M17GatewayLink, Snapshot } from '../feed.ts'
import LinkControl from './LinkControl.tsx'
import { M17_OWN_ENTRIES, M17_SETTLE_MS } from './M17Control.tsx'
import { resetLinks } from './store.ts'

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
  posts = []
  replies = []
  hold = undefined
  holding = false
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init?: RequestInit) => {
      if (path === '/api/v1/links') return Promise.resolve(json({ providers }))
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
  it('opens with an empty search, the current module, the restart note and both buttons', async () => {
    ui()
    const field = await reflector()
    expect(field).toHaveValue('')
    expect(field).toHaveAttribute('type', 'search')
    expect(field).toHaveAttribute('translate', 'no')
    expect(field).toHaveAttribute('placeholder', 'Name, like M17-M17')
    expect(screen.getByText('Type to list matching reflectors.')).toHaveAttribute('role', 'status')
    expect(moduleField()).toHaveValue('C')
    expect(moduleField()).toHaveAttribute('maxlength', '1')
    expect(moduleField()).toHaveAttribute('autocapitalize', 'characters')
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
  })

  it('leaves the module empty with no link in the config, and offers no Unlink', async () => {
    providers = [provider({}, { current: { reflector: null, module: null } })]
    conn.snapshot = { last_heard: [] }
    ui()
    await reflector()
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
    expect(moduleField()).toBeDisabled()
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
    expect(screen.getByTestId('link-m17-link')).toHaveAccessibleName('Link to M17-USA C')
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
    await waitFor(() => expect(screen.getByRole('button', { name: 'Unlink' })).toBeDisabled())
    expect(progress()).toHaveTextContent('Linking to M17-DEMO C…')
    feed(rerender, { m17_gateway: { ...linked('M17-DEMO', 'C', '2026-12-20T20:01:00Z'), action: 'failed', reason: 'rejected' }, last_heard: [] })
    expect(progress()).toHaveTextContent('M17-DEMO C refused the link. Check the reflector and module.')
    expect(progress()).toHaveAttribute('data-phase', 'failed')
    expect(screen.getByRole('button', { name: 'Unlink' })).toBeEnabled()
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
