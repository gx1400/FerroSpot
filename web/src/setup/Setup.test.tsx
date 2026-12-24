// First-run setup (#127 part B2) against the demo's config and draft API,
// which answer as the server does: steps, Back/Next, the saved progress,
// the review, the apply and mistakes sent back to their step.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import { resetAuth } from '../auth/session.ts'
import { DEMO_CONFIG, demoConfigResponse, resetDemoConfig } from '../demo/config.ts'
import { demoResponse, resetDemoSetupDraft } from '../demo/install.ts'
import { CHECK_DELAY_MS, resetEditor } from '../settings/store.ts'
import { parseToml, type Doc } from '../settings/toml.ts'
import { SAVE_DELAY_MS } from './progress.ts'

class InertEventSource {
  addEventListener() {}
  close() {}
}

const DRAFT = '/api/v1/setup/draft'
let calls: { method: string; path: string; body?: string }[]

function serve(override?: (method: string, path: string, body?: string) => Response | Promise<Response> | undefined) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, 'http://localhost')
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? init.body : undefined
      calls.push({ method, path: url.pathname, body })
      const own = override?.(method, url.pathname, body)
      if (own) return own
      const r = await demoConfigResponse(method, url, body, () => 0, init?.signal ?? undefined)
      return r ?? demoResponse(method, url.pathname, 0, body)
    }),
  )
}

/** Let the debounced check, the save and their requests settle. */
async function settle(ms = CHECK_DELAY_MS) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms + 20))
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
}

function open(path = '/setup') {
  window.history.replaceState(null, '', path)
  render(<App />)
}

const stepHeading = (name: string) => screen.findByRole('heading', { level: 2, name })
const steps = () => within(screen.getByRole('navigation', { name: 'Setup steps' }))

beforeEach(() => {
  calls = []
  resetDemoConfig()
  resetDemoSetupDraft()
  resetEditor()
  vi.stubGlobal('EventSource', InertEventSource)
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  serve()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('setup steps', () => {
  it('walks the four steps with Back and Next, the step heading taking the focus', async () => {
    open()
    expect(await screen.findByRole('heading', { level: 1, name: 'Station setup' })).toBeInTheDocument()
    expect(await stepHeading('Station')).toBeInTheDocument()
    expect(screen.getByText('Step 1 of 4')).toBeInTheDocument()
    expect(steps().getByRole('button', { name: /Station/ })).toHaveAttribute('aria-current', 'step')
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    expect(screen.getByLabelText('Callsign')).toHaveValue('N0CALL')
    // The settings' sections sit under the step's heading.
    expect(screen.getByRole('heading', { level: 3, name: 'Identity' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Next: Modem' }))
    expect(await stepHeading('Modem')).toHaveFocus()
    expect(screen.getByText('Step 2 of 4')).toBeInTheDocument()
    expect(screen.getByLabelText('Transmit frequency (TX)')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Next: Modes and networks' }))
    expect(await stepHeading('Modes and networks')).toHaveFocus()
    expect(screen.getByText(/Passwords are kept on this page only/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Next: Review and apply' }))
    expect(await stepHeading('Review and apply')).toHaveFocus()
    expect(screen.queryByRole('button', { name: /^Next/ })).toBeNull()
    await settle()
    expect(screen.getByText('Nothing to apply: the hotspot already has these settings.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Go to the dashboard' })).toHaveAttribute('href', '/')

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await stepHeading('Modes and networks')).toHaveFocus()
    fireEvent.click(steps().getByRole('button', { name: /Station/ }))
    expect(await stepHeading('Station')).toHaveFocus()
    // Nothing was changed, so nothing was saved.
    expect(calls.filter((c) => c.path === DRAFT && c.method === 'PUT')).toEqual([])
  })

  it('saves the progress after a change and on each step, and carries on after a reload', async () => {
    open()
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0NEW' } })
    await settle(SAVE_DELAY_MS)
    const put = calls.filter((c) => c.path === DRAFT && c.method === 'PUT')
    expect(put).toHaveLength(1)
    expect(JSON.parse(put[0]!.body!)).toMatchObject({ version: 1, step: 'station', config: { station: { callsign: 'N0NEW' } } })
    fireEvent.click(screen.getByRole('button', { name: 'Next: Modem' }))
    await settle()
    expect(JSON.parse(calls.filter((c) => c.path === DRAFT && c.method === 'PUT').at(-1)!.body!).step).toBe('modem')
    // One write per move: the autosave after it would write the same.
    await settle(SAVE_DELAY_MS)
    expect(calls.filter((c) => c.path === DRAFT && c.method === 'PUT')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Next: Modes and networks' }))
    await settle(SAVE_DELAY_MS)
    expect(calls.filter((c) => c.path === DRAFT && c.method === 'PUT')).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))

    // A reload: a new page with an empty editor.
    cleanup()
    resetEditor()
    act(() => window.history.replaceState(null, '', '/'))
    open()
    expect(await stepHeading('Modem')).toBeInTheDocument()
    fireEvent.click(steps().getByRole('button', { name: /Station/ }))
    expect(await screen.findByLabelText('Callsign')).toHaveValue('N0NEW')
  })

  it('starts without the saved progress when it can’t be read, or its step is gone', async () => {
    serve((m, path) => (m === 'GET' && path === DRAFT ? new Response('nope', { status: 500 }) : undefined))
    open()
    expect(await stepHeading('Station')).toBeInTheDocument()
    cleanup()
    resetEditor()
    serve((m, path) =>
      m === 'GET' && path === DRAFT ? Response.json({ version: 1, step: 'calibrate', config: { station: { callsign: 'N0OLD' } } }) : undefined,
    )
    open()
    expect(await stepHeading('Station')).toBeInTheDocument()
    expect(await screen.findByLabelText('Callsign')).toHaveValue('N0OLD')
  })

  it('says when the progress can’t be saved', async () => {
    serve((m, path) => (m === 'PUT' && path === DRAFT ? Response.json({ error: 'Disk full.' }, { status: 500 }) : undefined))
    open()
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0NEW' } })
    fireEvent.click(screen.getByRole('button', { name: 'Next: Modem' }))
    expect(await screen.findByText(/Your progress wasn't saved on the hotspot/)).toBeInTheDocument()
  })

  it('starts again from the settings in use from System, and drops ?again', async () => {
    demoResponse('PUT', DRAFT, 0, JSON.stringify({ version: 1, step: 'review', config: {} }))
    open('/setup?again')
    expect(await stepHeading('Station')).toBeInTheDocument()
    expect(window.location.search).toBe('')
    expect(calls.some((c) => c.path === DRAFT && c.method === 'DELETE')).toBe(true)
    expect(screen.getByLabelText('Callsign')).toHaveValue('N0CALL')
  })

  it('drops the changes not yet applied on Run setup again, and saves none of them back', async () => {
    open()
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0NEW' } })
    // System's *Run setup again*, in the same tab: the editor still holds the change.
    cleanup()
    act(() => window.history.replaceState(null, '', '/'))
    open('/setup?again')
    expect(await stepHeading('Station')).toBeInTheDocument()
    expect(await screen.findByLabelText('Callsign')).toHaveValue('N0CALL')
    await settle(SAVE_DELAY_MS)
    const writes = calls.filter((c) => c.path === DRAFT && c.method !== 'GET').map((c) => c.method)
    expect(writes).toEqual(['DELETE'])
    expect(await demoResponse('GET', DRAFT).json()).toBeNull()
  })

  it('asks again for a password the saved progress doesn’t keep, marking none as set (decision 96)', async () => {
    // A password typed on step 3, then a reload: the hotspot (here the demo,
    // as setup_draft.rs does) stores the progress without it.
    const config = parseToml(DEMO_CONFIG)
    const bm = (config.dmr as Doc).networks as Doc[]
    bm[0]!.password = 'typed-before'
    expect(demoResponse('PUT', DRAFT, 0, JSON.stringify({ version: 1, step: 'network', config })).status).toBe(204)
    open()
    expect(await stepHeading('Modes and networks')).toBeInTheDocument()
    expect(screen.getByText(/Its saved progress keeps no passwords: if you typed one here before, type it again/)).toBeInTheDocument()
    expect(screen.queryByText(/Passwords are kept on this page only/)).toBeNull()
    const password = screen.getByLabelText('Password')
    expect(password).toHaveValue('')
    expect(password).toHaveAccessibleDescription(/Not set/)
    expect(screen.queryByText('Saved (hidden)')).toBeNull()
    expect(screen.queryByText('New, saved when you apply')).toBeNull()
    // Typed again, it is kept on the page and never sent with the progress.
    fireEvent.change(password, { target: { value: 'typed-again' } })
    expect(password).toHaveAccessibleDescription(/New, saved when you apply/)
    await settle(SAVE_DELAY_MS)
    const put = calls.filter((c) => c.path === DRAFT && c.method === 'PUT').at(-1)!
    expect(put.body).not.toContain('typed-again')
    expect(JSON.stringify(await demoResponse('GET', DRAFT).json())).not.toContain('typed-again')
  })

  it('never sends a typed password with the progress, keeping the saved one’s placeholder', async () => {
    const lastPut = () =>
      JSON.parse(calls.filter((c) => c.path === DRAFT && c.method === 'PUT').at(-1)!.body!) as { config: Doc }
    const bm = (d: { config: Doc }) => ((d.config.dmr as Doc).networks as Doc[])[0]!
    open()
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0NEW' } })
    await settle(SAVE_DELAY_MS)
    // The saved password stays the placeholder that keeps it.
    expect(bm(lastPut()).password).toBe('********')
    fireEvent.click(steps().getByRole('button', { name: /Modes and networks/ }))
    expect(await stepHeading('Modes and networks')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: 'Change' })[0]!)
    const password = screen.getByLabelText('Password')
    fireEvent.change(password, { target: { value: 'typed-here' } })
    await settle(SAVE_DELAY_MS)
    const put = calls.filter((c) => c.path === DRAFT && c.method === 'PUT').at(-1)!
    expect(put.body).not.toContain('typed-here')
    expect(bm(lastPut()).password).toBeUndefined()
    expect(bm(lastPut()).name).toBe('BM')
    // On the page, the typed one is still there to apply.
    expect(password).toHaveValue('typed-here')
  })

  it('shows why the settings could not be loaded', async () => {
    serve((_, path) => (path === '/api/v1/config/schema' ? new Response('no', { status: 500 }) : undefined))
    open()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
  })
})

describe('setup review and apply', () => {
  it('applies every setting at once, then drops the saved progress', async () => {
    open()
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0NEW' } })
    fireEvent.click(steps().getByRole('button', { name: /Review and apply/ }))
    await settle()
    expect(screen.getByText('What changes')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await settle()
    expect(await screen.findByText(/^Applied/)).toBeInTheDocument()
    expect(calls.filter((c) => c.method === 'PUT' && c.path === '/api/v1/config')).toHaveLength(1)
    await waitFor(() => expect(calls.some((c) => c.path === DRAFT && c.method === 'DELETE')).toBe(true))
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(window.location.pathname).toBe('/')
  })

  it('keeps the progress dropped after the apply when a save on its way lands late', async () => {
    // The autosave is held until the apply has succeeded.
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    let first = true
    serve((m, path, body) => {
      if (m !== 'PUT' || path !== DRAFT || !first) return undefined
      first = false
      return held.then(() => demoResponse(m, path, 0, body))
    })
    open()
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0NEW' } })
    await settle(SAVE_DELAY_MS)
    fireEvent.click(steps().getByRole('button', { name: /Review and apply/ }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(await screen.findByText(/^Applied/)).toBeInTheDocument()
    await act(async () => release())
    await settle()
    await waitFor(() => expect(calls.some((c) => c.path === DRAFT && c.method === 'DELETE')).toBe(true))
    await settle()
    const writes = calls.filter((c) => c.path === DRAFT && c.method !== 'GET').map((c) => c.method)
    expect(writes.at(-1)).toBe('DELETE')
    expect(await demoResponse('GET', DRAFT).json()).toBeNull()
  })

  it('lists the mistakes and sends each back to its step', async () => {
    open()
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'bad call' } })
    fireEvent.click(screen.getByRole('button', { name: 'Next: Modem' }))
    fireEvent.click(steps().getByRole('button', { name: /Review and apply/ }))
    await settle()
    expect(steps().getByRole('button', { name: /Station/ })).toHaveTextContent('1 mistake')
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Fix on Station' }))
    expect(await stepHeading('Station')).toHaveFocus()
    const box = screen.getByRole('alert')
    expect(box).toHaveTextContent('This step has a mistake to fix before you can apply:')
    expect(box).toHaveTextContent(/Callsign: Must be 3 to 8/i)
    // The field names its mistake too, at once.
    expect(screen.getByLabelText('Callsign')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Callsign')).toHaveAccessibleDescription(/must be 3 to 8/i)
    // Already on the step: no way there in its own list.
    expect(within(box).queryByRole('button')).toBeNull()
    // Enter in a field submits nothing: the review applies.
    expect(fireEvent.submit(screen.getByLabelText('Callsign').closest('form')!)).toBe(false)
  })

  it('links a mistake no step shows to Settings', async () => {
    serve((m, path) =>
      m === 'POST' && path === '/api/v1/config/validate'
        ? Response.json({ valid: false, errors: [{ path: 'mqtt.host', kind: 'missing_key', message: 'must not be empty' }, { path: '', kind: 'syntax', message: 'Broken.' }] }, { status: 422 })
        : undefined,
    )
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Next: Modem' }))
    fireEvent.click(steps().getByRole('button', { name: /Review and apply/ }))
    await settle()
    expect(screen.getAllByRole('link', { name: 'Fix in Settings' })[0]).toHaveAttribute('href', '/settings')
  })

  it('goes back to the step with the mistake when the hotspot refuses the apply', async () => {
    serve((m, path) =>
      m === 'PUT' && path === '/api/v1/config'
        ? Response.json({ applied: false, errors: [{ path: 'rf.tx_frequency_hz', kind: 'invalid_value', message: 'is not allowed here' }] }, { status: 422 })
        : undefined,
    )
    open()
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0NEW' } })
    fireEvent.click(steps().getByRole('button', { name: /Review and apply/ }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(await stepHeading('Modem')).toHaveFocus()
    expect(screen.getByRole('alert')).toHaveTextContent(/is not allowed here/)
    // Back on the review without a change: the mistake, and no *Apply*.
    fireEvent.click(screen.getByRole('button', { name: 'Next: Modes and networks' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review and apply' }))
    expect(await stepHeading('Review and apply')).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Fix on Modem' }))
    expect(await stepHeading('Modem')).toHaveFocus()
  })

  it('keeps the review and Apply when the apply fails with no mistake', async () => {
    serve((m, path) =>
      m === 'PUT' && path === '/api/v1/config' ? Response.json({ error: 'Disk full.' }, { status: 500 }) : undefined,
    )
    open()
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0NEW' } })
    fireEvent.click(steps().getByRole('button', { name: /Review and apply/ }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await settle()
    expect(screen.getByText('What changes')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Apply' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Fix in Settings' })).toBeNull()
  })

  it('lists a refused setting no step shows on the review, with no Apply', async () => {
    serve((m, path) =>
      m === 'PUT' && path === '/api/v1/config'
        ? Response.json(
            { applied: false, errors: [{ path: 'mqtt.host', kind: 'invalid_value', message: 'is not reachable' }] },
            { status: 422 },
          )
        : undefined,
    )
    open()
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0NEW' } })
    fireEvent.click(steps().getByRole('button', { name: /Review and apply/ }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(await screen.findByRole('link', { name: 'Fix in Settings' })).toHaveAttribute('href', '/settings')
    expect(screen.getByText(/is not reachable/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull()
    // And so when coming back to it.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Next: Review and apply' }))
    expect(await screen.findByRole('link', { name: 'Fix in Settings' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull()
  })
})
