// System → Logs (#28): the live list, filters, pause, copy, download and
// the opt-in announcements.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import { resetAuth } from '../auth/session.ts'
import { displaySheet } from '../displaySheet.ts'
import { FLUSH_MS } from '../logs/useLogs.ts'
import { DISPLAY_KEY } from '../prefs/display.ts'
import Logs, { ANNOUNCE_MS } from './Logs.tsx'

class FakeEventSource {
  static all: FakeEventSource[] = []
  readonly listeners = new Map<string, ((ev: Event) => void)[]>()
  closed = false
  readonly url: string
  constructor(url: string) {
    this.url = url
    FakeEventSource.all.push(this)
  }
  addEventListener(type: string, fn: (ev: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {
    this.closed = true
  }
  emit(type: string, data?: unknown) {
    const ev = data === undefined ? new Event(type) : new MessageEvent(type, { data: JSON.stringify(data) })
    act(() => this.listeners.get(type)?.forEach((fn) => fn(ev)))
  }
}

/** The stream the page opened for the log topic. */
const logStream = () => FakeEventSource.all.find((s) => s.url.includes('topics=log'))!

const T0 = Date.parse('2026-12-19T16:40:00.000Z')
const L = (i: number, over: Record<string, unknown> = {}) => ({
  t: T0 + i * 1000,
  service: 'mmdvm-host',
  level: 'info',
  message: `DMR Slot 2, received RF voice header ${i}`,
  ...over,
})
const HISTORY = [
  L(1),
  L(2, { service: 'dmr-gateway', level: 'warning', message: 'BM, Login to the master has failed' }),
  L(3, { level: 'debug', message: 'MMDVM status' }),
  L(4, { service: 'ysf-gateway', level: 'error', message: 'Cannot open the socket' }),
]

function open(search = '') {
  window.history.replaceState(null, '', `/system/logs${search}`)
  return render(<Logs />)
}

const rows = () => within(screen.getByTestId('logs-list')).queryAllByRole('listitem')
const flush = () => act(() => vi.advanceTimersByTime(FLUSH_MS))

beforeEach(() => {
  FakeEventSource.all = []
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.useFakeTimers({ shouldAdvanceTime: false })
  window.localStorage.setItem(DISPLAY_KEY, JSON.stringify({ zone: 'utc' }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.removeItem(DISPLAY_KEY)
  displaySheet.set(false)
})

describe('Logs page', () => {
  it('shows the history, then new lines, info and up by default', () => {
    open()
    expect(screen.getByRole('heading', { level: 1, name: 'Logs' })).toBeInTheDocument()
    // The only line under the h1 is the privacy fact (#575).
    expect(screen.getByTestId('page-system-logs').querySelector('.page-summary')).toHaveTextContent(
      /^Passwords and keys are hidden before a line leaves the hotspot\.$/,
    )
    expect(screen.getByTestId('logs-state')).toHaveTextContent('Connecting')
    expect(screen.getByText('Loading the log…')).toBeInTheDocument()
    logStream().emit('snapshot', { status: {}, logs: HISTORY })
    expect(screen.getByTestId('logs-state')).toHaveTextContent('Live')
    expect(rows()).toHaveLength(3)
    const warning = rows()[1]!
    expect(warning).toHaveTextContent('16:40:02.000 DMRGateway warning BM, Login to the master has failed')
    expect(warning).toHaveAttribute('data-level', 'warning')
    expect(warning).toHaveAttribute('aria-posinset', '2')
    expect(warning).toHaveAttribute('aria-setsize', '3')
    expect(within(warning).getByText('16:40:02.000')).toHaveAttribute('datetime', '2026-12-19T16:40:02.000Z')
    expect(screen.getByTestId('logs-count')).toHaveTextContent('Showing 3 of 4 lines. Times in UTC.')

    logStream().emit('log', L(5, { message: 'fresh line' }))
    logStream().emit('log', { nope: true })
    expect(rows()).toHaveLength(3)
    flush()
    expect(rows()).toHaveLength(4)
    expect(rows()[3]).toHaveTextContent('fresh line')
  })

  it('filters by service, level and text, in the URL', () => {
    open('?level=debug')
    logStream().emit('snapshot', { logs: HISTORY })
    expect(rows()).toHaveLength(4)
    fireEvent.change(screen.getByTestId('logs-service'), { target: { value: 'dmr-gateway' } })
    expect(window.location.search).toBe('?service=dmr-gateway&level=debug')
    fireEvent.change(screen.getByTestId('logs-level'), { target: { value: 'error' } })
    expect(window.location.search).toBe('?service=dmr-gateway&level=error')
    fireEvent.change(screen.getByTestId('logs-search'), { target: { value: 'login' } })
    expect(window.location.search).toBe('?service=dmr-gateway&level=error&q=login')
    // Enter in the search field doesn't reload the page.
    const form = screen.getByRole('search', { name: 'Filter log lines' })
    expect(fireEvent.submit(form)).toBe(false)
    fireEvent.click(within(form).getByRole('button', { name: 'Clear filters' }))
    expect(window.location.search).toBe('')
  })

  it('reads the filters from the URL and says when nothing matches', () => {
    open('?service=ysf-gateway&q=socket')
    logStream().emit('snapshot', { logs: HISTORY })
    expect(rows()).toHaveLength(1)
    expect(screen.getByTestId('logs-search')).toHaveValue('socket')
    expect(screen.getByTestId('logs-service')).toHaveValue('ysf-gateway')
    expect(screen.getByTestId('logs-level')).toHaveValue('info')
  })

  it('offers to clear filters that hide everything', () => {
    open('?q=nothing-like-this')
    logStream().emit('snapshot', { logs: HISTORY })
    expect(screen.getByText('No lines match the filters.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled()
    // Two ways: in the filter bar and in the empty state.
    expect(screen.getAllByRole('button', { name: 'Clear filters' })).toHaveLength(2)
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[1]!)
    expect(window.location.search).toBe('')
  })

  it('pauses, counts what comes meanwhile, and resumes', () => {
    open()
    logStream().emit('snapshot', { logs: HISTORY })
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument()
    expect(screen.getByTestId('logs-state')).toHaveTextContent('Paused')
    logStream().emit('log', L(6, { message: 'while paused' }))
    flush()
    expect(screen.queryByText('while paused')).not.toBeInTheDocument()
    expect(screen.getByTestId('logs-count')).toHaveTextContent('Showing 3 of 4 lines, paused.')
    fireEvent.click(screen.getByRole('button', { name: 'Resume, 1 new line' }))
    expect(screen.getByText('while paused')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument()
  })

  it('pauses when scrolled up from the newest line', () => {
    open()
    logStream().emit('snapshot', { logs: HISTORY })
    const list = screen.getByTestId('logs-list')
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 2000 })
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 400 })
    // At the bottom: still following.
    list.scrollTop = 1600
    fireEvent.scroll(list)
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument()
    list.scrollTop = 200
    fireEvent.scroll(list)
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument()
    expect(list).toHaveAttribute('tabindex', '0')
    expect(list).toHaveAccessibleName('Log lines, oldest first')
  })

  it('copies the lines the filters show, as text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    open('?service=dmr-gateway')
    logStream().emit('snapshot', { logs: HISTORY })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy' })))
    expect(writeText).toHaveBeenCalledWith('2026-12-19T16:40:02.000Z DMRGateway warning BM, Login to the master has failed\n')
    expect(screen.getByTestId('logs-message')).toHaveTextContent('Copied 1 line.')
    writeText.mockRejectedValue(new Error('denied'))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy' })))
    expect(screen.getByTestId('logs-message')).toHaveTextContent("The browser didn't allow copying. Use Download instead.")
    expect(screen.getByTestId('logs-message')).toHaveClass('form-error')
  })

  it('downloads the lines the filters show', async () => {
    const created: Blob[] = []
    URL.createObjectURL = vi.fn((b: Blob) => {
      created.push(b)
      return 'blob:demo'
    })
    URL.revokeObjectURL = vi.fn()
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toMatch(/^ferrospot-logs-\d{8}-\d{4}\.txt$/)
      expect(this.href).toBe('blob:demo')
    })
    open()
    logStream().emit('snapshot', { logs: HISTORY })
    fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    expect(click).toHaveBeenCalledTimes(1)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:demo')
    expect((await created[0]!.text()).split('\n')).toHaveLength(4)
    expect(screen.getByTestId('logs-message')).toHaveTextContent('Saved 3 lines as a text file.')
  })

  it('announces a summary only when asked, never every line', () => {
    open()
    logStream().emit('snapshot', { logs: HISTORY })
    const said = screen.getByTestId('logs-announcement')
    logStream().emit('log', L(7))
    flush()
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS))
    expect(said).toBeEmptyDOMElement()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Announce new lines' }))
    logStream().emit('log', L(8))
    logStream().emit('log', L(9, { level: 'error' }))
    flush()
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS))
    expect(said).toHaveTextContent('2 new log lines, 1 warning or error.')
    // Nothing new: the last summary stays, nothing more is said.
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS))
    expect(said).toHaveTextContent('2 new log lines, 1 warning or error.')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Announce new lines' }))
    expect(said).toBeEmptyDOMElement()
  })

  it('says when the hotspot has no lines, or cannot be reached', () => {
    open()
    logStream().emit('error')
    expect(screen.getByTestId('logs-state')).toHaveTextContent('Reconnecting')
    expect(screen.getByText(/Can't reach the hotspot's log/)).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1000))
    const again = FakeEventSource.all[FakeEventSource.all.length - 1]!
    again.emit('snapshot', { logs: [] })
    expect(screen.getByText('No log lines yet. They show here as the services write them.')).toBeInTheDocument()
    expect(screen.getByTestId('logs-count')).toHaveTextContent('No lines yet.')
  })

  it('opens the display settings for the time zone', () => {
    window.localStorage.removeItem(DISPLAY_KEY)
    open()
    expect(screen.getByTestId('logs-count')).toHaveTextContent("Times in this device's time zone.")
    fireEvent.click(screen.getByRole('button', { name: 'Change the time zone in Display settings' }))
    expect(displaySheet.get()).toBe(true)
  })

  it('keeps what the hotspot holds behind the (i) next to Download, inline with Help text: Detailed (#575)', () => {
    const footer = /The hotspot keeps the last 300 lines of each service, in memory only/
    const { unmount } = open()
    expect(screen.queryByText(footer)).toBeNull()
    const actions = screen.getByTestId('logs-download').parentElement!
    const tip = within(actions).getByRole('button', { name: 'About Download' })
    expect(screen.getByTestId('logs-download').nextElementSibling).toContainElement(tip)
    fireEvent.click(tip)
    expect(within(actions).getByText(footer)).toBeInTheDocument()
    unmount()
    window.localStorage.setItem(DISPLAY_KEY, JSON.stringify({ zone: 'utc', help: 'detailed' }))
    open()
    expect(screen.getByText(footer)).toHaveClass('logs-end')
    expect(screen.queryByRole('button', { name: 'About Download' })).toBeNull()
  })

  it('is a page of its own under System, with a link from there', async () => {
    vi.useRealTimers()
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
    window.history.replaceState(null, '', '/system')
    render(<App />)
    fireEvent.click(await screen.findByRole('link', { name: 'Open the logs' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Logs' })).toBeInTheDocument()
    expect(document.title).toBe('Logs · FerroSpot')
    expect(within(screen.getByTestId('page-system-logs')).getByRole('link', { name: 'System' })).toHaveAttribute('href', '/system')
  })

  it('closes its stream when it goes', () => {
    const { unmount } = open()
    const es = logStream()
    unmount()
    expect(es.closed).toBe(true)
  })
})
