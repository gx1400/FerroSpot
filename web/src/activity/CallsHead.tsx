import { t } from '../i18n/index.ts'

/** The column heads over a list of calls (#130): the dashboard's Activity
 * card and the Activity page. Not hidden from screen readers: the list
 * names this as its description (`aria-describedby`), so the columns are
 * read once before the rows. Each head sits in its column's grid area. */
export default function CallsHead({ id, className }: { id: string; className: string }) {
  return (
    <div id={id} className={className}>
      <span data-col="time">{t('activity.head.time')}</span>{' '}
      <span data-col="who">{t('activity.head.callsign')}</span>{' '}
      <span data-col="mode">{t('activity.head.mode')}</span>{' '}
      <span data-col="to">{t('activity.head.target')}</span>{' '}
      <span data-col="src">{t('activity.head.source')}</span>{' '}
      <span data-col="dur">{t('activity.head.duration')}</span>
    </div>
  )
}
