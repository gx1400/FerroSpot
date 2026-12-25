import { t } from '../i18n/index.ts'
import Link from '../Link.tsx'
import type { Route } from '../routes.ts'

/** A page that is planned but not built yet. */
export default function Placeholder({ route }: { route: Route }) {
  return (
    <section className="page" aria-labelledby="page-title" data-testid={`page-${route.id}`}>
      <h1 id="page-title" tabIndex={-1}>
        {route.title}
      </h1>
      <p className="page-summary">{route.summary}</p>
      <p className="empty">Not built yet.</p>
      {route.id === 'system' && (
        // The parts of the System page that are built (#126).
        <p>
          <Link to="/system/logs">{t('logs.open')}</Link>
        </p>
      )}
    </section>
  )
}
