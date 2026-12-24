// Where *Program your radio* (#439) opens: a button on the Radio card, and
// the frequency pill's sheet (StatusBar.tsx). The sheet is its own chunk.
import { Suspense, useCallback, useState } from 'react'
import { lazyPage } from '../chunk.ts'
import { t } from '../i18n/index.ts'
import Icon from '../icons.tsx'

const ProgramRadio = lazyPage(() => import('./ProgramRadio.tsx'))

/** The sheet, loaded on first use. Focus stays on the opener while it loads. */
export function LazyProgramRadio({ onClose }: { onClose: () => void }) {
  return (
    <Suspense fallback={null}>
      <ProgramRadio onClose={onClose} />
    </Suspense>
  )
}

/** The Radio card's *Program your radio* button and its sheet. */
export default function ProgramRadioButton() {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <button
        type="button"
        className="button program-open"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        data-testid="program-radio"
      >
        <Icon name="radio" />
        {t('program.open')}
      </button>
      {open && <LazyProgramRadio onClose={close} />}
    </>
  )
}
