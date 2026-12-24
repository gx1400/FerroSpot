// The duck on a page: when it comes and goes, where, and what a click does.
import { readFileSync } from 'node:fs'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DisplaySettings from '../DisplaySettings.tsx'
import Duck, { RECHECK_MS } from './Duck.tsx'
import DuckHost from './DuckHost.tsx'
import { DUCK_KEY, duckPref } from './pref.ts'
import { resetQuack } from './quack.ts'
import { BUBBLE } from './place.ts'
import { BUBBLE_MIN_MS } from './speech.ts'
import { FakeAudio } from './test-audio.ts'

const TIMING = { first: 1_000, show: [5_000, 5_000], gap: [60_000, 60_000] } as const
const NAME = 'Rubber duck antenna. Quack!'
// Vitest stubs CSS imports, so read the file (tests run from web/).
const BUBBLE_CSS = readFileSync('src/duck/Bubble.css', 'utf8')

let under: () => Element[]

function mount(ui = <Duck timing={TIMING} />) {
  const r = render(
    <main id="main" tabIndex={-1}>
      <div id="card" style={{ backgroundColor: 'rgb(255, 255, 255)' }}>
        <p>Last heard</p>
      </div>
      {ui}
    </main>,
  )
  const main = document.getElementById('main')!
  main.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }) as DOMRect
  under = () => [main]
  return { ...r, main, card: document.getElementById('card')! }
}

const duck = () => screen.queryByRole('button', { name: NAME })
const bubble = () => document.querySelector<HTMLElement>('[data-testid="duck-bubble"]')
const tick = (ms: number) => act(() => void vi.advanceTimersByTime(ms))
/** Let the recording decode and start (promises), so the bubble hears its length. */
const played = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)))

function media(matching: string[]) {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: matching.includes(q) }))
}

const fetched = vi.fn(async () => new Response(new Uint8Array([1])))

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('AudioContext', FakeAudio)
  vi.stubGlobal('fetch', fetched)
  document.elementsFromPoint = (() => under()) as typeof document.elementsFromPoint
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetQuack()
  FakeAudio.made = 0
  FakeAudio.started = []
  FakeAudio.played = []
  FakeAudio.seconds = 0.36
  FakeAudio.decodes = true
  document.documentElement.dir = ''
  fetched.mockClear()
  delete (HTMLElement.prototype as Partial<HTMLElement>).animate
  delete window.__ferrospotDuck
  window.localStorage.clear()
  act(() => duckPref.set(true))
})

describe('the duck', () => {
  it('comes after the first wait, stays its time and leaves', () => {
    mount()
    tick(999)
    expect(duck()).toBeNull()
    tick(1)
    const button = duck()!
    expect(button).toHaveAttribute('type', 'button')
    expect(button.style.position).toBe('fixed')
    // Sized for this viewport (jsdom's 1024 px window): 2rem + 2.5vw.
    expect(button.style.width).toBe('58px')
    expect(button.style.height).toBe('58px')
    // Last in main, so it comes after the page's own controls.
    expect(document.getElementById('main')!.lastElementChild).toBe(button)
    tick(4_999)
    expect(duck()).not.toBeNull()
    tick(1)
    expect(duck()).toBeNull()
    tick(60_000)
    expect(duck()).not.toBeNull()
  })

  it('fetches the recorded quack only once it appears, never at load (#369)', () => {
    mount()
    tick(999)
    expect(fetched).not.toHaveBeenCalled()
    tick(1)
    expect(duck()).not.toBeNull()
    expect(fetched).toHaveBeenCalledTimes(1)
    // Later visits reuse it.
    tick(5_000)
    tick(60_000)
    expect(duck()).not.toBeNull()
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  it('quacks only when clicked, says so in a bubble, then leaves', async () => {
    // One quack, not the series.
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    mount()
    tick(1_000)
    tick(4_000)
    expect(FakeAudio.made).toBe(0)
    expect(bubble()).toBeNull()
    fireEvent.click(duck()!)
    expect(FakeAudio.made).toBe(1)
    expect(FakeAudio.started).toHaveLength(1)
    await played()
    // A short quack: the bubble's minimum, and the duck stays meanwhile,
    // even past the end of its visit.
    expect(bubble()).toHaveTextContent('Quack!')
    tick(BUBBLE_MIN_MS - 1)
    expect(bubble()).not.toBeNull()
    expect(duck()).not.toBeNull()
    tick(1)
    expect(bubble()).toBeNull()
    expect(duck()).toBeNull()
    // The next visit only after a full gap.
    tick(59_999)
    expect(duck()).toBeNull()
    tick(1)
    expect(duck()).not.toBeNull()
  })

  it('gives focus back to the page when it leaves focused', () => {
    const { main } = mount()
    tick(1_000)
    duck()!.focus()
    fireEvent.click(duck()!)
    tick(BUBBLE_MIN_MS)
    expect(document.activeElement).toBe(main)
  })

  it('stays while focused or under the pointer', () => {
    mount()
    tick(1_000)
    fireEvent.pointerEnter(duck()!)
    tick(20_000)
    expect(duck()).not.toBeNull()
    fireEvent.pointerLeave(duck()!)
    duck()!.focus()
    tick(20_000)
    expect(duck()).not.toBeNull()
    duck()!.blur()
    tick(1_000)
    expect(duck()).toBeNull()
  })

  it('skips the visit when there is no empty space', () => {
    const { card } = mount()
    under = () => [card]
    tick(1_000)
    expect(duck()).toBeNull()
  })

  it('leaves when content moves under it, the window resizes or the page scrolls', () => {
    const { card, main } = mount()
    tick(1_000)
    under = () => [card, main]
    tick(RECHECK_MS)
    expect(duck()).toBeNull()

    under = () => [main]
    tick(60_000)
    expect(duck()).not.toBeNull()
    act(() => void window.dispatchEvent(new Event('resize')))
    expect(duck()).toBeNull()

    tick(60_000)
    expect(duck()).not.toBeNull()
    act(() => void main.dispatchEvent(new Event('scroll')))
    expect(duck()).toBeNull()
  })

  it('leaves when the tab is hidden and only counts visible time', () => {
    mount()
    let state: DocumentVisibilityState = 'hidden'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state)
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    tick(10_000)
    expect(duck()).toBeNull()
    state = 'visible'
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    tick(1_000)
    expect(duck()).not.toBeNull()
    state = 'hidden'
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(duck()).toBeNull()
  })

  it('waddles in, pops its bubble and hops away, unless motion is reduced', async () => {
    const finished = Promise.resolve()
    const animate = vi.fn(() => ({ finished }))
    ;(HTMLElement.prototype as unknown as { animate: typeof animate }).animate = animate
    media(['(min-width: 600px)'])
    mount()
    tick(1_000)
    expect(animate).toHaveBeenCalledTimes(1)
    fireEvent.click(duck()!)
    // The bubble pops in.
    expect(animate).toHaveBeenCalledTimes(2)
    expect(animate.mock.contexts[1]).toBe(bubble())
    tick(BUBBLE_MIN_MS)
    // Then the duck hops; a click while hopping plays nothing more.
    expect(animate).toHaveBeenCalledTimes(3)
    expect(animate.mock.contexts[2]).toBe(duck())
    fireEvent.click(duck()!)
    expect(FakeAudio.started).toHaveLength(1)
    expect(duck()).not.toBeNull()
    await act(() => finished)
    expect(duck()).toBeNull()

    media(['(min-width: 600px)', '(prefers-reduced-motion: reduce)'])
    tick(60_000)
    expect(animate).toHaveBeenCalledTimes(3)
    fireEvent.click(duck()!)
    expect(bubble()).not.toBeNull()
    tick(BUBBLE_MIN_MS)
    expect(animate).toHaveBeenCalledTimes(3)
    expect(duck()).toBeNull()
  })

  it('is outlined with its theme token, which forced colours make a system colour', () => {
    mount()
    tick(1_000)
    expect(duck()!.querySelector('g')).toHaveAttribute('stroke', 'var(--duck-outline)')
    expect(readFileSync('src/forced-colors.css', 'utf8')).toMatch(/\.duck-icon \{[^}]*--duck-outline: ButtonText;/)
  })

  it('does nothing without a main area, and stops when unmounted', () => {
    const { unmount } = render(<Duck timing={TIMING} />)
    tick(1_000)
    expect(duck()).toBeNull()
    unmount()
    const page = mount()
    tick(1_000)
    expect(duck()).not.toBeNull()
    page.unmount()
    tick(3_600_000)
    expect(duck()).toBeNull()
  })

  it('uses the normal two-minute wait without overrides', () => {
    mount(<Duck />)
    tick(119_999)
    expect(duck()).toBeNull()
    tick(1)
    expect(duck()).not.toBeNull()
  })
})

describe('the speech bubble (#372)', () => {
  // One quack (no series), the duck mid-page, unless a test says otherwise.
  beforeEach(() => void vi.spyOn(Math, 'random').mockReturnValue(0.5))

  it('stays while the quack plays: its real length, at least the minimum', async () => {
    FakeAudio.seconds = 2
    mount()
    tick(1_000)
    fireEvent.click(duck()!)
    await played()
    // 2 s at a rate of 0.92 + 0.5 × 0.16 = 1, after a 10 ms lead: 2.01 s.
    tick(2_000)
    expect(bubble()).not.toBeNull()
    tick(10)
    expect(bubble()).toBeNull()
    expect(duck()).toBeNull()
  })

  it('stays until the last quack of a series, and a bit after', async () => {
    FakeAudio.seconds = 1
    // Every roll 0.1: the 2-quack series at rates 0.936 and 0.889, 60 ms apart.
    vi.spyOn(Math, 'random').mockReturnValue(0.1)
    mount()
    tick(1_000)
    fireEvent.click(duck()!)
    await played()
    const sound = (0.01 + 1 / 0.936 + 0.06 + 1 / (0.936 * 0.95)) * 1_000
    tick(Math.floor(sound) + 390)
    expect(bubble()).not.toBeNull()
    tick(20)
    expect(bubble()).toBeNull()
  })

  it('shows for the minimum when the browser has no audio', () => {
    vi.stubGlobal('AudioContext', undefined)
    mount()
    tick(1_000)
    fireEvent.click(duck()!)
    expect(bubble()).not.toBeNull()
    tick(BUBBLE_MIN_MS)
    expect(bubble()).toBeNull()
  })

  it('starts over on a second click while it shows', async () => {
    mount()
    tick(1_000)
    fireEvent.click(duck()!)
    await played()
    const first = bubble()
    tick(1_000)
    fireEvent.click(duck()!)
    await played()
    expect(FakeAudio.started).toHaveLength(2)
    // A new bubble (it pops again), on the same side, for a full time again.
    expect(bubble()).not.toBe(first)
    expect(bubble()!.dataset.side).toBe(first!.dataset.side)
    tick(BUBBLE_MIN_MS - 1)
    expect(bubble()).not.toBeNull()
    tick(1)
    expect(bubble()).toBeNull()
  })

  it('is decorative: hidden from assistive tech, never in the way of a click', () => {
    mount()
    tick(1_000)
    fireEvent.click(duck()!)
    const b = bubble()!
    expect(b).toHaveAttribute('aria-hidden', 'true')
    expect(b).toHaveClass('duck-bubble')
    expect(BUBBLE_CSS).toMatch(/\.duck-bubble \{[^}]*pointer-events: none;/)
    expect(BUBBLE_CSS).toMatch(/\.duck-bubble \{[^}]*white-space: nowrap;/)
    expect(b.closest('[role=status], [aria-live]')).toBeNull()
    expect(document.querySelector('[aria-live]')).toBeNull()
    // The button's name stays its own.
    expect(duck()).toHaveAccessibleName(NAME)
  })

  it('scales with the duck: its measures follow --duck-size', () => {
    vi.stubGlobal('innerWidth', 393)
    mount()
    tick(1_000)
    expect(duck()!.style.getPropertyValue('--duck-size')).toBe('48px')
    fireEvent.click(duck()!)
    // Inside the button, so Bubble.css measures it from --duck-size.
    expect(duck()!.contains(bubble())).toBe(true)
    // A small duck's bubble is set at the pills' --text-xs.
    expect(bubble()!.dataset.step).toBe('xs')
  })

  it('steps its text up to --text-sm beside a large desktop duck', () => {
    vi.stubGlobal('innerWidth', 1920)
    mount()
    tick(1_000)
    expect(duck()!.style.getPropertyValue('--duck-size')).toBe('68px')
    fireEvent.click(duck()!)
    expect(bubble()!.dataset.step).toBe('sm')
  })

  it('is drawn in the multiples of the duck\'s size the free-space check uses', () => {
    const at = (k: number) => `calc(var(--duck-size) * ${k})`
    const rule = (sel: string) => new RegExp(`${sel.replace(/[.[\]'=:]/g, (c) => `\\${c}`)} \\{([^}]*)\\}`).exec(BUBBLE_CSS)![1]!
    // Its text on the UI's type scale, like the pills: 600, --text-xs, --text-sm beside a large duck.
    expect(rule('.duck-bubble')).toContain(`font: 600 var(--text-xs) / ${BUBBLE.line} var(--font-sans);`)
    expect(rule(".duck-bubble[data-step='sm']")).toContain('font-size: var(--text-sm);')
    const scale = readFileSync('src/tokens.css', 'utf8')
    expect(scale).toContain(`--text-xs: ${BUBBLE.xs}rem;`)
    expect(scale).toContain(`--text-sm: ${BUBBLE.sm}rem;`)
    expect(rule('.duck-bubble')).toContain(`padding: ${BUBBLE.padY}em ${BUBBLE.padX}em;`)
    expect(rule('.duck-bubble')).toContain('border: 1px solid var(--duck-bubble-edge);')
    expect(rule('.duck-bubble')).toContain('border-radius: var(--radius-control);')
    expect(rule('.duck-bubble::after')).toContain(`width: ${at(BUBBLE.tail)};`)
    expect(rule('.duck-bubble')).toContain(`top: ${at(BUBBLE.mid)};`)
    expect(rule(".duck-bubble[data-side='right']")).toContain(`left: ${at(BUBBLE.right)};`)
    expect(rule(".duck-bubble[data-side='left']")).toContain(`right: ${at(+(1 - BUBBLE.left).toFixed(2))};`)
    expect(rule(".duck-bubble[data-side='above']")).toContain(`bottom: ${at(+(1 - BUBBLE.above).toFixed(2))};`)
    // The tail sticks out towards the duck: mirrored left and right.
    expect(rule(".duck-bubble[data-side='right']::after")).toContain(`left: ${at(-BUBBLE.tailOut)};`)
    expect(rule(".duck-bubble[data-side='left']::after")).toContain(`right: ${at(-BUBBLE.tailOut)};`)
  })

  it('takes the free side kept when the duck was placed; left first, tail mirrored, in RTL', () => {
    media(['(min-width: 600px)'])
    mount()
    tick(1_000)
    fireEvent.click(duck()!)
    expect(bubble()!.dataset.side).toBe('right')
    tick(BUBBLE_MIN_MS)

    document.documentElement.dir = 'rtl'
    tick(60_000)
    fireEvent.click(duck()!)
    // Its tail, from data-side, points right at the duck (Bubble.css).
    expect(bubble()!.dataset.side).toBe('left')
  })

  it('sizes to the active language\'s word', async () => {
    const { setLocale } = await import('../i18n/locale.ts')
    act(() => setLocale('fr', { 'duck.quack': 'Coin coin coin coin coin !' }))
    try {
      mount()
      tick(1_000)
      fireEvent.click(duck()!)
      expect(bubble()).toHaveTextContent('Coin coin coin coin coin !')
    } finally {
      act(() => setLocale('en'))
    }
  })

  describe('on a phone', () => {
    it('places the duck alone, then finds a free side on the click', () => {
      media([])
      vi.stubGlobal('innerWidth', 393)
      const { main } = mount()
      main.getBoundingClientRect = () => ({ left: 0, top: 0, right: 393, bottom: 600, width: 393, height: 600 }) as DOMRect
      tick(1_000)
      expect(duck()).not.toBeNull()
      fireEvent.click(duck()!)
      expect(['right', 'left', 'above']).toContain(bubble()!.dataset.side)
    })

    it('with no room but over text, takes the least crowded side', () => {
      media([])
      const { main } = mount()
      tick(1_000)
      // Only the duck's own box is free; text is all around it now.
      const text = main.querySelector('p')!
      const d = duck()!
      const x0 = parseFloat(d.style.left)
      const y0 = parseFloat(d.style.top)
      document.elementsFromPoint = ((x: number, y: number) =>
        x >= x0 && x < x0 + 58 && y >= y0 && y < y0 + 58 ? [d, main] : [text, main]) as typeof document.elementsFromPoint
      fireEvent.click(d)
      expect(bubble()).not.toBeNull()
    })

    it('skips the bubble when every side would cover a control, and just quacks', () => {
      media([])
      const { main } = mount()
      main.insertAdjacentHTML('afterbegin', '<a id="link" href="/x">x</a>')
      tick(1_000)
      const link = document.getElementById('link')!
      const d = duck()!
      const x0 = parseFloat(d.style.left)
      const y0 = parseFloat(d.style.top)
      document.elementsFromPoint = ((x: number, y: number) =>
        x >= x0 && x < x0 + 58 && y >= y0 && y < y0 + 58 ? [d, main] : [link, main]) as typeof document.elementsFromPoint
      fireEvent.click(d)
      expect(bubble()).toBeNull()
      expect(FakeAudio.started).toHaveLength(1)
      expect(duck()).toBeNull()
    })
  })
})

describe('loading the duck', () => {
  it('stays away in tests unless the hook forces it', async () => {
    mount(<DuckHost />)
    tick(3_600_000)
    expect(duck()).toBeNull()
  })

  it('loads after the page is idle when forced', async () => {
    window.__ferrospotDuck = { force: true, timing: TIMING }
    mount(<DuckHost />)
    tick(2_000)
    await act(() => vi.dynamicImportSettled())
    tick(1_000)
    expect(duck()).not.toBeNull()
  })

  it('waits for requestIdleCallback where there is one', async () => {
    let idle: (() => void) | undefined
    const cancel = vi.fn()
    vi.stubGlobal('requestIdleCallback', (fn: () => void) => ((idle = fn), 7))
    vi.stubGlobal('cancelIdleCallback', cancel)
    window.__ferrospotDuck = { force: true, timing: TIMING }
    const { unmount } = mount(<DuckHost />)
    tick(60_000)
    expect(duck()).toBeNull()
    act(() => idle!())
    await act(() => vi.dynamicImportSettled())
    tick(1_000)
    expect(duck()).not.toBeNull()
    unmount()
    // Waiting for idle again, then unmounted: the wait is cancelled.
    window.__ferrospotDuck = { force: true }
    mount(<DuckHost />).unmount()
    expect(cancel).toHaveBeenCalledWith(7)
  })
})

describe('Show the duck', () => {
  it('is a Display setting, on by default, reset with the rest', () => {
    render(<DisplaySettings />)
    const box = screen.getByRole('checkbox', { name: 'Show the duck' })
    expect(box).toBeChecked()
    // What it does is behind the (i) (#572).
    fireEvent.click(screen.getByRole('button', { name: 'About Show the duck' }))
    expect(screen.getByText(/rubber-duck antenna/)).toBeInTheDocument()
    fireEvent.click(box)
    expect(window.localStorage.getItem(DUCK_KEY)).toBe('off')
    expect(box).not.toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }))
    expect(box).toBeChecked()
    expect(window.localStorage.getItem(DUCK_KEY)).toBeNull()
  })

  it('is 48 px on a phone-wide window (#369)', () => {
    vi.stubGlobal('innerWidth', 393)
    mount()
    tick(1_000)
    expect(duck()!.style.width).toBe('48px')
  })
})
