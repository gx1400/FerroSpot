// Command palette entries and matching (docs/ux.md, "Navigation"). Pure, unit-tested.
import { LOGIN_PATH, signOut } from './auth/session.ts'
import { setAllCollapsed } from './dashboard/collapse.ts'
import type { Call } from './feed.ts'
import type { IconName } from './icons.tsx'
import { leave } from './location.ts'
import { DEMO, routeTable, SECTIONS, SETTINGS_PAGES } from './routes.ts'

export interface PaletteItem {
  id: string
  label: string
  /** Shown after the label: where it lives or what it does. */
  hint: string
  group: 'Go to' | 'Settings' | 'Callsigns' | 'Actions'
  icon: IconName
  /** Where Enter goes; absent for an action that isn't available yet. */
  to?: string
  /** What Enter does instead of going somewhere. */
  run?: () => void
  /** Extra words that match, e.g. old page names. */
  keywords?: string
}

/** Sections, settings pages, the kiosk view and the actions, planned ones too. */
const ALL_ITEMS: readonly PaletteItem[] = [
  ...SECTIONS.map(
    (s): PaletteItem => ({
      id: `go-${s.id}`,
      label: s.label,
      hint: 'Section',
      group: 'Go to',
      icon: s.icon,
      to: s.path,
      keywords: s.id === 'networks' ? 'links reflector' : s.id === 'settings' ? 'config' : '',
    }),
  ),
  { id: 'go-simple', label: 'Simple view', hint: 'Kiosk', group: 'Go to', icon: 'monitor', to: '/simple' },
  {
    id: 'go-logs',
    label: 'Logs',
    hint: 'System',
    group: 'Go to',
    icon: 'system',
    to: '/system/logs',
    keywords: 'log journal errors warnings debug mmdvm dmrgateway ysfgateway mosquitto broker',
  },
  ...SETTINGS_PAGES.map(
    (p): PaletteItem => ({
      id: `settings-${p.page}`,
      label: p.title,
      hint: 'Settings',
      group: 'Settings',
      icon: 'settings',
      to: `/settings/${p.page}`,
      // The old name (#445) keeps matching after the rename.
      keywords: p.page === 'networks' ? `${p.summary} networks` : p.summary,
    }),
  ),
  {
    id: 'go-about',
    label: 'About FerroSpot',
    hint: 'Version and updates',
    group: 'Go to',
    icon: 'info',
    to: '/about',
    keywords: 'version update check licence license attributions credits contributors github help',
  },
  { id: 'act-link', label: 'Link a YSF reflector', hint: 'Coming soon', group: 'Actions', icon: 'link' },
  { id: 'act-restart', label: 'Restart a service', hint: 'Coming soon', group: 'Actions', icon: 'action' },
  {
    id: 'act-expand-cards',
    label: 'Expand all cards',
    hint: 'Dashboard',
    group: 'Actions',
    icon: 'down',
    keywords: 'open unfold dashboard',
    run: () => setAllCollapsed(false),
  },
  {
    id: 'act-collapse-cards',
    label: 'Collapse all cards',
    hint: 'Dashboard',
    group: 'Actions',
    icon: 'up',
    keywords: 'fold close dashboard',
    run: () => setAllCollapsed(true),
  },
  {
    id: 'act-sign-out',
    label: 'Sign out',
    hint: 'Account',
    group: 'Actions',
    icon: 'logout',
    keywords: 'log out logout',
    run: () => leave(LOGIN_PATH, () => void signOut()),
  },
]

/** The entries of a build. A release offers only what it has (#575): no
 * page it has no route to, no planned action that does nothing yet. */
export function paletteItems(demo: boolean): readonly PaletteItem[] {
  if (demo) return ALL_ITEMS
  const routes = routeTable(false)
  return ALL_ITEMS.filter((i) => (i.to ? routes.some((r) => r.path === i.to) : !!i.run))
}
export const STATIC_ITEMS = paletteItems(DEMO)

/** The palette's "Sign in" for an anonymous viewer (decision 53). */
export const SIGN_IN_ITEM: PaletteItem = {
  id: 'act-sign-in',
  label: 'Sign in',
  hint: 'Account',
  group: 'Actions',
  icon: 'lock',
  to: '/login',
  keywords: 'log in login account',
}

/** The static entries for someone signed in, or for a viewer: "Sign in"
 * instead of "Sign out". */
export function staticItems(signedIn: boolean): readonly PaletteItem[] {
  if (signedIn) return STATIC_ITEMS
  return [...STATIC_ITEMS.filter((i) => i.id !== 'act-sign-out'), SIGN_IN_ITEM]
}

/** One entry per callsign in the activity, newest first. */
export function callsignItems(calls: readonly Call[]): PaletteItem[] {
  const seen = new Set<string>()
  const items: PaletteItem[] = []
  for (const c of calls) {
    if (seen.has(c.from)) continue
    seen.add(c.from)
    items.push({
      id: `call-${c.from}`,
      label: c.from,
      hint: `${c.mode} · ${c.to}`,
      group: 'Callsigns',
      icon: 'user',
      to: `/activity?call=${encodeURIComponent(c.from)}`,
    })
  }
  return items
}

/** How well `query` matches `text`: higher is better, 0 is no match.
 * Prefix > word start > substring > letters in order (fuzzy). */
export function score(query: string, text: string): number {
  const q = query.trim().toLowerCase()
  const t = text.toLowerCase()
  if (q === '') return 1
  if (t.startsWith(q)) return 4
  if (t.includes(` ${q}`)) return 3
  if (t.includes(q)) return 2
  let i = 0
  for (const ch of t) {
    if (ch === q[i]) i++
    if (i === q.length) return 1
  }
  return 0
}

/** Matching items, best first; ties keep their order. Callsigns only show
 * once the user types, so the empty palette lists places to go. */
export function filterItems(items: readonly PaletteItem[], query: string): PaletteItem[] {
  const typed = query.trim() !== ''
  // Keywords are long text: they match whole words only, never letter by letter.
  const kw = (item: PaletteItem) => (typed && score(query, item.keywords ?? '') >= 2 ? 2 : 0)
  return items
    .map((item, i) => ({ item, i, s: Math.max(score(query, item.label), kw(item)) }))
    .filter(({ item, s }) => s > 0 && (typed || item.group !== 'Callsigns'))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map(({ item }) => item)
}

/** Whether a key event is the palette shortcut, Ctrl+K or Cmd+K. */
export const isPaletteKey = (e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey'>) =>
  (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k'
