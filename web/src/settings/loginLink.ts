// A link to one DMR network's login fields in Settings → Network logins (#440):
// the Networks card's *Auth failed* row points here. Kept free of imports so
// the dashboard can build the link without loading the settings code.

/** The query that names the network: `/settings/networks?network=BM`. */
export const NETWORK_QUERY = 'network'

/** The app path (a root path: `Link` puts it under the base, decision 84)
 * to the login fields of the DMR network called `name`. */
export function networkLoginPath(name: string): string {
  return `/settings/networks?${new URLSearchParams({ [NETWORK_QUERY]: name }).toString()}`
}

/** The network a query string (`?network=BM`) names, if any. */
export function linkedNetwork(search: string): string | undefined {
  return new URLSearchParams(search).get(NETWORK_QUERY) || undefined
}

/** The query that names a slot's talkgroup choice: `&slot=2` (#510). */
export const SLOT_QUERY = 'slot'

/** The app path to slot `slot`'s talkgroup choice on the DMR network called
 * `name`: the Networks card's *Change in Settings* (#509, #510). */
export function talkgroupsPath(name: string, slot: number): string {
  return `/settings/networks?${new URLSearchParams({ [NETWORK_QUERY]: name, [SLOT_QUERY]: String(slot) }).toString()}`
}

/** The query that names a field to focus: `?focus=station.dmr_id` (#622). */
export const FOCUS_QUERY = 'focus'

/** The app path to Settings page `page` with focus on the field at `path`:
 * a DMR network's *Edit DMR ID* (#622). */
export function fieldFocusPath(page: string, path: string): string {
  return `/settings/${page}?${new URLSearchParams({ [FOCUS_QUERY]: path }).toString()}`
}

/** The field a query string names, if any. */
export function linkedField(search: string): string | undefined {
  return new URLSearchParams(search).get(FOCUS_QUERY) || undefined
}

/** The slot (1 or 2) a query string names, if any. */
export function linkedSlot(search: string): number | undefined {
  const slot = new URLSearchParams(search).get(SLOT_QUERY)
  return slot === '1' || slot === '2' ? Number(slot) : undefined
}
