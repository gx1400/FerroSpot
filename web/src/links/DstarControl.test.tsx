// The D-Star panel of the link control (#723, UI criteria lines 5–24 and
// 26–28): what it shows, what it checks before anything is sent, the
// requests it sends, the question while a call is on air, and the result
// from the live stream.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import type { DstarLink, Snapshot } from '../feed.ts'
import { DSTAR_SETTLE_MS } from './DstarControl.tsx'
import { DSTAR_REFLECTORS_PATH, resetDstarList } from './dstarList.ts'
import LinkControl from './LinkControl.tsx'
import { resetLinks } from './store.ts'

const conn = vi.hoisted(() => ({ snapshot: undefined as Partial<Snapshot> | undefined }))
vi.mock('../connection.ts', () => ({
  feedSlice: (...keys: string[]) => keys,
  useFeedSlice: () => ({ stream: 'open', snapshot: conn.snapshot }),
}))

const ENTRIES = [
  ['XRF757', 'XRF757 Spain', 'ES', '', [['A', 'ENG'], ['B', ''], ['C', 'HISPANO']]],
  ['XRF012', 'XRF012 Demo', 'US', '', [['A', ''], ['B', '']]],
  ['DCS001', 'DCS001 Germany', 'DE', '', []],
  ...Array.from({ length: 9 }, (_, i) => [`XRF10${i}`, '', '', '', []]),
]
const provider = (caps: Record<string, unknown> = {}, prefixes = ['XRF', 'DCS', 'XLX']) => ({
  mode: 'dstar',
  call_mode: 'D-Star',
  capabilities: { how: 'live', actions: ['link', 'unlink'], targets: { kind: 'dstar-reflectors', prefixes }, ...caps },
  state: {},
})
const link = (reflector: string, linked = true): DstarLink => ({ reflector, protocol: 'dextra', linked, outgoing: true })
const ON_AIR = { error: 'A D-Star call is on air.', busy: ['D-Star'], confirm_required: true }
const ASK = 'A call is on air. Changing the link now cuts it off for everyone listening.'

type Reply = { status?: number; body?: unknown }
let providers: unknown[] = []
let posts: Record<string, unknown>[] = []
let replies: Reply[] = []
let listReply: Reply | undefined
let listAsked = 0

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  conn.snapshot = { dstar_links: [link('XRF757 C')] }
  providers = [provider()]
  posts = []
  replies = []
  listReply = { body: { state: 'ok', entries: ENTRIES } }
  listAsked = 0
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init?: RequestInit) => {
      if (path === '/api/v1/links') return Promise.resolve(json({ providers }))
      if (path === DSTAR_REFLECTORS_PATH) {
        listAsked += 1
        // Left unanswered when a test wants the list still loading.
        return listReply ? Promise.resolve(json(listReply.body ?? {}, listReply.status ?? 200)) : new Promise<Response>(() => {})
      }
      posts.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      const r = replies.shift() ?? { status: 202, body: { mode: 'dstar', how: 'live', sent: ['x'] } }
      return Promise.resolve(json(r.body ?? {}, r.status ?? 200))
    }),
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  resetLinks()
  resetDstarList()
  resetAuth()
})

const ui = () => render(<LinkControl mode="dstar" inTile />)
const reflector = () => screen.findByLabelText('Find a reflector')
const moduleField = () => screen.getByLabelText(/^Module/)
const linkButton = () => screen.getByTestId('link-dstar-link')
const progress = () => screen.getByTestId('link-progress-dstar')
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const submit = () => fireEvent.submit(linkButton().closest('form')!)
const listed = () => screen.findByText('Type to list matching reflectors, or type one exactly, like XLX020 A.')
const feed = (rerender: (ui: React.ReactNode) => void, dstar_links: DstarLink[]) => {
  conn.snapshot = { dstar_links }
  rerender(<LinkControl mode="dstar" inTile />)
}
/** Press a button as the keyboard does: it has the focus. */
const press = (button: HTMLElement) => {
  button.focus()
  fireEvent.click(button)
}
/** Type a target whole and send it from Link; resolves once the request is out. */
const send = async (target: string) => {
  type(await reflector(), target)
  press(linkButton())
  await waitFor(() => expect(posts).toContainEqual({ action: 'link', target }))
}

describe('what the panel shows', () => {
  it('opens with an empty search, the count line, an empty module field and both buttons', async () => {
    ui()
    const field = await reflector()
    expect(field).toHaveValue('')
    expect(field).toHaveAttribute('type', 'search')
    expect(field).toHaveAttribute('translate', 'no')
    expect(field).toHaveAttribute('placeholder', 'Name, number or country')
    expect(await listed()).toHaveAttribute('role', 'status')
    const module = screen.getByLabelText('Module (A–Z)')
    expect(module).toHaveValue('')
    expect(module).toHaveAttribute('maxlength', '1')
    expect(module).toHaveAttribute('autocapitalize', 'characters')
    expect(screen.getByRole('button', { name: 'Link' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Unlink' })).not.toHaveAttribute('aria-disabled')
    expect(screen.queryByRole('list')).toBeNull()
    expect(progress()).toBeEmptyDOMElement()
    // Help comes last, and says what REF needs while it is off.
    const help = screen.getByTestId('link-help-dstar')
    expect(help).not.toHaveAttribute('open')
    expect(help).toHaveTextContent('Linking to another one drops the current link.')
    expect(help).toHaveTextContent('REF reflectors need DPlus turned on, and a callsign registered for it.')
    expect(field.closest('form')!.lastElementChild).toBe(help)
  })

  it('has no Unlink without a link, and "Unlink all" with more than one', async () => {
    conn.snapshot = { dstar_links: [] }
    const { rerender } = ui()
    await reflector()
    expect(screen.queryByRole('button', { name: /Unlink/ })).toBeNull()
    feed(rerender, [link('XRF757 C'), link('DCS001 A', false)])
    expect(screen.getByRole('button', { name: 'Unlink all' })).toBeEnabled()
  })

  it('leaves the REF line out of the help once DPlus is on', async () => {
    providers = [provider({}, ['XRF', 'DCS', 'XLX', 'REF'])]
    ui()
    await reflector()
    expect(screen.getByTestId('link-help-dstar')).not.toHaveTextContent('REF reflectors need DPlus')
  })

  it('shows a viewer the sign-in line only, and asks for no list', async () => {
    resetAuth({ status: 'viewer' })
    ui()
    expect(await screen.findByTestId('link-sign-in-dstar')).toHaveTextContent('Sign in to change links.')
    expect(screen.queryByLabelText('Find a reflector')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(listAsked).toBe(0)
  })

  it("gives the hotspot's reason when D-Star links can't be changed", async () => {
    providers = [provider({ how: 'unavailable', reason: 'D-Star is off on this hotspot.' })]
    ui()
    expect(await screen.findByText('D-Star is off on this hotspot.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Find a reflector')).toBeNull()
  })
})

describe('the reflector list', () => {
  it('lists at most 8 matches, which only choose: pressed, the name in the field, focus on Module', async () => {
    ui()
    const field = await reflector()
    await listed()
    type(field, 'xrf')
    expect(screen.getByText('8 of 11 matches shown')).toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Matching D-Star reflectors' })
    expect(within(list).getAllByRole('button')).toHaveLength(8)
    const match = within(list).getByRole('button', { name: 'XRF757 XRF757 Spain' })
    expect(match).toHaveAttribute('aria-pressed', 'false')
    // The name is never translated, and keeps its order in a right-to-left page.
    for (const button of within(list).getAllByRole('button')) {
      const shown = button.querySelector('bdi.link-name')
      expect(shown).toHaveAttribute('translate', 'no')
      expect(shown?.textContent).toMatch(/^XRF\d{3}$/)
    }
    fireEvent.click(match)
    expect(posts).toEqual([])
    expect(field).toHaveValue('XRF757')
    const pressed = within(list).getByRole('button', { pressed: true })
    expect(pressed).toHaveTextContent('XRF757')
    expect(pressed.querySelector('svg')).not.toBeNull()
    // Its modules, with the one linked there now chosen.
    const module = screen.getByLabelText('Module')
    expect(module.tagName).toBe('SELECT')
    expect(module).toHaveFocus()
    expect(within(module).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose…', 'A · ENG', 'B', 'C · HISPANO'])
    expect(module).toHaveValue('C')
    expect(linkButton()).toHaveTextContent('Link to XRF757 C')
    expect(linkButton().querySelector('bdi')).toHaveAttribute('translate', 'no')
  })

  it('moves focus to Module when the match chosen is the name typed, and only then', async () => {
    ui()
    const field = await reflector()
    await listed()
    type(field, 'XRF757')
    field.focus()
    fireEvent.click(screen.getByRole('button', { name: 'XRF757 XRF757 Spain' }))
    expect(field).toHaveValue('XRF757')
    expect(screen.getByLabelText('Module')).toHaveFocus()
    // Typing in the search field again leaves focus there.
    field.focus()
    type(field, 'XRF75')
    expect(field).toHaveFocus()
    type(field, 'XRF012')
    expect(field).toHaveFocus()
  })

  it('leaves a search word that starts like a kind as typed', async () => {
    ui()
    const field = await reflector()
    await listed()
    for (let i = 1; i <= 'reflector'.length; i++) type(field, 'reflector'.slice(0, i))
    expect(field).toHaveValue('reflector')
    expect(moduleField()).toHaveValue('')
  })

  it('preselects no module on another reflector, and gives a letter field where none are listed', async () => {
    ui()
    const field = await reflector()
    await listed()
    type(field, 'demo')
    fireEvent.click(screen.getByRole('button', { name: 'XRF012 XRF012 Demo' }))
    expect(screen.getByLabelText('Module')).toHaveValue('')
    expect(linkButton()).toHaveTextContent(/^Link$/)
    type(screen.getByLabelText('Module'), 'B')
    expect(linkButton()).toHaveTextContent('Link to XRF012 B')
    type(field, 'germany')
    expect(screen.getByText('1 match')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'DCS001 DCS001 Germany' }))
    expect(screen.getByLabelText('Module (A–Z)')).toHaveValue('')
    type(moduleField(), 'a')
    expect(moduleField()).toHaveValue('A')
    expect(linkButton()).toHaveTextContent('Link to DCS001 A')
  })

  it('takes a name typed whole as chosen, with its module, listed or not', async () => {
    ui()
    const field = await reflector()
    await listed()
    type(field, 'xlx020 a')
    expect(field).toHaveValue('XLX020')
    expect(screen.getByLabelText('Module (A–Z)')).toHaveValue('A')
    expect(screen.getByText("No listed reflector matches. REF and XLX reflectors aren't listed: type the name exactly.")).toBeInTheDocument()
    expect(linkButton()).toHaveTextContent('Link to XLX020 A')
    // A module the list doesn't name is kept, beside the listed ones.
    type(field, 'XRF757Z')
    expect(screen.getByLabelText('Module')).toHaveValue('Z')
    expect(linkButton()).toHaveTextContent('Link to XRF757 Z')
  })

  it.each([
    ['still loading', undefined, 'Loading the list…'],
    ['missing', { body: { state: 'missing', entries: [] } }, 'The hotspot has no D-Star reflector list yet. Type the reflector exactly, like XRF757 C.'],
    ['refused', { status: 500 }, 'The hotspot ran into a problem answering. Try again in a minute; if it keeps happening, restart the hotspot.'],
  ])('keeps the fields working while the list is %s', async (_what, reply, line) => {
    listReply = reply
    ui()
    const field = await reflector()
    expect(await screen.findByText(line)).toHaveAttribute('role', 'status')
    type(field, 'XRF999 B')
    expect(screen.queryByTestId('link-warning-dstar')).toBeNull()
    submit()
    await waitFor(() => expect(posts).toEqual([{ action: 'link', target: 'XRF999 B' }]))
  })
})

describe('what is checked before anything is sent', () => {
  it('keeps a mistake on its field, with its reason, and moves focus there', async () => {
    ui()
    const field = await reflector()
    submit()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field).toHaveFocus()
    expect(field).toHaveAccessibleDescription(/Write the reflector like XRF757, DCS001 or XLX020\.$/)
    expect(linkButton()).not.toHaveAttribute('aria-disabled')

    type(field, 'REF001 C')
    expect(field).not.toHaveAttribute('aria-invalid')
    submit()
    expect(screen.getByTestId('link-error-dstar-reflector')).toHaveTextContent(
      'REF reflectors need DPlus, which is off on this hotspot. Choose an XRF, DCS or XLX reflector.',
    )

    type(field, 'XLX020')
    submit()
    expect(screen.queryByTestId('link-error-dstar-reflector')).toBeNull()
    expect(moduleField()).toHaveAttribute('aria-invalid', 'true')
    expect(moduleField()).toHaveAccessibleDescription('A module is one letter, A to Z.')
    expect(moduleField()).toHaveFocus()
    type(moduleField(), '7')
    expect(moduleField()).not.toHaveAttribute('aria-invalid')
    submit()
    expect(moduleField()).toHaveAttribute('aria-invalid', 'true')
    expect(posts).toEqual([])
  })

  it('sends a REF name once DPlus is on', async () => {
    providers = [provider({}, ['XRF', 'DCS', 'XLX', 'REF'])]
    ui()
    await send('REF001 C')
  })

  it("warns about an XRF or DCS name the list doesn't have, and still sends it", async () => {
    ui()
    const field = await reflector()
    await listed()
    type(field, 'xrf999 b')
    const warning = screen.getByTestId('link-warning-dstar')
    expect(warning).toHaveTextContent("XRF999 isn't in the hotspot's reflector list. You can still try it.")
    expect(field).not.toHaveAttribute('aria-invalid')
    expect(field).toHaveAccessibleDescription(/You can still try it\.$/)
    submit()
    await waitFor(() => expect(posts).toEqual([{ action: 'link', target: 'XRF999 B' }]))
  })

  it('sends nothing for the module that is already linked', async () => {
    ui()
    type(await reflector(), 'xrf757c')
    submit()
    expect(progress()).toHaveTextContent('Already linked to XRF757 C.')
    expect(posts).toEqual([])
  })
})

describe('link, change and unlink', () => {
  it('changes the link, waits with the controls disabled, and tells the result from the stream', async () => {
    const { rerender } = ui()
    await send('DCS001 A')
    await waitFor(() => expect(linkButton()).toHaveAttribute('aria-disabled', 'true'))
    expect(progress()).toHaveTextContent('Linking to DCS001 A…')
    // What can send the form keeps the focus (#872).
    expect(linkButton()).toHaveFocus()
    expect(screen.getByLabelText('Find a reflector')).toHaveAttribute('readonly')
    expect(moduleField()).toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: 'Unlink' })).toHaveAttribute('aria-disabled', 'true')
    // Still linking: not the result yet.
    feed(rerender, [link('DCS001 A', false)])
    expect(progress()).toHaveTextContent('Linking to DCS001 A…')
    feed(rerender, [link('DCS001 A')])
    expect(progress()).toHaveTextContent('Linked to DCS001 A.')
    expect(progress()).toHaveAttribute('data-phase', 'done')
    expect(screen.getByLabelText('Find a reflector')).toHaveValue('')
    expect(linkButton()).not.toHaveAttribute('aria-disabled')
    expect(linkButton()).toHaveTextContent(/^Link$/)
    expect(linkButton()).toHaveFocus()
  })

  it('unlinks, and says so once the gateway lists no link', async () => {
    const { rerender } = ui()
    await reflector()
    const unlink = screen.getByRole('button', { name: 'Unlink' })
    press(unlink)
    await waitFor(() => expect(posts).toEqual([{ action: 'unlink' }]))
    expect(progress()).toHaveTextContent('Unlinking…')
    expect(unlink).toHaveFocus()
    feed(rerender, [])
    expect(progress()).toHaveTextContent('Unlinked. The hotspot no longer relays a reflector.')
    expect(screen.queryByRole('button', { name: 'Unlink' })).toBeNull()
    expect(linkButton()).toHaveFocus()
  })

  it('asks before cutting off a call on air, and goes ahead or waits', async () => {
    replies = [{ status: 409, body: ON_AIR }, { status: 409, body: ON_AIR }]
    ui()
    await send('DCS001 A')
    const group = await screen.findByRole('group', { name: ASK })
    // The question takes the focus in an effect after it is drawn (#939).
    await waitFor(() => expect(within(group).getByText(ASK)).toHaveFocus())
    press(within(group).getByRole('button', { name: 'Wait' }))
    expect(screen.queryByRole('group', { name: ASK })).toBeNull()
    expect(linkButton()).not.toHaveAttribute('aria-disabled')
    expect(linkButton()).toHaveFocus()

    submit()
    press(within(await screen.findByRole('group', { name: ASK })).getByRole('button', { name: 'Change it anyway' }))
    expect(linkButton()).toHaveFocus()
    await waitFor(() => expect(posts).toContainEqual({ action: 'link', target: 'DCS001 A', confirm: true }))
    await waitFor(() => expect(progress()).toHaveTextContent('Linking to DCS001 A…'))
  })

  it("shows the server's own words when it refuses", async () => {
    replies = [{ status: 422, body: { error: 'REF reflectors need DPlus, which is off on this hotspot.' } }]
    ui()
    await send('XLX020 A')
    await waitFor(() => expect(progress()).toHaveTextContent('REF reflectors need DPlus, which is off on this hotspot.'))
    expect(progress()).toHaveAttribute('data-phase', 'failed')
    expect(linkButton()).not.toHaveAttribute('aria-disabled')
  })
})

describe('after 20 seconds without a result', () => {
  const wait = async () => {
    await waitFor(() => expect(linkButton()).toHaveAttribute('aria-disabled', 'true'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DSTAR_SETTLE_MS + 10)
    })
  }

  it("says the gateway didn't start the link, with the way to the logs", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { rerender } = ui()
    await send('XRF999 B')
    // The gateway dropped the old link and started none.
    feed(rerender, [])
    await wait()
    expect(progress()).toHaveTextContent(
      "The gateway didn't start a link to XRF999 B. It may not know this reflector: check the name. System → Logs may say why.",
    )
    expect(within(progress()).getByRole('link', { name: 'System → Logs' })).toHaveAttribute('href', '/system/logs')
    expect(progress()).toHaveAttribute('data-phase', 'failed')
    expect(linkButton()).not.toHaveAttribute('aria-disabled')
  })

  it("says the reflector hasn't answered, frees Unlink to stop it, and says when it links", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { rerender } = ui()
    await send('DCS001 A')
    feed(rerender, [link('DCS001 A', false)])
    await wait()
    expect(progress()).toHaveTextContent("DCS001 A hasn't answered yet. The gateway keeps trying; Unlink stops it.")
    expect(screen.getByRole('button', { name: 'Unlink' })).not.toHaveAttribute('aria-disabled')
    // It answers later: the line says so.
    type(screen.getByLabelText('Find a reflector'), 'XRF012 B')
    feed(rerender, [link('DCS001 A')])
    expect(progress()).toHaveTextContent('Linked to DCS001 A.')
    expect(progress()).toHaveAttribute('data-phase', 'done')
    // What was typed meanwhile is kept.
    expect(screen.getByLabelText('Find a reflector')).toHaveValue('XRF012')
  })

  it('says an unlink changed nothing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    ui()
    await reflector()
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }))
    await wait()
    expect(progress()).toHaveTextContent("The hotspot sent the change, but the gateway hasn't reported a new link yet.")
    expect(within(progress()).getByRole('link', { name: 'System → Logs' })).toBeInTheDocument()
  })
})

describe('where the link returns (#610)', () => {
  const RECONNECT = { startup: 'XRF757 C', found: null, quiet: { minutes: 15, to: 'startup' }, fixed: false }
  const kept = (returns: unknown, actions = ['link', 'unlink', 'keep']) => ({ ...provider({ actions }), returns })
  const line = () => screen.findByTestId('link-returns-line-dstar')
  const keepButton = () => screen.findByRole('button', { name: 'Keep after restart' })
  const status = () => screen.getByTestId('link-keep-status-dstar')

  beforeEach(() => {
    conn.snapshot = { dstar_links: [link('XRF012 A')] }
    providers = [kept(RECONNECT)]
  })

  it('says it goes back to the default link on restart or after the reconnect minutes, before the search', async () => {
    ui()
    expect(await line()).toHaveTextContent('Returns to XRF757 C on restart or after 15 min without traffic.')
    const button = await keepButton()
    expect(button).toHaveAccessibleDescription('Returns to XRF757 C on restart or after 15 min without traffic.')
    expect(button.compareDocumentPosition(await reflector())).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('has no line on the default link, and only the restart while a link is still being made', async () => {
    conn.snapshot = { dstar_links: [link('XRF757 C')] }
    const { rerender } = ui()
    await reflector()
    expect(screen.queryByTestId('link-returns-dstar')).not.toBeInTheDocument()
    // Not answered yet: nothing is linked, so there is nothing to keep.
    feed(rerender, [link('XRF012 A', false)])
    expect(await line()).toHaveTextContent(/^Returns to XRF757 C on restart\.$/)
    expect(screen.queryByRole('button', { name: 'Keep after restart' })).not.toBeInTheDocument()
  })

  it('says a fixed gateway always goes back, with no Keep', async () => {
    providers = [kept({ ...RECONNECT, quiet: undefined, fixed: true })]
    ui()
    expect(await line()).toHaveTextContent('Always returns to XRF757 C.')
    expect(screen.queryByRole('button', { name: 'Keep after restart' })).not.toBeInTheDocument()
  })

  it('makes the link of the moment the default link, holding the link buttons meanwhile', async () => {
    ui()
    replies.push({ body: { valid: true, current: 'valid', changes: [], more: 0, busy: [], restarts: ['dstargateway'] } })
    fireEvent.click(await keepButton())
    const question = await screen.findByRole('group', { name: 'Start on XRF012 A?' })
    expect(posts).toEqual([{ action: 'keep', target: 'XRF012 A', preview: true }])
    expect(question).toHaveTextContent('Default link: XRF757 C → XRF012 A.')
    expect(question).toHaveTextContent('The DStarGateway restarts once no call is on air; the link drops for a few seconds.')
    let answer!: (r: Response) => void
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((r) => (answer = r)))
    fireEvent.click(within(question).getByRole('button', { name: 'Keep after restart' }))
    await waitFor(() => expect(status()).toHaveTextContent('Saving XRF012 A as the default link…'))
    expect(linkButton()).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: 'Unlink' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByLabelText('Find a reflector')).toHaveAttribute('readonly')
    providers = [kept({ ...RECONNECT, startup: 'XRF012 A' })]
    await act(async () => answer(json({ applied: true, report: { restarted: ['dstargateway'], restart_errors: [] } })))
    await waitFor(() => expect(status()).toHaveTextContent('XRF012 A is now the default link.'))
    // The status line takes the focus in an effect after it is drawn (#939).
    await waitFor(() => expect(status()).toHaveFocus())
    expect(screen.queryByTestId('link-returns-line-dstar')).not.toBeInTheDocument()
    expect(linkButton()).not.toHaveAttribute('aria-disabled')
  })

  it('shows nothing of it to someone signed out', async () => {
    resetAuth({ status: 'viewer' })
    ui()
    expect(await screen.findByTestId('link-sign-in-dstar')).toBeInTheDocument()
    expect(screen.queryByTestId('link-returns-dstar')).not.toBeInTheDocument()
  })
})
