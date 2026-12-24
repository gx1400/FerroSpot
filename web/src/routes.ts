/// <reference types="vite/client" />
// Route table and pure routing helpers (docs/ux.md, "Page map"). The server
// answers every non-API path with `index.html`, so the client decides which
// page a path shows.
import type { IconName } from './icons.tsx'

/** The five top-level sections of the main navigation. */
export type SectionId = 'dashboard' | 'activity' | 'networks' | 'system' | 'settings'

export interface Route {
  /** Unique; settings sub-pages are `settings-<page>`. */
  id: string
  path: string
  /** Page heading and document title. */
  title: string
  /** What the page will hold, shown while it is still a placeholder. */
  summary: string
  /** The navigation section it belongs to (`aria-current`). */
  section?: SectionId
  /** Full-screen view without navigation or status bar (kiosk displays). */
  kiosk?: boolean
  /** Has a clickable prototype in the public demo build (decision 21). */
  prototype?: boolean
  /** Needs a sign-in even while the anonymous view is on (decision 53):
   * a viewer who opens it is sent to the sign-in page and back. */
  signIn?: boolean
}

export interface Section {
  id: SectionId
  path: string
  label: string
  icon: IconName
}

export const SECTIONS: readonly Section[] = [
  { id: 'dashboard', path: '/', label: 'Dashboard', icon: 'dashboard' },
  { id: 'activity', path: '/activity', label: 'Activity', icon: 'activity' },
  { id: 'networks', path: '/networks', label: 'Networks', icon: 'networks' },
  { id: 'system', path: '/system', label: 'System', icon: 'system' },
  { id: 'settings', path: '/settings', label: 'Settings', icon: 'settings' },
]

/** Settings sub-pages, in the order of the settings list. */
export const SETTINGS_PAGES: readonly { page: string; title: string; summary: string }[] = [
  { page: 'station', title: 'Station', summary: 'Callsign, DMR ID, description and position.' },
  { page: 'radio', title: 'Radio', summary: 'Modem, port and frequencies.' },
  { page: 'modes', title: 'Modes', summary: 'Which digital modes the hotspot runs.' },
  { page: 'networks', title: 'Network logins', summary: 'DMR network and YSF reflector logins.' },
  { page: 'mqtt', title: 'MQTT', summary: 'The broker the services report to.' },
  { page: 'hostfiles', title: 'Host files', summary: 'Reflector and ID lists: sources, updates.' },
  { page: 'screen', title: 'Screen', summary: 'The OLED or Nextion screen on the hotspot.' },
  { page: 'profiles', title: 'Profiles', summary: 'Saved configurations you can switch between.' },
  { page: 'advanced', title: 'Advanced', summary: 'The raw configuration as TOML.' },
  { page: 'security', title: 'Security', summary: 'Who may look at the dashboard without signing in.' },
  { page: 'gps', title: 'GPS', summary: 'Position and clock check from a gpsd server, and the Satellites card.' },
  { page: 'aprs', title: 'APRS', summary: 'A beacon for this hotspot on the public APRS-IS network.' },
]

/** Settings pages that are built, not placeholders or demo prototypes: the
 * config editor's pages (`settings/pages.ts`, #40) and Security. */
export const BUILT_SETTINGS: ReadonlySet<string> = new Set([
  'station',
  'radio',
  'modes',
  'networks',
  'mqtt',
  'hostfiles',
  'screen',
  'security',
  'gps',
  'aprs',
])

/** The public demo build (`vite build --mode demo`). The e2e suite reads
 * this file in Node, without Vite's `env`: a release build. */
export const DEMO = import.meta.env?.MODE === 'demo'

/** Settings pages that aren't built: the demo shows their prototypes
 * (decision 21); release builds leave them out (#575). */
const UNBUILT: ReadonlySet<string> = new Set(
  SETTINGS_PAGES.filter((p) => !BUILT_SETTINGS.has(p.page)).map((p) => `settings-${p.page}`),
)

/** The settings list: release builds list only the built pages (#575). */
export const settingsList = (demo: boolean) => SETTINGS_PAGES.filter((p) => demo || BUILT_SETTINGS.has(p.page))
export const LISTED_SETTINGS = settingsList(DEMO)

const ALL_ROUTES: readonly Route[] = [
  {
    id: 'dashboard',
    path: '/',
    title: 'Dashboard',
    section: 'dashboard',
    summary: 'Live overview: now, activity, radio, networks, services and health.',
  },
  {
    id: 'activity',
    path: '/activity',
    title: 'Activity',
    section: 'activity',
    summary: 'The full last-heard history, with filters and callsign search.',
  },
  {
    id: 'networks',
    path: '/networks',
    title: 'Networks',
    section: 'networks',
    summary: 'DMR networks and the YSF reflector: login state and linking.',
  },
  {
    id: 'system',
    path: '/system',
    title: 'System',
    section: 'system',
    summary: 'Services, logs, versions, host files, resources and the modem.',
    signIn: true,
  },
  {
    id: 'system-logs',
    path: '/system/logs',
    title: 'Logs',
    section: 'system',
    summary: 'Every service’s log, live: filter, search, pause, copy and download.',
    signIn: true,
  },
  {
    id: 'settings',
    path: '/settings',
    title: 'Settings',
    section: 'settings',
    summary:
      'Station, radio, modes, networks, MQTT, host files, the screen, profiles and the raw TOML, checked as ' +
      'you type, with a preview of what changes before you apply.',
    signIn: true,
  },
  ...SETTINGS_PAGES.map(
    (p): Route => ({
      id: `settings-${p.page}`,
      path: `/settings/${p.page}`,
      title: p.title,
      section: 'settings',
      summary: p.summary,
      prototype: !BUILT_SETTINGS.has(p.page),
      signIn: true,
    }),
  ),
  {
    id: 'simple',
    path: '/simple',
    title: 'Simple view',
    summary: 'The live caller and recent activity in large type, for a kiosk screen.',
    kiosk: true,
  },
  {
    id: 'about',
    path: '/about',
    title: 'About',
    summary: 'Version, update check, licence, attributions and contributors.',
  },
  {
    id: 'attributions',
    path: '/about/attributions',
    title: 'Attributions',
    summary: 'The software and data FerroSpot ships with, and their licences.',
  },
  {
    id: 'setup',
    path: '/setup',
    title: 'Station setup',
    summary: 'Guided first-run setup: station, modem, modes and network.',
    signIn: true,
  },
]

/** The routes of a build: the demo has every one, a release no unbuilt
 * settings page. */
export const routeTable = (demo: boolean): readonly Route[] => (demo ? ALL_ROUTES : ALL_ROUTES.filter((r) => !UNBUILT.has(r.id)))
export const ROUTES = routeTable(DEMO)

/** Old paths and where they went; followed with `replaceState`. Only to a
 * route this build has. */
export const REDIRECTS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries({
    '/links': '/networks',
    '/config': '/settings',
    '/profiles': '/settings/profiles',
  }).filter(([, to]) => ROUTES.some((r) => r.path === to)),
)

export const APP_NAME = 'FerroSpot'

/** Drop trailing slashes so `/settings/` and `/settings` are the same page. */
export function normalisePath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '')
  return trimmed === '' ? '/' : trimmed
}

/** Where an old path moved to, or `undefined`. */
export function redirectFor(pathname: string): string | undefined {
  const path = normalisePath(pathname)
  return Object.hasOwn(REDIRECTS, path) ? REDIRECTS[path] : undefined
}

/** The route for a path, or `undefined` for the not-found page. Paths are
 * case-sensitive; an old path resolves to its new page. */
export function matchRoute(pathname: string): Route | undefined {
  const path = redirectFor(pathname) ?? normalisePath(pathname)
  return ROUTES.find((r) => r.path === path)
}

/** Browser tab title: the page first, so tabs stay distinguishable. */
export function documentTitle(route: Route | undefined, callsign?: string): string {
  const site = callsign ? `${callsign} · ${APP_NAME}` : APP_NAME
  if (route === undefined) {
    return `Page not found · ${site}`
  }
  return route.id === 'dashboard' ? site : `${route.title} · ${site}`
}

/** Whether a click on a link should be handled by the client-side router:
 * a plain primary-button click that nothing else has handled. Modified clicks
 * (new tab, new window, download) are left to the browser. */
export function isPlainLeftClick(e: {
  button: number
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  defaultPrevented: boolean
}): boolean {
  return (
    e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.defaultPrevented
  )
}
