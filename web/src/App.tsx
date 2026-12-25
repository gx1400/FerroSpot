import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import BrandLockup from './BrandLockup.tsx'
import { lazyPage } from './chunk.ts'
import ConnectionBanner from './ConnectionBanner.tsx'
import { feedSlice, useConnectionLost, useFeedSlice } from './connection.ts'
import { radioName, useCurrentRadio } from './currentRadio.ts'
import CallAnnouncer from './CallAnnouncer.tsx'
import { DisplaySettingsHost } from './DisplaySettings.tsx'
import DuckHost from './duck/DuckHost.tsx'
import ErrorBoundary from './ErrorBoundary.tsx'
import { replace, usePathname } from './location.ts'
import Palette from './Palette.tsx'
import { isPaletteKey } from './palette.ts'
import { useKeepHistory } from './activity/history.ts'
import Activity from './pages/Activity.tsx'
import Dashboard from './pages/Dashboard.tsx'
import NotFound from './pages/NotFound.tsx'
import Placeholder from './pages/Placeholder.tsx'
import { documentTitle, matchRoute, redirectFor, type Route } from './routes.ts'
import Sidebar from './Sidebar.tsx'
import RestartNotice from './RestartNotice.tsx'
import StatusBar from './StatusBar.tsx'

// Clickable prototypes of screens not built yet (docs/ux.md, decision 21).
// `MODE` is a build-time constant, so normal builds drop this import and its
// chunk; their routes keep the placeholder page.
const Prototype =
  import.meta.env.MODE === 'demo' ? lazyPage(() => import('./demo/prototypes/index.tsx')) : undefined

const HOST = feedSlice('host')
// Each page chunk reloads the page once if an update removed it (chunk.ts).
// About and Attributions (#259): one chunk, loaded when first opened.
const About = lazyPage(() => import('./pages/About.tsx'))
const Attributions = lazyPage(() => import('./pages/About.tsx').then((m) => ({ default: m.Attributions })))
// Settings and its config pages (#40): one chunk, loaded when first opened.
const Settings = lazyPage(() => import('./settings/Settings.tsx'))
// System → Logs (#28): loaded when first opened.
const Logs = lazyPage(() => import('./pages/Logs.tsx'))
// The System page (#126): loaded when first opened.
const System = lazyPage(() => import('./pages/System.tsx'))
// Networks and its link control (#241): loaded when first opened.
const Networks = lazyPage(() => import('./pages/Networks.tsx'))
// First-run setup (#127): loaded when first opened.
const Setup = lazyPage(() => import('./setup/Setup.tsx'))

// The simple view (#36), a kiosk's only page: loaded when first opened.
const Simple = lazyPage(() => import('./pages/Simple.tsx'))

const loading = <p className="empty">Loading…</p>

function Page({ route, path }: { route?: Route; path: string }) {
  if (route === undefined) {
    return <NotFound path={path} />
  }
  if (route.id === 'dashboard') return <Dashboard />
  if (route.id === 'activity') return <Activity />
  if (route.id === 'about' || route.id === 'attributions') {
    return (
      // One column for the lockup and the page, centred in the main area, so
      // the lockup sits on the page's centre line (#271).
      <div className="about-column">
        {/* The About page's lockup, its largest paint: requested at once,
            beside the page's chunk instead of after it (#259). */}
        {route.id === 'about' && <BrandLockup className="about-lockup" priority />}
        <Suspense fallback={loading}>{route.id === 'about' ? <About /> : <Attributions />}</Suspense>
      </div>
    )
  }
  if (route.id === 'system') {
    return (
      <Suspense fallback={loading}>
        <System />
      </Suspense>
    )
  }
  if (route.id === 'networks') {
    return (
      <Suspense fallback={loading}>
        <Networks route={route} />
      </Suspense>
    )
  }
  if (route.id === 'simple') {
    // No "Loading…" text first: the page draws its own connecting line.
    return (
      <Suspense fallback={null}>
        <Simple />
      </Suspense>
    )
  }
  if (route.id === 'setup') {
    return (
      <Suspense fallback={loading}>
        <Setup />
      </Suspense>
    )
  }
  if (route.id === 'system-logs') {
    return (
      <Suspense fallback={loading}>
        <Logs />
      </Suspense>
    )
  }
  // Every settings page, built or not, opens in the Settings shell: the
  // list beside the page on desktop (#429). Security and the pages not
  // built yet draw their own content in its tile (settings/Settings.tsx).
  if (route.id === 'settings' || route.id.startsWith('settings-')) {
    return (
      <Suspense fallback={loading}>
        <Settings page={route.id === 'settings' ? undefined : route.id.slice('settings-'.length)} />
      </Suspense>
    )
  }
  if (route.prototype && Prototype) {
    return (
      <Suspense fallback={loading}>
        <Prototype route={route} />
      </Suspense>
    )
  }
  return <Placeholder route={route} />
}

/** App shell: skip link, navigation, status bar, the lost-contact banner
 * (#111), the page and the palette. The kiosk view gets the banner and the
 * page alone. */
export default function App() {
  const path = usePathname()
  const route = matchRoute(path)
  const main = useRef<HTMLElement>(null)
  const firstRender = useRef(true)
  const [palette, setPalette] = useState(false)
  const closePalette = useCallback(() => setPalette(false), [])
  const openPalette = useCallback(() => setPalette(true), [])
  // Keeps the one shared connection (connection.ts) open while the layout
  // switches between the shell and the kiosk view, which remounts the status
  // bar and the banner. Re-renders only when contact is lost or back.
  useConnectionLost()
  // Records calls on every page, so the Activity page has what was heard
  // while another page was shown (activity/history.ts). Never re-renders.
  useKeepHistory()

  // Old paths (`/links`, `/config`, `/profiles`) move to their new home.
  useEffect(() => {
    const to = redirectFor(path)
    if (to) replace(to + window.location.search + window.location.hash)
  }, [path])

  // The hotspot's name leads the title (#186), so tabs and windows of two
  // hotspots differ: `ferro-pi5 · FerroSpot`.
  const name = radioName(useCurrentRadio(), useFeedSlice(HOST).snapshot?.host)
  useEffect(() => {
    document.title = documentTitle(route, name)
  }, [route, name])

  // After in-app navigation, move focus to the new page's heading so screen
  // readers announce it and Tab starts from the page, as on a full load.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false
      return
    }
    const root = main.current
    const h1 = root?.querySelector<HTMLElement>('h1')
    if (h1 || !root) {
      h1?.focus()
      return
    }
    // A page in its own chunk draws its heading once the chunk is in.
    const watch = new MutationObserver(() => {
      const late = root.querySelector<HTMLElement>('h1')
      if (!late) return
      watch.disconnect()
      late.focus()
    })
    watch.observe(root, { childList: true, subtree: true })
    return () => watch.disconnect()
  }, [route])

  useEffect(() => {
    if (route?.kiosk) return
    const onKey = (e: KeyboardEvent) => {
      if (isPaletteKey(e)) {
        e.preventDefault()
        setPalette((open) => !open)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [route?.kiosk])

  const page = (
    <main id="main" ref={main} tabIndex={-1} data-kiosk={route?.kiosk || undefined}>
      <ErrorBoundary resetKey={path}>
        <Page route={route} path={path} />
      </ErrorBoundary>
      {/* The rusty duck easter egg, last in <main> (docs/ux.md). Never on
          the kiosk view: nothing there is focusable or tappable (#36). */}
      {!route?.kiosk && <DuckHost />}
    </main>
  )

  return (
    <>
      {route?.kiosk ? (
        <>
          <ConnectionBanner />
          {page}
        </>
      ) : (
        <div className="app">
          <a className="skip-link" href="#main">
            Skip to content
          </a>
          <Sidebar current={route} />
          <div className="app-body">
            <StatusBar onSearch={openPalette} />
            <ConnectionBanner />
            <RestartNotice />
            {page}
          </div>
          {palette && <Palette onClose={closePalette} />}
        </div>
      )}
      <DisplaySettingsHost />
      <CallAnnouncer />
    </>
  )
}
