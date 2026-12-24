// The order of the setup's draft writes (#693 review): requests whose
// answers the test releases one by one, and fake timers for the autosave.
// The fake hotspot takes a write when its answer is released, as a server
// does when it handles the request.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_RADIO } from '../currentRadio.ts'
import type { SetupDraft } from './api.ts'
import { forget, resume, SAVE_DELAY_MS, saveNow, saveSoon } from './progress.ts'

interface Request {
  method: string
  draft?: SetupDraft
  /** The hotspot handles the request and answers. */
  land: () => void
}

let stored: SetupDraft | null
/** Sent, not answered yet. */
let open: Request[]
/** Every request, in the order sent, and in the order handled. */
let sent: string[]
let handled: string[]
let most: number

const label = (r: Request) => (r.method === 'PUT' ? `PUT ${r.draft!.step}` : r.method)

beforeEach(() => {
  vi.useFakeTimers()
  stored = null
  open = []
  sent = []
  handled = []
  most = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_: string, init: RequestInit) =>
        new Promise<Response>((resolve) => {
          const method = init.method ?? 'GET'
          const draft = typeof init.body === 'string' ? (JSON.parse(init.body) as SetupDraft) : undefined
          const r: Request = {
            method,
            draft,
            land: () => {
              stored = method === 'PUT' ? draft! : null
              handled.push(label(r))
              resolve(new Response(null, { status: 204 }))
            },
          }
          open.push(r)
          sent.push(label(r))
          most = Math.max(most, open.length)
        }),
    ),
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Let every promise that can move on do so. */
const flush = () => vi.advanceTimersByTimeAsync(0)

/** Answer the open requests, one at a time, `pick` choosing which, until
 * none is left. */
async function drain(pick: (open: Request[]) => Request) {
  await flush()
  while (open.length > 0) {
    const r = pick(open)
    open.splice(open.indexOf(r), 1)
    r.land()
    await flush()
  }
}

const config = (callsign: string) => ({ station: { callsign } })

describe('setup progress writes', () => {
  it('lands a newer save after an older one, even when the older one is answered last', async () => {
    const autosaved = vi.fn()
    saveSoon(LOCAL_RADIO, 'station', config('N0OLD'), autosaved)
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(sent).toEqual(['PUT station'])
    // The user moves on while the autosave is on its way.
    const moved = saveNow(LOCAL_RADIO, 'modem', config('N0NEW'))
    // The newest request is answered first.
    await drain((o) => o.at(-1)!)
    expect(stored).toEqual({ version: 1, step: 'modem', config: config('N0NEW') })
    expect(handled).toEqual(['PUT station', 'PUT modem'])
    expect(most).toBe(1)
    expect(await moved).toBe(true)
    expect(autosaved).toHaveBeenCalledWith(true)
  })

  it('sends only the newest of the saves waiting, and gives each its outcome', async () => {
    const first = saveNow(LOCAL_RADIO, 'station', config('N0AAA'))
    await flush()
    const second = saveNow(LOCAL_RADIO, 'modem', config('N0BBB'))
    const third = saveNow(LOCAL_RADIO, 'network', config('N0CCC'))
    await drain((o) => o[0]!)
    expect(handled).toEqual(['PUT station', 'PUT network'])
    expect(stored!.config).toEqual(config('N0CCC'))
    expect(await Promise.all([first, second, third])).toEqual([true, true, true])
  })

  it('doesn’t bring the progress back after it was dropped, when a save in flight lands late', async () => {
    saveSoon(LOCAL_RADIO, 'station', config('N0NEW'), () => {})
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    // The move to the review is saved too, then the apply succeeds and the
    // progress is dropped, all while the autosave is on its way.
    const moved = saveNow(LOCAL_RADIO, 'review', config('N0NEW'))
    await flush()
    const cleared = forget(LOCAL_RADIO)
    // The hotspot handles a DELETE first whenever it has one, so the save
    // would land after it if it were sent.
    await drain((o) => o.find((r) => r.method === 'DELETE') ?? o[0]!)
    expect(stored).toBeNull()
    expect(handled.at(-1)).toBe('DELETE')
    expect(sent.slice(sent.indexOf('DELETE'))).toEqual(['DELETE'])
    expect(await cleared).toBe(true)
    // The dropped save says nothing went wrong.
    expect(await moved).toBe(true)
  })

  it('saves again after the progress was dropped, once the drop has landed', async () => {
    const cleared = forget(LOCAL_RADIO)
    const saved = saveNow(LOCAL_RADIO, 'station', config('N0NEW'))
    await drain((o) => o.at(-1)!)
    expect(handled).toEqual(['DELETE', 'PUT station'])
    expect(stored!.config).toEqual(config('N0NEW'))
    expect(await cleared).toBe(true)
    expect(await saved).toBe(true)
  })

  it('doesn’t autosave again what a step move has just saved', async () => {
    const moved = saveNow(LOCAL_RADIO, 'modem', config('N0NEW'))
    const autosaved = vi.fn()
    saveSoon(LOCAL_RADIO, 'modem', config('N0NEW'), autosaved)
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    await drain((o) => o[0]!)
    expect(sent).toEqual(['PUT modem'])
    expect(await moved).toBe(true)
    expect(autosaved).not.toHaveBeenCalled()
    // A change is saved, and so is going back to the settings sent before.
    saveSoon(LOCAL_RADIO, 'modem', config('N0TWO'), autosaved)
    saveSoon(LOCAL_RADIO, 'modem', config('N0NEW'), autosaved)
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    await drain((o) => o[0]!)
    expect(sent).toEqual(['PUT modem'])
    saveSoon(LOCAL_RADIO, 'modem', config('N0TWO'), autosaved)
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    await drain((o) => o[0]!)
    expect(sent).toEqual(['PUT modem', 'PUT modem'])
    expect(stored!.config).toEqual(config('N0TWO'))
    // A new visit sends what it is asked to, whatever was sent before.
    const again = resume(LOCAL_RADIO, true)
    await drain((o) => o[0]!)
    await again
    saveSoon(LOCAL_RADIO, 'modem', config('N0TWO'), autosaved)
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    await drain((o) => o[0]!)
    expect(sent).toEqual(['PUT modem', 'PUT modem', 'DELETE', 'PUT modem'])
  })

  it('autosaves again what a save that failed didn’t keep', async () => {
    const answers = fetch
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'Disk full.' }, { status: 500 })))
    expect(await saveNow(LOCAL_RADIO, 'modem', config('N0NEW'))).toEqual(expect.stringMatching(/problem/))
    vi.stubGlobal('fetch', answers)
    const autosaved = vi.fn()
    saveSoon(LOCAL_RADIO, 'modem', config('N0NEW'), autosaved)
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    await drain((o) => o[0]!)
    expect(sent).toEqual(['PUT modem'])
    expect(autosaved).toHaveBeenCalledWith(true)
  })

  it('keeps a newer save asked for while an older one fails', async () => {
    let release = () => {}
    const answers = fetch
    let first = true
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string, init: RequestInit) => {
        if (!first) return answers(input, init)
        first = false
        const refused = () => Response.json({ error: 'Disk full.' }, { status: 500 })
        return new Promise<Response>((r) => (release = () => r(refused())))
      }),
    )
    const older = saveNow(LOCAL_RADIO, 'station', config('N0OLD'))
    await flush()
    // Asked for while the older one is on its way, which then fails.
    const newer = saveNow(LOCAL_RADIO, 'modem', config('N0NEW'))
    release()
    expect(await older).toEqual(expect.stringMatching(/problem/))
    await drain((o) => o[0]!)
    expect(await newer).toBe(true)
    // The newer one is saved: its autosave is not sent again.
    saveSoon(LOCAL_RADIO, 'modem', config('N0NEW'), () => {})
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    await drain((o) => o[0]!)
    expect(sent).toEqual(['PUT modem'])
  })

  it('carries on after a read that failed', async () => {
    const answers = fetch
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('offline')
      }),
    )
    expect(await resume(LOCAL_RADIO, false)).toEqual({ step: 'station', restored: false })
    vi.stubGlobal('fetch', answers)
    const saved = saveNow(LOCAL_RADIO, 'station', config('N0NEW'))
    await drain((o) => o[0]!)
    expect(await saved).toBe(true)
    expect(handled).toEqual(['PUT station'])
  })
})
