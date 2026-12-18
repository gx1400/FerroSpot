// Polls the HTTPS status (#100) for the System card's row and panel.
import { useCallback, useEffect, useState } from 'react'
import { getHttps, type HttpsStatus } from './https.ts'
import type { Load } from './status.ts'

/** Normal refresh, and the faster one while a certificate is being fetched. */
export const HTTPS_REFRESH_MS = 30_000
export const HTTPS_BUSY_MS = 3_000

/** HTTPS status: fetched now, then every 30 s (3 s while starting), on
 * window focus, and on `reload()` after a change. */
export function useHttps(): [Load<HttpsStatus>, () => void] {
  const [result, setResult] = useState<Load<HttpsStatus>>({ state: 'loading' })
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((t) => t + 1), [])
  // Poll faster while a certificate is being requested: the challenge
  // listener opens and closes inside that window.
  const busy =
    result.state === 'ok' &&
    (result.data.state === 'starting' ||
      result.data.activity !== null ||
      result.data.challenge_port !== null)
  useEffect(() => {
    const ctrl = new AbortController()
    getHttps(ctrl.signal)
      .then((data) => setResult({ state: 'ok', data }))
      .catch((err: unknown) => {
        if (!ctrl.signal.aborted) {
          setResult({ state: 'error', message: err instanceof Error ? err.message : String(err) })
        }
      })
    return () => ctrl.abort()
  }, [tick])
  useEffect(() => {
    const timer = setInterval(reload, busy ? HTTPS_BUSY_MS : HTTPS_REFRESH_MS)
    window.addEventListener('focus', reload)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', reload)
    }
  }, [busy, reload])
  return [result, reload]
}
