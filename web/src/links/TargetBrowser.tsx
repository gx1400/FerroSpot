// The browse view (#424, docs/ux.md → Link control → Browse): every target of
// a mode in one windowed list (BrowseGrid.tsx), for an operator who doesn't
// know a name yet, under a search, the filters and All / Favourites / Recent.
// Generic over a link provider's targets (decision 77), so D-Star and M17
// reuse it; the YSF hosts pass their words in `labels`. A polite status line
// says how many targets the filters leave ("214 reflectors and rooms").
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { t } from '../i18n/index.ts'
import { useLocale } from '../i18n/locale.ts'
import Icon from '../icons.tsx'
import './browse.css'
import BrowseGrid from './BrowseGrid.tsx'
import { useTargetMarks } from './targetPrefs.ts'
import {
  browseRows,
  filtersOn,
  NO_CRITERIA,
  OTHER_REGION,
  regionOptions,
  sortTargets,
  type Criteria,
  type Row,
  type SortBy,
  type Target,
  type View,
} from './targets.ts'

export interface BrowseLabels {
  /** The search field's label. */
  search: string
  placeholder: string
  /** The grid's accessible name. */
  list: string
  /** The status line: how many of the mode's targets the search and
   * filters leave (`shown` of `total`; equal when nothing narrows it). */
  count: (shown: number, total: number) => string
  /** Nothing matches the search and filters. */
  empty: string
  /** The type filter's choices, one per group. A filter with one choice
   * isn't drawn (#603 UI criteria line 6): no type filter for a mode with
   * one group, no country filter for a list from one country. */
  groups: readonly { id: string; label: string }[]
  /** The tag on the current target's row ("Linked now"). */
  current: string
  /** How the keys work, in one sentence or two, ending with what Enter
   * on a row does. */
  keys: string
}

export interface TargetBrowserProps {
  /** The mode, for its favourites and recent targets (`targetPrefs.ts`). */
  mode: string
  targets: readonly Target[]
  /** The current target's key, pinned at the top. */
  current?: string
  labels: BrowseLabels
  onPick: (target: Target) => void
  /** Picking does nothing while set (a request is running). */
  disabled?: boolean
  /** Put focus in the search field once drawn. */
  autoFocus?: boolean
}

const SORT_KEYS = {
  name: 'links.browse.sortName',
  id: 'links.browse.sortId',
  recent: 'links.browse.sortRecent',
} as const
const VIEW_KEYS = {
  all: 'links.browse.viewAll',
  favourites: 'links.browse.viewFavourites',
  recent: 'links.browse.viewRecent',
} as const

export default function TargetBrowser(props: TargetBrowserProps) {
  const { mode, targets, current, labels, onPick, disabled, autoFocus } = props
  const id = useId()
  const locale = useLocale()
  const { favourites, recent, toggleFavourite } = useTargetMarks(mode)
  const [chosen, setCriteria] = useState<Criteria>(NO_CRITERIA)
  const set = (patch: Partial<Criteria>) => setCriteria((c) => ({ ...c, ...patch }))
  const [more, setMore] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const favChip = useRef<HTMLButtonElement>(null)

  // Sorted once per sort (and recent list for *Recently used*); each
  // keystroke only filters.
  const regions = useMemo(() => regionOptions(targets, locale), [targets, locale])
  // Only the types the list has: a hotspot without YSFHosts.json yet lists
  // FCS rooms only, and a YSF choice would empty the list.
  const groups = useMemo(
    () => labels.groups.filter((g) => targets.some((x) => x.group === g.id)),
    [labels.groups, targets],
  )
  // A filter that isn't drawn, or a choice the list no longer offers,
  // filters nothing (the list changed under it).
  const byType = groups.length > 1
  const byRegion = regions.length > 1
  const group = byType && groups.some((g) => g.id === chosen.group) ? chosen.group : ''
  const region = byRegion && regions.some((r) => r.code === chosen.region) ? chosen.region : ''
  const criteria = useMemo(() => ({ ...chosen, group, region }), [chosen, group, region])
  const on = filtersOn(criteria)
  const sortRecent = criteria.sort === 'recent' ? recent : undefined
  const sorted = useMemo(
    () => sortTargets(targets, criteria.sort, sortRecent ?? [], locale),
    [targets, criteria.sort, sortRecent, locale],
  )
  const favSet = useMemo(() => new Set(favourites), [favourites])
  const recentSet = useMemo(() => new Set(recent), [recent])
  const rows = useMemo(
    () => browseRows(sorted, criteria, { current, favourites: favSet, recent: recentSet }, locale),
    [sorted, criteria, current, favSet, recentSet, locale],
  )

  useEffect(() => {
    if (autoFocus) search.current?.focus()
  }, [autoFocus])

  const star = (row: Row) => {
    // The last row in *Favourites* goes and the grid with it: focus the
    // *Favourites* chip first, so it isn't lost with the grid.
    if (criteria.view === 'favourites' && row.favourite && rows.length === 1) favChip.current?.focus()
    toggleFavourite(row.target.key)
  }

  const empty =
    criteria.view === 'favourites' && favourites.length === 0
      ? t('links.browse.noFavourites')
      : criteria.view === 'recent' && recent.length === 0
        ? t('links.browse.noRecent')
        : labels.empty

  return (
    <div className="browse" data-testid={`browse-${mode}`}>
      {/* Not a form: Settings draws this inside its own. */}
      <div className="browse-bar" role="search" aria-label={t('links.browse.bar')}>
        <div className="field browse-search">
          <label htmlFor={`${id}-q`}>{labels.search}</label>
          <input
            ref={search}
            id={`${id}-q`}
            type="search"
            className="mono"
            autoComplete="off"
            spellCheck={false}
            translate="no"
            placeholder={labels.placeholder}
            value={criteria.query}
            onChange={(e) => set({ query: e.target.value })}
            // Enter never submits the form around it (Settings).
            onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
          />
        </div>
        <button
          type="button"
          className="button browse-more-toggle"
          aria-expanded={more}
          aria-controls={`${id}-more`}
          onClick={() => setMore(!more)}
          data-testid="browse-filters"
        >
          <Icon name="sliders" />
          {t('links.browse.filters', { count: on })}
          <Icon name={more ? 'up' : 'down'} />
        </button>
        <div id={`${id}-more`} className="browse-more" data-open={more || undefined}>
          {byType && (
            <div className="field">
              <label htmlFor={`${id}-type`}>{t('links.browse.type')}</label>
              <select id={`${id}-type`} value={group} onChange={(e) => set({ group: e.target.value })}>
                <option value="">{t('links.browse.allTypes')}</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          {byRegion && (
            <div className="field">
              <label htmlFor={`${id}-region`}>{t('links.browse.region')}</label>
              <select id={`${id}-region`} value={region} onChange={(e) => set({ region: e.target.value })}>
                <option value="">{t('links.browse.allRegions')}</option>
                {regions.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.code === OTHER_REGION ? t('links.browse.otherRegion') : r.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="field">
            <label htmlFor={`${id}-sort`}>{t('links.browse.sort')}</label>
            <select id={`${id}-sort`} value={criteria.sort} onChange={(e) => set({ sort: e.target.value as SortBy })}>
              {(Object.keys(SORT_KEYS) as SortBy[]).map((s) => (
                <option key={s} value={s}>
                  {t(SORT_KEYS[s])}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="chips browse-views" role="group" aria-label={t('links.browse.show')}>
          {(Object.keys(VIEW_KEYS) as View[]).map((v) => (
            <button
              key={v}
              ref={v === 'favourites' ? favChip : undefined}
              type="button"
              className="chip"
              aria-pressed={criteria.view === v}
              onClick={() => set({ view: v })}
            >
              {v === 'favourites' && <Icon name="star" />}
              {t(VIEW_KEYS[v])}
            </button>
          ))}
        </div>
      </div>
      <div className="browse-status">
        <p className="detail browse-count" role="status" data-testid="browse-count">
          {rows.length === 0 ? empty : labels.count(rows.length, targets.length)}
        </p>
        {rows.length === 0 && (group !== '' || region !== '') && (
          <button
            type="button"
            className="button"
            onClick={() => {
              // The button goes with the filters: focus waits in the search.
              search.current?.focus()
              set({ group: '', region: '' })
            }}
          >
            {t('links.browse.clearFilters')}
          </button>
        )}
      </div>
      <BrowseGrid
        rows={rows}
        label={labels.list}
        keys={labels.keys}
        current={labels.current}
        locale={locale}
        onPick={onPick}
        onStar={star}
        disabled={disabled}
        starRemoves={criteria.view === 'favourites'}
        resetKey={criteria}
      />
    </div>
  )
}
