// Building blocks of the demo prototypes (docs/ux.md, "Prototypes and
// requirements discovery"). Only in `vite build --mode demo`.
import { useId, useState, type ReactNode } from 'react'
import Icon from '../../icons.tsx'
import { DEMO_MARKER } from '../install.ts'
import type { Field } from './hooks.tsx'

/** The visible "Prototype" marker every prototype page carries: only the
 * tag, beside the page heading. That the data is simulated and nothing is
 * saved is the demo banner's to say, once (#130). */
export function ProtoFlag() {
  return (
    <p className="proto-flag" data-marker={DEMO_MARKER}>
      <span className="proto-tag">Prototype</span>
    </p>
  )
}

function Secret({ id, value, label, describedBy }: { id: string; value: string; label: string; describedBy?: string }) {
  const [shown, setShown] = useState(false)
  // A toggle keeps one name; aria-pressed says whether it is on (WAI-ARIA).
  return (
    <span className="proto-secret">
      <input id={id} type={shown ? 'text' : 'password'} defaultValue={value} autoComplete="off" aria-describedby={describedBy} />
      <button type="button" className="icon-button" aria-pressed={shown} aria-label={`Show ${label}`} onClick={() => setShown(!shown)}>
        <Icon name={shown ? 'hide' : 'show'} />
      </button>
    </span>
  )
}

/** One labelled form control from a field description (uncontrolled: mock data). */
export function FieldRow({ field }: { field: Field }) {
  const id = useId()
  // The unit and the hint describe the control, so screen readers read them with it.
  const describedBy = [field.kind === 'text' || field.kind === 'number' ? field.unit && `${id}-unit` : '', field.hint && `${id}-hint`].filter(Boolean).join(' ') || undefined
  let control: ReactNode
  switch (field.kind) {
    case 'secret':
      control = <Secret id={id} value={field.value} label={field.label} describedBy={describedBy} />
      break
    case 'select':
      control = (
        <select id={id} defaultValue={field.value} aria-describedby={describedBy}>
          {field.options.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      )
      break
    case 'toggle':
      control = (
        <input id={id} type="checkbox" role="switch" className="switch" defaultChecked={field.value} aria-describedby={describedBy} />
      )
      break
    case 'textarea':
      control = (
        <textarea id={id} defaultValue={field.value} rows={14} spellCheck={false} className="mono" aria-describedby={describedBy} />
      )
      break
    default:
      control = (
        <span className="proto-input">
          <input
            id={id}
            type="text"
            inputMode={field.kind === 'number' ? 'decimal' : undefined}
            defaultValue={field.value}
            className={field.mono ? 'mono' : undefined}
            aria-describedby={describedBy}
          />
          {field.unit && (
            <span className="proto-unit" id={`${id}-unit`}>
              {field.unit}
            </span>
          )}
        </span>
      )
  }
  return (
    <div className="proto-field" data-kind={field.kind}>
      <label htmlFor={id}>
        {field.kind === 'toggle' && field.mode ? (
          <span className="mode-tag" data-mode={field.mode}>
            {field.label}
          </span>
        ) : (
          field.label
        )}
      </label>
      {control}
      {field.hint && (
        <span className="detail" id={`${id}-hint`}>
          {field.hint}
        </span>
      )}
    </div>
  )
}

