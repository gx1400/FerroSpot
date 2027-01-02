// The M17 reflector list (#844): what `GET /api/v1/hostfiles/m17-reflectors`
// serves (`app/targets.rs`), already parsed by the hotspot. It names every
// reflector in `M17Hosts.txt`, with the modules the list gives for it, so the
// link panel can offer those instead of a typed letter. Your own entries
// aren't in it: link control's `own` names them. Signed in only.
import { getJson } from '../api.ts'

export const M17_REFLECTORS_PATH = '/api/v1/hostfiles/m17-reflectors'

export interface M17Module {
  /** `A` to `Z`. */
  letter: string
  /** The module's listed name (`Tri-State`); empty when the list gives none. */
  name: string
}

/** `urf`: a URF reflector that serves M17 among other modes (#845);
 * `m17`: an M17-only reflector (mrefd). */
export type M17Type = 'm17' | 'urf'

export interface M17Reflector {
  /** `M17-SEC`, `URF018`: what link control takes, with a module. */
  name: string
  /** The listed name; may be empty. */
  title: string
  /** ISO 3166-1 alpha-2, or empty. */
  country: string
  description: string
  /** The modules a hotspot can use, by letter; empty when the list names
   * none (or names only encrypted ones). */
  modules: M17Module[]
  /** Letters of the modules that take encrypted streams only, which a
   * hotspot can't use. */
  encrypted: string[]
  type: M17Type
}

export type M17ListState = 'ok' | 'missing'

export interface M17List {
  state: M17ListState
  reflectors: M17Reflector[]
  /** When the list was made (ms since the epoch), if known. */
  updated?: number
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const isLetter = (v: unknown): v is string => typeof v === 'string' && /^[A-Z]$/.test(v)

function decodeModules(v: unknown): M17Module[] {
  if (!Array.isArray(v)) return []
  const out: M17Module[] = []
  for (const m of v as unknown[]) {
    if (!Array.isArray(m) || !isLetter(m[0]) || out.some((x) => x.letter === m[0])) continue
    out.push({ letter: m[0], name: str(m[1]) })
  }
  return out
}

/** `"DE"` as `['D', 'E']`; anything but a letter is left out. */
function decodeLetters(v: unknown): string[] {
  return [...new Set([...str(v)].filter(isLetter))]
}

/** The server's reply in the panel's terms; anything unexpected is left out. */
export function decodeM17List(v: unknown): M17List {
  const body = isObj(v) ? v : {}
  const state: M17ListState = body.state === 'ok' ? 'ok' : 'missing'
  const reflectors = (Array.isArray(body.entries) ? body.entries : []).flatMap((e: unknown): M17Reflector[] => {
    if (!Array.isArray(e) || typeof e[0] !== 'string' || e[0] === '') return []
    const modules = decodeModules(e[4])
    // A letter can't be both: one the list calls usable stays usable.
    const encrypted = decodeLetters(e[5]).filter((l) => !modules.some((m) => m.letter === l))
    return [{ name: e[0], title: str(e[1]), country: str(e[2]), description: str(e[3]), modules, encrypted, type: e[6] === 'urf' ? 'urf' : 'm17' }]
  })
  const generated = typeof body.generated_at === 'string' ? Date.parse(body.generated_at) : NaN
  const modified = typeof body.modified === 'number' ? body.modified * 1000 : NaN
  const updated = Number.isFinite(generated) ? generated : Number.isFinite(modified) ? modified : undefined
  return updated === undefined ? { state, reflectors } : { state, reflectors, updated }
}

let cached: Promise<M17List> | undefined

/** The list, asked for once per page load (the browser revalidates it with
 * its `ETag`); a failed request is asked for again next time. */
export function loadM17List(force = false): Promise<M17List> {
  if (!cached || force) {
    const asked: Promise<M17List> = getJson(M17_REFLECTORS_PATH, decodeM17List).catch((err: unknown) => {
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
export function resetM17List(): void {
  cached = undefined
}
