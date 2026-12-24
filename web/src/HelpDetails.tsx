// A *How this works* disclosure (#413, docs/ux.md → Display settings):
// the full help behind one line. Closed with Help text: Brief (the default,
// #509), open with Detailed; the user can still open or close each.
// A native <details>, so keyboard and screen readers get it for free.
import type { ReactNode } from 'react'
import './HelpDetails.css'
import { t } from './i18n/index.ts'
import { useDisplayPrefs } from './prefs/display.ts'

export default function HelpDetails({ children, testId, summary }: { children: ReactNode; testId?: string; summary?: string }) {
  const [{ help }] = useDisplayPrefs()
  return (
    // Keyed by the pref, so changing it opens or closes every disclosure.
    <details key={help} className="help-details" open={help === 'detailed'} data-testid={testId}>
      <summary>{summary ?? t('help.howThisWorks')}</summary>
      <div className="help-details-body">{children}</div>
    </details>
  )
}
