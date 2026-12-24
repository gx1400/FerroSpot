import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Callsign from './Callsign.tsx'
import Skeleton from './Skeleton.tsx'
import Sparkline from './Sparkline.tsx'
import Stat, { StatGroup } from './Stat.tsx'
import StatusChip from './StatusChip.tsx'
import Tile from './Tile.tsx'
import TileBoundary from './TileBoundary.tsx'

describe('StatusChip', () => {
  it.each(['ok', 'warn', 'error', 'pending'] as const)(
    'shows the %s state in text, with a tone icon',
    (tone) => {
      render(<StatusChip tone={tone} text={`State ${tone}`} testId="chip" />)
      const chip = screen.getByTestId('chip')
      expect(chip).toHaveTextContent(`State ${tone}`)
      expect(chip).toHaveAttribute('data-tone', tone)
      expect(chip.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    },
  )

  it('takes a custom decorative icon instead of the tone icon', () => {
    render(<StatusChip tone="ok" text="On air" icon={<i data-testid="dot" />} testId="chip" />)
    expect(screen.getByTestId('dot')).toBeInTheDocument()
    expect(screen.getByTestId('chip').querySelector('svg')).toBeNull()
  })
})

describe('Callsign', () => {
  it('shows the callsign in monospace, never translated', () => {
    render(<Callsign callsign="N0CALL" />)
    const call = screen.getByText('N0CALL')
    expect(call).toHaveClass('callsign')
    expect(call).toHaveAttribute('translate', 'no')
  })

  it('adds the DMR ID when it differs from the callsign', () => {
    const { container } = render(<Callsign callsign="N0CALL" id={1234567} />)
    expect(container).toHaveTextContent('N0CALL ID 1234567')
  })

  it('adds the caller name between callsign and ID', () => {
    const { container } = render(<Callsign callsign="W6IDK" id={3212661} name="Jason" />)
    expect(container).toHaveTextContent('W6IDK Jason ID 3212661')
    expect(screen.getByText('Jason').parentElement).toHaveClass('caller-name')
  })

  it('does not repeat an ID that is the callsign', () => {
    const { container } = render(<Callsign callsign="1234567" id={1234567} />)
    expect(container).toHaveTextContent(/^1234567$/)
  })
})

describe('Stat', () => {
  it('shows a labelled value with its unit and detail', () => {
    render(
      <StatGroup>
        <Stat label="BER" value="0.3" unit="%" detail="Last call" testId="ber" />
      </StatGroup>,
    )
    const term = screen.getByRole('term')
    expect(term).toHaveTextContent('BER')
    expect(screen.getByRole('definition')).toHaveTextContent('0.3 %Last call')
    expect(screen.getByTestId('ber').parentElement?.tagName).toBe('DL')
  })

  it('shows zero as a value, without a unit when none is given', () => {
    render(
      <StatGroup>
        <Stat label="Calls" value={0} />
      </StatGroup>,
    )
    expect(screen.getByRole('definition')).toHaveTextContent(/^0$/)
  })

  it.each([undefined, null, ''])('shows a dash read out as "No data" for %j', (value) => {
    render(
      <StatGroup>
        <Stat label="RSSI" value={value} unit="dBm" />
      </StatGroup>,
    )
    const dd = screen.getByRole('definition')
    expect(within(dd).getByText('—')).toHaveAttribute('aria-hidden', 'true')
    expect(within(dd).getByText('No data')).toHaveClass('visually-hidden')
    expect(dd).not.toHaveTextContent('dBm')
  })
})

describe('Sparkline', () => {
  it('draws the readings and gives a text alternative', () => {
    const { container } = render(
      <Sparkline values={[-90, -80, -85]} label="RSSI" format={(n) => `${n} dBm`} tone="ok" />,
    )
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(container.querySelector('path')).toHaveAttribute('d', 'M0 22L50 2L100 12')
    expect(container.querySelector('.sparkline')).toHaveAttribute('data-tone', 'ok')
    expect(
      screen.getByText('RSSI: 3 readings, latest -85 dBm, lowest -90 dBm, highest -80 dBm'),
    ).toHaveClass('visually-hidden')
  })

  it('draws nothing and says so without readings', () => {
    const { container } = render(<Sparkline values={[]} label="BER" />)
    expect(container.querySelector('path')).toBeNull()
    expect(screen.getByText('BER: no readings yet')).toBeInTheDocument()
  })

  it('uses a fixed scale when given', () => {
    const { container } = render(<Sparkline values={[5]} label="Load" min={0} max={10} />)
    expect(container.querySelector('path')).toHaveAttribute('d', 'M50 12h0')
  })

  it('draws a threshold as a dashed level inside the range, under the line (#130)', () => {
    const { container, rerender } = render(<Sparkline values={[0, 2]} label="BER" min={0} max={1} threshold={1} />)
    const [level, line] = [...container.querySelectorAll('path')]
    expect(level).toHaveClass('spark-threshold')
    // 0 to 2 in a 24 high box with 2 of padding: 1 is halfway.
    expect(level).toHaveAttribute('d', 'M0 12H100')
    expect(line).not.toHaveClass('spark-threshold')
    // No readings, no range: no level either.
    rerender(<Sparkline values={[]} label="BER" min={0} max={1} threshold={1} />)
    expect(container.querySelector('.spark-threshold')).toBeNull()
  })

  it('skips re-rendering for an equal array of readings, not for new ones', () => {
    const format = vi.fn((n: number) => String(n))
    const { rerender } = render(<Sparkline values={[1, 2]} label="X" format={format} />)
    const calls = format.mock.calls.length
    expect(calls).toBeGreaterThan(0)
    rerender(<Sparkline values={[1, 2]} label="X" format={format} />)
    expect(format).toHaveBeenCalledTimes(calls)
    rerender(<Sparkline values={[1, 3]} label="X" format={format} />)
    expect(format.mock.calls.length).toBeGreaterThan(calls)
    expect(screen.getByText('X: 2 readings, latest 3, lowest 1, highest 3')).toBeInTheDocument()
    rerender(<Sparkline values={[1, 3]} label="Y" format={format} />)
    expect(screen.getByText('Y: 2 readings, latest 3, lowest 1, highest 3')).toBeInTheDocument()
  })
})

describe('Skeleton', () => {
  it('shows placeholder lines hidden from screen readers, which hear "Loading…"', () => {
    render(<Skeleton lines={2} />)
    const skeleton = screen.getByTestId('skeleton')
    expect(skeleton.querySelectorAll('.skeleton-line')).toHaveLength(2)
    expect(skeleton.querySelector('[aria-hidden="true"]')).toContainElement(
      skeleton.querySelector('.skeleton-line') as HTMLElement,
    )
    expect(within(skeleton).getByText('Loading…')).toHaveClass('visually-hidden')
  })

  it('defaults to three lines and never shows fewer than one', () => {
    const { rerender } = render(<Skeleton />)
    expect(document.querySelectorAll('.skeleton-line')).toHaveLength(3)
    rerender(<Skeleton lines={0} />)
    expect(document.querySelectorAll('.skeleton-line')).toHaveLength(1)
  })
})

describe('Tile', () => {
  it('is a region named by its title, with header actions, body and footer', () => {
    render(
      <Tile
        id="radio"
        title="Radio"
        className="wide"
        actions={<StatusChip tone="ok" text="All OK" />}
        footer="Updated just now"
        testId="tile"
      >
        <p>Body</p>
      </Tile>,
    )
    const region = screen.getByRole('region', { name: 'Radio' })
    expect(region).toHaveClass('card', 'tile', 'wide')
    expect(region).toHaveAttribute('data-testid', 'tile')
    expect(region).not.toHaveAttribute('aria-busy')
    expect(screen.getByRole('heading', { level: 2, name: 'Radio' })).toHaveAttribute(
      'id',
      'radio-heading',
    )
    expect(within(region).getByText('All OK')).toBeInTheDocument()
    expect(within(region).getByText('Body')).toBeInTheDocument()
    expect(within(region).getByText('Updated just now')).toHaveClass('tile-footer')
  })

  it('has only the card classes and no footer by default', () => {
    render(
      <Tile id="x" title="X">
        Body
      </Tile>,
    )
    const region = screen.getByRole('region', { name: 'X' })
    expect(region).toHaveAttribute('class', 'card tile')
    expect(region.querySelector('.tile-footer')).toBeNull()
  })

  it('shows a skeleton instead of the body while loading and is marked busy', () => {
    render(
      <Tile id="x" title="X" loading skeletonLines={4}>
        Body
      </Tile>,
    )
    const region = screen.getByRole('region', { name: 'X' })
    expect(region).toHaveAttribute('aria-busy', 'true')
    expect(within(region).queryByText('Body')).toBeNull()
    expect(region.querySelectorAll('.skeleton-line')).toHaveLength(4)
  })
})

describe('TileBoundary', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  let explode = true
  function Fragile() {
    if (explode) throw new Error('bad payload')
    return <p>Recovered</p>
  }

  it('replaces only the crashed tile, keeps its layout class, and can retry', () => {
    // React reports caught errors on the console; keep the test output clean.
    vi.spyOn(console, 'error').mockImplementation(() => {})
    explode = true
    render(
      <>
        <TileBoundary title="Last heard" className="wide">
          <Fragile />
        </TileBoundary>
        <TileBoundary title="Radio">
          <p>Radio is fine</p>
        </TileBoundary>
      </>,
    )
    expect(screen.getByText('Radio is fine')).toBeInTheDocument()
    const fallback = screen.getByTestId('tile-error')
    expect(fallback).toHaveClass('card', 'tile', 'wide')
    expect(screen.getByRole('region', { name: 'Last heard' })).toBe(fallback)
    expect(within(fallback).getByText('Not shown')).toBeInTheDocument()
    expect(within(fallback).getByRole('alert')).toHaveTextContent('The rest still works')

    explode = false
    fireEvent.click(within(fallback).getByRole('button', { name: 'Try again' }))
    expect(screen.queryByTestId('tile-error')).toBeNull()
    expect(screen.getByText('Recovered')).toBeInTheDocument()
  })

  it('has only the card classes when no layout class is given', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    explode = true
    render(
      <TileBoundary title="X">
        <Fragile />
      </TileBoundary>,
    )
    expect(screen.getByTestId('tile-error')).toHaveAttribute('class', 'card tile')
  })

  it('logs one line naming the tile and the error', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    explode = true
    render(
      <TileBoundary title="Last heard">
        <Fragile />
      </TileBoundary>,
    )
    expect(log).toHaveBeenCalledWith('FerroSpot: the Last heard tile failed to draw: bad payload')
  })

  it('tries again on its own when the reset key changes, not when it stays', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    explode = true
    const tile = (key: unknown) => (
      <TileBoundary title="X" resetKey={key}>
        <Fragile />
      </TileBoundary>
    )
    const first = { n: 1 }
    const { rerender } = render(tile(first))
    expect(screen.getByTestId('tile-error')).toBeInTheDocument()
    explode = false
    rerender(tile(first))
    expect(screen.getByTestId('tile-error')).toBeInTheDocument()
    rerender(tile({ n: 2 }))
    expect(screen.queryByTestId('tile-error')).toBeNull()
    expect(screen.getByText('Recovered')).toBeInTheDocument()
  })

  it('compares an array reset key element by element', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    explode = true
    const a = {}
    const b = {}
    const tile = (key: unknown) => (
      <TileBoundary title="X" resetKey={key}>
        <Fragile />
      </TileBoundary>
    )
    const { rerender } = render(tile([a, b]))
    explode = false
    // A new array with the same elements is the same key.
    rerender(tile([a, b]))
    expect(screen.getByTestId('tile-error')).toBeInTheDocument()
    // A different length, then a different element, are new keys.
    explode = true
    rerender(tile([a]))
    expect(screen.getByTestId('tile-error')).toBeInTheDocument()
    explode = false
    rerender(tile([a, {}]))
    expect(screen.getByText('Recovered')).toBeInTheDocument()
  })

  it('renders its children when nothing fails', () => {
    render(
      <TileBoundary title="X">
        <p>Fine</p>
      </TileBoundary>,
    )
    expect(screen.getByText('Fine')).toBeInTheDocument()
    expect(screen.queryByTestId('tile-error')).toBeNull()
  })
})
