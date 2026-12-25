// The System page's API (#126): `GET /api/v1/system`, checked by a decoder
// before the page sees it. Signed in only (decision 53).
import type { RunState, ServicePause } from '../api.ts'
import { getJson } from '../api.ts'
import { cpuPercent } from './model.ts'
import {
  boundedArray,
  decodeRestartWaits,
  bool,
  count,
  DecodeError,
  finite,
  object,
  oneOf,
  PAUSE,
  optional,
  RUN_STATES,
  text,
  type Decoder,
  type RestartWait,
} from '../decode.ts'

/** How a service's last process ended (`Exit` in system.rs). */
export interface Exit {
  code?: number
  signal?: number
}

/** How the last restart through the restart route ended, since the server
 * started (`Last` in app/restart.rs). */
export interface LastRestart {
  /** `busy`: a call was still on air when the wait gave up. */
  result: 'restarted' | 'failed' | 'busy' | 'cancelled'
  /** Unix seconds. */
  at: number
  /** For `busy`: the modes still on air. */
  modes?: string[]
}

export interface SystemService extends ServicePause {
  name: string
  state: RunState
  for_secs?: number
  last_exit?: Exit
  restarts: number
  last_restart?: LastRestart
}

export interface Disk {
  free_bytes: number
  total_bytes: number
}

export interface Budgets {
  rss_bytes: number
  container_bytes: number
  idle_cpu_percent: number
}

export interface Resources {
  cpu_seconds?: number
  rss_bytes?: number
  open_fds?: number
  uptime_secs: number
  data?: Disk
  budgets: Budgets
}

export type HostFileId = 'dmr_ids' | 'talkgroups' | 'ysf_hosts' | 'fcs_rooms'

export interface HostFileRow {
  file: HostFileId
  source: 'download' | 'image'
  url?: string
  fetched?: number
  checked?: number
  entries?: number
  last_ok?: boolean
}

/** What the server sends. */
export interface SystemReply {
  services: SystemService[]
  resources: Resources
  hostfiles: HostFileRow[]
  /** Restarts waiting for a call to end, as in `/api/v1/services` (#179);
   * job `restart` is one service's own restart (#126). */
  waiting?: RestartWait[]
}

export interface SystemReport extends SystemReply {
  /** CPU use in % of one core since the previous report (since the start
   * for the first), worked out here, not sent. */
  cpu_percent?: number
}

/** A number zero or more (CPU seconds, bytes as a float). */
const amount: Decoder<number> = (v, path) => {
  const n = finite(v, path)
  if (n < 0) throw new DecodeError(path, 'zero or more')
  return n
}

/** A link from the server: only `http(s)://`, never `javascript:`. */
const webLink: Decoder<string> = (v, path) => {
  const s = text(512)(v, path)
  if (!/^https?:\/\//.test(s)) throw new DecodeError(path, 'a web link')
  return s
}

const service = object<SystemService>({
  name: text(),
  state: oneOf(RUN_STATES),
  for_secs: optional(count),
  last_exit: optional(object<Exit>({ code: optional(count), signal: optional(count) })),
  restarts: count,
  last_restart: optional(
    object<LastRestart>({
      result: oneOf<LastRestart['result']>(['restarted', 'failed', 'busy', 'cancelled']),
      at: count,
      modes: optional(boundedArray(text(16), 8)),
    }),
  ),
  ...PAUSE,
})

const resources = object<Resources>({
  cpu_seconds: optional(amount),
  rss_bytes: optional(amount),
  open_fds: optional(amount),
  uptime_secs: amount,
  data: optional(object<Disk>({ free_bytes: amount, total_bytes: amount })),
  budgets: object<Budgets>({ rss_bytes: amount, container_bytes: amount, idle_cpu_percent: amount }),
})

const hostfile = object<HostFileRow>({
  file: oneOf<HostFileId>(['dmr_ids', 'talkgroups', 'ysf_hosts', 'fcs_rooms']),
  source: oneOf<'download' | 'image'>(['download', 'image']),
  url: optional(webLink),
  fetched: optional(count),
  checked: optional(count),
  entries: optional(count),
  last_ok: optional(bool),
})

const reportDecoder = object<SystemReply>({
  services: boundedArray(service, 8),
  resources,
  hostfiles: boundedArray(hostfile, 8),
  waiting: optional(decodeRestartWaits),
})

export const decodeSystem = (v: unknown): SystemReply => reportDecoder(v, 'system')

export const SYSTEM_PATH = '/api/v1/system'
export const SYSTEM_KEY = 'system'
/** How often the page re-reads it while visible: a few small file reads. */
export const SYSTEM_REFRESH_MS = 5_000

/** The last report's figures, for the CPU use between two reports. */
let previous: Resources | undefined

export async function getSystem(signal?: AbortSignal): Promise<SystemReport> {
  const report = await getJson(SYSTEM_PATH, decodeSystem, signal)
  const cpu = cpuPercent(report.resources, previous)
  previous = report.resources
  return cpu === undefined ? report : { ...report, cpu_percent: cpu }
}

/** Forget the last report (tests). */
export function resetSystem(): void {
  previous = undefined
}
