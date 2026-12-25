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
/** Type a target whole and send it; resolves once the request is out. */
const send = async (target: string) => {
  type(await reflector(), target)
  submit()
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
    expect(screen.getByRole('button', { name: 'Unlink' })).toBeEnabled()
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
    expect(linkButton()).toBeEnabled()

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
    await waitFor(() => expect(linkButton()).toBeDisabled())
    expect(progress()).toHaveTextContent('Linking to DCS001 A…')
    expect(screen.getByLabelText('Find a reflector')).toBeDisabled()
    expect(moduleField()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Unlink' })).toBeDisabled()
    // Still linking: not the result yet.
    feed(rerender, [link('DCS001 A', false)])
    expect(progress()).toHaveTextContent('Linking to DCS001 A…')
    feed(rerender, [link('DCS001 A')])
    expect(progress()).toHaveTextContent('Linked to DCS001 A.')
    expect(progress()).toHaveAttribute('data-phase', 'done')
    expect(screen.getByLabelText('Find a reflector')).toHaveValue('')
    expect(linkButton()).toBeEnabled()
    expect(linkButton()).toHaveTextContent(/^Link$/)
  })

  it('unlinks, and says so once the gateway lists no link', async () => {
    const { rerender } = ui()
    await reflector()
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }))
    await waitFor(() => expect(posts).toEqual([{ action: 'unlink' }]))
    expect(progress()).toHaveTextContent('Unlinking…')
    feed(rerender, [])
    expect(progress()).toHaveTextContent('Unlinked. The hotspot no longer relays a reflector.')
    expect(screen.queryByRole('button', { name: 'Unlink' })).toBeNull()
  })

  it('asks before cutting off a call on air, and goes ahead or waits', async () => {
    replies = [{ status: 409, body: ON_AIR }, { status: 409, body: ON_AIR }]
    ui()
    await send('DCS001 A')
    const group = await screen.findByRole('group', { name: ASK })
    expect(within(group).getByText(ASK)).toHaveFocus()
    fireEvent.click(within(group).getByRole('button', { name: 'Wait' }))
    expect(screen.queryByRole('group', { name: ASK })).toBeNull()
    expect(linkButton()).toBeEnabled()

    submit()
    fireEvent.click(within(await screen.findByRole('group', { name: ASK })).getByRole('button', { name: 'Change it anyway' }))
    await waitFor(() => expect(posts).toContainEqual({ action: 'link', target: 'DCS001 A', confirm: true }))
    await waitFor(() => expect(progress()).toHaveTextContent('Linking to DCS001 A…'))
  })

  it("shows the server's own words when it refuses", async () => {
    replies = [{ status: 422, body: { error: 'REF reflectors need DPlus, which is off on this hotspot.' } }]
    ui()
    await send('XLX020 A')
    await waitFor(() => expect(progress()).toHaveTextContent('REF reflectors need DPlus, which is off on this hotspot.'))
    expect(progress()).toHaveAttribute('data-phase', 'failed')
    expect(linkButton()).toBeEnabled()
  })
})

describe('after 20 seconds without a result', () => {
  const wait = async () => {
    await waitFor(() => expect(linkButton()).toBeDisabled())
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
    expect(linkButton()).toBeEnabled()
  })

  it("says the reflector hasn't answered, and frees Unlink to stop it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { rerender } = ui()
    await send('DCS001 A')
    feed(rerender, [link('DCS001 A', false)])
    await wait()
    expect(progress()).toHaveTextContent("DCS001 A hasn't answered yet. The gateway keeps trying; Unlink stops it.")
    expect(screen.getByRole('button', { name: 'Unlink' })).toBeEnabled()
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
