// The demo's System page data (#126): what `GET /api/v1/system` answers on a
// Pi Zero 2 W that has run for a day, with one gateway restart, the DMR IDs
// current and the talkgroup names' last download failed.

import { demoRestarted, demoRestartWaits } from './restart.ts'

const MIB = 1024 * 1024
/** When the demo's hotspot started, so the uptime and CPU move on. */
const STARTED_MS = Date.now() - 26 * 3600_000

/** A service's row after the demo's restarts of it (restart.ts). */
function withRestarts<S extends { name: string; for_secs: number; restarts: number }>(s: S, now: number) {
  const r = demoRestarted(s.name, now)
  return { ...s, for_secs: r.for_secs ?? s.for_secs, restarts: s.restarts + r.restarts, last_restart: r.last_restart }
}

export function demoSystem(now: number) {
  const up = Math.max(1, (now - STARTED_MS) / 1000)
  const s = Math.floor(now / 1000)
  return {
    services: [
      { name: 'mosquitto', state: 'running', for_secs: 93_600, restarts: 0 },
      { name: 'mmdvm-host', state: 'running', for_secs: 93_590, restarts: 0 },
      { name: 'dmrgateway', state: 'running', for_secs: 4_210, last_exit: { signal: 15 }, restarts: 1 },
      { name: 'ysfgateway', state: 'running', for_secs: 93_580, restarts: 0 },
      { name: 'mmdvm-display', state: 'off', for_secs: 93_600, restarts: 0 },
    ].map((s) => withRestarts(s, now)),
    // The restarts waiting for a call (#126), as on the hotspot.
    waiting: demoRestartWaits(now),
    resources: {
      // About 0.4 % of one core on average, as measured on a Zero 2 W (#195).
      cpu_seconds: up * 0.004,
      rss_bytes: 18.6 * MIB,
      open_fds: 41,
      uptime_secs: up,
      data: { free_bytes: 22.4 * 1024 * MIB, total_bytes: 28.9 * 1024 * MIB },
      budgets: { rss_bytes: 40 * MIB, container_bytes: 128 * MIB, idle_cpu_percent: 5 },
    },
    hostfiles: [
      {
        file: 'dmr_ids',
        source: 'download',
        url: 'https://radioid.net/static/user.csv',
        fetched: s - 5 * 86_400,
        checked: s - 3 * 3600,
        entries: 312_407,
        last_ok: true,
      },
      {
        file: 'talkgroups',
        source: 'download',
        url: 'https://api.brandmeister.network/v2/talkgroup',
        fetched: s - 6 * 86_400,
        checked: s - 6 * 86_400,
        entries: 1_861,
        last_ok: false,
      },
      { file: 'ysf_hosts', source: 'image', fetched: s - 4 * 86_400, entries: 1_412 },
      { file: 'fcs_rooms', source: 'image', fetched: s - 4 * 86_400, entries: 248 },
    ],
  }
}
