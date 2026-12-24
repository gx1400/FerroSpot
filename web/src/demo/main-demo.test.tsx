// main.tsx in a demo build (`vite build --mode demo`): the demo transport is
// installed before the app renders.
import { waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

/** Stand-in for the browser EventSource (jsdom has none). */
class StubEventSource {
  addEventListener() {}
  close() {}
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('installs the demo, then renders the app', async () => {
  vi.stubEnv('MODE', 'demo')
  vi.stubGlobal('EventSource', StubEventSource)
  // Loaded afresh after the stub: the route table reads MODE when it loads,
  // and the test setup has loaded it already (#575).
  vi.resetModules()
  const { DEMO_MARKER } = await import('./install.ts')
  const root = document.createElement('div')
  root.id = 'root'
  document.body.append(root)
  await import('../main.tsx')
  await waitFor(() => expect(root.querySelector('h1')).not.toBeNull())
  expect(document.getElementById(DEMO_MARKER)).not.toBeNull()
  expect(document.title).toMatch(/\(demo\)$/)

  // A settings page not built yet shows its demo prototype in the Settings
  // shell's tile, beside the list (#429).
  window.history.pushState(null, '', '/settings/profiles')
  window.dispatchEvent(new PopStateEvent('popstate'))
  await waitFor(() => expect(root.querySelector('.cfg-content')?.textContent).toContain('Prototype'))
  expect(root.querySelector('[data-testid="page-settings-profiles"] nav.cfg-list')).not.toBeNull()
  expect(root.textContent).not.toContain('Not built yet.')

  // The demo keeps the old /profiles path, as it has the page (#575).
  const { redirectFor } = await import('../routes.ts')
  expect(redirectFor('/profiles')).toBe('/settings/profiles')
  window.history.replaceState(null, '', '/')
})
