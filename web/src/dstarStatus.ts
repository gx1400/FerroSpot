// D-Star on the Networks card and the status bar (#634, fs-ux's UI criteria
// on the issue): the D-Star row, the REF problem rows and the pill. Pure,
// unit-tested (dstarStatus.test.ts).
import type { DstarGateway, DstarLink, Snapshot } from './feed.ts'
import { clock } from './format.ts'
import { t } from './i18n/index.ts'
import { isDegraded, type Status } from './status.ts'

const DOCS = 'https://github.com/gx1400/FerroSpot/blob/main/docs/dstar.md'

/** Where a REF row's help link goes (docs/dstar.md), in a new tab. */
export const DSTAR_HELP = {
  hosts: { href: `${DOCS}#host-files`, key: 'dashboard.dstar.hostsHelp' },
  registration: { href: `${DOCS}#registrations`, key: 'dashboard.dstar.registrationHelp' },
} as const

export type DstarHelp = keyof typeof DSTAR_HELP

export interface DstarRow {
  /** `dstar`, `dstar-ref-hosts` or `dstar-ref-login`. */
  id: string
  label: string
  status: Status
  help?: DstarHelp
}

/** Protocol names as their authors write them (never translated). */
const PROTOCOLS: Record<string, string> = { dplus: 'DPlus', dextra: 'DExtra', dcs: 'DCS', ccs: 'CCS' }

export const dstarOn = (s: Pick<Snapshot, 'modes'> | undefined) => s?.modes?.['D-Star']?.enabled === true

/** The D-Star row's state, the first that matches (criteria line 3): a link
 * that's up wins over an older failure (line 5), and *Not linked* is a
 * settled state, not a busy one (lines 4 and 7). `time` formats the
 * attempt's time in the display settings' clock (line 6). */
export function dstarRowStatus(
  links: readonly DstarLink[] | undefined,
  gateway: DstarGateway | undefined,
  time: (iso: string) => string = clock,
): Status {
  const linked = links?.find((l) => l.linked)
  if (linked) {
    const protocol = PROTOCOLS[linked.protocol] ?? linked.protocol.toUpperCase()
    const reflector = linked.reflector
    return { tone: 'ok', text: t('dashboard.dstar.linked', { reflector }), detail: t('dashboard.ysf.over', { protocol }), name: reflector }
  }
  const attempt = gateway?.last_attempt
  const asking = links?.[0]?.reflector ?? (attempt?.result === 'linking' ? attempt.reflector : undefined)
  if (asking) return { tone: 'pending', text: t('dashboard.dstar.linking', { reflector: asking }), name: asking }
  if (attempt?.result === 'refused' || attempt?.result === 'unreachable') {
    const params = { reflector: attempt.reflector, time: time(new Date(attempt.at_ms).toISOString()) }
    return attempt.result === 'refused'
      ? { tone: 'error', text: t('dashboard.dstar.refused'), detail: t('dashboard.dstar.refusedDetail', params), name: attempt.reflector }
      : { tone: 'warn', text: t('dashboard.dstar.unreachable'), detail: t('dashboard.dstar.unreachableDetail', params), name: attempt.reflector }
  }
  if (links) return { tone: 'pending', text: t('dashboard.now.notLinked'), settled: true }
  return { tone: 'pending', text: t('dashboard.dstar.noReport'), detail: t('dashboard.dstar.noReportDetail') }
}

/** The D-Star row, then the REF rows, only while they are a problem
 * (lines 8-12): no host list, then a read-only login. The server leaves
 * `ref_hosts` out while `dplus` is off. Empty with D-Star off. */
export function dstarRows(
  s: Pick<Snapshot, 'modes' | 'dstar_links' | 'dstar_gateway'> | undefined,
  time?: (iso: string) => string,
): DstarRow[] {
  if (!dstarOn(s)) return []
  const g = s?.dstar_gateway
  const rows: DstarRow[] = [{ id: 'dstar', label: 'D-Star', status: dstarRowStatus(s?.dstar_links, g, time) }]
  if (g?.ref_hosts === 0) {
    rows.push({
      id: 'dstar-ref-hosts',
      label: t('dashboard.dstar.refHostsLabel'),
      status: { tone: 'warn', text: t('dashboard.dstar.noRefHosts'), detail: t('dashboard.dstar.noRefHostsDetail') },
      help: 'hosts',
    })
  }
  if (g?.dplus_reply === 'OKRO') {
    rows.push({
      id: 'dstar-ref-login',
      label: t('dashboard.dstar.refLoginLabel'),
      status: { tone: 'warn', text: t('dashboard.dstar.readOnly'), detail: t('dashboard.dstar.readOnlyDetail') },
      help: 'registration',
    })
  }
  return rows
}

/** The D-Star pill's state in the status bar and the folded card (lines 15
 * and 16): the D-Star row's, or, while that isn't degraded, the first
 * degraded REF row's tone and chip text. `undefined` without a D-Star row. */
export function dstarSummary(rows: readonly { id: string; status: Status }[]): Status | undefined {
  const row = rows.find((r) => r.id === 'dstar')
  if (!row) return undefined
  if (isDegraded(row.status)) return row.status
  const ref = rows.find((r) => r.id.startsWith('dstar-ref') && isDegraded(r.status))
  return ref ? ref.status : row.status
}
