// A parrot call's verdict (#447, docs/ux.md → Link control): the toned
// sentence, and for a poor one the way to fix it, Settings → Radio's
// Calibration. Shared by link control and the call sheet; the words are in
// berWords.ts.
import { useSignedIn } from '../auth/session.ts'
import { BER_TONE, type BerVerdict } from '../ber.ts'
import { feedSlice, useFeedSlice } from '../connection.ts'
import { t } from '../i18n/index.ts'
import Link from '../Link.tsx'
import { calibrationPath } from '../settings/loginLink.ts'
import ToneIcon from '../ToneIcon.tsx'
import './ber.css'

const STATION = feedSlice('station')

/** The toned word and its sentence: the word is part of the translated
 * string. The icon is decoration, the sentence says it (WCAG 1.4.1). */
export function Verdict({ verdict, text }: { verdict: BerVerdict; text: string }) {
  return (
    <span className="ber-verdict" data-tone={BER_TONE[verdict]} data-verdict={verdict}>
      <ToneIcon tone={BER_TONE[verdict]} />
      <span>{text}</span>
    </span>
  )
}

/** *Check the radio's calibration*, for someone signed in whose hotspot
 * has a radio to calibrate (a `null` modem has no Calibration section).
 * A viewer sees the verdict alone. */
export default function CalibrationLink({ onFollow }: { onFollow?: () => void }) {
  const signedIn = useSignedIn()
  const modem = useFeedSlice(STATION).snapshot?.station?.modem
  if (!signedIn || modem === undefined || modem === 'null') return null
  return (
    <p className="ber-fix" data-testid="ber-fix">
      <Link to={calibrationPath()} onClick={onFollow}>
        {t('links.dmr.berFix')}
      </Link>
    </p>
  )
}
