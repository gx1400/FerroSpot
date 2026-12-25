// The key check line under a BrandMeister network's API key (#508, the
// field's `warning` in pages.ts, so it is in the field's description): Key
// works, Refused, Couldn't reach, or Not checked yet, each with its icon.
// Read from the shared `GET /api/v1/links` store without adding a request to
// the page's first load: asked for once the page has settled when nothing is
// known yet, after an apply, and, while the check is still to come, every
// `KEY_POLL_MS`.
import { useEffect, useRef } from 'react'
import { whenIdle } from '../../duck/idle.ts'
import { t } from '../../i18n/index.ts'
import { refreshLinks, useLinksSnapshot } from '../../links/store.ts'
import ToneIcon from '../../ToneIcon.tsx'
import type { WarningProps } from '../Fields.tsx'
import { KEY_CHECK_TONE, KEY_CHECK_WORDS, keyCheck } from './apiKey.ts'

/** How often a key waiting for its check is asked about. The hotspot checks
 * at most once a minute (`bm_api::MIN_GAP`), within 10 s. */
export const KEY_POLL_MS = 15_000

export default function ApiKeyStatus({ id, path, editor }: WarningProps) {
  const { providers, error } = useLinksSnapshot()
  const report = providers?.find((p) => p.mode === 'dmr')?.apiKey
  const state = keyCheck(editor.saved, editor.draft, path, report)
  // Until the list has been asked for there is nothing to say: no line, so
  // "not checked yet" is never said of a key that was.
  const known = providers !== undefined || error !== undefined
  const shown = state !== undefined
  // Nothing known yet (a first load of Settings): ask once the page settles.
  const asked = useRef(false)
  const ask = shown && !report
  useEffect(() => {
    if (!ask || asked.current) return
    return whenIdle(() => {
      asked.current = true
      void refreshLinks()
    })
  }, [ask])
  // An apply changes what was checked: the report is asked for again.
  const saved = editor.saved
  const last = useRef(saved)
  useEffect(() => {
    if (last.current === saved) return
    last.current = saved
    if (shown) void refreshLinks()
  }, [saved, shown])
  const waiting = known && state === 'notChecked'
  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(() => void refreshLinks(), KEY_POLL_MS)
    return () => clearInterval(timer)
  }, [waiting])
  if (!state || !known) return null
  return (
    <span className="cfg-keycheck" id={id} data-tone={KEY_CHECK_TONE[state]}>
      <ToneIcon tone={KEY_CHECK_TONE[state]} />
      <span>{t(KEY_CHECK_WORDS[state])}</span>
    </span>
  )
}
