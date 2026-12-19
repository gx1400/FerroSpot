// The radio a page is about (decision 32, docs/fleet.md "What this means
// today", item 1). Per-radio UI reads it from this context, not from globals,
// so the same pills and pages can later serve `/r/<radio>/` on a hub. Today
// it always holds the local radio.
import { createContext, useContext } from 'react'

export interface CurrentRadio {
  /** `local` for the radio this FerroSpot drives. */
  id: string
  /** Display name, once radios have one (#181); the host name until then. */
  name?: string
}

export const LOCAL_RADIO: CurrentRadio = { id: 'local' }

export const CurrentRadioContext = createContext<CurrentRadio>(LOCAL_RADIO)

export const useCurrentRadio = (): CurrentRadio => useContext(CurrentRadioContext)

/** The name to show for a radio: its display name, else the host name. */
export const radioName = (radio: CurrentRadio, host: string | undefined): string | undefined =>
  radio.name ?? host
