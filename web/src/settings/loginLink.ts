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
