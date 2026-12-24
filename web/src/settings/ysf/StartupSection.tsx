// Settings → Network logins → YSF reflector (#353): the section's own component
// (pages.ts `render`). The picker and its list code load on their own chunk
// when this section first shows, so the Settings pages' first paint doesn't
// carry them; until then the heading and label hold the place.
import { Suspense } from 'react'
import { lazyPage } from '../../chunk.ts'
import { t } from '../../i18n/index.ts'
import { SectionHeading, type SectionProps } from '../Fields.tsx'

const StartupPicker = lazyPage(() => import('./StartupPicker.tsx'))

export default function StartupSection(props: SectionProps) {
  const { section } = props
  return (
    <Suspense
      fallback={
        <section className="cfg-section" aria-label={section.title ? t(section.title) : undefined}>
          {section.title && <SectionHeading>{t(section.title)}</SectionHeading>}
          <p className="detail">{t('settings.ysfPick.loading')}</p>
        </section>
      }
    >
      <StartupPicker {...props} />
    </Suspense>
  )
}
