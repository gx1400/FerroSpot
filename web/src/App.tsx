import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import ConnectionBanner from './ConnectionBanner.tsx'
import { feedSlice, useConnectionLost, useFeedSlice } from './connection.ts'
import { radioName, useCurrentRadio } from './currentRadio.ts'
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
import StatusBar from './StatusBar.tsx'

// Clickable prototypes of screens not built yet (docs/ux.md, decision 21).
// `MODE` is a build-time constant, so normal builds drop this import and its
// chunk; their routes keep the placeholder page.
const Prototype =
  import.meta.env.MODE === 'demo' ? lazy(() => import('./demo/prototypes/index.tsx')) : undefined

const HOST = feedSlice('host')

function Page({ route, path }: { route?: Route; path: string }) {
  if (route === undefined) {
    return <NotFound path={path} />
  }
  if (route.id === 'dashboard') return <Dashboard />
  if (route.id === 'activity') return <Activity />
  if (route.prototype && Prototype) {
    return (
      <Suspense fallback={<p className="empty">Loading…</p>}>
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
    main.current?.querySelector<HTMLElement>('h1')?.focus()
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
            {page}
          </div>
          {palette && <Palette onClose={closePalette} />}
        </div>
      )}
    </>
  )
}
