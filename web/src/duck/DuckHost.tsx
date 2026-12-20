// Mounts the rusty duck (docs/ux.md "Easter eggs") at the end of <main>.
// Its code is a separate chunk, fetched once the page is idle, so it never
// weighs on the first load.
import { lazy, Suspense, useEffect, useState } from 'react'
import { usePref } from '../prefs/store.ts'
import { whenIdle } from './idle.ts'
import { duckEnv, duckPref, duckTiming, duckWanted } from './pref.ts'

// A chunk that fails to load (a deploy in progress, a stale tab, a cache
// serving HTML for it) means no duck this time, never a page error: the
// duck sits inside <main>'s error boundary.
const Duck = lazy(() =>
  import('./Duck.tsx').catch((err: unknown) => {
    console.warn('FerroSpot: the duck did not load', err)
    return { default: () => null }
  }),
)

export default function DuckHost() {
  const [setting] = usePref(duckPref)
  // The URL switch and the hook count for the page as first loaded, not
  // after in-app navigation drops the query.
  const [env] = useState(duckEnv)
  const on = duckWanted(setting, env)
  const [idle, setIdle] = useState(false)
  useEffect(() => (on && !idle ? whenIdle(() => setIdle(true)) : undefined), [on, idle])
  return on && idle ? (
    <Suspense fallback={null}>
      <Duck timing={duckTiming(env)} />
    </Suspense>
  ) : null
}
