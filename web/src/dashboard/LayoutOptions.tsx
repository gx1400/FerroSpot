// *Layout options* in the dashboard's edit toolbar (#426 part B6, docs/ux.md
// "Dashboard"): export this layout as a file, and import one, with *Undo
// import*; for admins, the hotspot's default too. A popover under the
// button on the desktop, the bottom sheet on phones and tablets.
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { t } from '../i18n/index.ts'
import Icon from '../icons.tsx'
import { useHealth } from '../queries.ts'
import Sheet from '../Sheet.tsx'
import { useAuth } from '../auth/session.ts'
import { DefaultConfirm, DefaultOptions, type DefaultChange } from './DefaultOptions.tsx'
import { resetDefault, setDefault } from './layoutDefault.ts'
import { DEFAULT_FILE, download, exportText, fileName } from './layoutFile.ts'
import type { LayoutShare as Share } from './layoutShare.ts'
import { currentLayout, defaultFault, EMPTY, layoutEnforced, reloadDefault, type LayoutDoc } from './layoutSync.ts'
import { useStore } from '../store.ts'


const ERRORS = {
  notLayout: 'dashboard.import.notLayout',
  newer: 'dashboard.import.newer',
  damaged: 'dashboard.import.damaged',
} as const

const FAULTS = {
  forbidden: 'dashboard.default.forbidden',
  signIn: 'dashboard.default.signIn',
  failed: 'dashboard.default.failed',
} as const

/** The line under the toolbar after an import: *Undo import*, or the error;
 * while the default is enforced, also why an edit didn't reach it. */
export function ImportResult({ share }: { share: Share }) {
  const { shown } = share
  const enforced = useStore(layoutEnforced, (v) => v === true)
  const fault = useStore(defaultFault, (v) => v)
  return (
    <>
      {/* An alert is said as it appears. No text from the file. */}
      {(shown?.error || shown?.fault) && (
        <p key={shown.n} className="dash-note dash-alert" role="alert">
          {t(shown.error ? ERRORS[shown.error] : FAULTS[shown.fault!])}
        </p>
      )}
      {enforced && fault && !shown?.fault && (
        <p key={`save-${fault.n}`} className="dash-note dash-alert" role="alert">
          {t(FAULTS[fault.outcome])}
        </p>
      )}
      {shown?.undo && (
        <p className="dash-note">
          {t(enforced ? 'dashboard.import.doneEnforced' : 'dashboard.import.done')}{' '}
          <button type="button" className="button ghost" ref={share.undoButton} onClick={share.undo}>
            {t('dashboard.import.undo')}
          </button>
        </p>
      )}
    </>
  )
}

/** The options themselves; the build version is read only while they show.
 * `onExport` gets the layout to write (`undefined`: this one). */
function Options({
  admin,
  enforced,
  onExport,
  onImport,
  onAsk,
  onHealth,
}: {
  admin: boolean
  /** The default is enforced (B6-36): the admin's group only, which
   * imports into the default. */
  enforced: boolean
  onExport: (version: string, doc?: LayoutDoc | null) => void
  onImport: () => void
  onAsk: (change: DefaultChange, toFile: boolean) => void
  onHealth: () => void
}) {
  const health = useHealth()
  const version = health.state === 'ok' ? health.data.version : ''
  return (
    <>
      {!enforced && (
        <>
          <h2 className="dash-options-heading">{t('dashboard.options.yours')}</h2>
          <button type="button" className="button ghost" onClick={() => onExport(version)}>
            {t('dashboard.options.export')}
          </button>
          <button type="button" className="button ghost" onClick={onImport}>
            {t('dashboard.options.import')}
          </button>
        </>
      )}
      {admin && (
        <DefaultOptions onExport={(doc) => onExport(version, doc)} onAsk={onAsk} onHealth={onHealth} onImport={enforced ? onImport : undefined} />
      )}
    </>
  )
}

/** A popover under `opener`: Escape or a click outside closes it. */
function Popover({ opener, onClose, children }: { opener: RefObject<HTMLButtonElement | null>; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    box.current?.querySelector('button')?.focus()
    const outside = (e: PointerEvent) => {
      const target = e.target as Node
      if (!box.current?.contains(target) && !opener.current?.contains(target)) onClose()
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [opener, onClose])
  return (
    <div
      ref={box}
      className="dash-options"
      role="dialog"
      aria-label={t('dashboard.options.button')}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
          opener.current?.focus()
        }
      }}
    >
      {children}
    </div>
  )
}

/** The *Layout options* button and what it opens (`sheet` on phones and
 * tablets). The file picker stays mounted, so it outlives the popover. */
export function LayoutOptions({ share, sheet, tell }: { share: Share; sheet: boolean; tell: (text: string) => void }) {
  const [open, setOpen] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const close = useCallback(() => setOpen(false), [])
  const leave = () => {
    close()
    share.opener.current?.focus()
  }
  const auth = useAuth()
  const admin = auth.status === 'signed-in' && auth.user.role === 'admin'
  const enforced = useStore(layoutEnforced, (v) => v === true)
  const [asking, setAsking] = useState<{ change: DefaultChange; toFile: boolean } | null>(null)
  const stopAsking = useCallback(() => setAsking(null), [])
  /** `doc`: the hotspot's default (`null`: the built-in layout). */
  const onExport = (version: string, doc?: LayoutDoc | null) => {
    const now = new Date()
    const name = doc === undefined ? fileName(now) : fileName(now, DEFAULT_FILE)
    download(name, exportText(doc === undefined ? currentLayout() : (doc ?? EMPTY), version, now))
    leave()
    tell(t('dashboard.options.exported', { file: name }))
  }
  const onImport = () => {
    leave()
    picker.current?.click()
  }
  // The popover goes first, so the dialog gives the focus back to the button.
  const onAsk = (change: DefaultChange, toFile: boolean) => {
    leave()
    setAsking({ change, toFile })
  }
  const onConfirm = async () => {
    const ask = asking
    setAsking(null)
    if (ask?.change === 'set') share.changed(await setDefault(currentLayout()), t('dashboard.default.setDone'))
    else {
      const source = t(ask?.toFile ? 'dashboard.default.toFile' : 'dashboard.default.toBuiltIn')
      const outcome = await resetDefault()
      // Enforced: the screen shows the default, so it shows the reset one.
      if (outcome === 'done') await reloadDefault()
      share.changed(outcome, t('dashboard.default.resetDone', { source }))
    }
  }
  // *System health* in the source line (B6-28): the card, where the row is.
  const onHealth = () => {
    leave()
    document.querySelector('[data-card="health"]')?.scrollIntoView({ block: 'nearest' })
  }
  const options = <Options admin={admin} enforced={enforced} onExport={onExport} onImport={onImport} onAsk={onAsk} onHealth={onHealth} />
  return (
    <div className="dash-options-wrap">
      <button type="button" className="button ghost" ref={share.opener} aria-expanded={open} onClick={() => setOpen(!open)}>
        {t('dashboard.options.button')}
        <Icon name="down" />
      </button>
      {open &&
        (sheet ? (
          <Sheet title={t('dashboard.options.button')} onClose={close} testId="layout-options">
            <div className="dash-options-sheet">{options}</div>
          </Sheet>
        ) : (
          <Popover opener={share.opener} onClose={close}>
            {options}
          </Popover>
        ))}
      <input
        ref={picker}
        type="file"
        accept=".json,application/json"
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="layout-import"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (file) void share.onFile(file)
        }}
      />
      {asking && <DefaultConfirm change={asking.change} toFile={asking.toFile} onCancel={stopAsking} onConfirm={() => void onConfirm()} />}
    </div>
  )
}
