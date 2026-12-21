// Callsign lookup links (#297, docs/ux.md "Callsign lookup links"): a plain
// link to the caller's page on a public callsign site. Nothing is fetched
// from the site, by the hotspot or the browser, until the user opens it: no
// prefetch, no API, no login, no proxy.

export type LookupSite = 'qrz' | 'hamqth' | 'radioid' | 'off'

/** Every value of `[web] lookup`, the station's default (#304). */
export const LOOKUP_VALUES: readonly LookupSite[] = ['qrz', 'hamqth', 'radioid', 'off']

/** The station default when the hotspot doesn't say (`[web] lookup`'s own
 * default): QRZ.com. */
export const STATION_LOOKUP_FALLBACK: LookupSite = 'qrz'

/** Each site: its short name (for labels) and its page for a callsign. */
export const LOOKUP_SITES: Record<Exclude<LookupSite, 'off'>, { name: string; url: (call: string) => string }> = {
  qrz: { name: 'QRZ', url: (call) => `https://www.qrz.com/db/${call}` },
  hamqth: { name: 'HamQTH', url: (call) => `https://www.hamqth.com/${call}` },
  radioid: { name: 'RadioID', url: (call) => `https://radioid.net/database/view?callsign=${call}` },
}

/** An amateur callsign: a prefix of 1 to 3 characters, a digit, then a
 * suffix of up to 4 characters ending in a letter (N0P, NZ0P, 2E0ABC,
 * HB9ABC, 3DA0RU). Numeric DMR IDs, talkgroups and reflector names
 * (TG 91, FCS00290, US-KCWide) don't match. */
const CALLSIGN = /^(?=[A-Z0-9]*[A-Z][A-Z0-9]*\d)[A-Z0-9]{1,3}\d[A-Z0-9]{0,3}[A-Z]$/

/** Placeholders that look like callsigns but aren't anyone's. */
const PLACEHOLDERS = new Set(['N0CALL', 'NOCALL', 'MYCALL'])

/**
 * The base callsign to look up, or undefined when `raw` isn't one.
 * Drops a `-SUFFIX` (`NZ0P-DEREK`, a YSF radio's name) and portable markers
 * (`NZ0P/P`, `VE3/NZ0P`, `W1AW/4`): of the parts around `/`, the one that is
 * a callsign is kept; with two (`F/G4KLX` has one), the longer one.
 */
export function baseCallsign(raw: string): string | undefined {
  const call = raw.trim().toUpperCase().split('-')[0]!
  const parts = call.split('/').filter((p) => CALLSIGN.test(p))
  if (parts.length === 0) return undefined
  const base = parts.reduce((a, b) => (b.length > a.length ? b : a))
  return PLACEHOLDERS.has(base) ? undefined : base
}

/** The link for `raw` on `site`: its URL, the site's name and the base call,
 * or undefined when lookups are off or `raw` isn't a callsign. */
export function lookupLink(raw: string, site: LookupSite): { href: string; site: string; call: string } | undefined {
  if (site === 'off') return undefined
  const call = baseCallsign(raw)
  if (!call) return undefined
  const s = LOOKUP_SITES[site]
  return { href: s.url(encodeURIComponent(call)), site: s.name, call }
}
