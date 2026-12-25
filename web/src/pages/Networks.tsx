// Networks (#241, docs/ux.md → Networks): each mode's links now, from the
// live stream, and the link control: what each mode is linked to for
// everyone (#509), and for someone signed in link and unlink a YSF reflector
// or FCS room, switch a DMR talkgroup. The parrot test shows to everyone.
// M17 (#275) shows its reflector while the hotspot runs it, and signed in
// links to another reflector module or unlinks (#704).
// Only a mode that is on has a tile (#415); the ones that are off are one
// quiet row of pills under the heading.
import { useLayoutEffect, useRef } from 'react'
import { feedSlice, useFeedSlice } from '../connection.ts'
import { NoneOn, OffRow } from '../dashboard/OffModes.tsx'
import { anyNetworkOn, offModes } from '../dashboard/offModes.ts'
import { networkRows, type NetworkRow } from '../dashboard/tiles.ts'
import { NETWORKS_FIELDS } from '../dashboard/fields.ts'
import { t } from '../i18n/index.ts'
import LinkControl from '../links/LinkControl.tsx'
import type { Route } from '../routes.ts'
import StatusChip from '../tiles/StatusChip.tsx'
import '../links/links.css'

const NETWORKS = feedSlice(...NETWORKS_FIELDS)

type TileMode = 'dmr' | 'ysf' | 'm17'

const TITLES: Record<TileMode, () => string> = {
  dmr: () => t('networks.dmrTitle'),
  ysf: () => t('networks.ysfTitle'),
  m17: () => t('networks.m17Title'),
}

const tileOf = (r: NetworkRow): TileMode => (r.id.startsWith('dmr') ? 'dmr' : (r.id as TileMode))

export default function Networks({ route }: { route: Route }) {
  const feed = useFeedSlice(NETWORKS)
  const s = feed.snapshot
  // The D-Star rows are the dashboard's for now (#634); its tile comes later.
  const rows = networkRows(s).filter((r) => !r.id.startsWith('dstar'))
  // networkRows has a row only for a mode that is on (both, Waiting, before
  // the config's modes are known), in MODE_ORDER: DMR, YSF, M17.
  const tiles = [...new Set(rows.map(tileOf))]
  const off = offModes(s)
  const noneOn = s !== undefined && tiles.length === 0 && !anyNetworkOn(s)

  // A tile that leaves while focus is in it (the mode turned off in another
  // tab) hands focus to the heading, not to the page body (UI criteria 10).
  const heading = useRef<HTMLHeadingElement>(null)
  const focusIn = useRef<TileMode | null>(null)
  const key = tiles.join(' ')
  useLayoutEffect(() => {
    const gone = focusIn.current !== null && !key.split(' ').includes(focusIn.current)
    const lost = document.activeElement === null || document.activeElement === document.body
    if (gone && lost) heading.current?.focus()
    if (gone) focusIn.current = null
  }, [key])

  return (
    <section
      className="page networks-page"
      aria-labelledby="page-title"
      data-testid="page-networks"
      onFocus={(e) => {
        const tile = (e.target as Element).closest('[data-tile]')
        focusIn.current = (tile?.getAttribute('data-tile') as TileMode | null) ?? null
      }}
      onBlur={(e) => {
        // Focus left for nowhere (a click on empty space): forget the tile,
        // so its leaving later doesn't pull focus to the heading. A tile
        // that is being removed isn't connected any more; the layout effect
        // handles that one.
        if (e.relatedTarget !== null) return
        const tile = (e.target as Element).closest('[data-tile]')
        queueMicrotask(() => {
          if (tile?.isConnected && document.activeElement === document.body) focusIn.current = null
        })
      }}
    >
      <h1 id="page-title" tabIndex={-1} ref={heading}>
        {route.title}
      </h1>
      <OffRow modes={off} />
      {noneOn && <NoneOn />}
      {tiles.map((mode) => (
        <section
          key={mode}
          className="card networks-mode"
          aria-labelledby={`networks-${mode}`}
          data-testid={`networks-${mode}`}
          data-tile={mode}
        >
          <h2 id={`networks-${mode}`}>{TITLES[mode]()}</h2>
          <dl className="status-list">
            {rows
              .filter((r) => tileOf(r) === mode)
              .map((r) => (
                <div className="status-row" key={r.id}>
                  <dt>
                    <bdi>{r.label}</bdi>
                  </dt>
                  <dd data-testid={`networks-row-${r.id}`}>
                    <StatusChip tone={r.status.tone} text={r.status.text} />
                    {r.status.detail && <bdi className="detail">{r.status.detail}</bdi>}
                  </dd>
                </div>
              ))}
          </dl>
          <LinkControl mode={mode} inTile />
        </section>
      ))}
    </section>
  )
}
