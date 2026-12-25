// Leaving Settings with unsaved changes (#337 part 2): an in-app move out
// of `/settings` asks first; moves between settings pages never do.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import { resetAuth } from '../auth/session.ts'
import { demoConfigResponse, resetDemoConfig } from '../demo/config.ts'
import { PERIOD_S, snapshotAt } from '../demo/scenario.ts'
import { CHECK_DELAY_MS, editor, isDirty, resetEditor } from './store.ts'

class InertEventSource {
  addEventListener() {}
  close() {}
}

let now = 0
let calls: { method: string; url: string }[]

function serve() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, 'http://localhost')
      const method = init?.method ?? 'GET'
      calls.push({ method, url: url.pathname })
      if (url.pathname.endsWith('/auth/logout')) return new Response(null, { status: 204 })
      const body = typeof init?.body === 'string' ? init.body : undefined
      const r = await demoConfigResponse(method, url, body, () => now, init?.signal ?? undefined)
      return r ?? new Promise<Response>(() => {})
    }),
  )
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, CHECK_DELAY_MS + 20))
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
}

const onAirAt = (ms: number) => snapshotAt(ms).last_heard.filter((c) => c.state === 'start').map((c) => c.mode)
function moment(ok: (busy: string[]) => boolean): number {
  for (let s = 0; s < PERIOD_S; s++) if (ok(onAirAt(s * 1000))) return s * 1000
  throw new Error('no such moment')
}

beforeEach(() => {
  calls = []
  now = moment((busy) => busy.length === 0)
  resetDemoConfig()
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

const main = () => screen.getByRole('navigation', { name: 'Main' })
const pages = () => screen.getByRole('navigation', { name: 'Settings pages' })

/** Station open in the shell, with the callsign changed. */
async function edited() {
  window.history.replaceState(null, '', '/settings/station')
  render(<App />)
  fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0RC' } })
  await settle()
}

describe('leaving Settings with unsaved changes (#337 part 2)', () => {
  it('asks in a dialog with three buttons, focus on Stay and review; Escape stays', async () => {
    await edited()
    const activity = within(main()).getByRole('link', { name: 'Activity' })
    activity.focus()
    fireEvent.click(activity)
    const dialog = screen.getByRole('alertdialog', { name: 'Unsaved changes' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveAccessibleDescription('1 change on Station is not applied yet.')
    expect(within(dialog).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Stay and review',
      'Leave, keep the changes',
      'Discard and leave',
    ])
    // The title, the body and the buttons: nothing else.
    expect(dialog).toHaveTextContent(/^Unsaved changes1 change on Station is not applied yet\.Stay and reviewLeave, keep the changesDiscard and leave$/)
    expect(within(dialog).getByRole('button', { name: 'Stay and review' })).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(window.location.pathname).toBe('/settings/station')
    expect(activity).toHaveFocus()
    expect(screen.getByLabelText('Callsign')).toHaveValue('N0RC')
    // Stay and review does the same.
    fireEvent.click(activity)
    fireEvent.click(screen.getByRole('button', { name: 'Stay and review' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(window.location.pathname).toBe('/settings/station')
  })

  it('leaves with the draft kept, or discards it and leaves', async () => {
    await edited()
    fireEvent.click(within(main()).getByRole('link', { name: 'Activity' }))
    fireEvent.click(screen.getByRole('button', { name: 'Leave, keep the changes' }))
    expect(window.location.pathname).toBe('/activity')
    expect(isDirty(editor.get())).toBe(true)
    // Back in Settings, the draft is there; leaving again asks again.
    fireEvent.click(within(main()).getByRole('link', { name: 'Settings' }))
    expect(await screen.findByRole('navigation', { name: 'Settings pages' })).toBeInTheDocument()
    fireEvent.click(within(main()).getByRole('link', { name: 'Networks' }))
    fireEvent.click(screen.getByRole('button', { name: 'Discard and leave' }))
    expect(window.location.pathname).toBe('/networks')
    expect(isDirty(editor.get())).toBe(false)
    expect(editor.get().draft).toEqual(editor.get().saved)
  })

  it('names every page with changes, and marks them in the list', async () => {
    window.history.replaceState(null, '', '/settings/modes')
    render(<App />)
    fireEvent.change(await screen.findByLabelText('Colour code'), { target: { value: '3' } })
    // Between settings pages it never asks.
    fireEvent.click(within(pages()).getByRole('link', { name: /^Station/ }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0RC' } })
    fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'Peoria, IL' } })
    await settle()
    const station = within(pages()).getByRole('link', { name: 'Station, 2 unsaved changes' })
    // Words in place of the summary; the comma is for screen readers only.
    expect(station.querySelector('.cfg-unsaved')).toHaveTextContent(/^2 unsaved changes$/)
    expect(station.querySelector('strong .cfg-sep')).toHaveTextContent(',')
    expect(station.querySelector('.detail')).toBeNull()
    expect(within(pages()).getByRole('link', { name: 'Modes, 1 unsaved change' })).toBeInTheDocument()
    expect(within(pages()).getByRole('link', { name: /^Radio/ })).not.toHaveAccessibleName(/unsaved/)
    fireEvent.click(within(main()).getByRole('link', { name: 'Dashboard' }))
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription('3 changes on Station and Modes are not applied yet.')
  })

  it('does not ask between settings pages, Security included, nor with no changes', async () => {
    await edited()
    fireEvent.click(within(pages()).getByRole('link', { name: /^Security/ }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(window.location.pathname).toBe('/settings/security')
    fireEvent.click(within(pages()).getByRole('link', { name: /^Station/ }))
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0CALL' } })
    await settle()
    fireEvent.click(within(main()).getByRole('link', { name: 'Activity' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(window.location.pathname).toBe('/activity')
  })

  it('does not ask while an apply waits for a call to end', async () => {
    now = moment((busy) => busy.includes('DMR'))
    window.history.replaceState(null, '', '/settings/networks')
    render(<App />)
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'BM2' } })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply when the call ends' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(editor.get().apply.state).toBe('waiting')
    fireEvent.click(within(main()).getByRole('link', { name: 'Activity' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(window.location.pathname).toBe('/activity')
  })

  it('asks for a change in a box of your own entries, like any field (#740)', async () => {
    window.history.replaceState(null, '', '/settings/hostfiles')
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'M17 reflectors' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Your own entries M17 reflectors' }), { target: { value: 'M17-ABC m17.example.org 17000' } })
    await settle()
    fireEvent.click(within(main()).getByRole('link', { name: 'Activity' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Unsaved changes' })
    expect(dialog).toHaveAccessibleDescription('1 change on Host files is not applied yet.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay and review' }))
    expect(window.location.pathname).toBe('/settings/hostfiles')
    expect(screen.getByRole('textbox', { name: 'Your own entries M17 reflectors' })).toHaveValue('M17-ABC m17.example.org 17000')
  })

  it('asks before signing out, and signs out only once left', async () => {
    await edited()
    const logouts = () => calls.filter((c) => c.url.endsWith('/auth/logout'))
    fireEvent.click(screen.getByTestId('sign-out'))
    expect(screen.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeInTheDocument()
    expect(logouts()).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Stay and review' }))
    expect(logouts()).toHaveLength(0)
    fireEvent.click(screen.getByTestId('sign-out'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Leave, keep the changes' }))
    })
    expect(logouts()).toHaveLength(1)
  })
})
