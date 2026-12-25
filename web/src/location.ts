// Client-side navigation over the History API, without a router library.
import { useSyncExternalStore } from 'react'
import { appPath, withBase } from './base.ts'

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

/** The app's path now (`/activity`), without the base path (base.ts). */
export const currentPath = (): string => appPath(window.location.pathname)
const getPathname = currentPath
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

const getHash = () => window.location.hash

/** The fragment (`#m17`, or `''`): a part of the page a link names. */
export function useHash(): string {
  return useSyncExternalStore(subscribeHash, getHash)
}

function subscribeHash(onChange: () => void): () => void {
  const off = subscribe(onChange)
  window.addEventListener('hashchange', onChange)
  return () => {
    off()
    window.removeEventListener('hashchange', onChange)
  }
}

/** Asked before an in-app move to `to` (a path, or `/login` for signing
 * out): `true` holds the move, and the guard calls `go` later to make it.
 * The settings page sets one while its draft has unsaved changes (#337). */
export type LeaveGuard = (to: string, go: () => void) => boolean

let guard: LeaveGuard | undefined

/** Set the one guard; the returned function removes it again. */
export function setLeaveGuard(g: LeaveGuard): () => void {
  guard = g
  return () => {
    if (guard === g) guard = undefined
  }
}

/** Make a move to `to` with `go`, unless the guard holds it. Back and
 * Forward don't come through here. */
export function leave(to: string, go: () => void): void {
  if (guard?.(to, go)) return
  go()
}

/** Go to a same-origin path without reloading the page. Going to the page
 * already shown does nothing. */
export function navigate(to: string): void {
  const { pathname, search, hash } = window.location
  const target = withBase(to)
  if (target === pathname + search + hash) {
    return
  }
  leave(to, () => go(target))
}

function go(target: string): void {
  window.history.pushState(null, '', target)
  // The new page starts at its top: the document scrolls on phones and
  // tablets, <main> on a desktop (decision 76).
  window.scrollTo(0, 0)
  document.getElementById('main')?.scrollTo?.(0, 0)
  window.dispatchEvent(new Event(NAVIGATE_EVENT))
}

/** Swap the current history entry for `to` (redirects: Back skips the old path). */
export function replace(to: string): void {
  window.history.replaceState(null, '', withBase(to))
  window.dispatchEvent(new Event(NAVIGATE_EVENT))
}
