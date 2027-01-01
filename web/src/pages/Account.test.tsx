// Settings → Account (#701): fs-ux's UI criteria, line by line where a
// test can say it.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import AuthGate from '../auth/AuthGate.tsx'
import { authState, resetAuth } from '../auth/session.ts'
import { DISPLAY_DEFAULTS, displayPref } from '../prefs/display.ts'
import Account from './Account.tsx'

class InertEventSource {
  addEventListener() {}
  close() {}
}

const reply = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

let answer: () => Response | Promise<Response>
let fetchMock: ReturnType<typeof vi.fn>
let token = 0
const sent = () => fetchMock.mock.calls.filter((c) => c[0] === '/api/v1/auth/password') as [string, RequestInit][]

beforeEach(() => {
  token = 0
  vi.stubGlobal('EventSource', InertEventSource)
  fetchMock = vi.fn(async (path: string) => {
    if (path === '/api/v1/auth/password') return answer()
    if (path === '/api/v1/auth/session') {
      token += 1
      return reply({ authenticated: true, user: { username: 'admin', role: 'admin' }, csrf_token: `tok${token}` }, 200)
    }
    return new Promise<Response>(() => {})
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok0' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  displayPref.set(DISPLAY_DEFAULTS)
  window.history.replaceState(null, '', '/')
})

const field = (name: string) => screen.getByLabelText(name, { selector: 'input' }) as HTMLInputElement
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
const fill = (current: string, next: string, again = next) => {
  type('Current password', current)
  type('New password', next)
  type('New password again', again)
}
const submit = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /^Change(ing)? password|^Changing/ }))
  })
}
/** The success line (the (i) has a status region of its own). */
const done = () => document.querySelector('.account-done[role="status"]')
const errorOf = (input: HTMLElement) =>
  (input.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id))
    .find((el) => el?.classList.contains('cfg-error'))?.textContent

describe('Settings → Account', () => {
  it('is listed last and opens in the settings tile, with no review bar (1, 2)', async () => {
    window.history.replaceState(null, '', '/settings/account')
    render(<App />)
    const nav = await screen.findByRole('navigation', { name: 'Settings pages' })
    const links = within(nav).getAllByRole('link')
    expect(links.at(-1)).toHaveTextContent('AccountYour password.')
    expect(links.at(-1)).toHaveAttribute('aria-current', 'page')
    expect(await screen.findByRole('heading', { level: 1, name: 'Account' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { level: 2, name: 'Change password' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Review and apply' })).toBeNull()
  })

  it('has the three fields for password managers, the hidden user name and the rules behind (i) (3–9, 23)', () => {
    const { container } = render(<Account />)
    expect(screen.getByText(/^Signed in as/)).toHaveTextContent('Signed in as admin.')
    expect(container.querySelector('.mono')).toHaveTextContent('admin')
    expect([field('Current password'), field('New password'), field('New password again')].map((i) => [i.type, i.autocomplete])).toEqual([
      ['password', 'current-password'],
      ['password', 'new-password'],
      ['password', 'new-password'],
    ])
    for (const i of container.querySelectorAll('input')) expect(i).not.toHaveAttribute('maxlength')
    const user = container.querySelector('input[autocomplete="username"]') as HTMLInputElement
    expect(user).toHaveAttribute('hidden')
    expect(user.readOnly).toBe(true)
    expect(user.value).toBe('admin')
    // Brief: the rules are behind the New password (i), and no static line.
    const tip = screen.getByRole('button', { name: 'About New password' })
    expect(container.querySelectorAll('.detail')).toHaveLength(1)
    // Tab order: the (i) sits between Current and New password.
    const order = [...container.querySelectorAll('input:not([hidden]), button')]
    expect(order).toEqual([field('Current password'), tip, field('New password'), field('New password again'), screen.getByRole('button', { name: 'Change password' })])
  })

  it('shows the rules under New password with Help text: Detailed, and no (i) (9)', () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' })
    render(<Account />)
    expect(screen.queryByRole('button', { name: 'About New password' })).toBeNull()
    expect(field('New password')).toHaveAccessibleDescription(/^At least 12 characters\. Up to 256 bytes/)
  })

  it('checks a field when it is left, then live, and sends nothing for a mistake (10–13, 19, 24)', async () => {
    render(<Account />)
    const next = field('New password')
    type('New password', 'short')
    expect(errorOf(next)).toBeUndefined()
    fireEvent.blur(next)
    expect(errorOf(next)).toBe('The password must be at least 12 characters long.')
    expect(next).toHaveAttribute('aria-invalid', 'true')
    type('New password', 'a'.repeat(257))
    expect(errorOf(next)).toBe('This password is too long for the hotspot. Use one of up to 64 characters.')
    type('New password', 'twelve chars\there')
    expect(errorOf(next)).toBe('Remove tabs, line breaks and other control characters.')
    type('New password', 'a long new password')
    expect(errorOf(next)).toBeUndefined()
    // The repeat is checked once it is left.
    const again = field('New password again')
    type('New password again', 'a long new')
    expect(errorOf(again)).toBeUndefined()
    fireEvent.blur(again)
    expect(errorOf(again)).toBe('The two passwords are not the same.')
    // Sent with mistakes: no request, focus on the first one.
    await submit()
    expect(sent()).toHaveLength(0)
    expect(field('Current password')).toHaveFocus()
    expect(errorOf(field('Current password'))).toBe('Enter your current password.')
    type('Current password', 'the old password')
    await submit()
    expect(sent()).toHaveLength(0)
    expect(again).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Change password' })).toBeEnabled()
  })

  it('empties and focuses Current password when it is wrong, and stays signed in (14)', async () => {
    answer = () => reply({ error: "That isn't your current password.", wrong_password: true }, 403)
    render(<Account />)
    fill('not the password', 'a long new password')
    await submit()
    const current = field('Current password')
    expect(current).toHaveValue('')
    expect(current).toHaveFocus()
    expect(errorOf(current)).toBe("That isn't your current password. Check it, then try again.")
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain(errorOf(current))
    expect(field('New password')).toHaveValue('a long new password')
    expect(field('New password again')).toHaveValue('a long new password')
    expect(authState().status).toBe('signed-in')
    type('Current password', 'x')
    expect(errorOf(current)).toBeUndefined()
  })

  it('shows a refused rule at New password (15)', async () => {
    answer = () => reply({ error: 'The password must not contain control characters.' }, 422)
    render(<Account />)
    fill('the old password', 'a long new password')
    await submit()
    expect(errorOf(field('New password'))).toBe('The password must not contain control characters.')
    // Sent with the button: focus goes to the field to fix.
    expect(field('New password')).toHaveFocus()
  })

  it('holds the button until the clock time the hotspot gives, then lets it go (16)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(new Date(2026, 11, 24, 14, 0, 0))
    answer = () => reply({ error: 'Too many failed attempts.' }, 429, { 'Retry-After': '300' })
    render(<Account />)
    fill('the old password', 'a long new password')
    await submit()
    const button = screen.getByRole('button', { name: 'Change password' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAccessibleDescription('Too many wrong passwords. Try again at 14:05:00.')
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain('Too many wrong passwords. Try again at 14:05:00.')
    act(() => vi.advanceTimersByTime(300_000))
    expect(button).not.toHaveAttribute('aria-disabled')
    expect(button).not.toHaveAccessibleDescription()
  })

  it('says when the hotspot is busy, failed or did not answer, and keeps the fields (17, 18)', async () => {
    render(<Account />)
    fill('the old password', 'a long new password')
    const alert = () => document.querySelector('.account-problem')!.textContent
    answer = () => reply({ error: 'The hotspot is busy.' }, 503, { 'Retry-After': '2' })
    await submit()
    expect(alert()).toBe('The hotspot is busy. Try again in a few seconds.')
    answer = () => Promise.reject(new TypeError('offline'))
    await submit()
    expect(alert()).toBe("Can't reach the hotspot")
    answer = () => reply({ error: 'Cannot save the new password; see the server log.' }, 500)
    await submit()
    expect(alert()).toBe("Can't reach the hotspot. Cannot save the new password; see the server log.")
    answer = () => new Response('oops', { status: 500 })
    await submit()
    expect(alert()).toBe("Can't reach the hotspot. The hotspot ran into a problem answering. Open System → Logs to see why, then try again.")
    expect(screen.getByRole('link', { name: 'System → Logs' })).toHaveAttribute('href', '/system/logs')
    // The CSRF check's 403 (the server's words) has no wrong_password flag:
    // not a wrong password, worded as any refused request.
    answer = () => reply({ error: 'Missing or wrong CSRF token.' }, 403)
    await submit()
    expect(alert()).toBe("Can't reach the hotspot. This needs another account. Sign in with one that may see it.")
    expect(errorOf(field('Current password'))).toBeUndefined()
    expect(field('Current password')).toHaveValue('the old password')
    expect(field('New password')).toHaveValue('a long new password')
  })

  it('changes the password, empties the form, keeps focus on the button, and changes it again (20, 21)', async () => {
    let finish: (r: Response) => void = () => {}
    answer = () => new Promise<Response>((resolve) => (finish = resolve))
    render(<Account />)
    fill('the old password', 'a long new password')
    await submit()
    const button = screen.getByRole('button', { name: 'Changing…' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(field('Current password')).toHaveAttribute('readonly')
    await act(async () => finish(new Response(null, { status: 204 })))
    expect(done()).toHaveTextContent(
      'Password changed. Every other browser and device was signed out; this one stays signed in.',
    )
    expect(button).toHaveFocus()
    expect([field('Current password'), field('New password'), field('New password again')].map((i) => i.value)).toEqual(['', '', ''])
    expect(errorOf(field('New password'))).toBeUndefined()
    // The line goes at the next edit; a second change sends the new token.
    type('Current password', 'a long new password')
    expect(done()).toBeEmptyDOMElement()
    type('New password', 'another new password')
    type('New password again', 'another new password')
    answer = () => new Response(null, { status: 204 })
    await submit()
    expect(sent().map(([, init]) => (init.headers as Record<string, string>)['X-CSRF-Token'])).toEqual(['tok0', 'tok1'])
    expect(done()).toHaveTextContent(/^Password changed/)
  })

  it('gives way to the sign-in card when the session has ended', async () => {
    answer = () => reply({ error: 'Sign in first.' }, 401)
    window.history.replaceState(null, '', '/settings/account')
    render(
      <AuthGate>
        <App />
      </AuthGate>,
    )
    await screen.findByRole('heading', { level: 2, name: 'Change password' })
    fill('the old password', 'a long new password')
    await submit()
    expect([sent().length, authState().status]).toEqual([1, 'signed-out'])
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument()
    cleanup()
  })
})
