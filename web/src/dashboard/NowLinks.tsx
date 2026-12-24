// The Now card's Links block (#606, UI criteria on the issue): what each
// enabled mode is linked to, one line each, under the caller. It subscribes
// on its own, like the health line, so the caller part keeps its narrow
// slice and doesn't re-render on link changes (#35).
import { memo, useEffect, useRef, useState } from 'react'
import { useAuth } from '../auth/session.ts'
import { feedSlice, useFeedSlice } from '../connection.ts'
import { t } from '../i18n/index.ts'
import Icon from '../icons.tsx'
import Link from '../Link.tsx'
import { useLinks } from '../links/store.ts'
import ModeTag from '../tiles/ModeTag.tsx'
import StatusChip from '../tiles/StatusChip.tsx'
import { linkChanges, linkRows, NOW_LINKS_FIELDS, settledMap, valueText, type LinkRow, type LinksKnown } from './nowLinks.ts'

const SLICE = feedSlice(...NOW_LINKS_FIELDS)

/** Changes this close together are one announcement. */
export const ANNOUNCE_MS = 2000

/** The shared `/api/v1/links` store, in the block's terms. It refetches on
 * the stream's link changes; nothing here polls (decision 105). */
function useKnown(): LinksKnown {
  const status = useAuth().status
  const links = useLinks()
  if (links.providers) return { state: 'loaded', providers: links.providers }
  if (links.error || (status !== 'signed-in' && status !== 'viewer' && status !== 'checking')) return { state: 'unknown' }
  return { state: 'checking' }
}

/** Says a link change, politely and only on a change (criteria line 22). */
function useAnnouncement(rows: readonly LinkRow[]): string {
  const settled = useRef<Map<string, string> | undefined>(undefined)
  const pending = useRef<string[]>([])
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [message, setMessage] = useState('')
  useEffect(() => {
    if (rows.length === 0) return
    // The first values (page load, a fresh mount) are the baseline: silent.
    const before = settled.current
    settled.current = settledMap(before ?? new Map(), rows)
    if (!before) return
    const said = linkChanges(before, rows)
    if (said.length === 0) return
    pending.current.push(...said)
    // The first change starts the window; later ones join it.
    timer.current ??= setTimeout(() => {
      setMessage(pending.current.join('. '))
      pending.current = []
      timer.current = undefined
    }, ANNOUNCE_MS)
  }, [rows])
  useEffect(() => () => clearTimeout(timer.current), [])
  return message
}

function Value({ row }: { row: LinkRow }) {
  const v = row.value
  switch (v.kind) {
    case 'talkgroups':
      return (
        <>
          {v.shown.map((g, i) => (
            <span key={g.tg} className="now-link-tg">
              {i > 0 && <span className="detail">·</span>}
              <bdi translate="no" className="mono">
                TG {g.tg}
              </bdi>
              {g.name && (
                <bdi translate="no" className="now-link-name">
                  {g.name}
                </bdi>
              )}
            </span>
          ))}
          {v.more > 0 && <span className="detail">+{v.more}</span>}
        </>
      )
    case 'target':
      return (
        <bdi translate="no" className="mono">
          {v.target}
        </bdi>
      )
    case 'muted':
      return <span className="detail">{v.text}</span>
    case 'chip':
      return <StatusChip tone={v.tone} text={v.text} />
  }
}

/** The block, or nothing when no enabled mode has a link target. */
function NowLinks() {
  const feed = useFeedSlice(SLICE)
  const known = useKnown()
  // Memoised as a whole: it renders only when the slice, the links store or
  // the session change.
  const rows = linkRows(feed.snapshot, known)
  const message = useAnnouncement(rows)
  if (rows.length === 0) return null
  return (
    <section className="now-links" aria-labelledby="now-links-title" data-testid="now-links">
      <div className="now-links-head">
        <h3 id="now-links-title" className="now-earlier-title">
          {t('dashboard.now.links')}
        </h3>
        <Link to="/networks" className="more-link">
          {t('dashboard.now.openNetworks')}
          <Icon name="right" />
        </Link>
      </div>
      <dl className="now-links-list">
        {rows.map((r) => (
          <div key={r.id} className="now-link" data-testid={`now-link-${r.id}`} data-kind={r.value.kind}>
            {/* Shown short (`DMR TS1`, `+2`), spoken whole (`DMR slot 1`, `and 2 more`). */}
            <dt>
              <span aria-hidden="true">
                <ModeTag mode={r.mode} label={r.label} />
              </span>
              <span className="visually-hidden" translate="no">
                {r.spoken}
              </span>
            </dt>
            <dd aria-busy={r.value.kind === 'muted' && r.value.busy ? true : undefined}>
              <span className="now-link-value" aria-hidden="true">
                <Value row={r} />
              </span>
              <span className="visually-hidden" translate="no">
                {valueText(r)}
              </span>
            </dd>
          </div>
        ))}
      </dl>
      <div className="visually-hidden" aria-live="polite" data-testid="now-links-announce">
        {message}
      </div>
    </section>
  )
}

export default memo(NowLinks)
