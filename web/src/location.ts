// Client-side navigation over the History API, without a router library.
import { useSyncExternalStore } from 'react'

/** Fired on `window` after `navigate` changes the URL (pushState fires nothing). */
const NAVIGATE_EVENT = 'ferrospot:navigate'

function subscribe(onChange: () => void): () => void {
  window.addEventListener('popstate', onChange)
  window.addEventListener(NAVIGATE_EVENT, onChange)
  return () => {
    window.removeEventListener('popstate', onChange)
    window.removeEventListener(NAVIGATE_EVENT, onChange)
  }
}

const getPathname = () => window.location.pathname
const getSearch = () => window.location.search

/** The current path; re-renders on navigation and on back/forward. */
export function usePathname(): string {
  return useSyncExternalStore(subscribe, getPathname)
}

/** The query string (`?call=N0CALL`, or `''`); re-renders when it changes,
 * including through `replace` on the same path. */
export function useSearch(): string {
  return useSyncExternalStore(subscribe, getSearch)
}

/** Asked before `navigate` leaves the page: `false` holds the navigation
 * (the guard then asks the user and calls `navigate(to, { force: true })`).
 * One at a time; Settings sets it while it has unsaved changes. Back and
 * forward aren't held: the History API can't cancel them. */
export type LeaveGuard = (to: string) => boolean
let guard: LeaveGuard | undefined

/** Set (or with `undefined` clear) the leave guard; returns a function that
 * clears it again if it is still this one. */
export function setLeaveGuard(g: LeaveGuard | undefined): () => void {
  guard = g
  return () => {
    if (guard === g) guard = undefined
  }
}

/** Go to a same-origin path without reloading the page. Going to the page
 * already shown does nothing. */
export function navigate(to: string, opts: { force?: boolean } = {}): void {
  const { pathname, search, hash } = window.location
  if (to === pathname + search + hash) {
    return
  }
  if (!opts.force && guard && !guard(to)) return
  window.history.pushState(null, '', to)
  window.scrollTo(0, 0)
  window.dispatchEvent(new Event(NAVIGATE_EVENT))
}

/** Swap the current history entry for `to` (redirects: Back skips the old path). */
export function replace(to: string): void {
  window.history.replaceState(null, '', to)
  window.dispatchEvent(new Event(NAVIGATE_EVENT))
}
