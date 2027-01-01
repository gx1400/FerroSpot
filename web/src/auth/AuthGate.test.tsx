import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getHealth, SIGNED_OUT_MESSAGE } from '../api.ts'
import { SignOutButton } from '../Sidebar.tsx'
import { STATIC_ITEMS } from '../palette.ts'
import { replace } from '../location.ts'
import AuthGate, { SIGNED_OUT_HINT } from './AuthGate.tsx'
import { authState, resetAuth } from './session.ts'

const SIGNED_IN = { authenticated: true, user: { username: 'admin', role: 'admin' }, csrf_token: 'tok' }

function reply(body: unknown, status = 200): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status })
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  resetAuth()
  localStorage.clear()
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  replace('/')
})

const gate = () =>
  render(
    <AuthGate>
      <p>the app</p>
    </AuthGate>,
  )

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })

describe('AuthGate', () => {
  it('shows the app while checking, unless this browser was signed out', async () => {
    let answer: (r: Response) => void = () => {}
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (answer = r)))
    const view = gate()
    // No round trip before the first paint (NFR-11).
    expect(screen.getByText('the app')).toBeInTheDocument()
    answer(reply({ authenticated: false, setup_required: false }))
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    expect(localStorage.getItem(SIGNED_OUT_HINT)).toBe('1')
    view.unmount()

    // Signed out last time: wait for the check.
    resetAuth()
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (answer = r)))
    gate()
    expect(screen.getByRole('status')).toHaveTextContent('Loading…')
    expect(screen.queryByText('the app')).toBeNull()
    answer(reply(SIGNED_IN))
    expect(await screen.findByText('the app')).toBeInTheDocument()
    await waitFor(() => expect(localStorage.getItem(SIGNED_OUT_HINT)).toBeNull())
  })

  it('works without storage', async () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    fetchMock.mockResolvedValueOnce(reply({ authenticated: false, setup_required: true }))
    gate()
    expect(await screen.findByRole('heading', { name: 'Create the admin account' })).toBeInTheDocument()
    get.mockRestore()
    set.mockRestore()
  })

  it('signs in from the sign-in page', async () => {
    fetchMock.mockResolvedValueOnce(reply({ authenticated: false, setup_required: false }))
    gate()
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    expect(document.title).toBe('Sign in · FerroSpot')
    // The large mark (#259): the tagline lockup, and the stacked one on phones.
    const lockup = screen.getByRole('img', { name: 'FerroSpot' })
    expect(lockup).toHaveAttribute('src', '/brand/ferrospot-lockup-tagline.svg')
    expect(document.querySelector('.auth-lockup source')).toHaveAttribute(
      'srcset',
      '/brand/ferrospot-lockup-stacked.svg',
    )
    expect(screen.getByLabelText('User name')).toHaveValue('admin')
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'current-password')

    type('Password', 'wrong')
    fetchMock.mockResolvedValueOnce(reply({ error: 'Wrong user name or password.' }, 401))
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Wrong user name or password.'),
    )

    type('User name', ' Admin ')
    type('Password', 'right password')
    let answer: (r: Response) => void = () => {}
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (answer = r)))
    screen.getByRole('button', { name: 'Sign in' }).focus()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    const busy = await screen.findByRole('button', { name: 'Signing in…' })
    expect(busy).toHaveAttribute('aria-disabled', 'true')
    expect(busy).toHaveFocus()
    fireEvent.submit(busy.closest('form')!)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    answer(reply(SIGNED_IN))
    expect(await screen.findByText('the app')).toBeInTheDocument()
    const login = JSON.parse((fetchMock.mock.calls[2] as [string, RequestInit])[1].body as string)
    expect(login).toEqual({ username: 'Admin', password: 'right password' })
  })

  it('says when a session has ended', async () => {
    resetAuth({ status: 'signed-out', expired: true })
    fetchMock.mockReturnValueOnce(new Promise(() => {}))
    render(
      <AuthGate>
        <p>the app</p>
      </AuthGate>,
    )
    expect(screen.getByText('Your session ended. Sign in again to carry on.')).toBeInTheDocument()
  })

  it('creates the admin with the setup code', async () => {
    fetchMock.mockResolvedValueOnce(reply({ authenticated: false, setup_required: true }))
    gate()
    expect(await screen.findByRole('heading', { name: 'Create the admin account' })).toBeInTheDocument()
    expect(screen.getByText(/podman logs ferrospot/)).toBeInTheDocument()
    const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Create account and sign in' }))

    type('Setup code', ' 7q4k-m2xd ')
    type('Password', 'too short')
    type('Password again', 'too short')
    submit()
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('at least 12 characters'))
    type('Password', 'a long password')
    type('Password again', 'a different one')
    submit()
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('not the same'))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    type('Password again', 'a long password')
    type('User name', 'ops')
    fetchMock.mockResolvedValueOnce(reply(SIGNED_IN, 201))
    submit()
    expect(await screen.findByText('the app')).toBeInTheDocument()
    const body = JSON.parse((fetchMock.mock.lastCall as [string, RequestInit])[1].body as string)
    expect(body).toEqual({ setup_code: '7q4k-m2xd', username: 'ops', password: 'a long password' })
  })

  it('offers a retry when the hotspot does not answer', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('offline'))
    gate()
    expect(await screen.findByRole('heading', { name: "Can't reach the hotspot" })).toBeInTheDocument()
    fetchMock.mockResolvedValueOnce(reply(SIGNED_IN))
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('the app')).toBeInTheDocument()
  })
})

describe('signing out', () => {
  it('from the sidebar', async () => {
    resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
    render(<SignOutButton />)
    const button = screen.getByTestId('sign-out')
    expect(button).toHaveAttribute('title', 'Sign out (admin)')
    fetchMock.mockResolvedValueOnce(reply(undefined, 204))
    fireEvent.click(button)
    await waitFor(() => expect(authState()).toEqual({ status: 'signed-out' }))
    // Nobody to sign out any more.
    expect(screen.queryByTestId('sign-out')).toBeNull()
  })

  it('from the palette', async () => {
    const item = STATIC_ITEMS.find((i) => i.id === 'act-sign-out')!
    resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
    fetchMock.mockResolvedValueOnce(reply(undefined, 204))
    await act(async () => item.run!())
    await waitFor(() => expect(authState().status).toBe('signed-out'))
  })
})

describe('a 401 from the API', () => {
  it('ends the session in the page', async () => {
    resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
    fetchMock.mockResolvedValueOnce(reply({ error: 'Sign in first.', login_required: true }, 401))
    await expect(getHealth()).rejects.toThrow(SIGNED_OUT_MESSAGE)
    expect(authState()).toEqual({ status: 'signed-out', expired: true })
  })
})

describe('the anonymous view (decision 53)', () => {
  const VIEWER = { authenticated: false, setup_required: false, anonymous_view: true }

  it('shows a viewer the dashboard, and remembers not to wait next time', async () => {
    fetchMock.mockResolvedValueOnce(reply(VIEWER))
    gate()
    await waitFor(() => expect(authState()).toEqual({ status: 'viewer' }))
    expect(screen.getByText('the app')).toBeInTheDocument()
    expect(localStorage.getItem(SIGNED_OUT_HINT)).toBeNull()
  })

  it('sends a viewer from a settings page to the sign-in page and back', async () => {
    replace('/settings/radio?tab=1')
    fetchMock.mockResolvedValueOnce(reply(VIEWER))
    gate()
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    await waitFor(() => expect(window.location.pathname).toBe('/login'))
    expect(window.location.search).toBe('?next=%2Fsettings%2Fradio%3Ftab%3D1')
    expect(screen.queryByText('the app')).toBeNull()
    expect(screen.getByRole('link', { name: 'Back to the dashboard' })).toHaveAttribute('href', '/')

    fetchMock.mockResolvedValueOnce(reply(SIGNED_IN))
    type('Password', 'a long password')
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('the app')).toBeInTheDocument()
    expect(window.location.pathname + window.location.search).toBe('/settings/radio?tab=1')
  })

  it('lets a viewer back to the dashboard from the sign-in page', async () => {
    replace('/login')
    fetchMock.mockResolvedValueOnce(reply(VIEWER))
    gate()
    fireEvent.click(await screen.findByRole('link', { name: 'Back to the dashboard' }))
    expect(await screen.findByText('the app')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/')
  })

  it('waits on the sign-in page, and leaves it once signed in', async () => {
    replace('/login?next=%2Fabout')
    let answer: (r: Response) => void = () => {}
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (answer = r)))
    gate()
    expect(screen.getByRole('status')).toHaveTextContent('Loading…')
    expect(screen.queryByText('the app')).toBeNull()
    answer(reply(SIGNED_IN))
    await waitFor(() => expect(window.location.pathname).toBe('/about'))
    expect(await screen.findByText('the app')).toBeInTheDocument()
  })

  it('keeps pages without sign-in open to a viewer', async () => {
    replace('/activity')
    fetchMock.mockResolvedValueOnce(reply(VIEWER))
    gate()
    await waitFor(() => expect(authState()).toEqual({ status: 'viewer' }))
    expect(screen.getByText('the app')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/activity')
  })
})
