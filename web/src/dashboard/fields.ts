// Which snapshot fields each dashboard card reads (#35): its slice of the live
// feed (`feedSlice` in connection.ts). A card re-renders only when one of its
// fields changes, and its props are typed with these lists, so TypeScript
// stops a card from reading a field it does not subscribe to.
import type { Snapshot } from '../feed.ts'

export const NOW_FIELDS = ['last_heard'] as const
export const ACTIVITY_FIELDS = ['last_heard'] as const
export const MODES_FIELDS = ['modes', 'mode'] as const
export const RADIO_FIELDS = ['modem_open', 'modem_problem', 'mode', 'last_heard', 'radio', 'modem', 'station'] as const
export const NETWORKS_FIELDS = ['services', 'dmr_networks', 'ysf_link', 'ysf_gateway', 'm17_gateway', 'dstar_links', 'dstar_gateway', 'station', 'modes'] as const
export const SERVICES_FIELDS = ['services'] as const
export const HEALTH_FIELDS = ['connected'] as const

/** The field names of a list above, as a union. */
export type Fields<T extends readonly (keyof Snapshot)[]> = T[number]
