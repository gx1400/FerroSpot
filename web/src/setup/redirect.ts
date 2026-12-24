// The once-per-tab rule of the dashboard's redirect to setup (#127,
// entry.tsx): a tab is sent to `/setup` once, so Back to the dashboard
// stays there.

export const SETUP_PATH = '/setup'

/** Set in `sessionStorage` once this tab was sent to setup. */
export const REDIRECTED_KEY = 'ferrospot.setup.redirected'

/** Whether this tab was sent to setup before; marks it if not. A browser
 * without storage is sent once per page load. */
let sentThisLoad = false
export function sentBefore(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.sessionStorage): boolean {
  try {
    if (storage?.getItem(REDIRECTED_KEY)) return true
    storage?.setItem(REDIRECTED_KEY, '1')
  } catch {
    // Storage off (private mode, a policy): this page load only.
  }
  const before = sentThisLoad
  sentThisLoad = true
  return before
}

/** For tests. */
export function resetSent(): void {
  sentThisLoad = false
}
