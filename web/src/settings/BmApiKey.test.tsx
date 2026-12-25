// Settings → Network logins: a BrandMeister network's write-only API key and
// its check line (#508, decision 116), against the demo's config API and a
// `GET /api/v1/links` of the test's own. The key is a whole-account secret:
// once saved, its value is never in the page, the review or a request other
// than the config API's.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import { DEMO_CONFIG, demoConfigResponse, resetDemoConfig, setDemoConfig } from '../demo/config.ts'
import { resetLinks } from '../links/store.ts'
import { KEY_POLL_MS } from './dmr/ApiKeyStatus.tsx'
import { fieldFocusPath } from './loginLink.ts'
import Settings from './Settings.tsx'
import { CHECK_DELAY_MS, editor, resetEditor } from './store.ts'

class InertEventSource {
  addEventListener() {}
  close() {}
}

/** An obviously made-up key. */
const KEY = 'fake-bm-api-key-for-tests-only'
const PATH = 'dmr.networks[0].api_key'

/** The demo's config with a saved key on its BrandMeister network. */
const WITH_KEY = DEMO_CONFIG.replace('password = "demo-password"', `password = "demo-password"\napi_key = "${KEY}"`)

let calls: { method: string; url: string; body?: string }[]
/** Idle callbacks a test holds back, to run them when it chooses. */
let idle: (() => void)[]
/** `GET /api/v1/links` answers 503. */
let linksDown: boolean
/** The key check `GET /api/v1/links` reports; `undefined` leaves it out. */
let report: { network: string; status: string; checked_at: number | null } | undefined

function links(): Response {
  const targets = { kind: 'talkgroups', slots: [], ...(report && { api_key: report }) }
  const body = { providers: [{ mode: 'dmr', call_mode: 'DMR', capabilities: { how: 'live', actions: [], targets }, state: {} }] }
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
}

beforeEach(() => {
  calls = []
  report = undefined
  resetDemoConfig()
  resetEditor()
  resetLinks()
  vi.stubGlobal('EventSource', InertEventSource)
  // The page asks for the key check once it settles: here, at once.
  idle = []
  linksDown = false
  vi.stubGlobal('requestIdleCallback', (fn: () => void) => setTimeout(fn, 0))
  vi.stubGlobal('cancelIdleCallback', (id: number) => clearTimeout(id))
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, 'http://localhost')
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? init.body : undefined
      calls.push({ method, url: url.pathname + url.search, body })
      if (url.pathname === '/api/v1/links') return linksDown ? new Response('down', { status: 503 }) : links()
      const r = await demoConfigResponse(method, url, body, () => 0, init?.signal ?? undefined)
      return r ?? new Promise<Response>(() => {})
    }),
  )
})

afterEach(() => {
  // Unmounted while the idle stubs are still in place.
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

const field = () => document.querySelector<HTMLElement>(`[data-path="${PATH}"]`)

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, CHECK_DELAY_MS + 20))
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
}

/** Review and apply the draft; the sheet, once applied. */
async function apply() {
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
  const sheet = screen.getByRole('dialog', { name: 'Review changes' })
  const review = sheet.textContent!
  fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }))
  expect(await within(sheet).findByRole('status')).toHaveTextContent('Applied.')
  return { sheet, review }
}

describe('Settings → Network logins: BrandMeister API key', () => {
  it('shows only on a BrandMeister network, and on another while it holds a key', async () => {
    render(<Settings page="networks" />)
    await screen.findByLabelText('Server')
    // The demo's network is BrandMeister, without a key: an empty box.
    const box = screen.getByLabelText('BrandMeister API key')
    expect(box).toHaveValue('')
    expect(box).toHaveAccessibleDescription(/^Not set Optional\. From BrandMeister SelfCare → Profile → API keys\./)
    expect(box).toHaveAttribute('autocomplete', 'off')
    expect(box).toHaveAttribute('spellcheck', 'false')
    expect(box).toHaveClass('mono')
    expect(screen.getByRole('button', { name: 'Show key' })).toHaveAttribute('aria-pressed', 'false')
    // Directly under the password.
    const paths = [...document.querySelectorAll('[data-path^="dmr.networks[0]."]')].map((e) => e.getAttribute('data-path'))
    expect(paths.indexOf(PATH)).toBe(paths.indexOf('dmr.networks[0].password') + 1)
    fireEvent.change(screen.getByLabelText('Server'), { target: { value: 'tgif.network' } })
    expect(field()).toBeNull()
    fireEvent.change(screen.getByLabelText('Server'), { target: { value: '3104.master.brandmeister.network' } })
    expect(field()).not.toBeNull()
    // A key on another network (the server refuses it there) can be removed.
    fireEvent.change(screen.getByLabelText('BrandMeister API key'), { target: { value: KEY } })
    fireEvent.change(screen.getByLabelText('Server'), { target: { value: 'tgif.network' } })
    expect(field()).not.toBeNull()
  })

  it('warns about what the key opens behind its (i), and inline with Help text: Detailed', async () => {
    setDemoConfig(WITH_KEY)
    render(<Settings page="networks" />)
    fireEvent.click(await screen.findByRole('button', { name: 'About BrandMeister API key' }))
    expect(screen.getByText(/opens your whole BrandMeister SelfCare account, not just this hotspot/)).toBeInTheDocument()
  })

  it('keeps a saved key behind Change and Remove key, and removes it only on apply', async () => {
    setDemoConfig(WITH_KEY)
    render(<Settings page="networks" />)
    await screen.findByLabelText('Server')
    const box = field()!
    expect(within(box).getByText('Saved (hidden)')).toBeInTheDocument()
    const change = within(box).getByRole('button', { name: 'Change' })
    expect(change).toHaveAccessibleDescription(/^BrandMeister API key Optional\./)
    // Changed, then left blank: the saved key stays (the placeholder goes back).
    fireEvent.click(change)
    const input = screen.getByLabelText('BrandMeister API key')
    expect(input).toHaveValue('')
    expect(input).toHaveAccessibleDescription(/^Type the new one/)
    fireEvent.change(input, { target: { value: 'x' } })
    fireEvent.change(input, { target: { value: '' } })
    await settle()
    expect(screen.queryByTestId('config-bar')).not.toBeInTheDocument()
    fireEvent.click(within(box).getByRole('button', { name: 'Keep the saved one' }))
    expect(within(box).getByRole('button', { name: 'Change' })).toHaveFocus()
    // Remove key: said beside the label, with a way back that takes focus.
    fireEvent.click(within(box).getByRole('button', { name: 'Remove key' }))
    expect(within(box).getByText('Removed when you apply')).toBeInTheDocument()
    expect(within(box).getByRole('button', { name: 'Keep the saved one' })).toHaveFocus()
    fireEvent.click(within(box).getByRole('button', { name: 'Keep the saved one' }))
    expect(within(box).getByText('Saved (hidden)')).toBeInTheDocument()
    fireEvent.click(within(box).getByRole('button', { name: 'Remove key' }))
    const { review } = await apply()
    expect(review).toContain('BM: BrandMeister API key')
    expect(review).toContain('Removed')
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.body).not.toContain('api_key')
    // Gone: the field offers an empty box again.
    expect(await screen.findByLabelText('BrandMeister API key')).toHaveAccessibleDescription(/^Not set/)
  })

  it('never puts a saved key in the page, the review or a request but the config API’s', async () => {
    const logged: unknown[] = []
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(...args))
    }
    render(<Settings page="networks" />)
    const input = await screen.findByLabelText('BrandMeister API key')
    fireEvent.change(input, { target: { value: KEY } })
    expect(input).toHaveAccessibleDescription(/^New, saved when you apply/)
    // Typed, it is in the box only: never in the markup.
    expect(document.body.innerHTML).not.toContain(KEY)
    const { sheet, review } = await apply()
    expect(review).toContain('BM: BrandMeister API key')
    expect(review).toContain('Changed (hidden)')
    expect(review).not.toContain(KEY)
    // Applied: at once a placeholder, in the page and in the editor.
    const box = field()!
    expect(within(box).getByText('Saved (hidden)')).toBeInTheDocument()
    expect(JSON.stringify(editor.get().saved)).not.toContain(KEY)
    expect(JSON.stringify(editor.get().draft)).not.toContain(KEY)
    fireEvent.click(within(sheet).getByRole('button', { name: 'Done' }))
    await settle()
    expect(document.body.innerHTML).not.toContain(KEY)
    const values = [...document.querySelectorAll('input')].map((i) => i.value)
    expect(values).not.toContain(KEY)
    // Sent to the config API only, in the body, never in a URL.
    const carried = calls.filter((c) => c.body?.includes(KEY) || c.url.includes(KEY))
    expect(carried.length).toBeGreaterThan(0)
    for (const c of carried) {
      expect(c.url).toMatch(/^\/api\/v1\/config(\/validate|\/preview|\?when=now)$/)
      expect(c.url).not.toContain(KEY)
    }
    expect(JSON.stringify(logged)).not.toContain(KEY)
  })

  it('says what the key check found, in the field’s description', async () => {
    setDemoConfig(WITH_KEY)
    report = { network: 'BM', status: 'valid', checked_at: 1_766_000_000 }
    const { unmount } = render(<Settings page="networks" />)
    await screen.findByLabelText('Server')
    const change = within(field()!).getByRole('button', { name: 'Change' })
    const line = await screen.findByText('BrandMeister accepted the API key.')
    expect(line.closest('.cfg-keycheck')).toHaveAttribute('data-tone', 'ok')
    expect(line.closest('.cfg-keycheck')!.querySelector('svg')).not.toBeNull()
    expect(change).toHaveAccessibleDescription(/Optional\. .*BrandMeister accepted the API key\./)
    unmount()
    const words: [string, string, string][] = [
      ['refused', 'BrandMeister refused the API key. Check it and save again.', 'warn'],
      ['unreachable', "BrandMeister's API can't be reached right now, so the key couldn't be checked.", 'warn'],
      ['not_set', "The key hasn't been checked yet.", 'pending'],
    ]
    for (const [status, text, tone] of words) {
      resetLinks()
      report = { network: 'BM', status, checked_at: null }
      const r = render(<Settings page="networks" />)
      expect((await screen.findByText(text)).closest('.cfg-keycheck')).toHaveAttribute('data-tone', tone)
      r.unmount()
    }
    // No report yet, or one about another network: not checked yet.
    for (const r of [undefined, { network: 'BM2', status: 'valid', checked_at: 1 }]) {
      resetLinks()
      report = r
      const v = render(<Settings page="networks" />)
      expect(await screen.findByText("The key hasn't been checked yet.")).toBeInTheDocument()
      v.unmount()
    }
  })

  it('has no check line without a saved key, while it changes, or for a network the hotspot doesn’t check', async () => {
    report = { network: 'BM', status: 'not_set', checked_at: null }
    const r = render(<Settings page="networks" />)
    await screen.findByLabelText('BrandMeister API key')
    expect(document.querySelector('.cfg-keycheck')).toBeNull()
    r.unmount()
    // Off: the hotspot only checks an enabled network.
    setDemoConfig(WITH_KEY.replace('name = "BM"', 'name = "BM"\nenabled = false'))
    resetEditor()
    render(<Settings page="networks" />)
    await screen.findByLabelText('Server')
    expect(within(field()!).getByText('Saved (hidden)')).toBeInTheDocument()
    expect(document.querySelector('.cfg-keycheck')).toBeNull()
  })

  it('asks about a key waiting for its check again, and again after an apply', async () => {
    setDemoConfig(WITH_KEY)
    // The idle stub stays: it runs on the faked setTimeout.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    render(<Settings page="networks" />)
    await screen.findByText("The key hasn't been checked yet.")
    const asked = () => calls.filter((c) => c.url === '/api/v1/links').length
    const before = asked()
    report = { network: 'BM', status: 'refused', checked_at: 1 }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(KEY_POLL_MS)
    })
    expect(await screen.findByText('BrandMeister refused the API key. Check it and save again.')).toBeInTheDocument()
    expect(asked()).toBe(before + 1)
    // A definite answer: no more polling.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(KEY_POLL_MS * 2)
    })
    expect(asked()).toBe(before + 1)
    vi.useRealTimers()
    // A new key, applied: the report is asked for again (the hotspot has
    // withdrawn the old key's).
    report = undefined
    fireEvent.click(within(field()!).getByRole('button', { name: 'Change' }))
    fireEvent.change(screen.getByLabelText('BrandMeister API key'), { target: { value: 'another-fake-key' } })
    expect(document.querySelector('.cfg-keycheck')).toBeNull()
    await apply()
    expect(await screen.findByText("The key hasn't been checked yet.")).toBeInTheDocument()
    expect(asked()).toBeGreaterThan(before + 1)
  })

  it('adds no request to the first load: it asks once the page has settled', async () => {
    setDemoConfig(WITH_KEY)
    report = { network: 'BM', status: 'valid', checked_at: 1 }
    vi.stubGlobal('requestIdleCallback', (fn: () => void) => idle.push(fn))
    render(<Settings page="networks" />)
    await screen.findByLabelText('Server')
    await settle()
    const asked = () => calls.filter((c) => c.url === '/api/v1/links').length
    expect(within(field()!).getByText('Saved (hidden)')).toBeInTheDocument()
    expect(asked()).toBe(0)
    // Nothing is said about the key until something is known.
    expect(document.querySelector('.cfg-keycheck')).toBeNull()
    expect(idle).toHaveLength(1)
    act(() => idle.shift()!())
    expect(await screen.findByText('BrandMeister accepted the API key.')).toBeInTheDocument()
    expect(asked()).toBe(1)
    await settle()
    expect(idle).toHaveLength(0)
    expect(asked()).toBe(1)
  })

  it('says the key is still to be checked when the hotspot doesn’t answer about it', async () => {
    setDemoConfig(WITH_KEY)
    linksDown = true
    render(<Settings page="networks" />)
    expect(await screen.findByText("The key hasn't been checked yet.")).toBeInTheDocument()
  })

  it('is reached by a link that names the field', async () => {
    setDemoConfig(WITH_KEY)
    const link = fieldFocusPath('networks', PATH)
    window.history.replaceState(null, '', link)
    render(<Settings page="networks" />)
    await waitFor(() => expect(within(field()!).getByRole('button', { name: 'Change' })).toHaveFocus())
  })
})
