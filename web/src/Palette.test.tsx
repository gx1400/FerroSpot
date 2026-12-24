// Command palette: matching, keyboard, focus trap (docs/ux.md, "Navigation").
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import { authState, resetAuth } from './auth/session.ts'
import { nextFocus } from './dialog.ts'
import type { Call } from './feed.ts'
import { callsignItems, filterItems, isPaletteKey, paletteItems, score, STATIC_ITEMS } from './palette.ts'

class FakeEventSource {
  static last: FakeEventSource | undefined
  readonly listeners = new Map<string, ((ev: Event) => void)[]>()
  constructor() {
    FakeEventSource.last = this
  }
  addEventListener(type: string, fn: (ev: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {}
  emit(data: unknown) {
    const ev = new MessageEvent('snapshot', { data: JSON.stringify({ status: data }) })
    act(() => this.listeners.get('snapshot')?.forEach((fn) => fn(ev)))
  }
}

const call = (from: string, mode = 'DMR'): Call => ({
  mode,
  source: 'network',
  from,
  to: 'TG 91',
  started: new Date().toISOString(),
  duration_s: 3,
  state: 'end',
})

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => {})),
  )
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('palette matching', () => {
  it('scores prefix > word start > substring > letters in order', () => {
    expect(score('sta', 'Station')).toBe(4)
    expect(score('files', 'Host files')).toBe(3)
    expect(score('ost', 'Host files')).toBe(2)
    expect(score('hf', 'Host files')).toBe(1)
    expect(score('xyz', 'Host files')).toBe(0)
    expect(score('  ', 'Anything')).toBe(1)
  })

  it('lists places to go when empty, and finds settings pages, sections and old names', () => {
    const empty = filterItems(STATIC_ITEMS, '')
    expect(empty.map((i) => i.label).slice(0, 5)).toEqual(['Dashboard', 'Activity', 'Networks', 'System', 'Settings'])
    expect(filterItems(STATIC_ITEMS, 'mqtt')[0]).toMatchObject({ label: 'MQTT', to: '/settings/mqtt' })
    expect(filterItems(STATIC_ITEMS, 'links')[0]).toMatchObject({ label: 'Networks', to: '/networks' })
    expect(filterItems(STATIC_ITEMS, 'config')[0]).toMatchObject({ label: 'Settings' })
    // The logins page is *Network logins* (#445); its old name still finds it,
    // after the top-level Networks page.
    expect(filterItems(STATIC_ITEMS, 'network logins')[0]).toMatchObject({ label: 'Network logins', hint: 'Settings', to: '/settings/networks' })
    expect(filterItems(STATIC_ITEMS, 'networks').map((i) => i.label).slice(0, 2)).toEqual(['Networks', 'Network logins'])
    // Long keyword text matches whole words only, not letter by letter.
    expect(filterItems(STATIC_ITEMS, 'qzx')).toEqual([])
  })

  it('offers callsigns from the activity once, newest first, only when typing', () => {
    const items = callsignItems([call('N0CALL'), call('K0DEMO', 'YSF'), call('N0CALL')])
    expect(items.map((i) => i.label)).toEqual(['N0CALL', 'K0DEMO'])
    expect(items[1]).toMatchObject({ hint: 'YSF · TG 91', to: '/activity?call=K0DEMO' })
    expect(filterItems(items, '')).toEqual([])
    expect(filterItems(items, 'k0d').map((i) => i.label)).toEqual(['K0DEMO'])
  })

  it('knows the shortcut: Ctrl+K or Cmd+K', () => {
    expect(isPaletteKey({ key: 'k', ctrlKey: true, metaKey: false })).toBe(true)
    expect(isPaletteKey({ key: 'K', ctrlKey: false, metaKey: true })).toBe(true)
    expect(isPaletteKey({ key: 'k', ctrlKey: false, metaKey: false })).toBe(false)
    expect(isPaletteKey({ key: 'j', ctrlKey: true, metaKey: false })).toBe(false)
  })

  it('wraps Tab focus inside a dialog', () => {
    expect(nextFocus([], null, false)).toBeUndefined()
    expect(nextFocus(['a', 'b', 'c'], 'c', false)).toBe('a')
    expect(nextFocus(['a', 'b', 'c'], 'a', true)).toBe('c')
    expect(nextFocus(['a', 'b', 'c'], null, false)).toBe('a')
    expect(nextFocus(['a', 'b', 'c'], null, true)).toBe('c')
    expect(nextFocus(['a', 'b', 'c'], 'a', false)).toBe('b')
  })
})

describe('palette', () => {
  const openWithKeys = () => fireEvent.keyDown(document, { key: 'k', ctrlKey: true })
  const input = () => screen.getByRole('combobox', { name: 'Search pages, settings and callsigns' })

  it('opens with Ctrl+K as a labelled modal dialog with a listbox, and closes with Escape', () => {
    render(<App />)
    const search = screen.getByRole('button', { name: 'Search, Ctrl K' })
    search.focus()
    openWithKeys()
    const dialog = screen.getByRole('dialog', { name: 'Command palette' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(input()).toHaveFocus()
    const list = within(dialog).getByRole('listbox')
    expect(input()).toHaveAttribute('aria-controls', list.id)
    const options = within(list).getAllByRole('option')
    expect(options[0]).toHaveAttribute('aria-selected', 'true')
    expect(input()).toHaveAttribute('aria-activedescendant', options[0]!.id)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(search).toHaveFocus()
  })

  it('opens from the status bar button and toggles with the shortcut', () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Search, Ctrl K' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    openWithKeys()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('filters as you type, moves with the arrows and goes with Enter', async () => {
    render(<App />)
    openWithKeys()
    fireEvent.change(input(), { target: { value: 'sys' } })
    const options = () => screen.getAllByRole('option')
    expect(options()[0]).toHaveTextContent('System')
    fireEvent.keyDown(input(), { key: 'ArrowUp' })
    const last = options()[options().length - 1]
    expect(last).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    expect(options()[0]).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(window.location.pathname).toBe('/system')
    // The System page is its own chunk (#126): its heading takes focus once drawn.
    const heading = await screen.findByRole('heading', { level: 1, name: 'System' })
    await waitFor(() => expect(heading).toHaveFocus())
  })

  it('finds a callsign heard in the activity', () => {
    render(<App />)
    FakeEventSource.last?.emit({ connected: true, services: {}, last_heard: [call('K0DEMO')] })
    openWithKeys()
    fireEvent.change(input(), { target: { value: 'K0DE' } })
    fireEvent.click(screen.getByRole('option', { name: /K0DEMO/ }))
    expect(window.location.pathname).toBe('/activity')
    expect(window.location.search).toBe('?call=K0DEMO')
  })

  it('offers planned actions and pages not built only in the demo (#575)', () => {
    render(<App />)
    openWithKeys()
    fireEvent.change(input(), { target: { value: 'restart' } })
    expect(screen.queryByRole('option', { name: /Restart a service/ })).toBeNull()
    for (const id of ['act-link', 'act-restart', 'settings-profiles', 'settings-advanced']) {
      expect(STATIC_ITEMS.some((i) => i.id === id), id).toBe(false)
    }
    expect(STATIC_ITEMS.every((i) => !/soon/i.test(i.hint))).toBe(true)
    // The demo keeps them, the planned actions disabled.
    const demo = paletteItems(true)
    expect(demo.find((i) => i.id === 'act-restart')).toMatchObject({ hint: 'Coming soon' })
    expect(demo.find((i) => i.id === 'act-restart')?.to).toBeUndefined()
    expect(demo.map((i) => i.id)).toEqual(expect.arrayContaining(['settings-profiles', 'settings-advanced']))
    expect(STATIC_ITEMS.map((i) => i.id)).toContain('go-simple')
  })

  it('signs out from the palette (#10)', async () => {
    resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
    render(<App />)
    openWithKeys()
    fireEvent.change(input(), { target: { value: 'sign out' } })
    const action = screen.getByRole('option', { name: /Sign out/ })
    expect(action).not.toHaveAttribute('aria-disabled')
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))),
    )
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(authState().status).toBe('signed-out'))
    resetAuth()
  })

  it('says when nothing matches; the pointer selects; the backdrop closes', () => {
    render(<App />)
    openWithKeys()
    fireEvent.change(input(), { target: { value: 'zzzzqq' } })
    expect(screen.getByText('No matches.')).toBeInTheDocument()
    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(input()).not.toHaveAttribute('aria-activedescendant')
    fireEvent.change(input(), { target: { value: '' } })
    const second = screen.getAllByRole('option')[1]!
    fireEvent.mouseMove(second)
    expect(second).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(input(), { key: 'a' })
    fireEvent.click(screen.getByRole('dialog'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('dialog').parentElement as HTMLElement)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('traps Tab inside the dialog', () => {
    render(<App />)
    openWithKeys()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(input()).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(input()).toHaveFocus()
  })
})
