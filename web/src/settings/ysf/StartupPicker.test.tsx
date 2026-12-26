// The YSF startup picker (#353) on Settings → Network logins, against the demo's
// config API and a reflector list: keyboard, free text, the stored value and
// the host-file line.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../../auth/session.ts'
import { demoConfigResponse, resetDemoConfig } from '../../demo/config.ts'
import { demoReflectors } from '../../demo/reflectors.ts'
import { PERIOD_S, snapshotAt } from '../../demo/scenario.ts'
import Settings from '../Settings.tsx'
import { CHECK_DELAY_MS, editor, resetEditor } from '../store.ts'
import { getIn } from '../model.ts'
import { REFLECTORS_PATH, resetReflectors } from './reflectors.ts'

class InertEventSource {
  addEventListener() {}
  close() {}
}

const NOW = Date.parse('2026-12-20T12:00:00Z')
let calls: { method: string; url: string; body?: string }[]
let reflectors: () => Response

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } })

function idle(): number {
  for (let s = 0; s < PERIOD_S; s++) if (!snapshotAt(s * 1000).last_heard.some((c) => c.state === 'start')) return s * 1000
  throw new Error('no idle moment')
}

beforeEach(() => {
  calls = []
  reflectors = () => json(demoReflectors(NOW))
  resetDemoConfig()
  resetEditor()
  resetReflectors()
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  vi.stubGlobal('EventSource', InertEventSource)
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  const at = idle()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, 'http://localhost')
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? init.body : undefined
      calls.push({ method, url: url.pathname + url.search, body })
      if (url.pathname === REFLECTORS_PATH) return reflectors()
      const r = await demoConfigResponse(method, url, body, () => at, init?.signal ?? undefined)
      return r ?? new Promise<Response>(() => {})
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, CHECK_DELAY_MS + 20))
  })
}

async function open() {
  render(<Settings page="networks" />)
  const box = await screen.findByRole('combobox', { name: 'Startup reflector' })
  await screen.findByText(/8 YSF reflectors and 6 FCS rooms, list updated 2 d ago\./)
  return box
}

const startup = () => getIn(editor.get().draft, ['ysf', 'startup'])
const listbox = () => screen.getByRole('listbox', { name: 'Reflectors and rooms' })
/** The picker's own status line; the page's (i) tips are live regions too. */
const pickerStatus = () => {
  const own = screen.getAllByRole('status').filter((s) => !s.classList.contains('toggletip-live') && !s.closest('.cfg-login'))
  expect(own).toHaveLength(1)
  return own[0]
}
const activeOption = (box: HTMLElement) => document.getElementById(box.getAttribute('aria-activedescendant') ?? '')

describe('StartupPicker', () => {
  it('shows the stored reflector with its ID and description, and the list\'s age', async () => {
    const box = await open()
    expect(box).toHaveValue('DEMO-REFLECTOR')
    expect(box).toHaveAttribute('aria-expanded', 'false')
    expect(box).toHaveAttribute('aria-autocomplete', 'list')
    expect(screen.getByText('YSF reflector 12345 · FerroSpot demo (made up)')).toBeInTheDocument()
    expect(box).toHaveAccessibleDescription(/YSF reflector 12345 .* Search by name, ID or place, or type one that isn't listed\. .* list updated 2 d ago/)
    expect(screen.queryByText(/Not in the host file/)).not.toBeInTheDocument()
    expect(calls.filter((c) => c.url === REFLECTORS_PATH)).toHaveLength(1)
  })

  it('filters as you type, picks with the arrows and Enter, and stores the gateway\'s name', async () => {
    const box = await open()
    fireEvent.change(box, { target: { value: 'kansas' } })
    expect(box).toHaveAttribute('aria-expanded', 'true')
    const lb = listbox()
    expect(within(lb).getByRole('group', { name: 'YSF reflectors' })).toBeInTheDocument()
    expect(within(lb).queryByRole('group', { name: 'FCS rooms' })).not.toBeInTheDocument()
    // What was typed, then the match.
    const opts = within(lb).getAllByRole('option')
    expect(opts.map((o) => o.textContent)).toEqual(['Use “kansas” as typed', 'US-KCWide 32453 · Kansas City Wide'])
    expect(pickerStatus()).toHaveTextContent('1 match')
    expect(box).not.toHaveAttribute('aria-activedescendant')
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    expect(activeOption(box)).toHaveTextContent('US-KCWide')
    expect(activeOption(box)).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(box, { key: 'ArrowUp' })
    expect(activeOption(box)).toHaveTextContent('Use “kansas”')
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(startup()).toBe('US-KCWide')
    expect(box).toHaveValue('US-KCWide')
    expect(box).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByText('YSF reflector 32453 · Kansas City Wide')).toBeInTheDocument()

    // The round trip: the apply sends exactly that.
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    expect(within(sheet).getByText('DEMO-REFLECTOR → US-KCWide')).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }))
    await within(sheet).findByText(/Applied\./)
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.body).toMatch(/\[ysf\][^[]*startup = "US-KCWide"/)
  })

  it('lists None first, YSF then FCS, and None clears the startup', async () => {
    const box = await open()
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    const lb = listbox()
    const groups = within(lb).getAllByRole('group')
    expect(groups.map((g) => g.getAttribute('aria-labelledby') && document.getElementById(g.getAttribute('aria-labelledby')!)?.textContent)).toEqual([
      'YSF reflectors',
      'FCS rooms',
    ])
    // The value stays in the box while the list is browsed.
    expect(box).toHaveValue('DEMO-REFLECTOR')
    expect(activeOption(box)).toHaveTextContent('None (stay unlinked)')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(startup()).toBeUndefined()
    expect(box).toHaveValue('')
  })

  it('picks an FCS room by its room', async () => {
    const box = await open()
    fireEvent.change(box, { target: { value: 'room 90' } })
    const room = within(listbox()).getByRole('option', { name: /FCS00290/ })
    expect(room).toHaveTextContent('FCS00290 FCS002 · Room 90')
    fireEvent.click(room)
    expect(startup()).toBe('FCS00290')
    expect(screen.getByText('FCS room on FCS002 · Room 90')).toBeInTheDocument()
  })

  it('keeps a reflector the list doesn\'t have, typed or already saved', async () => {
    const box = await open()
    fireEvent.change(box, { target: { value: 'XX-Private' } })
    expect(pickerStatus()).toHaveTextContent('No reflector or room matches. Press Enter to use what you typed.')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(startup()).toBe('XX-Private')
    expect(screen.getByText(/Not in the host file\. It is kept as typed/)).toBeInTheDocument()
    expect(box).toHaveAccessibleDescription(/Not in the host file/)

    // Leaving the field keeps what was typed too.
    fireEvent.change(box, { target: { value: '  US-Other ' } })
    fireEvent.blur(box)
    expect(startup()).toBe('US-Other')
    // An emptied field is no startup.
    fireEvent.change(box, { target: { value: '' } })
    fireEvent.blur(box)
    expect(startup()).toBeUndefined()
  })

  it('closes on Escape, and a second Escape puts the value back', async () => {
    const box = await open()
    fireEvent.change(box, { target: { value: 'ger' } })
    expect(box).toHaveAttribute('aria-expanded', 'true')
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(box).toHaveAttribute('aria-expanded', 'false')
    expect(box).toHaveValue('ger')
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(box).toHaveValue('DEMO-REFLECTOR')
    // Nothing changed: leaving keeps the stored value.
    fireEvent.blur(box)
    expect(startup()).toBe('DEMO-REFLECTOR')
    // Enter with nothing typed and the list closed does nothing.
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(startup()).toBe('DEMO-REFLECTOR')
    fireEvent.keyDown(box, { key: 'Escape' })
  })

  it('opens from the end with ArrowUp, without moving with Alt, and from its button', async () => {
    const box = await open()
    fireEvent.keyDown(box, { key: 'ArrowUp' })
    expect(activeOption(box)).toHaveTextContent('FCS00420')
    fireEvent.keyDown(box, { key: 'Escape' })
    fireEvent.keyDown(box, { key: 'ArrowDown', altKey: true })
    expect(box).toHaveAttribute('aria-expanded', 'true')
    expect(box).not.toHaveAttribute('aria-activedescendant')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(startup()).toBe('DEMO-REFLECTOR')
    fireEvent.keyDown(box, { key: 'Escape' })
    const toggle = screen.getByRole('button', { name: 'Show reflectors' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.mouseDown(toggle)
    fireEvent.click(toggle)
    expect(box).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const kc = within(listbox()).getByRole('option', { name: /US-KCWide/ })
    fireEvent.mouseMove(kc)
    expect(kc).toHaveAttribute('aria-selected', 'true')
    fireEvent.mouseDown(kc)
    fireEvent.click(toggle)
    expect(box).toHaveAttribute('aria-expanded', 'false')
  })

  it('says how many it shows when the list is capped', async () => {
    const many = {
      ysf: { state: 'ok', generated_at: '2026-12-19T00:00:00Z', entries: Array.from({ length: 900 }, (_, i) => [String(i), `US-R${i}`, '']) },
      fcs: { state: 'ok', entries: Array.from({ length: 3001 }, (_, i) => [`FCS${String(i).padStart(5, '0')}`, `Room ${i}`]) },
    }
    reflectors = () => json(many)
    render(<Settings page="networks" />)
    const box = await screen.findByRole('combobox', { name: 'Startup reflector' })
    await screen.findByText(/900 YSF reflectors and 3,001 FCS rooms/)
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    expect(within(listbox()).getAllByRole('option')).toHaveLength(81)
    expect(pickerStatus()).toHaveTextContent('Showing 80 of 3,901 matches. Type more to narrow them.')
  })

  it('says when the YSF list is missing, broken or old, with a link to Host files', async () => {
    reflectors = () => json({ ysf: { state: 'missing', entries: [] }, fcs: { state: 'ok', entries: [['FCS00290', 'Room 90']] } })
    const first = render(<Settings page="networks" />)
    const line = await screen.findByText(/isn't on the hotspot yet, so only FCS rooms are listed/)
    expect(within(line.parentElement!).getByRole('link', { name: 'Open Host files' })).toHaveAttribute('href', '/settings/hostfiles')
    // Nothing to compare with: the value is marked, and kept.
    expect(screen.getByText(/Not in the host file/)).toBeInTheDocument()
    first.unmount()

    resetReflectors()
    reflectors = () => json({ ysf: { state: 'unreadable', entries: [] }, fcs: { state: 'missing', entries: [] } })
    const second = render(<Settings page="networks" />)
    expect(await screen.findByText(/can't be read, so only FCS rooms are listed/)).toBeInTheDocument()
    second.unmount()

    resetReflectors()
    reflectors = () => json({ ysf: { state: 'ok', generated_at: '2026-10-01T00:00:00Z', entries: [['12345', 'DEMO-REFLECTOR', '']] }, fcs: { state: 'ok', entries: [] } })
    const third = render(<Settings page="networks" />)
    expect(await screen.findByText('The reflector list is 80 days old, so new reflectors may be missing.')).toBeInTheDocument()
    third.unmount()

    resetReflectors()
    reflectors = () => json({ ysf: { state: 'ok', entries: [['12345', 'DEMO-REFLECTOR', '']] }, fcs: { state: 'ok', entries: [] } })
    render(<Settings page="networks" />)
    expect(await screen.findByText('1 YSF reflector and 0 FCS rooms from the host files.')).toBeInTheDocument()
  })

  it('still takes a typed reflector when the list does not load, and tries again', async () => {
    reflectors = () => new Response('', { status: 503 })
    render(<Settings page="networks" />)
    const box = await screen.findByRole('combobox', { name: 'Startup reflector' })
    expect(await screen.findByText(/^The reflector list didn't load: The hotspot is starting up or shutting down\. Wait a minute, then try again\. You can still type a reflector\./)).toBeInTheDocument()
    fireEvent.change(box, { target: { value: 'US-KCWide' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(startup()).toBe('US-KCWide')
    reflectors = () => json(demoReflectors(NOW))
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getByText('YSF reflector 32453 · Kansas City Wide')).toBeInTheDocument())
  })

  it('shows the hotspot\'s verdict at the field once it is left', async () => {
    const box = await open()
    fireEvent.change(box, { target: { value: 'FCS12' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    fireEvent.blur(box)
    editor.set({ ...editor.get(), errors: [{ path: 'ysf.startup', kind: 'invalid_value', message: 'must be FCS followed by 5 digits for an FCS room, e.g. FCS00290' }] })
    await waitFor(() => expect(box).toHaveAttribute('aria-invalid', 'true'))
    expect(screen.getByText(/must be FCS followed by 5 digits/)).toBeInTheDocument()
    expect(box).toHaveAccessibleDescription(/must be FCS followed by 5 digits/)
  })
})
