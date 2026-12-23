// No duck on `/simple` (#36: nothing on a kiosk to focus or tap), even forced
// on. Its chunk is a plain button here; the dashboard shows it (the control).
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FakeEventSource } from '../activity/test-feed.ts'
import App from '../App.tsx'

vi.mock('../duck/Duck.tsx', () => ({ default: () => <button data-testid="duck">Quack</button> }))

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
  window.__ferrospotDuck = { force: true }
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete window.__ferrospotDuck
})

async function open(path: string) {
  window.history.replaceState(null, '', path)
  render(<App />)
  // Past the duck's idle wait (duck/idle.ts), then let its chunk load.
  await act(() => new Promise((done) => setTimeout(done, 2_500)))
  await act(() => vi.dynamicImportSettled())
}

it('shows the forced duck on the dashboard (the control)', async () => {
  await open('/')
  expect(screen.getByTestId('duck')).toBeInTheDocument()
})

it('never shows the duck on /simple, even forced on', async () => {
  await open('/simple')
  expect(screen.getByTestId('page-simple').closest('main')).toHaveAttribute('data-kiosk', 'true')
  expect(screen.queryByTestId('duck')).toBeNull()
  expect(document.querySelectorAll('button')).toHaveLength(0)
})
