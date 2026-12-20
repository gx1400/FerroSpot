// Find a setting (#337): a box over the Settings list. Results link to the
// page with `?find=<path>`, and the page then moves focus to that field
// (`useFindFocus`).
import { useId } from 'react'
import Icon from '../icons.tsx'
import { t } from '../i18n/index.ts'
import Link from '../Link.tsx'
import { findHref, findSettings } from './find.ts'
import { PAGE_WORDS } from './pages.ts'

/** The box and its results; while it holds a search, the results take
 * the place of the page list (Settings.tsx). */
export default function Find({ query, setQuery }: { query: string; setQuery: (q: string) => void }) {
  const id = useId()
  const found = findSettings(query)
  const asked = query.trim() !== ''
  return (
    <div className="cfg-find" role="search">
      <label htmlFor={id}>{t('settings.find.label')}</label>
      <input
        id={id}
        type="search"
        value={query}
        autoComplete="off"
        spellCheck={false}
        aria-describedby={`${id}-status`}
        onChange={(e) => setQuery(e.target.value)}
      />
      <p id={`${id}-status`} className="detail cfg-find-status" role="status">
        {asked ? (found.length ? t('settings.find.count', { count: found.length }) : t('settings.find.none', { query: query.trim() })) : ''}
      </p>
      {found.length > 0 && (
        <ul className="cfg-find-results">
          {found.map((f) => (
            <li key={f.path}>
              <Link to={findHref(f)}>
                <span>
                  <strong>{f.label}</strong>
                  <span className="detail">{[t(PAGE_WORDS[f.page]!.title), f.group].filter(Boolean).join(' › ')}</span>
                </span>
                <Icon name="right" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
