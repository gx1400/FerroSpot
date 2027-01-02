// The D-Star reflector list (#723): what `GET /api/v1/hostfiles/dstar-reflectors`
// serves (`app/targets.rs`), already parsed by the hotspot. It names the XRF
// and DCS reflectors the hotspot wrote into DStarGateway's host files; REF
// and XLX names have no list and are typed. Signed in only.
import { getJson } from '../api.ts'

export const DSTAR_REFLECTORS_PATH = '/api/v1/hostfiles/dstar-reflectors'

export interface DstarModule {
  /** `A` to `Z`. */
  letter: string
  /** The module's own name (`HISPANO`); empty when the list gives none. */
  name: string
}

export interface DstarReflector {
  /** `XRF757`: what link control takes, with a module. */
  name: string
  /** The listed name (`XRF757 Spain`); may be empty. */
  title: string
  /** ISO 3166-1 alpha-2, or empty. */
  country: string
  description: string
  /** The modules the list names; empty when it names none. */
  modules: DstarModule[]
}

export type DstarListState = 'ok' | 'missing' | 'unreadable'

export interface DstarList {
  state: DstarListState
  reflectors: DstarReflector[]
  /** When the list was made (ms since the epoch), if known. */
  updated?: number
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v : '')

function decodeModules(v: unknown): DstarModule[] {
  if (!Array.isArray(v)) return []
  return v.flatMap((m: unknown): DstarModule[] => {
    if (!Array.isArray(m) || typeof m[0] !== 'string' || !/^[A-Z]$/.test(m[0])) return []
    return [{ letter: m[0], name: str(m[1]) }]
  })
}

/** The server's reply in the panel's terms; anything unexpected is left out. */
export function decodeDstarList(v: unknown): DstarList {
  const body = isObj(v) ? v : {}
  const state: DstarListState = body.state === 'ok' || body.state === 'unreadable' ? body.state : 'missing'
  const reflectors = (Array.isArray(body.entries) ? body.entries : []).flatMap((e: unknown): DstarReflector[] => {
    if (!Array.isArray(e) || typeof e[0] !== 'string' || e[0] === '') return []
    return [{ name: e[0], title: str(e[1]), country: str(e[2]), description: str(e[3]), modules: decodeModules(e[4]) }]
  })
  const generated = typeof body.generated_at === 'string' ? Date.parse(body.generated_at) : NaN
  const modified = typeof body.modified === 'number' ? body.modified * 1000 : NaN
  const updated = Number.isFinite(generated) ? generated : Number.isFinite(modified) ? modified : undefined
  return updated === undefined ? { state, reflectors } : { state, reflectors, updated }
}

let cached: Promise<DstarList> | undefined

/** The list, asked for once per page load (the browser revalidates it with
 * its `ETag`); a failed request is asked for again next time. */
export function loadDstarList(force = false): Promise<DstarList> {
  if (!cached || force) {
    const asked: Promise<DstarList> = getJson(DSTAR_REFLECTORS_PATH, decodeDstarList).catch((err: unknown) => {
      // A newer forced request may have replaced it; keep that one.
      if (cached === asked) cached = undefined
      throw err
    })
    cached = asked
  }
  return cached
}

/** Forget the cached list (tests). The list is the same for everyone
 * signed in, so a sign-out keeps it. */
export function resetDstarList(): void {
  cached = undefined
}
