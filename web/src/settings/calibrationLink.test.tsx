// A poor parrot call's *Check the radio's calibration* (#447) opens Settings →
// Radio with focus on the Calibration heading, against the demo's config API.
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import { demoConfigResponse, resetDemoConfig } from '../demo/config.ts'
import { calibrationPath, linkedSection } from './loginLink.ts'
import Settings from './Settings.tsx'
import { resetEditor } from './store.ts'

class InertEventSource {
  addEventListener() {}
  close() {}
}

beforeEach(() => {
  resetDemoConfig()
  resetEditor()
  vi.stubGlobal('EventSource', InertEventSource)
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, 'http://localhost')
      const body = typeof init?.body === 'string' ? init.body : undefined
      const r = await demoConfigResponse(init?.method ?? 'GET', url, body, () => 0, init?.signal ?? undefined)
      return r ?? new Promise<Response>(() => {})
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetAuth()
  window.history.replaceState(null, '', '/')
})

describe('the calibration link', () => {
  it('names the Radio page and its Calibration section', () => {
    expect(calibrationPath()).toBe('/settings/radio?section=calibration')
    expect(linkedSection('?section=calibration')).toBe('calibration')
    expect(linkedSection('?section=')).toBeUndefined()
  })

  it('opens Radio with focus on the Calibration heading', async () => {
    window.history.replaceState(null, '', calibrationPath())
    render(<Settings page="radio" />)
    const heading = await screen.findByRole('heading', { level: 2, name: 'Calibration' })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(heading).toHaveAttribute('tabindex', '-1')
  })

  it('leaves the focus alone without the query', async () => {
    window.history.replaceState(null, '', '/settings/radio')
    render(<Settings page="radio" />)
    const heading = await screen.findByRole('heading', { level: 2, name: 'Calibration' })
    await new Promise((r) => setTimeout(r, 10))
    expect(heading).not.toHaveFocus()
  })
})
