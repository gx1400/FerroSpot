// The duck's code is a separate chunk. When it fails to load (a deploy in
// progress, a stale tab, a cache serving HTML for it), the page carries on
// without a duck instead of falling into <main>'s error boundary.
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./Duck.tsx', () => {
  throw new Error('Failed to fetch dynamically imported module')
})

afterEach(() => {
  delete window.__ferrospotDuck
  vi.restoreAllMocks()
})

describe('DuckHost', () => {
  it('shows no duck, and no error, when the duck chunk fails to load', async () => {
    window.__ferrospotDuck = { force: true }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { default: DuckHost } = await import('./DuckHost.tsx')
    render(
      <main id="main">
        <p>page</p>
        <DuckHost />
      </main>,
    )
    await waitFor(() => expect(warn).toHaveBeenCalledWith('FerroSpot: the duck did not load', expect.anything()), { timeout: 5_000 })
    expect(screen.getByText('page')).toBeInTheDocument()
    expect(screen.queryByTestId('duck')).toBeNull()
  })
})
