// Every route of the web UI. The performance, accessibility, keyboard and
// layout checks run on each one, opened as a first load (bookmark or reload).
// The list comes from the app's own route table (web/src/routes.ts, the page
// map in docs/ux.md, decision 27), so a route added there is checked here
// without a change to the suite.
//
// A route counts as built when its page shows its own top-level heading.
// Pages that are still placeholders show their heading too, so every route
// is checked; `planned` names the issue that fills the page in, for reports.
import { REDIRECTS, ROUTES as APP_ROUTES } from '../src/routes.ts'

export interface Route {
  /** URL path. */
  path: string
  /** Short name, used in test titles and reports. */
  name: string
  /** The page's `h1`, which shows the route has rendered. */
  heading: RegExp
  /** The issue that builds or fills the route, while it is a placeholder. */
  planned?: string
}

/** Issues that fill in today's placeholder pages (web/src/routes.ts). */
const PLANNED: Readonly<Record<string, string>> = {
  settings: '#40, #125',
  'settings-profiles': '#43',
}

/** Pages whose `h1` isn't the route's title: the simple view's hidden
 * heading leads with the hotspot's name (`ferro-pi5: simple view`, #36). */
const HEADINGS: Readonly<Record<string, RegExp>> = {
  simple: /simple view$/i,
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const ROUTES: Route[] = APP_ROUTES.map((r) => ({
  path: r.path,
  name: r.id,
  heading: HEADINGS[r.id] ?? new RegExp(`^${escape(r.title)}$`),
  planned: PLANNED[r.id] ?? (r.id.startsWith('settings-') ? PLANNED.settings : undefined),
}))

/** Old paths (bookmarks from before the UX pass) and where they lead. */
export const OLD_PATHS = Object.entries(REDIRECTS).map(([from, to]) => ({ from, to }))

/** Skip note for a route that does not exist yet. */
export const plannedNote = (r: Route) =>
  `${r.path} (${r.name}) is not built yet (${r.planned ?? 'no issue'}); it is checked as soon as it shows its heading`
