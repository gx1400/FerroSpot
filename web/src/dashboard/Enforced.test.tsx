// An enforced default layout (#426 part B6c, `[dashboard]
// disable_user_layouts`, docs/ux.md "Enforced layout"): the note and Export
// for anyone but an admin; for an admin, editing the default itself.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import { resetAuth } from '../auth/session.ts'
import { defaultFault, resetLayoutSync } from './layoutSync.ts'

class FakeEventSource {
  addEventListener() {}
  close() {}
}

const DEFAULT = { version: 2, desktop: { items: [{ id: 'radio', x: 0, y: 0, w: 6, h: 18 }], hidden: [] } }

/** The hotspot: the default enforced (or not), `def` its default. */
function hotspot(enforced: boolean, def: unknown = DEFAULT) {
  const f = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/v1/layout/policy') return Promise.resolve(Response.json({ user_layouts_disabled: enforced }))
    if (url === '/api/v1/layout/default/source') return Promise.resolve(Response.json({ source: 'here', path: null, problem: null }))
    if (url === '/api/v1/layout/default' && init?.method) return Promise.resolve(new Response(null, { status: 204 }))
    if (url === '/api/v1/layout/default') return Promise.resolve(Response.json(def))
    if (url === '/api/v1/me/layout') return Promise.resolve(Response.json(null))
    return Promise.resolve(new Response('not found', { status: 404 }))
  })
  vi.stubGlobal('fetch', f)
  return f
}

const toolbar = () => within(document.querySelector<HTMLElement>('.dash-toolbar')!)

async function show(role: 'admin' | 'viewer' | 'operator') {
  resetAuth(role === 'viewer' ? { status: 'viewer' } : { status: 'signed-in', user: { username: 'op', role }, csrf: 'tok' })
  render(<App />)
  await act(async () => {})
}

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
  resetLayoutSync()
  resetAuth()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('an enforced default layout (#426 part B6c)', () => {
  /** The hotspot with `/layout/policy` held until `answer` is called. */
  function heldPolicy(enforced: boolean) {
    const f = hotspot(enforced)
    let answer = () => {}
    const real = f.getMockImplementation()!
    f.mockImplementation((url: string, init?: RequestInit) => {
      if (url !== '/api/v1/layout/policy') return real(url, init)
      return new Promise<Response>((resolve) => {
        answer = () => resolve(Response.json({ user_layouts_disabled: enforced }))
      })
    })
    return { answer: () => act(async () => answer()) }
  }

  for (const enforced of [false, true]) {
    it(`keeps Edit layout's place empty until the policy answers, then shows ${enforced ? 'the note' : 'the button'} (#846)`, async () => {
      const policy = heldPolicy(enforced)
      await show('viewer')
      // Not known yet: neither the button nor the note, an empty box of
      // the button's size that is hidden from assistive technology.
      expect(toolbar().queryByRole('button', { name: 'Edit layout' })).toBeNull()
      expect(document.querySelector('.dash-toolbar')).not.toHaveTextContent('set by its owner')
      const pending = toolbar().getByTestId('edit-layout-pending')
      expect(pending).toHaveClass('icon-button', 'dash-edit-pending')
      expect(pending).toHaveAttribute('aria-hidden', 'true')
      expect(pending).toBeEmptyDOMElement()
      await policy.answer()
      expect(toolbar().queryByTestId('edit-layout-pending')).toBeNull()
      if (enforced) {
        expect(toolbar().queryByRole('button', { name: 'Edit layout' })).toBeNull()
        expect(toolbar().getByText("This hotspot's layout is set by its owner.")).toBeInTheDocument()
      } else {
        expect(toolbar().getByRole('button', { name: 'Edit layout' })).toBeInTheDocument()
      }
    })
  }

  it('counts an unanswered policy request as not enforced, so Edit layout comes back (#846)', async () => {
    const f = hotspot(false)
    const real = f.getMockImplementation()!
    f.mockImplementation((url: string, init?: RequestInit) => (url === '/api/v1/layout/policy' ? Promise.reject(new TypeError('offline')) : real(url, init)))
    await show('viewer')
    expect(toolbar().getByRole('button', { name: 'Edit layout' })).toBeInTheDocument()
    expect(toolbar().queryByTestId('edit-layout-pending')).toBeNull()
  })

  it('shows nothing new while the key is off', async () => {
    hotspot(false)
    await show('viewer')
    expect(toolbar().getByRole('button', { name: 'Edit layout' })).toBeInTheDocument()
    expect(document.querySelector('.dash-toolbar')).not.toHaveTextContent('set by its owner')
  })

  for (const role of ['viewer', 'operator'] as const) {
    it(`gives a ${role} the note and Export in place of Edit layout`, async () => {
      const f = hotspot(true)
      await show(role)
      expect(toolbar().queryByRole('button', { name: 'Edit layout' })).toBeNull()
      const note = toolbar().getByText("This hotspot's layout is set by its owner.")
      expect(note.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
      expect(note).not.toHaveAttribute('role')
      const exp = toolbar().getByRole('button', { name: 'Export layout' })
      expect(exp).toHaveTextContent(/^Export$/)
      // Export writes the station default.
      const created: Blob[] = []
      vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
        created.push(b as Blob)
        return 'blob:x'
      })
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      await act(async () => {
        fireEvent.click(exp)
      })
      expect(click).toHaveBeenCalledOnce()
      expect(JSON.parse(await created[0]!.text()).layout.desktop).toEqual(DEFAULT.desktop)
      // Offline, the layout on screen is the file.
      f.mockImplementation(() => Promise.reject(new TypeError('offline')))
      await act(async () => {
        fireEvent.click(exp)
      })
      expect(created).toHaveLength(2)
    })
  }

  it('lets an admin edit the default: its note, no Reset layout, Import into the default', async () => {
    const f = hotspot(true)
    await show('admin')
    fireEvent.click(toolbar().getByRole('button', { name: 'Edit layout' }))
    // jsdom's window is a narrow desktop one: the note says so, in place of
    // the narrow-window note.
    expect(toolbar().getByText("You're editing the hotspot's layout for narrow windows. Everyone sees your changes.")).toBeInTheDocument()
    expect(document.querySelector('.dash-toolbar')).not.toHaveTextContent('Wider windows keep their own')
    expect(toolbar().queryByRole('button', { name: 'Reset layout' })).toBeNull()
    fireEvent.click(toolbar().getByRole('button', { name: 'Layout options' }))
    await act(async () => {})
    const box = screen.getByRole('dialog', { name: 'Layout options' })
    expect(within(box).queryByRole('heading', { name: 'Your layout' })).toBeNull()
    expect(within(box).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Export the default',
      'Import into the default…',
      'Reset the default…',
    ])
    // An import goes to the default, said as everyone's.
    fireEvent.click(within(box).getByRole('button', { name: 'Import into the default…' }))
    const file = new File([JSON.stringify({ kind: 'ferrospot-layout', layout: DEFAULT })], 'x.json', { type: 'application/json' })
    await act(async () => {
      fireEvent.change(screen.getByTestId('layout-import'), { target: { files: [file] } })
    })
    expect(toolbar().getByRole('button', { name: 'Undo import' }).parentElement).toHaveTextContent('Layout imported. Everyone sees it.')
    expect(toolbar().getByRole('status')).toHaveTextContent('Layout imported. Everyone sees it.')
    // A failed save of the default says so.
    act(() => defaultFault.set({ outcome: 'failed', n: 1 }))
    expect(toolbar().getByRole('alert')).toHaveTextContent("The hotspot didn't save the default. Try again.")
    // A reset shows the default it went back to.
    fireEvent.click(toolbar().getByRole('button', { name: 'Layout options' }))
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Reset the default…' }))
    await act(async () => {
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Reset the default' }))
    })
    expect(f.mock.calls.some(([url, init]) => url === '/api/v1/layout/default' && init?.method === 'DELETE')).toBe(true)
    expect(f.mock.calls.some(([url, init]) => url === '/api/v1/me/layout' && init?.method === 'PUT')).toBe(false)
  })
})
