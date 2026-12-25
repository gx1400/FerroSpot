/// <reference types="node" />
// App shell (docs/ux.md, "Navigation"): routing and redirects, not-found page,
// landmarks, the sidebar / tab bar nav, focus on navigation, the theme toggle
// and the service-activity slot.
import { readFileSync } from 'node:fs'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import { resetAuth } from './auth/session.ts'
import Link from './Link.tsx'
import { navigate, replace, usePathname } from './location.ts'
import { ROUTES, SECTIONS } from './routes.ts'
import { setRestartWaits, setServiceActivity } from './serviceActivity.ts'
import Sidebar, { ThemeToggle } from './Sidebar.tsx'
import { loadCollapsed, saveCollapsed, SIDEBAR_KEY } from './sidebarPrefs.ts'
import { THEME_KEY } from './theme.ts'

/** The app opens an EventSource and the dashboard fetches; keep both inert. */
class InertEventSource {
  addEventListener() {}
  close() {}
}

function go(path: string) {
  window.history.replaceState(null, '', path)
}

beforeEach(() => {
  vi.stubGlobal('EventSource', InertEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => {})),
  )
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  window.localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  go('/')
  act(() => setServiceActivity({ state: 'idle' }))
  document.documentElement.removeAttribute('data-theme')
})

const nav = () => screen.getByRole('navigation', { name: 'Main' })

describe('routing', () => {
  // About and Attributions load lazily with their own text (About.test.tsx).
  // So does every Settings page, built or not, in the Settings shell
  // (settings/Settings.test.tsx, Security.test.tsx), System
  // (System.test.tsx), System → Logs (Logs.test.tsx) and the setup
  // (setup/Setup.test.tsx). Activity has no line under its h1 (#575;
  // Activity.test.tsx). The simple view (#36) loads lazily too, with a
  // hidden heading (Simple.test.tsx).
  const PLAIN = ROUTES.filter(
    (r) =>
      ![
        'dashboard',
        'activity',
        'about',
        'attributions',
        'settings',
        'system',
        'system-logs',
        'networks',
        'setup',
        'simple',
      ].includes(r.id) && !r.id.startsWith('settings-'),
  )
  it.each(PLAIN)('renders $path with its heading and title', (route) => {
    go(route.path)
    render(<App />)
    expect(screen.getByRole('heading', { level: 1, name: route.title })).toBeInTheDocument()
    expect(screen.getByTestId(`page-${route.id}`)).toHaveTextContent(route.summary)
    expect(document.title).toBe(`${route.title} · FerroSpot`)
  })

  it('renders the dashboard at /', () => {
    render(<App />)
    expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Radio' })).toBeInTheDocument()
    expect(screen.getByTestId('system')).toBeInTheDocument()
    expect(document.title).toBe('FerroSpot')
  })

  it('accepts a trailing slash', async () => {
    go('/settings/')
    render(<App />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
  })

  it.each([
    ['/links', '/networks', 'Networks'],
    ['/config', '/settings', 'Settings'],
  ])('redirects %s to %s, replacing the history entry', async (from, to, title) => {
    go(`${from}?x=1#y`)
    const push = vi.spyOn(window.history, 'pushState')
    render(<App />)
    expect(window.location.pathname).toBe(to)
    expect(window.location.search).toBe('?x=1')
    expect(window.location.hash).toBe('#y')
    expect(push).not.toHaveBeenCalled()
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument()
  })

  it('shows a not-found page for unknown paths, with the path escaped', () => {
    go('/nope/%3Cb%3Ex%3C/b%3E')
    render(<App />)
    const page = screen.getByTestId('page-not-found')
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument()
    expect(within(page).getByText('/nope/%3Cb%3Ex%3C/b%3E')).toBeInTheDocument()
    expect(page.querySelector('b')).toBeNull()
    expect(within(page).getByRole('link', { name: 'Go to the dashboard' })).toHaveAttribute('href', '/')
    expect(document.title).toBe('Page not found · FerroSpot')
    // Unknown pages keep the navigation so the user can find their way.
    expect(nav()).toBeInTheDocument()
  })

  it('follows back and forward (popstate) and replace()', async () => {
    render(<App />)
    act(() => navigate('/networks'))
    expect(screen.getByRole('heading', { level: 1, name: 'Networks' })).toBeInTheDocument()
    act(() => {
      go('/system')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    // The System page is its own chunk (#126).
    expect(await screen.findByRole('heading', { level: 1, name: 'System' })).toBeInTheDocument()
    act(() => replace('/activity'))
    expect(screen.getByRole('heading', { level: 1, name: 'Activity' })).toBeInTheDocument()
  })
})

describe('landmarks and keyboard', () => {
  it('has a banner (status bar), main navigation and main on every non-kiosk page', () => {
    for (const s of SECTIONS) {
      go(s.path)
      const { unmount } = render(<App />)
      expect(screen.getByRole('banner')).toBeInTheDocument()
      expect(nav()).toBeInTheDocument()
      expect(screen.getByRole('main')).toHaveAttribute('id', 'main')
      unmount()
    }
  })

  it('shows the kiosk view without navigation, status bar or links (#36)', () => {
    go('/simple')
    render(<App />)
    expect(screen.queryByRole('banner')).toBeNull()
    expect(screen.queryByRole('navigation')).toBeNull()
    expect(screen.queryByText('Skip to content')).toBeNull()
    expect(screen.getByRole('main')).toHaveAttribute('data-kiosk', 'true')
    expect(screen.queryByRole('link')).toBeNull()
    // No palette on the kiosk view.
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('starts with a skip link to the main content', () => {
    go('/activity')
    render(<App />)
    const links = screen.getAllByRole('link')
    expect(links[0]).toHaveTextContent('Skip to content')
    expect(links[0]).toHaveAttribute('href', '#main')
    expect(screen.getByRole('main')).toHaveAttribute('tabindex', '-1')
  })

  it('lists the five sections as focusable links with icon and label, marking the current one', () => {
    go('/settings/radio')
    render(<App />)
    const links = within(nav()).getAllByRole('link')
    expect(links.map((a) => a.getAttribute('href'))).toEqual(SECTIONS.map((s) => s.path))
    expect(links.map((a) => a.textContent)).toEqual(SECTIONS.map((s) => s.label))
    for (const a of links) {
      expect(a).not.toHaveAttribute('tabindex')
      expect(a.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
      a.focus()
      expect(a).toHaveFocus()
    }
    // A settings sub-page marks Settings.
    expect(within(nav()).getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page')
    expect(links.filter((a) => a.hasAttribute('aria-current'))).toHaveLength(1)
  })

  // Enter on a focused link fires the same click event.
  it('navigates on a nav click and focuses the new heading', () => {
    render(<App />)
    fireEvent.click(within(nav()).getByRole('link', { name: 'Activity' }))
    expect(window.location.pathname).toBe('/activity')
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0)
    expect(screen.getByRole('heading', { level: 1, name: 'Activity' })).toHaveFocus()
    expect(within(nav()).getByRole('link', { name: 'Activity' })).toHaveAttribute('aria-current', 'page')
    // The brand tile holds the decorative duck (BrandIcon), so the link's name stays "FerroSpot".
    const brand = screen.getByRole('link', { name: 'FerroSpot' })
    expect(brand.querySelector('.brand-mark svg')).toHaveAttribute('aria-hidden', 'true')
    fireEvent.click(brand)
    expect(window.location.pathname).toBe('/')
    expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toHaveFocus()
  })

  it('does not move focus on the first render', () => {
    go('/networks')
    render(<App />)
    expect(screen.getByRole('heading', { level: 1, name: 'Networks' })).not.toHaveFocus()
  })
})

describe('sidebar', () => {
  it('collapses to the icon rail and remembers it per device', () => {
    const { unmount } = render(<Sidebar />)
    const toggle = screen.getByTestId('sidebar-toggle')
    const aside = toggle.closest('aside')
    expect(aside).not.toHaveAttribute('data-collapsed')
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(toggle)
    expect(aside).toHaveAttribute('data-collapsed', 'true')
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBe('collapsed')
    unmount()
    render(<Sidebar />)
    expect(screen.getByTestId('sidebar-toggle')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByTestId('sidebar-toggle'))
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBeNull()
  })

  it('keeps working when storage is unavailable', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
      removeItem: () => {
        throw new Error('denied')
      },
    }
    expect(loadCollapsed(broken)).toBe(false)
    expect(() => saveCollapsed(broken, true)).not.toThrow()
  })

  it('ends in three word rows, then Appearance and Collapse as icon buttons (#130)', () => {
    resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
    render(<Sidebar />)
    const tools = document.querySelector('.sidebar-tools')!
    expect([...tools.children].map((el) => el.textContent)).toEqual(['Display settings', 'About', 'Sign out', ''])
    const icons = within(tools.querySelector<HTMLElement>('.sidebar-icons')!).getAllByRole('button')
    // In the Tab order after Sign out: Appearance, then Collapse.
    expect(icons.map((b) => b.getAttribute('aria-label'))).toEqual(['Appearance: Auto', 'Collapse sidebar'])
    for (const b of icons) {
      // The tooltip is the name; no second, different `title`.
      expect(b).toHaveAttribute('data-tip', b.getAttribute('aria-label')!)
      expect(b).not.toHaveAttribute('title')
      expect(b).toHaveClass('tool-button')
    }
    const [appearance, collapse] = icons as [HTMLElement, HTMLElement]
    fireEvent.click(appearance)
    expect(appearance).toHaveAccessibleName('Appearance: Light')
    expect(appearance).toHaveAttribute('data-tip', 'Appearance: Light')
    expect(collapse).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(collapse)
    expect(collapse).toHaveAttribute('aria-pressed', 'true')
    expect(collapse).toHaveAccessibleName('Collapse sidebar')
    expect(document.body.textContent).not.toMatch(/Theme/)
    resetAuth()
  })

  it('hides an icon button\'s tooltip on Escape until focus or the pointer leaves (WCAG 1.4.13)', () => {
    render(<Sidebar />)
    const collapse = screen.getByTestId('sidebar-toggle')
    fireEvent.keyDown(collapse, { key: 'Enter' })
    expect(collapse).toHaveAttribute('data-tip')
    fireEvent.keyDown(collapse, { key: 'Escape' })
    expect(collapse).not.toHaveAttribute('data-tip')
    fireEvent.blur(collapse)
    expect(collapse).toHaveAttribute('data-tip', 'Collapse sidebar')
    fireEvent.keyDown(collapse, { key: 'Escape' })
    fireEvent.pointerLeave(collapse)
    expect(collapse).toHaveAttribute('data-tip', 'Collapse sidebar')
  })

  it('hides a hovered icon button\'s tooltip on Escape wherever focus is (WCAG 1.4.13)', () => {
    render(<Sidebar />)
    const appearance = screen.getByTestId('theme-toggle')
    fireEvent.pointerEnter(appearance)
    expect(appearance).not.toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(appearance).not.toHaveAttribute('data-tip')
    fireEvent.pointerLeave(appearance)
    expect(appearance).toHaveAttribute('data-tip', 'Appearance: Auto')
    // Not hovered: Escape elsewhere leaves it alone.
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(appearance).toHaveAttribute('data-tip', 'Appearance: Auto')
  })

  it('draws the brand row as tall as the status bar, with its bottom edge (#130)', () => {
    const css = readFileSync('src/shell.css', 'utf8')
    const brand = /\n  \.brand \{[^}]*\}/.exec(css)?.[0] ?? ''
    expect(brand).toContain('height: calc(var(--statusbar-h) + env(safe-area-inset-top));')
    expect(brand).toContain('border-bottom: 1px solid var(--border);')
    // Out to both edges of the sidebar, whose own top padding is gone.
    expect(brand).toContain('margin: 0 calc(-1 * var(--space-2)) var(--space-1);')
    expect(css).toContain('padding: 0 var(--space-2) max(var(--space-3), env(safe-area-inset-bottom));')
    expect(css).toMatch(/\.status-bar \{[^}]*height: calc\(var\(--statusbar-h\) \+ env\(safe-area-inset-top\)\);[^}]*border-bottom: 1px solid var\(--border\);/)
  })

  it('gives every nav item a tooltip for the icon rail', () => {
    render(<Sidebar />)
    for (const s of SECTIONS) {
      expect(within(nav()).getByRole('link', { name: s.label })).toHaveAttribute('title', s.label)
    }
  })
})

describe('Link and navigate', () => {
  function Where() {
    return <p data-testid="where">{usePathname()}</p>
  }

  it('leaves modified clicks and other targets to the browser', () => {
    const onClick = vi.fn()
    render(
      <>
        <Link to="/networks" onClick={onClick}>
          plain
        </Link>
        <Link to="/system" target="_blank">
          new tab
        </Link>
        <Where />
      </>,
    )
    for (const mod of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) {
      const ev = new MouseEvent('click', { bubbles: true, cancelable: true, [mod]: true })
      screen.getByText('plain').dispatchEvent(ev)
      expect(ev.defaultPrevented, mod).toBe(false)
    }
    expect(onClick).toHaveBeenCalledTimes(4)
    const blank = new MouseEvent('click', { bubbles: true, cancelable: true })
    screen.getByText('new tab').dispatchEvent(blank)
    expect(blank.defaultPrevented).toBe(false)
    expect(screen.getByTestId('where')).toHaveTextContent('/')

    act(() => {
      fireEvent.click(screen.getByText('plain'))
    })
    expect(onClick).toHaveBeenCalledTimes(5)
    expect(screen.getByTestId('where')).toHaveTextContent('/networks')
  })

  it('does nothing when asked to go to the current page', () => {
    go('/networks')
    const push = vi.spyOn(window.history, 'pushState')
    navigate('/networks')
    expect(push).not.toHaveBeenCalled()
    expect(window.scrollTo).not.toHaveBeenCalled()
    navigate('/system')
    expect(push).toHaveBeenCalledWith(null, '', '/system')
  })
})

describe('service activity slot', () => {
  it('shows applying / restarting in a status region on every page', () => {
    go('/settings/profiles')
    render(<App />)
    const slot = screen.getByTestId('service-activity')
    expect(slot).toHaveAttribute('role', 'status')
    expect(slot).toBeEmptyDOMElement()
    act(() => setServiceActivity({ state: 'applying' }))
    expect(slot).toHaveTextContent('Applying configuration')
    act(() => setServiceActivity({ state: 'restarting', services: ['mmdvm-host', 'ysf-gateway'] }))
    expect(slot).toHaveTextContent('Restarting services')
    expect(slot).toHaveTextContent('mmdvm-host, ysf-gateway')
    act(() => setServiceActivity({ state: 'idle' }))
    expect(slot).toBeEmptyDOMElement()
  })

  it("doesn't take the server's restart held for a call into the slot (#179)", () => {
    render(<App />)
    act(() => setRestartWaits([{ job: 'dmr_ids', services: ['mmdvm-host'], modes: ['DMR'], since: 0, until: 600 }]))
    expect(screen.getByTestId('service-activity')).toBeEmptyDOMElement()
    act(() => setRestartWaits([]))
  })
})

describe('restart notice (#179)', () => {
  it('says on every page which call a restart waits for, in a polite live region', () => {
    go('/activity')
    render(<App />)
    const notice = screen.getByTestId('restart-notice')
    expect(notice).toHaveAttribute('aria-live', 'polite')
    expect(notice).toBeEmptyDOMElement()
    const until = Date.UTC(2026, 11, 19, 18, 30, 0) / 1000
    act(() => setRestartWaits([{ job: 'dmr_ids', services: ['mmdvm-host'], modes: ['DMR'], since: until - 600, until }]))
    expect(notice).toHaveTextContent(
      /^Waiting for the call on DMR to end before restarting MMDVM-Host\. The hotspot waits until \d\d:\d\d:\d\d at most\.$/,
    )
    act(() => setRestartWaits([]))
    expect(notice).toBeEmptyDOMElement()
  })

  it('is left out of the kiosk view', () => {
    go('/simple')
    render(<App />)
    expect(screen.queryByTestId('restart-notice')).toBeNull()
  })
})

describe('theme toggle', () => {
  it('starts from the system theme and cycles light → dark → system, persisting it', () => {
    render(<ThemeToggle />)
    const root = document.documentElement
    const toggle = screen.getByRole('button', { name: 'Appearance: Auto' })
    expect(root.hasAttribute('data-theme')).toBe(false)
    // No screen says Theme or System for this setting (#130).
    expect(toggle).not.toHaveAttribute('title')

    fireEvent.click(toggle)
    expect(toggle).toHaveTextContent('Appearance: Light')
    expect(root.dataset.theme).toBe('light')
    expect(window.localStorage.getItem(THEME_KEY)).toBe('light')

    fireEvent.click(toggle)
    expect(toggle).toHaveTextContent('Appearance: Dark')
    expect(root.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark')

    fireEvent.click(toggle)
    expect(toggle).toHaveTextContent('Appearance: Auto')
    expect(root.hasAttribute('data-theme')).toBe(false)
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull()
  })

  it('restores a saved choice on load', () => {
    window.localStorage.setItem(THEME_KEY, 'dark')
    render(<ThemeToggle />)
    expect(screen.getByRole('button', { name: 'Appearance: Dark' })).toBeInTheDocument()
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('follows a change made in another tab, and ignores other keys', () => {
    render(<ThemeToggle />)
    const toggle = screen.getByTestId('theme-toggle')
    act(() => {
      window.localStorage.setItem(THEME_KEY, 'light')
      window.dispatchEvent(new StorageEvent('storage', { key: 'other' }))
    })
    expect(toggle).toHaveTextContent('Appearance: Auto')
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: THEME_KEY })))
    expect(toggle).toHaveTextContent('Appearance: Light')
    act(() => {
      window.localStorage.clear()
      window.dispatchEvent(new StorageEvent('storage', { key: null }))
    })
    expect(toggle).toHaveTextContent('Appearance: Auto')
  })

  it('still switches when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'QuotaExceededError')
    })
    render(<ThemeToggle />)
    fireEvent.click(screen.getByTestId('theme-toggle'))
    expect(document.documentElement.dataset.theme).toBe('light')
  })
})

describe('shell.css (phone first)', () => {
  // Vitest stubs CSS imports, so read the files (tests run from web/).
  const css = readFileSync('src/shell.css', 'utf8') + readFileSync('src/index.css', 'utf8')

  it('widens with min-width queries only, at the 600 and 1024 px breakpoints', () => {
    expect(css).not.toMatch(/@media[^{]*max-width/)
    expect(css).toMatch(/@media \(min-width: 600px\)/)
    expect(css).toMatch(/@media \(min-width: 1024px\)/)
  })

  it('gives the bottom tab bar 48 px or more per target, icon above label', () => {
    expect(css).toMatch(/\n\.site-nav a,\n\.nav-button \{[^}]*flex-direction: column;[^}]*min-height: 3\.5rem;/)
  })

  it('sizes the sidebar 220 px and the rail 64 px', () => {
    const tokens = readFileSync('src/tokens.css', 'utf8')
    expect(tokens).toMatch(/--sidebar-w: 13\.75rem;/)
    expect(tokens).toMatch(/--rail-w: 4rem;/)
  })

  it('ends a status bar callsign that does not fit with an ellipsis', () => {
    for (const rule of [/\n\.sb-now \.callsign \{([^}]*)\}/, /\n\.sb-station \{([^}]*)\}/]) {
      const body = rule.exec(css)?.[1] ?? ''
      expect(body).toMatch(/min-width: 0;/)
      expect(body).toMatch(/overflow: hidden;/)
      expect(body).toMatch(/text-overflow: ellipsis;/)
    }
    expect(/\n\.sb-now \.callsign \{([^}]*)\}/.exec(css)?.[1]).not.toMatch(/flex: none;/)
  })

  it('snaps the phone pages and only animates when motion is allowed', () => {
    expect(css).toMatch(/scroll-snap-type: x mandatory;/)
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*\.pager-track \{\s*scroll-behavior: smooth;/)
  })
})
