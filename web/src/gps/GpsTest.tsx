// Settings → GPS's own section (#284, the pages.ts extension point): tries
// the gpsd host, port and device of the draft, without saving them.
import { useState } from 'react'
import { t } from '../i18n/index.ts'
import ProblemText from '../ProblemText.tsx'
import { getIn } from '../settings/model.ts'
import type { SectionProps } from '../settings/Fields.tsx'
import { fixName } from './gps.ts'
import { testGps } from './api.ts'
import './gps-test.css'

export default function GpsTest({ editor }: SectionProps) {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string }>()
  const host = getIn(editor.draft, ['gps', 'host'])
  const port = getIn(editor.draft, ['gps', 'port'])
  const device = getIn(editor.draft, ['gps', 'device'])
  const hostText = typeof host === 'string' ? host.trim() : ''

  const run = async () => {
    setBusy(true)
    setResult(undefined)
    const r = await testGps(hostText, typeof port === 'number' ? port : 2947, typeof device === 'string' ? device.trim() : '')
    setBusy(false)
    if (typeof r === 'string') return setResult({ ok: false, text: r })
    if (!r.ok) return setResult({ ok: false, text: r.message ?? t('gps.error.unreachable') })
    const server = r.release ? t('gps.conn.release', { release: r.release }) : 'gpsd'
    const answer = t('gps.settings.testOk', { receivers: r.devices.length, server })
    const fix = r.devices.length > 0 && r.fix ? ` ${t('gps.settings.testFix', { mode: r.fix, fixName: fixName(r.fix) })}` : ''
    setResult({ ok: r.devices.length > 0, text: answer + fix })
  }

  return (
    <div className="cfg-section gps-test">
      <div>
        <button type="button" className="button" onClick={() => void run()} disabled={busy || hostText === ''} data-testid="gps-test">
          {busy ? t('gps.settings.testing') : t('gps.settings.test')}
        </button>
      </div>
      <p className={result?.ok ? 'gps-test-ok' : 'gps-test-error'} role="status" data-testid="gps-test-result">
        {result && <ProblemText text={result.text} />}
      </p>
    </div>
  )
}
