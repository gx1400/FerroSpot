// Where this browser's callsign lookup links go (#304): its own choice in
// Display settings, else the station default the hotspot sends in its
// status (`[web] lookup`, anonymous viewers included), else QRZ.com.
import type { LookupSite } from './lookup.ts'
import { lookupSite, useDisplayPrefs } from './prefs/display.ts'
import { createStore, useStore } from './store.ts'

/** The station default from the last status snapshot; `undefined` until
 * one says (or from a server that doesn't send it). Kept across a lost
 * connection: the last known default is the best guess meanwhile. */
const stationLookup = createStore<LookupSite | undefined>(undefined)

/** Take the station default from a status snapshot (connection.ts). */
export const setStationLookup = (site: LookupSite | undefined): void => stationLookup.set(site)

const whole = (s: LookupSite | undefined) => s

/** The station default, once the hotspot has said. */
export const useStationLookup = (): LookupSite | undefined => useStore(stationLookup, whole)

/** The lookup site in effect here; re-renders when either side changes. */
export function useLookupSite(): LookupSite {
  const [{ lookup }] = useDisplayPrefs()
  return lookupSite(lookup, useStationLookup())
}
