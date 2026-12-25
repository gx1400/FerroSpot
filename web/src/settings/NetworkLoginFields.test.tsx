// Settings → Network logins: help per network kind, password warnings and the
// link from the Networks card (#440), and a BrandMeister network's per-slot
// talkgroup choice (#510, fs-ux's UI criteria 1-5, 7 and 9), against the
// demo's config API.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import { DEMO_CONFIG, demoConfigResponse, resetDemoConfig, setDemoConfig } from '../demo/config.ts'
import { DISPLAY_DEFAULTS, displayPref } from '../prefs/display.ts'
import Settings from './Settings.tsx'
import { talkgroupsPath } from './loginLink.ts'
import { editor, resetEditor } from './store.ts'
import { isTable, type Doc } from './toml.ts'

class InertEventSource {
  addEventListener() {}
  close() {}
}

beforeEach(() => {
  resetDemoConfig()
  resetEditor()
  vi.stubGlobal('EventSource', InertEventSource)
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, 'http://localhost')
      const body = typeof init?.body === 'string' ? init.body : undefined
      const r = await demoConfigResponse(init?.method ?? 'GET', url, body, () => 0, init?.signal ?? undefined)
      return r ?? new Promise<Response>(() => {})
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

const field = (path: string) => document.querySelector<HTMLElement>(`[data-path="${path}"]`)

describe('Settings → Network logins help', () => {
  it('names the secret of the network the typed address points at', async () => {
    render(<Settings page="networks" />)
    const server = await screen.findByLabelText('Server')
    const help = () => field('dmr.networks[0].password')!.querySelector('.cfg-help')!.textContent
    const about = () => screen.queryByRole('button', { name: 'About Password' })
    // The demo's network is a BrandMeister one (#510).
    expect(help()).toBe('Your Hotspot Security password from BrandMeister SelfCare, not your SelfCare login.')
    expect(about()).toBeInTheDocument()
    fireEvent.change(server, { target: { value: 'freedmr.example.org' } })
    expect(help()).toBe("The hotspot password from your network's self-care page.")
    expect(about()).toBeNull()
    fireEvent.change(server, { target: { value: '3104.master.brandmeister.network' } })
    expect(help()).toMatch(/^Your Hotspot Security password from BrandMeister SelfCare/)
    // The saved password's *Change* button is described by the new help.
    expect(screen.getByRole('button', { name: 'Change' })).toHaveAccessibleDescription(/Hotspot Security/)
    // The rest is behind the (i), beside the label (#571, criterion 3).
    fireEvent.click(about()!)
    expect(document.getElementById(about()!.getAttribute('aria-controls')!)).toHaveTextContent(/^One per DMR ID, and case-sensitive\./)
    fireEvent.change(server, { target: { value: 'tgif.network' } })
    expect(help()).toBe('The Hotspot Security Key from your TGIF account, not your account password.')
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    // Typing a new one: the (i) stays beside the label.
    expect(about()).toBeInTheDocument()
    fireEvent.change(server, { target: { value: 'freedmr.example.org' } })
    expect(help()).toBe("The hotspot password from your network's self-care page.")
    expect(screen.getByLabelText('Hotspot suffix (ESSID)')).toHaveAccessibleDescription('Logs in as 123456701')
  })

  it('says the password tip under the line with Help text: Detailed', async () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' })
    try {
      render(<Settings page="networks" />)
      await screen.findByLabelText('Server')
      const box = field('dmr.networks[0].password')!
      expect(within(box).queryByRole('button', { name: 'About Password' })).toBeNull()
      expect([...box.querySelectorAll('.cfg-help')].map((e) => e.textContent)).toEqual([
        'Your Hotspot Security password from BrandMeister SelfCare, not your SelfCare login.',
        expect.stringMatching(/^One per DMR ID, and case-sensitive\./),
      ])
      expect(within(box).getByRole('button', { name: 'Change' })).toHaveAccessibleDescription(/not your SelfCare login\. One per DMR ID/)
    } finally {
      displayPref.set({ ...DISPLAY_DEFAULTS })
    }
  })

  it('says the rewrite note only on a network that has rewrite rules (#571, criterion 4)', async () => {
    render(<Settings page="networks" />)
    await screen.findByLabelText('Server')
    const NOTE = "This network's rewrite rules are kept as they are."
    // The demo's network has the per-slot talkgroup choice only.
    expect(screen.queryByText(NOTE)).toBeNull()
    saved((n) => ({ ...n, tg_rewrite: [[2, 9, 2, 9, 1]] }))
    expect(screen.getByText(NOTE)).toBeInTheDocument()
    saved((n) => ({ ...n, tg_rewrite: [] }))
    expect(screen.queryByText(NOTE)).toBeNull()
  })

  it('warns while typing, never quoting the password, and still takes it', async () => {
    render(<Settings page="networks" />)
    fireEvent.change(await screen.findByLabelText('Server'), { target: { value: 'master.brandmeister.network' } })
    const box = field('dmr.networks[0].password')!
    // The saved password can't be read: nothing to say about it.
    expect(box.querySelector('.cfg-warn')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    const pw = screen.getByLabelText('Password')
    const secret = ' S3cret-value-that-is-long '
    fireEvent.change(pw, { target: { value: secret } })
    const warn = box.querySelector('.cfg-warn')!
    expect(warn).toHaveTextContent(/starts or ends with a space/)
    expect(warn).toHaveTextContent(/up to 20 characters/)
    expect(warn).toHaveTextContent(/special characters/)
    expect(warn.textContent).not.toContain(secret.trim())
    expect(pw).toHaveAccessibleDescription(/starts or ends with a space/)
    expect(pw).not.toHaveAttribute('aria-invalid', 'true')
    fireEvent.change(pw, { target: { value: 'Abc123' } })
    expect(box.querySelector('.cfg-warn')).toBeNull()
    expect(pw).not.toHaveAccessibleDescription(/space/)
  })

  it('shows the server’s error for a missing password under the field, with no warning (#457)', async () => {
    const message = 'BM 2: enter your Hotspot Security password from BrandMeister SelfCare. DMRGateway can’t start a network without one.'
    const demo = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/v1/config/validate')) {
        const errors = [{ path: 'dmr.networks[1].password', kind: 'missing_key', message }]
        return new Response(JSON.stringify({ valid: false, errors, warnings: [], more: 0 }), {
          status: 422,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return demo(input, init)
    })
    render(<Settings page="networks" />)
    await screen.findByLabelText('Server')
    fireEvent.click(screen.getByRole('button', { name: 'Add a DMR network' }))
    fireEvent.change(screen.getAllByLabelText('Server')[1]!, { target: { value: 'master.brandmeister.network' } })
    const box = field('dmr.networks[1].password')!
    await waitFor(() => expect(box.querySelector('.cfg-error')).toHaveTextContent(message))
    expect(box.querySelector('.cfg-warn')).toBeNull()
    expect(screen.getAllByLabelText('Password').at(-1)).toHaveAttribute('aria-invalid', 'true')
  })
})

describe('Settings → Network logins opened from the Networks card', () => {
  it('brings the named network’s password into view and focuses it', async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    window.history.replaceState(null, '', '/settings/networks?network=BM')
    render(<Settings page="networks" />)
    const change = await screen.findByRole('button', { name: 'Change' })
    await waitFor(() => expect(change).toHaveFocus())
    expect(scrolled).toHaveBeenCalledWith({ block: 'center' })
    // Once per link: typing elsewhere keeps the focus there.
    const name = screen.getByLabelText('Name')
    act(() => name.focus())
    fireEvent.change(name, { target: { value: 'BM2' } })
    fireEvent.change(name, { target: { value: 'BM' } })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
    expect(name).toHaveFocus()
    delete (Element.prototype as Partial<Element>).scrollIntoView
  })

  it('does nothing for a network that is not in the list', async () => {
    window.history.replaceState(null, '', '/settings/networks?network=TGIF')
    render(<Settings page="networks" />)
    const change = await screen.findByRole('button', { name: 'Change' })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
    expect(change).not.toHaveFocus()
  })
})

const network = (): Doc => {
  const dmr = editor.get().draft.dmr
  const nets = isTable(dmr) && Array.isArray(dmr.networks) ? dmr.networks : []
  return nets[0] as Doc
}

/** The draft's first network, changed by `edit`, as if it were saved. */
function saved(edit: (n: Doc) => Doc, station?: Doc) {
  const e = editor.get()
  const dmr = e.draft.dmr as Doc
  const nets = dmr.networks as Doc[]
  const doc = { ...e.draft, ...(station && { station: { ...(e.draft.station as Doc), ...station } }), dmr: { ...dmr, networks: [edit(nets[0]!), ...nets.slice(1)] } }
  act(() => editor.set({ ...e, saved: doc, draft: doc }))
}

describe('Settings → Networks talkgroups per slot', () => {
  it('shows a group per slot with hints, and writes the choice', async () => {
    render(<Settings page="networks" />)
    const slot1 = await screen.findByRole('group', { name: 'Slot 1 talkgroups' })
    const slot2 = screen.getByRole('group', { name: 'Slot 2 talkgroups' })
    // The demo: slot 1 on Radio and web, slot 2 on Radio only.
    expect(within(slot1).getByRole('radio', { name: 'Radio and web' })).toBeChecked()
    const web2 = within(slot2).getByRole('radio', { name: 'Radio and web' })
    const radio2 = within(slot2).getByRole('radio', { name: 'Radio only' })
    expect(radio2).toBeChecked()
    expect(radio2).toHaveAccessibleDescription('Pick talkgroups by keying up on your radio.')
    expect(web2).toHaveAccessibleDescription('Also set them on the Networks page. Your radio hears the chosen talkgroup on TG 9.')
    expect(slot2).toHaveAccessibleDescription(/^Saving restarts the DMR gateway when no call is on air\. Radio and web changes/)
    expect(screen.getAllByText(/^Saving restarts the DMR gateway/)).toHaveLength(1)
    fireEvent.click(web2)
    expect(network().tg_dyn_rewrite).toEqual([
      [1, 1, 4000, 5000, 9, 9_999_999, 9990, 4000],
      [2, 1, 4000, 5000, 9, 9_999_999, 9990, 4000],
    ])
    fireEvent.click(within(slot1).getByRole('radio', { name: 'Radio only' }))
    expect(network().tg_dyn_rewrite).toEqual([[2, 1, 4000, 5000, 9, 9_999_999, 9990, 4000]])
    expect(network().pass_all_tg).toEqual([1, 2])
    // The review says it per slot, in words.
    const review = await screen.findByRole('button', { name: 'Review and apply' })
    await waitFor(() => expect(review).toBeEnabled())
    fireEvent.click(review)
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    const rows = within(sheet).getAllByRole('listitem').map((li) => li.textContent)
    expect(rows).toEqual(['BM: Slot 1 talkgroupsRadio and web → Radio only', 'BM: Slot 2 talkgroupsRadio only → Radio and web'])
  })

  it('explains the TG 9 downlink behind an (i) next to Radio and web, inline when help is detailed', async () => {
    const tip = /^Key TG 9 to talk on the talkgroup chosen on the Networks page\..*Other talkgroups, such as statics, keep their own number\.$/
    const hint = 'Also set them on the Networks page. Your radio hears the chosen talkgroup on TG 9.'
    const { unmount } = render(<Settings page="networks" />)
    const slot2 = await screen.findByRole('group', { name: 'Slot 2 talkgroups' })
    const web2 = within(slot2).getByRole('radio', { name: 'Radio and web' })
    // One (i), on Radio and web only, outside its label: pressing it opens
    // the tip and doesn't pick the option.
    const about = within(slot2).getByRole('button', { name: 'About Radio and web' })
    expect(within(slot2).getAllByRole('button', { name: /^About / })).toHaveLength(1)
    expect(about.closest('label')).toBeNull()
    fireEvent.click(about)
    expect(within(slot2).getByText(tip)).toBeInTheDocument()
    expect(web2).not.toBeChecked()
    expect(web2).toHaveAccessibleDescription(hint)
    unmount()
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' })
    render(<Settings page="networks" />)
    const slot2d = await screen.findByRole('group', { name: 'Slot 2 talkgroups' })
    expect(within(slot2d).queryByRole('button', { name: /^About / })).toBeNull()
    expect(within(slot2d).getByText(tip)).toBeInTheDocument()
    expect(within(slot2d).getByRole('radio', { name: 'Radio and web' })).toHaveAccessibleDescription(hint)
    displayPref.set(DISPLAY_DEFAULTS)
  })

  it('also sends all talkgroup calls from a slot that was missing from them, and says so', async () => {
    setDemoConfig(DEMO_CONFIG.replace('pass_all_tg = [1, 2]', 'pass_all_tg = [1]'))
    render(<Settings page="networks" />)
    const slot2 = await screen.findByRole('group', { name: 'Slot 2 talkgroups' })
    expect(network().pass_all_tg).toEqual([1])
    expect(within(slot2).getByRole('radio', { name: 'Radio only' })).toBeChecked()
    fireEvent.click(within(slot2).getByRole('radio', { name: 'Radio and web' }))
    expect(network().pass_all_tg).toEqual([1, 2])
    const review = await screen.findByRole('button', { name: 'Review and apply' })
    await waitFor(() => expect(review).toBeEnabled())
    fireEvent.click(review)
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    const rows = within(sheet).getAllByRole('listitem').map((li) => li.textContent)
    // Both: the slot's choice, and the pass-all it needs (fs-qa's round-1
    // suggestion on PR #609).
    expect(rows).toEqual(['BM: Send all talkgroup calls from[1] → [1, 2]', 'BM: Slot 2 talkgroupsRadio only → Radio and web'])
  })

  it('keeps a custom rule read-only, saying why the others are off', async () => {
    render(<Settings page="networks" />)
    await screen.findByRole('group', { name: 'Slot 2 talkgroups' })
    saved((n) => ({ ...n, tg_dyn_rewrite: [[2, 1, 4000, 5000, 9, 999_999]] }))
    const slot2 = screen.getByRole('group', { name: 'Slot 2 talkgroups' })
    const custom = within(slot2).getByRole('radio', { name: 'Custom rule' })
    expect(custom).toBeChecked()
    expect(custom).toBeEnabled()
    const why = 'This slot has its own talkgroup rule. FerroSpot keeps it as it is; change it in the raw config.'
    expect(custom).toHaveAccessibleDescription(why)
    for (const name of ['Radio only', 'Radio and web']) {
      const other = within(slot2).getByRole('radio', { name })
      expect(other).toBeDisabled()
      expect(other).toHaveAccessibleDescription(new RegExp(`${why.replace(/[.;]/g, '\\$&')}$`))
    }
    fireEvent.click(custom)
    expect(network().tg_dyn_rewrite).toEqual([[2, 1, 4000, 5000, 9, 999_999]])
  })

  it('shows only slot 2 on a simplex hotspot, and nothing for other networks', async () => {
    render(<Settings page="networks" />)
    await screen.findByRole('group', { name: 'Slot 1 talkgroups' })
    saved((n) => n, { duplex: false })
    expect(screen.queryByRole('group', { name: 'Slot 1 talkgroups' })).toBeNull()
    expect(screen.getByRole('group', { name: 'Slot 2 talkgroups' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Server'), { target: { value: 'tgif.network' } })
    expect(screen.queryByRole('group', { name: 'Slot 2 talkgroups' })).toBeNull()
  })

  it('focuses the slot a link names (the Networks card’s Change in Settings)', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    window.history.replaceState(null, '', talkgroupsPath('BM', 1))
    render(<Settings page="networks" />)
    const slot1 = await screen.findByRole('group', { name: 'Slot 1 talkgroups' })
    await waitFor(() => expect(within(slot1).getByRole('radio', { name: 'Radio and web' })).toHaveFocus())
    delete (Element.prototype as Partial<Element>).scrollIntoView
  })
})
