// The words of a parrot call's BER verdict (#447, docs/ux.md → Link
// control): link control's sentence and the call sheet's word.
import { berVerdict, type BerVerdict } from '../ber.ts'
import { fixed } from '../format.ts'
import { t } from '../i18n/index.ts'

/** The verdict for a measured BER, and the figure as it reads (`0,4`). */
export function berResult(pct: number): { verdict: BerVerdict; ber: string } {
  return { verdict: berVerdict(pct), ber: fixed(pct, 1) }
}

/** Link control's verdict sentence: "Good: 0.4 % bit errors (aim for under 1 %)." */
export function parrotWords(verdict: BerVerdict, ber: string): string {
  if (verdict === 'good') return t('links.dmr.berGood', { ber })
  return verdict === 'usable' ? t('links.dmr.berUsable', { ber }) : t('links.dmr.berPoor', { ber })
}

/** The call sheet's word after the BER figure: "Good: under 1 %". */
export function sheetWords(verdict: BerVerdict): string {
  if (verdict === 'good') return t('call.berGood')
  return verdict === 'usable' ? t('call.berUsable') : t('call.berPoor')
}
