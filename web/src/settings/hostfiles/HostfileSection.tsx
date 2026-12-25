// The Host files page's rows on a chunk of their own (#740), loaded when the
// page first shows, so the first load of the other settings pages doesn't
// carry them: Network logins sits a few milliseconds under its budget (#671).
import { Suspense } from 'react'
import { lazyPage } from '../../chunk.ts'
import { t } from '../../i18n/index.ts'
import type { SectionProps } from '../Fields.tsx'

const HostfileRows = lazyPage(() => import('./HostfileRows.tsx'))

/** A section of the Host files page (`render` in pages.ts). */
export default function HostfileSection(props: SectionProps) {
  return (
    <Suspense fallback={<p className="empty">{t('settings.load.loading')}</p>}>
      <HostfileRows {...props} />
    </Suspense>
  )
}
