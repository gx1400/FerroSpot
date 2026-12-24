// First start (#109, docs/ux.md "First start"): the dashboard says, above the
// cards, that the hotspot has no config yet and what to do next. Someone
// signed in gets a link to set the station up; an anonymous viewer (decision
// 53) is told it isn't set up, without a link they can't use.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import { resetAuth } from '../auth/session.ts'
import { feedSource } from '../connection.ts'
import type { Snapshot } from '../feed.ts'
import { t } from '../i18n/index.ts'
import { plainLanguageProblems } from '../plain-language.ts'
import schema from '../fixtures/config-schema.json'
import { resetEditor } from '../settings/store.ts'
import { REDIRECTED_KEY } from '../setup/redirect.ts'
import { SETUP_PATH } from './firstStartText.ts'

/** The card's English, from the catalogue (dashboard.firstStart.*). */
const T = {
  title: t('dashboard.firstStart.title'),
  chip: t('dashboard.firstStart.chip'),
  owner: t('dashboard.firstStart.owner'),
  setupLink: t('dashboard.firstStart.setupLink'),
  viewer: t('dashboard.firstStart.viewer'),
}

class FakeEventSource {
  static last: FakeEventSource | undefined
  readonly listeners = new Map<string, ((ev: Event) => void)[]>()
  readyState = 0
  constructor() {
    FakeEventSource.last = this
  }
  addEventListener(type: string, fn: (ev: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {}
  emit(type: string, data?: unknown) {
    if (type === 'open') this.readyState = 1
    const ev =
      data === undefined ? new Event(type) : new MessageEvent(type, { data: JSON.stringify(data) })
    act(() => this.listeners.get(type)?.forEach((fn) => fn(ev)))
  }
  /** An error reply: the browser gives up, the REST fallback takes over. */
  fail() {
    this.readyState = 2
    this.emit('error')
  }
}

/** The stream's first event (#234): the status, and for someone signed in
 * the config status, which the dashboard then doesn't ask REST for. */
function snapshot(status: Snapshot, config?: unknown) {
  const es = FakeEventSource.last
  if (!es) throw new Error('no EventSource')
  es.emit('open')
  es.emit('snapshot', config === undefined ? { status } : { status, config })
}

const SIGNED_IN = {
  authenticated: true,
  user: { username: 'admin', role: 'admin' },
  csrf_token: 'tok',
}
const VIEWER = { authenticated: false, setup_required: false, anonymous_view: true }

/** The live status of a hotspot without a valid config: no station facts. */
const UNCONFIGURED: Snapshot = { connected: true, services: {}, last_heard: [] }
const CONFIGURED: Snapshot = {
  ...UNCONFIGURED,
  station: { dmr_id: 1234567, modem: 'null' },
}

function mockFetch(routes: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string) => {
      const body = routes[path]
      return Promise.resolve(
        body === undefined
          ? new Response('not found', { status: 404 })
          : new Response(JSON.stringify(body), { status: 200 }),
      )
    }),
  )
}

/** Let the session check and the REST requests settle. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 0)))
const card = () => screen.queryByRole('region', { name: T.title })
const asked = () => vi.mocked(fetch).mock.calls.map((c) => String(c[0]))

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource)
  window.localStorage.clear()
  // This tab was sent to the setup once already (#127) and came back: the
  // dashboard stays, with the card.
  window.sessionStorage.setItem(REDIRECTED_KEY, '1')
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  vi.unstubAllGlobals()
  FakeEventSource.last = undefined
  resetAuth()
  resetEditor()
  delete (window as { matchMedia?: unknown }).matchMedia
})

describe('first start, signed in', () => {
  beforeEach(() => {
    resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  })

  it('says what is missing, before the cards, with a link to set up', async () => {
    // No config file yet: the editor's GET says 404 (the mock's default).
    mockFetch({ '/api/v1/auth/session': SIGNED_IN, '/api/v1/config/schema': schema })
    render(<App />)
    await settle()
    expect(card()).toBeNull()
    snapshot(UNCONFIGURED, { present: false, valid: false })
    await settle()
    // From the stream: REST isn't asked while it is up.
    expect(asked()).not.toContain('/api/v1/config/status')
    const region = card()
    expect(region).not.toBeNull()
    const tile = region as HTMLElement
    // A named region with its heading, under the page's h1.
    expect(within(tile).getByRole('heading', { level: 2, name: T.title })).toBeInTheDocument()
    expect(within(tile).getByText(T.chip)).toBeInTheDocument()
    expect(within(tile).getByText(T.owner)).toBeInTheDocument()
    // Before every card in document order.
    const first = screen.getByRole('region', { name: 'Now' })
    expect(tile.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // Its one link: the settings are saved from the browser (#40), so there
    // is no way round them to point at.
    const link = within(tile).getByRole('link', { name: T.setupLink })
    expect(within(tile).getAllByRole('link')).toEqual([link])
    expect(link).toHaveAttribute('href', SETUP_PATH)

    // The link opens the first-run setup (#127), in place, at Station.
    fireEvent.click(link)
    expect(window.location.pathname).toBe('/setup')
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(t('setup.title'))
    expect(await screen.findByRole('heading', { level: 2, name: t('setup.step.station') })).toBeInTheDocument()
  })

  it('shows on the phone pages too, between the toolbar and the cards', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (q: string) => ({
        matches: q.includes('reduce') ? false : 360 >= Number(/(\d+)px/.exec(q)?.[1]),
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    })
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    mockFetch({ '/api/v1/auth/session': SIGNED_IN })
    render(<App />)
    await settle()
    snapshot(UNCONFIGURED, { present: false, valid: false })
    await settle()
    const tile = card() as HTMLElement
    expect(within(tile).getByRole('link', { name: T.setupLink })).toBeInTheDocument()
    expect(tile.closest('.dashboard')).toHaveAttribute('data-device', 'phone')
    const pager = screen.getByTestId('pager')
    expect(tile.compareDocumentPosition(pager) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    vi.restoreAllMocks()
  })

  it.each([
    ['a valid config', { present: true, valid: true }],
    ['a config with a mistake (the health card says so)', { present: true, valid: false, error: 'x' }],
  ])('shows nothing with %s', async (_, status) => {
    mockFetch({ '/api/v1/auth/session': SIGNED_IN })
    render(<App />)
    await settle()
    snapshot(UNCONFIGURED, status)
    await settle()
    expect(screen.getByTestId('config')).toBeInTheDocument()
    expect(card()).toBeNull()
  })

  it('shows nothing while the config status is loading or unavailable', async () => {
    mockFetch({ '/api/v1/auth/session': SIGNED_IN })
    render(<App />)
    expect(card()).toBeNull()
    await settle()
    expect(card()).toBeNull()
    // A snapshot without the config status says nothing about it.
    snapshot(UNCONFIGURED)
    await settle()
    expect(card()).toBeNull()
    // Nor does a failed stream whose REST fallback has no answer.
    FakeEventSource.last?.fail()
    await settle()
    expect(asked()).toContain('/api/v1/config/status')
    expect(card()).toBeNull()
  })

  it('shows with the stream down, from the REST config status', async () => {
    mockFetch({
      '/api/v1/auth/session': SIGNED_IN,
      '/api/v1/config/status': { present: false, valid: false },
    })
    render(<App />)
    await settle()
    // Up (opening): not asked, nothing known.
    expect(asked()).not.toContain('/api/v1/config/status')
    expect(card()).toBeNull()
    FakeEventSource.last?.fail()
    await settle()
    expect(asked()).toContain('/api/v1/config/status')
    const tile = card() as HTMLElement
    expect(tile).not.toBeNull()
    expect(within(tile).getByRole('link', { name: T.setupLink })).toHaveAttribute('href', SETUP_PATH)
  })
})

describe('first start, anonymous viewer', () => {
  beforeEach(() => {
    resetAuth({ status: 'viewer' })
    mockFetch({ '/api/v1/auth/session': VIEWER })
  })

  it('says the station is not set up, with no link, and never asks for the config', async () => {
    render(<App />)
    await settle()
    // Nothing known before the first snapshot.
    expect(card()).toBeNull()
    snapshot(UNCONFIGURED)
    const tile = card() as HTMLElement
    expect(tile).not.toBeNull()
    expect(within(tile).getByText(T.viewer)).toBeInTheDocument()
    expect(within(tile).getByText(T.chip)).toBeInTheDocument()
    expect(within(tile).queryByRole('link')).toBeNull()
    expect(within(tile).queryByRole('button')).toBeNull()
    expect(asked()).not.toContain('/api/v1/config/status')
  })

  it('shows nothing once the live status has station settings', async () => {
    render(<App />)
    await settle()
    // Unconfigured first, so the card was there to go away.
    snapshot(UNCONFIGURED)
    expect(card()).not.toBeNull()
    snapshot(CONFIGURED)
    expect(card()).toBeNull()
  })
})

describe('first start, not signed in', () => {
  it('shows nothing while the session is checked', () => {
    resetAuth({ status: 'checking' })
    mockFetch({ '/api/v1/config/status': { present: false, valid: false } })
    render(<App />)
    snapshot(UNCONFIGURED, { present: false, valid: false })
    // The snapshot did arrive; only the session is unknown.
    expect(feedSource.get().snapshot).toBeDefined()
    expect(card()).toBeNull()
  })
})

describe('first start wording (NFR-11)', () => {
  it('is plain language, and the owner’s says what to do next', () => {
    expect(plainLanguageProblems({ text: T.chip, detail: T.owner }, { problem: true })).toEqual([])
    expect(plainLanguageProblems({ text: T.setupLink, detail: T.owner }, { problem: true })).toEqual([])
    expect(plainLanguageProblems({ text: T.chip, detail: T.viewer }, { problem: false })).toEqual([])
  })

  it('names the link the way the end-to-end tests look for it', () => {
    expect(T.setupLink).toMatch(/set up|get started|configure/i)
  })
})
