import { memo } from 'react'
import { t } from '../i18n/index.ts'
import { tRich } from '../i18n/rich.tsx'
import Icon from '../icons.tsx'
import { lookupLink } from '../lookup.ts'
import { useLookupSite } from '../lookupSite.ts'

/**
 * A link to the caller's page on the lookup site chosen in the display
 * settings (#297), or else the station default (#304); nothing while
 * lookups are off or `callsign` isn't one.
 * `icon`: a 44 px icon button (Now card, Latest per station); `text`: "Look
 * up on QRZ" (the call's detail sheet). Opens in a new tab, with no referrer.
 * `reserve`: while lookups are on, an empty icon-sized slot where there is no
 * link, so a list's columns stay lined up.
 */
function LookupLink({
  callsign,
  variant = 'icon',
  tabIndex,
  reserve,
}: {
  callsign: string
  variant?: 'icon' | 'text'
  tabIndex?: number
  reserve?: boolean
}) {
  const lookup = useLookupSite()
  const link = lookupLink(callsign, lookup)
  if (!link) return reserve && lookup !== 'off' ? <span className="lookup-icon" aria-hidden="true" /> : null
  const label = t('lookup.iconLabel', { site: link.site, call: link.call })
  return (
    <a
      className={`lookup-link lookup-${variant}`}
      href={link.href}
      target="_blank"
      rel="noopener noreferrer"
      tabIndex={tabIndex}
      title={variant === 'icon' ? label : undefined}
      aria-label={variant === 'icon' ? label : undefined}
      data-testid="lookup-link"
    >
      <Icon name="external" />
      {variant === 'text' &&
        tRich('lookup.text', {
          site: link.site,
          newTab: <span className="visually-hidden">{t('lookup.newTab')}</span>,
        })}
    </a>
  )
}

export default memo(LookupLink)
