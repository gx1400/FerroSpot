// Where a link returns and Keep after restart (#610), in the link control:
// the line, the question and its focus path, the save, a refusal, and that
// someone signed out sees nothing of it.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import type { Snapshot } from '../feed.ts'
import { resetReflectors } from '../settings/ysf/reflectors.ts'
import LinkControl from './LinkControl.tsx'
import { resetLinks } from './store.ts'

const conn = vi.hoisted(() => ({ snapshot: undefined as Partial<Snapshot> | undefined }))
vi.mock('../connection.ts', () => ({
  feedSlice: (...keys: string[]) => keys,
  useFeedSlice: () => ({ stream: 'open', snapshot: conn.snapshot }),
}))

const ysf = (returns: unknown, actions = ['link', 'unlink', 'keep']) => ({
  mode: 'ysf',
  call_mode: 'YSF',
  capabilities: { how: 'live', actions, targets: { kind: 'ysf-reflectors' } },
  state: { linked: null, gateway: null },
  returns,
})
const DMR = {
  mode: 'dmr',
  call_mode: 'DMR',
  capabilities: { how: 'live', actions: ['link', 'unlink'], targets: { kind: 'talkgroups', slots: [{ slot: 2, how: 'live', ranges: [[1, 3999]] }] } },
  state: { networks: {}, selected: { 2: 91 } },
}
const QUIET = { startup: 'US-KCWide', found: true, quiet: { minutes: 15, to: 'startup' }, fixed: false }
const PREVIEW = { valid: true, current: 'valid', changes: [], more: 0, busy: [], restarts: ['ysfgateway'] }
const APPLIED = { applied: true, report: { restarted: ['ysfgateway'], restart_errors: [] } }

type Reply = { status?: number; body: unknown }
let returns: unknown = QUIET
let posts: Record<string, unknown>[] = []
let replies: (Reply | Promise<Reply>)[] = []

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  conn.snapshot = { ysf_link: 'US-America Link', last_heard: [] }
  returns = QUIET
  posts = []
  replies = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === '/api/v1/links') return json({ providers: [ysf(returns), DMR] })
      if (path === '/api/v1/hostfiles/ysf-reflectors') return json({ ysf: { state: 'ok', entries: [] }, fcs: { state: 'ok', entries: [] } })
      if (init?.method === 'POST' && path === '/api/v1/links/ysf') {
        posts.push(JSON.parse(String(init.body)) as Record<string, unknown>)
        const r = await replies.shift()!
        return json(r.body, r.status ?? 200)
      }
      return json({ error: 'nope' }, 404)
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetLinks()
  resetReflectors()
  resetAuth()
})

const keepButton = () => screen.findByRole('button', { name: 'Keep after restart' })
const status = () => screen.getByTestId('link-keep-status-ysf')

/** Press Keep and wait for the question. */
async function ask() {
  replies.push({ body: PREVIEW })
  fireEvent.click(await keepButton())
  return screen.findByRole('group', { name: 'Start on US-America Link?' })
}

describe('the returns line', () => {
  it('says where the link goes back to, with Keep described by it', async () => {
    render(<LinkControl mode="ysf" />)
    const button = await keepButton()
    const line = screen.getByTestId('link-returns-line-ysf')
    expect(line).toHaveTextContent('Returns to US-KCWide on restart or after 15 min without traffic.')
    expect(button).toHaveAccessibleDescription(line.textContent)
    expect(screen.getByTestId('link-now-ysf')).toHaveTextContent(/^Linked to US-America Link$/)
    // Under the current link and before the search: the tab order.
    expect(button.compareDocumentPosition(screen.getByRole('searchbox'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('has no line or button on the default link, which the current line marks', async () => {
    conn.snapshot = { ysf_link: 'US-KCWide', last_heard: [] }
    render(<LinkControl mode="ysf" />)
    expect(await screen.findByText('Linked to US-KCWide (default)')).toBeInTheDocument()
    expect(screen.queryByTestId('link-returns-ysf')).not.toBeInTheDocument()
  })

  it('warns, with the way to Host files, when the list lost the default link', async () => {
    returns = { ...QUIET, found: false }
    render(<LinkControl mode="ysf" />)
    const line = await screen.findByTestId('link-returns-line-ysf')
    expect(line).toHaveAttribute('data-tone', 'warn')
    expect(line).toHaveTextContent("Starts unlinked: the default link US-KCWide isn't in the reflector list.")
    expect(within(line).getByRole('link', { name: 'Open Host files' })).toHaveAttribute('href', '/settings/hostfiles')
  })

  it('shows the line without a button when the hotspot takes no keep', async () => {
    vi.mocked(fetch).mockImplementation(async () => json({ providers: [ysf(QUIET, ['link', 'unlink'])] }))
    render(<LinkControl mode="ysf" />)
    expect(await screen.findByTestId('link-returns-line-ysf')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Keep after restart' })).not.toBeInTheDocument()
  })

  it('shows nothing of it to someone signed out', async () => {
    resetAuth({ status: 'viewer' })
    conn.snapshot = { ysf_link: 'US-KCWide', last_heard: [] }
    const { unmount } = render(<LinkControl mode="ysf" />)
    expect(await screen.findByTestId('link-sign-in-ysf')).toBeInTheDocument()
    expect(screen.getByTestId('link-now-ysf')).toHaveTextContent(/^Linked to US-KCWide$/)
    unmount()
    conn.snapshot = { ysf_link: 'US-America Link', last_heard: [] }
    render(<LinkControl mode="ysf" />)
    expect(await screen.findByTestId('link-sign-in-ysf')).toBeInTheDocument()
    expect(screen.queryByTestId('link-returns-ysf')).not.toBeInTheDocument()
    render(<LinkControl mode="dmr" />)
    expect(await screen.findByText('Switched to talkgroup 91 from here')).toBeInTheDocument()
    expect(screen.queryByText('Dropped on restart.')).not.toBeInTheDocument()
  })

  it('says a talkgroup switched from here is dropped on restart', async () => {
    render(<LinkControl mode="dmr" />)
    expect(await screen.findByText('Dropped on restart.')).toBeInTheDocument()
  })
})

describe('Keep after restart', () => {
  it('asks in place of the line, with what changes and what restarts', async () => {
    render(<LinkControl mode="ysf" />)
    const question = await ask()
    expect(posts).toEqual([{ action: 'keep', target: 'US-America Link', preview: true }])
    // Focus moves in an effect once the phase is committed (Returns.tsx), so
    // wait for it as for the phase: under load it can come a beat later (#929).
    await waitFor(() => expect(screen.getByText('Start on US-America Link?')).toHaveFocus())
    expect(question).toHaveTextContent('Default link: US-KCWide → US-America Link.')
    expect(question).toHaveTextContent('The YSFGateway restarts once no call is on air; the link drops for a few seconds.')
    expect(screen.queryByTestId('link-returns-line-ysf')).not.toBeInTheDocument()
    const buttons = within(question).getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual(['Keep after restart', 'Cancel'])
  })

  it('leaves out the restart note when nothing restarts, and names no old default when none is set', async () => {
    returns = { startup: null, found: null, quiet: null, fixed: false }
    render(<LinkControl mode="ysf" />)
    expect(await screen.findByTestId('link-returns-line-ysf')).toHaveTextContent('Unlinks on restart.')
    replies.push({ body: { ...PREVIEW, restarts: [] } })
    fireEvent.click(await keepButton())
    const question = await screen.findByRole('group', { name: 'Start on US-America Link?' })
    expect(question).toHaveTextContent('Default link: none → US-America Link.')
    expect(question).not.toHaveTextContent('restarts')
  })

  it.each(['Cancel', 'Escape'])('%s changes nothing and puts focus back on the button', async (how) => {
    render(<LinkControl mode="ysf" />)
    const question = await ask()
    if (how === 'Cancel') fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }))
    else fireEvent.keyDown(within(question).getByRole('button', { name: 'Cancel' }), { key: 'Escape' })
    await keepButton()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Keep after restart' })).toHaveFocus())
    expect(screen.getByTestId('link-returns-line-ysf')).toBeInTheDocument()
    expect(posts).toHaveLength(1)
  })

  it('saves through the hotspot, holds the buttons meanwhile, and says it is done', async () => {
    conn.snapshot = { ysf_link: 'US-America Link', last_heard: [] }
    render(<LinkControl mode="ysf" />)
    const question = await ask()
    let answer!: (r: Reply) => void
    replies.push(new Promise<Reply>((r) => (answer = r)))
    fireEvent.click(within(question).getByRole('button', { name: 'Keep after restart' }))
    await waitFor(() => expect(status()).toHaveTextContent('Saving US-America Link as the default link…'))
    for (const b of screen.getAllByRole('button', { name: /Keep after restart|Cancel|Unlink/ })) expect(b).toHaveAttribute('aria-disabled', 'true')
    expect(within(question).getByRole('button', { name: 'Keep after restart' })).toHaveFocus()
    // The hotspot now starts on it.
    returns = { ...QUIET, startup: 'US-America Link' }
    answer({ body: APPLIED })
    await waitFor(() => expect(status()).toHaveTextContent('US-America Link is now the default link.'))
    expect(posts[1]).toEqual({ action: 'keep', target: 'US-America Link' })
    await waitFor(() => expect(status()).toHaveFocus())
    expect(screen.queryByTestId('link-returns-line-ysf')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Keep after restart' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Unlink' })).not.toHaveAttribute('aria-disabled')
    expect(await screen.findByText('Linked to US-America Link (default)')).toBeInTheDocument()
  })

  it("shows the hotspot's own sentence when it refuses, keeps the line, and tries again", async () => {
    render(<LinkControl mode="ysf" />)
    const question = await ask()
    const refusal = "US-America Link isn't in the YSF reflector list. Choose a reflector from the list."
    let answer!: (r: Reply) => void
    replies.push({ status: 422, body: { error: refusal } }, new Promise<Reply>((r) => (answer = r)))
    fireEvent.click(within(question).getByRole('button', { name: 'Keep after restart' }))
    await waitFor(() => expect(status()).toHaveTextContent(refusal))
    await waitFor(() => expect(status()).toHaveFocus())
    expect(screen.getByTestId('link-returns-line-ysf')).toHaveTextContent('Returns to US-KCWide')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    // Try again is gone: the button that saves has the focus (#872).
    await waitFor(() => expect(screen.getByRole('button', { name: 'Keep after restart' })).toHaveFocus())
    answer({ body: APPLIED })
    await waitFor(() => expect(status()).toHaveTextContent('US-America Link is now the default link.'))
    expect(posts).toHaveLength(3)
  })

  it('says the default link was not changed when the hotspot gives no usable reason', async () => {
    render(<LinkControl mode="ysf" />)
    replies.push({ status: 500, body: { error: 'internal server error' } })
    fireEvent.click(await keepButton())
    await waitFor(() => expect(status()).toHaveTextContent(/^The default link wasn't changed\. /))
    // A config the check refuses says so in its own words.
    replies.push({ status: 422, body: { valid: false, errors: [{ message: 'The YSF reflector list has no US-America Link. Choose another reflector.' }] } })
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(status()).toHaveTextContent('The YSF reflector list has no US-America Link. Choose another reflector.'))
    // And a call that outlasts the wait.
    replies.push({ status: 409, body: { applied: false, error: 'A call is still in progress, so nothing was changed.', busy: ['YSF'] } })
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(status()).toHaveTextContent('A call is still in progress, so nothing was changed.'))
  })

  it('follows the link: the result goes when another reflector is linked, the question when none is', async () => {
    const { rerender } = render(<LinkControl mode="ysf" />)
    const question = await ask()
    replies.push({ body: APPLIED })
    returns = { ...QUIET, startup: 'US-America Link' }
    fireEvent.click(within(question).getByRole('button', { name: 'Keep after restart' }))
    await waitFor(() => expect(status()).toHaveTextContent('US-America Link is now the default link.'))
    conn.snapshot = { ysf_link: 'US-KCWide', last_heard: [] }
    rerender(<LinkControl mode="ysf" />)
    expect(await screen.findByTestId('link-returns-line-ysf')).toHaveTextContent('Returns to US-America Link on restart')
    expect(status()).toBeEmptyDOMElement()
    replies.push({ body: PREVIEW })
    fireEvent.click(await keepButton())
    await screen.findByRole('group', { name: 'Start on US-KCWide?' })
    conn.snapshot = { last_heard: [] }
    rerender(<LinkControl mode="ysf" />)
    expect(screen.queryByRole('group', { name: /^Start on/ })).not.toBeInTheDocument()
    expect(screen.getByTestId('link-returns-line-ysf')).toHaveTextContent('Returns to US-America Link on restart.')
    expect(screen.queryByRole('button', { name: 'Keep after restart' })).not.toBeInTheDocument()
  })

  it('shows the sign-in line when the session has ended', async () => {
    render(<LinkControl mode="ysf" />)
    replies.push({ status: 401, body: { error: 'Sign in first.' } })
    fireEvent.click(await keepButton())
    expect(await screen.findByTestId('link-sign-in-ysf')).toBeInTheDocument()
    expect(screen.queryByTestId('link-returns-ysf')).not.toBeInTheDocument()
  })

  it('says so when the hotspot does not answer', async () => {
    render(<LinkControl mode="ysf" />)
    const button = await keepButton()
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('offline'))
    fireEvent.click(button)
    await waitFor(() => expect(status()).toHaveTextContent(/^The default link wasn't changed\. /))
  })
})
