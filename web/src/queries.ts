// The REST reads the dashboard shows, on the shared query cache (query.ts,
// #35): one request per key however many cards read it. While the live
// stream is up it sends health, config status and the services' run state
// itself (`snapshot`, `health`, `config` and `service` events, #146), so
// these aren't fetched at all (#234; services.ts); otherwise they are
// fetched when a card mounts, on focus and when contact with the hotspot
// comes back. Nothing polls. api.ts decodes every
// reply before it is cached.
import { getConfigStatus, getHealth, type ConfigStatus, type Health } from './api.ts'
import { fetchQuery, useQuery } from './query.ts'
import type { Load } from './status.ts'

export const HEALTH_KEY = 'health'
export const CONFIG_STATUS_KEY = 'config/status'
/** The services' run state (services.ts); the stream sends it, and a config
 * apply refreshes it (connection.ts). */
export const SERVICES_KEY = 'services'

let streamUp = () => false

/** Whether the live stream is up and sends health and config status
 * (connection.ts sets it; nothing is up until it does). */
export function setStreamUp(up: () => boolean): void {
  streamUp = up
}

/** Query options for a key the stream sends while it is up. */
export const PUSHED = { live: () => streamUp() }

/** `GET /api/v1/health`, unless the stream sends it. */
export const useHealth = (): Load<Health> => useQuery(HEALTH_KEY, getHealth, PUSHED)

/** `GET /api/v1/config/status`, unless the stream sends it. */
export const useConfigStatus = (): Load<ConfigStatus> =>
  useQuery(CONFIG_STATUS_KEY, getConfigStatus, PUSHED)

/** Ask for the health now (the contact probe); the answer is cached. */
export const fetchHealth = (): Promise<void> => fetchQuery(HEALTH_KEY, getHealth)
