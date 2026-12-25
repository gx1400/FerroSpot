// The DMR ID fix (#490): the block to fs-ux's UI criteria, and the Settings
// save path against the demo's config API, which answers as the hotspot
// does (a refused draft with a `fix`, made with `?fix=dmr_id`).
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import { DEMO_CONFIG, demoConfigResponse, demoDmrFix, resetDemoConfig } from '../demo/config.ts'
import type { DmrFix } from './api.ts'
import { DmrFixBlock } from './DmrFix.tsx'
import { parseToml, type Value } from './toml.ts'
import Settings from './Settings.tsx'
import { CHECK_DELAY_MS, editor, resetEditor, setValue } from './store.ts'

const FIX: DmrFix = { old: 123456701, station_id: 1234567, essid: 1, network: 0, network_name: 'BrandMeister' }

let calls: { method: string; url: string; body?: string }[]

class InertEventSource {
  addEventListener() {}
  close() {}
}

beforeEach(() => {
  calls = []
  resetDemoConfig()
  resetEditor()
  vi.stubGlobal('EventSource', InertEventSource)
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, 'http://localhost')
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? init.body : undefined
      calls.push({ method, url: url.pathname + url.search, body })
      return (await demoConfigResponse(method, url, body, () => 0, init?.signal ?? undefined)) ?? new Promise<Response>(() => {})
    }),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, CHECK_DELAY_MS + 20))
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
}

describe('DmrFixBlock', () => {
  it('states the value, the on-air effect and the split, with Keep checked first', () => {
    const onChoose = vi.fn()
    render(<DmrFixBlock fix={FIX} source="settings" use={false} onChoose={onChoose} />)
    const group = screen.getByRole('group', { name: 'The DMR ID you entered is 123456701: 9 digits.' })
    expect(group).toHaveAccessibleDescription(
      "Choosing a fix changes the DMR ID your hotspot sends on air and the ID it logs in to BrandMeister with. 1234567 is your DMR ID; 01 is this hotspot's suffix (ESSID).",
    )
    const table = within(group).getByRole('table', { name: 'Suggested split' })
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Setting', 'You entered', 'Suggested'])
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((r) => [...r.children].map((c) => c.textContent))).toEqual([
      ['DMR ID (Station, sent on air)', '123456701', '1234567'],
      ['Login ID (BrandMeister)', 'Not set', '123456701'],
    ])
    // Each value keeps its label for the stacked phone layout, and IDs are
    // shown as stored, never translated.
    expect(within(rows[0]!).getAllByRole('cell').map((c) => c.dataset.label)).toEqual(['You entered', 'Suggested'])
    expect(within(table).getAllByText('123456701')[0]).toHaveAttribute('translate', 'no')

    const keep = within(group).getByRole('radio', { name: 'Keep my current IDs' })
    const use = within(group).getByRole('radio', { name: 'Use the suggested IDs' })
    expect(keep).toBeChecked()
    expect(keep).toHaveAccessibleDescription('Nothing is saved with 123456701. Enter a 6- or 7-digit DMR ID to apply your changes.')
    expect(use).toHaveAccessibleDescription('DMR ID 1234567, login ID 123456701.')
    expect(keep).toHaveAttribute('name', use.getAttribute('name'))
    fireEvent.click(use)
    expect(onChoose).toHaveBeenCalledWith(true)
  })

  it("says what a backup's Keep leaves, with the current IDs or none", () => {
    const { rerender } = render(<DmrFixBlock fix={FIX} source="backup" login={123456701} current={7654321} currentLogin={765432102} use onChoose={() => {}} />)
    expect(screen.getByRole('group', { name: "The backup's DMR ID ([General] Id) is 123456701: 9 digits." })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'In the backup' })).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /Login ID/ })).toHaveTextContent('123456701')
    expect(screen.getByRole('radio', { name: 'Use the suggested IDs' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Keep my current IDs' })).toHaveAccessibleDescription(
      "DMR ID 7654321 and login ID 765432102 stay as they are. The backup's 123456701 isn't imported.",
    )
    rerender(<DmrFixBlock fix={FIX} source="backup" current={7654321} use={false} onChoose={() => {}} />)
    expect(screen.getByRole('radio', { name: 'Keep my current IDs' })).toHaveAccessibleDescription(/login ID Not set stay/)
    rerender(<DmrFixBlock fix={FIX} source="backup" use={false} onChoose={() => {}} />)
    expect(screen.getByRole('radio', { name: 'Keep my current IDs' })).toHaveAccessibleDescription(
      'Your DMR ID stays empty. Set it in Settings → Station before the hotspot can log in.',
    )
  })
})

describe('the demo proposes the fix as the hotspot does', () => {
  const base = parseToml(DEMO_CONFIG)
  const doc = (dmrId: number, net: Record<string, Value>) => ({
    ...base,
    station: { ...(base.station as Record<string, Value>), dmr_id: dmrId },
    dmr: { networks: [{ name: 'BM', address: 'x.brandmeister.example', port: 62031, password: 'pw', ...net }] },
  })
  it('for a 9-digit ID with a BrandMeister network to take the suffix', () => {
    expect(demoDmrFix(doc(123456701, {}))).toEqual({ old: 123456701, station_id: 1234567, essid: 1, network: 0, network_name: 'BM' })
    expect(demoDmrFix(doc(123456701, { id: 123456701 }))?.essid).toBe(1)
  })
  it('never for a 00 suffix, another length, another login ID or suffix', () => {
    expect(demoDmrFix(doc(123456700, {}))).toBeUndefined()
    expect(demoDmrFix(doc(1234567, {}))).toBeUndefined()
    expect(demoDmrFix(doc(123456701, { id: 765432101 }))).toBeUndefined()
    expect(demoDmrFix(doc(123456701, { essid: 2 }))).toBeUndefined()
  })
})

describe('Settings → Station', () => {
  async function typed(value: string) {
    render(<Settings page="station" />)
    const field = await screen.findByLabelText('DMR ID', { selector: 'input' })
    fireEvent.change(field, { target: { value } })
    fireEvent.blur(field)
    await settle()
    return field
  }

  it('shows no block for a DMR ID that is fine', async () => {
    await typed('7654321')
    expect(screen.queryByTestId('dmr-fix')).not.toBeInTheDocument()
  })

  it('sends nothing with the fix until it is chosen, then reviews and applies it', async () => {
    await typed('123456701')
    const block = screen.getByTestId('dmr-fix')
    expect(within(block).getByRole('radio', { name: 'Keep my current IDs' })).toBeChecked()
    expect(screen.getByRole('button', { name: 'Review and apply' })).toBeDisabled()
    expect(calls.some((c) => c.url.includes('fix='))).toBe(false)

    fireEvent.click(within(block).getByRole('radio', { name: 'Use the suggested IDs' }))
    await settle()
    expect(calls.filter((c) => c.url.includes('fix=dmr_id')).map((c) => c.url)).toEqual(['/api/v1/config/validate?fix=dmr_id', '/api/v1/config/preview?fix=dmr_id'])
    // The field's mistake is gone: the fix makes the draft valid.
    expect(screen.getByLabelText('DMR ID', { selector: 'input' })).not.toHaveAttribute('aria-invalid')
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    // One row for the login: the suffix gives the same login ID.
    expect(within(sheet).getAllByText('BM: Login ID')).toHaveLength(1)
    expect(within(sheet).getByText('123456701 → 123456701')).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }))
    expect(await within(sheet).findByRole('status')).toHaveTextContent(/^DMR ID set to 1234567; BM login ID set to 123456701\. Applied\./)
    expect(calls.find((c) => c.method === 'PUT')!.url).toBe('/api/v1/config?when=now&fix=dmr_id')
    // What is saved is the fixed config: the field reads the DMR ID, and the
    // network takes the suffix in place of its login ID.
    expect(editor.get().saved).toMatchObject({ station: { dmr_id: 1234567 }, dmr: { networks: [{ essid: 1 }] } })
    expect(editor.get().draft).toBe(editor.get().saved)
    expect(editor.get().dmrFix).toBeUndefined()
  })

  it('goes back to Keep when the draft no longer has that fix', async () => {
    await typed('123456701')
    fireEvent.click(screen.getByRole('radio', { name: 'Use the suggested IDs' }))
    await settle()
    expect(editor.get().useFix).toBe(true)
    // 123456702 has no fix: BM logs in as 123456701.
    act(() => setValue(['station', 'dmr_id'], 123456702))
    await settle()
    expect(editor.get().useFix).toBe(false)
    expect(screen.queryByTestId('dmr-fix')).not.toBeInTheDocument()
    // Back to a value with a fix: the choice starts at Keep again.
    act(() => setValue(['station', 'dmr_id'], 123456701))
    await settle()
    expect(screen.getByRole('radio', { name: 'Keep my current IDs' })).toBeChecked()
    expect(calls.filter((c) => c.url.includes('fix=')).length).toBe(2)
  })

  it('Keep sends nothing with the fix and leaves the mistake', async () => {
    await typed('123456701')
    fireEvent.click(screen.getByRole('radio', { name: 'Use the suggested IDs' }))
    await settle()
    fireEvent.click(screen.getByRole('radio', { name: 'Keep my current IDs' }))
    const before = calls.length
    await settle()
    expect(calls.slice(before).map((c) => c.url)).toEqual(['/api/v1/config/validate'])
    expect(screen.getByLabelText('DMR ID', { selector: 'input' })).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('button', { name: 'Review and apply' })).toBeDisabled()
  })
})
