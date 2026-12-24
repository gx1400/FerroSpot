// The new-call live region (#313): silent while the setting is off, one
// polite announcement per call start (rate-limited) while it is on, never
// the timer, and the setting in the display settings sheet.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANNOUNCE_CLEAR_MS, ANNOUNCE_INTERVAL_MS, ANNOUNCE_KEY, announcePref } from './announce.ts'
import AnnounceSetting from './AnnounceSetting.tsx'
import CallAnnouncer from './CallAnnouncer.tsx'
import type { Call } from './feed.ts'
import { createStore, useStore } from './store.ts'

const calls = createStore<Call[]>([])

vi.mock('./connection.ts', () => ({
  feedSlice: () => ({}),
  useFeedSlice: () => ({ stream: 'open', snapshot: { last_heard: useStore(calls, (c) => c) } }),
}))

const call = (from: string, started: string, over: Partial<Call> = {}): Call => ({
  mode: 'DMR',
  source: 'rf',
  slot: 2,
  from,
  to: 'TG 91',
  started,
  state: 'start',
  ...over,
})

const region = () => screen.getByTestId('call-announcement')
const push = (c: Call) => act(() => calls.set([c, ...calls.get().filter((o) => o.started !== c.started)]))

beforeEach(() => {
  vi.useFakeTimers()
  calls.set([call('K0OLD', '2026-12-19T09:59:00Z')])
})

afterEach(() => {
  vi.useRealTimers()
  announcePref.set(false)
  window.localStorage.clear()
})

describe('CallAnnouncer', () => {
  it('is a polite, atomic status region that stays empty while the setting is off', () => {
    render(<CallAnnouncer />)
    expect(region()).toHaveAttribute('role', 'status')
    expect(region()).toHaveAttribute('aria-atomic', 'true')
    push(call('AB0SIM', '2026-12-19T10:00:00Z'))
    act(() => vi.advanceTimersByTime(ANNOUNCE_INTERVAL_MS))
    expect(region()).toHaveTextContent('')
  })

  it('announces a call start once, not the calls already there nor the timer', () => {
    announcePref.set(true)
    render(<CallAnnouncer />)
    expect(region()).toHaveTextContent('')
    const c = call('AB0SIM', '2026-12-19T10:00:00Z')
    push(c)
    expect(region()).toHaveTextContent('A B 0 S I M on DMR, TG 91')
    // Updates to the same call (its end) say nothing new; the text clears.
    push({ ...c, state: 'end', duration_s: 3 })
    act(() => vi.advanceTimersByTime(ANNOUNCE_CLEAR_MS))
    expect(region()).toHaveTextContent('')
    act(() => vi.advanceTimersByTime(ANNOUNCE_INTERVAL_MS))
    expect(region()).toHaveTextContent('')
  })

  it('summarises a burst after the interval', () => {
    announcePref.set(true)
    render(<CallAnnouncer />)
    push(call('AB0SIM', '2026-12-19T10:00:00Z'))
    act(() => vi.advanceTimersByTime(1_000))
    push(call('KC0XYZ', '2026-12-19T10:00:01Z'))
    push(call('W1AW', '2026-12-19T10:00:02Z', { mode: 'YSF', to: 'ALL', slot: undefined }))
    act(() => vi.advanceTimersByTime(ANNOUNCE_INTERVAL_MS - 1_001))
    expect(region()).toHaveTextContent('')
    act(() => vi.advanceTimersByTime(1))
    expect(region()).toHaveTextContent('W 1 A W on YSF, ALL, and 1 more call')
  })

  it('waits while the user types in a field', () => {
    announcePref.set(true)
    render(
      <>
        <input aria-label="Search" />
        <CallAnnouncer />
      </>,
    )
    const field = screen.getByLabelText('Search')
    field.focus()
    push(call('AB0SIM', '2026-12-19T10:00:00Z'))
    act(() => vi.advanceTimersByTime(5_000))
    expect(region()).toHaveTextContent('')
    act(() => field.blur())
    act(() => vi.advanceTimersByTime(1_000))
    expect(region()).toHaveTextContent('A B 0 S I M on DMR, TG 91')
  })

  it('goes quiet when the setting is turned off', () => {
    announcePref.set(true)
    render(<CallAnnouncer />)
    push(call('AB0SIM', '2026-12-19T10:00:00Z'))
    expect(region()).not.toHaveTextContent(/^$/)
    act(() => announcePref.set(false))
    expect(region()).toHaveTextContent('')
    push(call('KC0XYZ', '2026-12-19T10:00:30Z'))
    act(() => vi.advanceTimersByTime(ANNOUNCE_INTERVAL_MS))
    expect(region()).toHaveTextContent('')
  })
})

describe('AnnounceSetting', () => {
  it('is an unticked checkbox with its hint that turns the announcements on and off', () => {
    render(<AnnounceSetting />)
    const box = screen.getByRole('checkbox', { name: 'Announce new calls' })
    expect(box).not.toBeChecked()
    expect(box).toHaveAccessibleDescription('Screen readers say the caller when a call starts.')
    // The rate limit is behind the (i) (#572).
    fireEvent.click(screen.getByRole('button', { name: 'About Announce new calls' }))
    expect(screen.getByText(/At most once every 10 seconds/)).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Screen readers' })).toBeInTheDocument()
    fireEvent.click(box)
    expect(box).toBeChecked()
    expect(window.localStorage.getItem(ANNOUNCE_KEY)).toBe('on')
    fireEvent.click(box)
    expect(window.localStorage.getItem(ANNOUNCE_KEY)).toBeNull()
  })
})
