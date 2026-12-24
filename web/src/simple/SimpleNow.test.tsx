// The simple view's hero (#36): its states, what it reads out, and the
// kiosk rules it keeps on its own: nothing to focus, no live region.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeCall } from '../activity/test-feed.ts'
import type { Call } from '../feed.ts'
import SimpleNow from './SimpleNow.tsx'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-19T10:00:00Z'))
})

afterEach(() => vi.useRealTimers())

const onAir = (over: Partial<Call> = {}): Call =>
  makeCall(7, { from: 'AB0SIM', state: 'start', duration_s: undefined, rssi_dbm: -63, ber_pct: 0.4, ...over })

const hero = () => screen.getByTestId('simple-now')
const text = (selector: string) => hero().querySelector(selector)?.textContent
const stats = () => [...hero().querySelectorAll('.simple-stat')].map((s) => [s.querySelector('dt')!.textContent, s.querySelector('dd')!.textContent])

describe('SimpleNow', () => {
  it('says it is connecting before the first snapshot, and when nothing was heard yet', () => {
    const { rerender } = render(<SimpleNow hero={{ state: 'loading' }} live={false} />)
    expect(hero()).toHaveTextContent('Connecting to the hotspot…')
    expect(hero()).toHaveAttribute('data-state', 'loading')
    rerender(<SimpleNow hero={{ state: 'empty' }} live />)
    expect(hero()).toHaveTextContent('Nothing heard yet')
    // Not a landmark while there is no caller to name it for.
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('shows an RF call on air: RX, mode, callsign, name, target, source and the measured stats', () => {
    render(<SimpleNow hero={{ state: 'active', call: onAir({ name: 'Alex', location: 'Wichita, Kansas' }) }} live />)
    expect(screen.getByRole('region', { name: 'On air' })).toBe(hero())
    expect(hero()).toHaveAttribute('data-dir', 'RX')
    expect(hero()).toHaveAttribute('data-live', 'true')
    expect(text('.dir-tag')).toBe('RX')
    expect(text('.mode-tag')).toBe('DMR TS2')
    expect(text('.simple-call')).toBe('AB0SIM')
    expect(text('.simple-name')).toBe('Alex · Wichita, Kansas')
    expect(text('.simple-target')).toBe('to → TG 91RF')
    expect(stats()).toEqual([
      ['On air', '7.0 s'],
      ['RSSI', '\u221263 dBm'],
      ['BER', '0.4 %'],
    ])
  })

  it('ticks the timer every second', () => {
    render(<SimpleNow hero={{ state: 'active', call: onAir() }} live />)
    act(() => vi.advanceTimersByTime(3000))
    expect(stats()[0]).toEqual(['On air', '10.0 s'])
  })

  it('shows a network call as TX with packet loss, without RSSI, BER or an empty name line', () => {
    const call = onAir({ source: 'network', loss_pct: 0.2, rssi_dbm: undefined, ber_pct: 0 })
    render(<SimpleNow hero={{ state: 'active', call }} live />)
    expect(hero()).toHaveAttribute('data-dir', 'TX')
    expect(text('.simple-target')).toBe('to → TG 91Network')
    expect(stats().map(([label]) => label)).toEqual(['On air', 'Packet loss'])
    expect(hero().querySelector('.simple-name')).toBeNull()
    expect(hero()).not.toHaveTextContent('—')
  })

  it('stops the timer and the pulse when the stream is not open', () => {
    render(<SimpleNow hero={{ state: 'active', call: onAir() }} live={false} />)
    expect(stats()[0]).toEqual(['On air', 'Was on air when contact was lost'])
    expect(hero().querySelector('[data-stat="on-air"]')).toHaveAttribute('data-stopped', 'true')
    expect(hero()).not.toHaveAttribute('data-live')
  })

  it('shows the last caller while idle: Idle, the callsign, when, its mode and target', () => {
    const call = makeCall(46, { to: 'TG 312752', name: 'Demo' })
    render(<SimpleNow hero={{ state: 'idle', call }} live />)
    expect(screen.getByRole('region', { name: 'Last heard' })).toBe(hero())
    expect(hero()).toHaveAttribute('data-state', 'idle')
    expect(text('.simple-eyebrow')).toBe('Idle')
    expect(text('.simple-call')).toBe('N0CALL')
    expect(text('.simple-last')).toBe('Last heard 46 s ago')
    expect(text('.simple-meta')).toBe('DMR TS2to → TG 312752')
    expect(hero().querySelector('.simple-stats, .simple-name, .dir-tag')).toBeNull()
    act(() => vi.advanceTimersByTime(60_000))
    expect(text('.simple-last')).toBe('Last heard 1 min ago')
  })

  it('has nothing to focus or tap and no live region, in any state', () => {
    const heroes = [{ state: 'loading' }, { state: 'empty' }, { state: 'idle', call: makeCall(46) }, { state: 'active', call: onAir() }] as const
    for (const h of heroes) {
      const { container, unmount } = render(<SimpleNow hero={h} live />)
      expect(container.querySelectorAll('a, button, input, select, textarea, summary, [tabindex], [role="button"]')).toHaveLength(0)
      expect(container.querySelectorAll('[aria-live], [role="status"], [role="alert"], [role="log"], [role="timer"]')).toHaveLength(0)
      unmount()
    }
  })
})
