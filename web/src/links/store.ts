// What each link provider can do on this hotspot (`GET /api/v1/links`),
// shared by every control on the page: the Networks page, the Networks card's
// sheet and the mode pills' sheets. Asked for when the first control mounts,
// again after each change and when the stream's link fields change (a change
// from another browser, a reflector dropping us).
import { useEffect } from 'react'
import { useAuth } from '../auth/session.ts'
import { feedSlice, useFeedSlice } from '../connection.ts'
import { createStore, useStore } from '../store.ts'
import { getLinks, type Provider } from './api.ts'

export interface LinksState {
  providers?: Provider[]
  error?: string
}

const store = createStore<LinksState>({})
let asking: Promise<void> | undefined

/** Ask the hotspot again (at most one request at a time). */
export function refreshLinks(): Promise<void> {
  asking ??= getLinks()
    .then(
      (providers) => store.set({ providers }),
      (err: unknown) => store.set({ ...store.get(), error: err instanceof Error ? err.message : String(err) }),
    )
    .finally(() => {
      asking = undefined
    })
  return asking
}

/** Forget what was loaded (tests, sign-out). */
export function resetLinks(): void {
  store.set({})
  asking = undefined
}

const LINK_FIELDS = feedSlice('ysf_link', 'ysf_gateway', 'dmr_networks', 'm17_gateway')

/** The providers, loaded while someone is signed in or an anonymous viewer
 * looks (#509: the list is read-only and open to viewers). */
export function useLinks(): LinksState {
  const status = useAuth().status
  const may = status === 'signed-in' || status === 'viewer'
  const feed = useFeedSlice(LINK_FIELDS)
  const s = feed.snapshot
  // A string that changes when the link state the stream carries does.
  // M17's configured reflector and module (`targets.current`) come with the
  // list, so a change from another browser shows once m17-gateway reports it.
  const m17 = s?.m17_gateway
  const key = JSON.stringify([s?.ysf_link, s?.ysf_gateway?.action, s?.ysf_gateway?.reflector, s?.dmr_networks, m17?.action, m17?.reflector, m17?.module])
  useEffect(() => {
    if (may) void refreshLinks()
  }, [may, status, key])
  return useStore(store, (x) => x)
}

/** What is loaded, without asking the hotspot: for a part of a page that
 * shouldn't add a request to its first load (#508's key check line). */
export function useLinksSnapshot(): LinksState {
  return useStore(store, (x) => x)
}

/** One mode's provider, if the hotspot has it. */
export function useProvider(mode: string): LinksState & { provider?: Provider } {
  const state = useLinks()
  return { ...state, provider: state.providers?.find((p) => p.mode === mode) }
}
