// The REST reads the dashboard shows, on the shared query cache (query.ts,
// #35): one request per key however many cards read it, fetched when a card
// mounts, on focus and when contact with the hotspot comes back. Between
// those the live stream keeps them current (`health` and `config` events,
// #146), so nothing polls. api.ts decodes every reply before it is cached.
import { getConfigStatus, getHealth, type ConfigStatus, type Health } from './api.ts'
import { fetchQuery, useQuery } from './query.ts'
import type { Load } from './status.ts'

export const HEALTH_KEY = 'health'
export const CONFIG_STATUS_KEY = 'config/status'
/** The services' run state (services.ts); a config apply refreshes it
 * (connection.ts). */
export const SERVICES_KEY = 'services'

/** `GET /api/v1/health`. */
export const useHealth = (): Load<Health> => useQuery(HEALTH_KEY, getHealth)

/** `GET /api/v1/config/status`. */
export const useConfigStatus = (): Load<ConfigStatus> => useQuery(CONFIG_STATUS_KEY, getConfigStatus)

/** Ask for the health now (the contact probe); the answer is cached. */
export const fetchHealth = (): Promise<void> => fetchQuery(HEALTH_KEY, getHealth)
