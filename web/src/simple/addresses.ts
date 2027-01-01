// The host's IP addresses in the simple view's strip (#972, fs-ux's UI
// criteria lines 3 to 15): pure, so the rules are unit-tested. The server
// sends the interfaces already filtered and in order (`host_addrs.rs`) and
// leaves them out for a viewer who may not see them (decision 145).
import type { HostAddress } from '../feed.ts'
import { t } from '../i18n/index.ts'

/** Most interfaces shown; the rest are counted (line 7). */
export const MAX_SHOWN = 3

export interface Segment {
  /** The interface name, only when more than one interface has an address. */
  name?: string
  /** IPv4 first, then IPv6. */
  ips: string[]
}

/** What the strip shows after the host name. */
export type AddressLine =
  /** Unknown, loading, or not for this viewer: nothing (lines 9, 11, 14). */
  | { kind: 'none' }
  /** The host has no usable address (line 10). */
  | { kind: 'missing'; spoken: string }
  | { kind: 'shown'; segments: Segment[]; more: number; spoken: string }

const ipsOf = (a: HostAddress): string[] => [a.ipv4, a.ipv6].filter((ip): ip is string => ip !== undefined)

export function addressLine(addresses: readonly HostAddress[] | undefined): AddressLine {
  if (addresses === undefined) return { kind: 'none' }
  const withIps = addresses.filter((a) => ipsOf(a).length > 0)
  if (withIps.length === 0) return { kind: 'missing', spoken: t('simple.noAddress') }
  const named = withIps.length > 1
  const segments = withIps.map((a) => ({ ...(named && { name: a.name }), ips: ipsOf(a) }))
  const spoken = segments.map((s) => [s.name, s.ips.join(', ')].filter(Boolean).join(' ')).join('; ')
  return {
    kind: 'shown',
    segments: segments.slice(0, MAX_SHOWN),
    more: Math.max(0, segments.length - MAX_SHOWN),
    spoken: `${t('simple.addresses')}: ${spoken}`,
  }
}
