// The browse view (#424): the search, the filters folded behind Filters, the
// count announced, the sorts, All / Favourites / Recent and the star kept per
// browser. The grid's own keys are BrowseGrid.test.tsx's.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TargetBrowser, { type BrowseLabels } from './TargetBrowser.tsx'
import { resetTargetPrefs, targetPref } from './targetPrefs.ts'
import { regionFromName, type Target } from './targets.ts'

const target = (group: string, value: string, id: string, detail = ''): Target => ({
  group,
  value,
  id,
  detail,
  key: value.toUpperCase(),
  region: regionFromName(value),
  haystack: `${value}\n${id}\n${detail}`.toLowerCase(),
})

const LIST = [
  target('ysf', 'US-KCWide', '32453', 'Kansas City'),
  target('ysf', 'DE-Germany', '27015'),
  target('ysf', 'DE-Bayern', '27016', 'Bavaria'),
  target('ysf', 'XX-World', '00010'),
  target('fcs', 'FCS00290', 'FCS002', 'Room 90'),
]

const LABELS: BrowseLabels = {
  search: 'Search targets',
  placeholder: 'Name',
  list: 'Targets',
  count: (shown, total) => (shown === total ? `${total} targets` : `${shown} of ${total} targets`),
  empty: 'Nothing matches.',
  groups: [
    { id: 'ysf', label: 'YSF reflectors' },
    { id: 'fcs', label: 'FCS rooms' },
  ],
  current: 'Linked now',
  keys: 'Arrow keys move.',
}

beforeEach(() => {
  localStorage.clear()
  resetTargetPrefs()
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (n: number) => clearTimeout(n))
})
afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

function ui(props: Partial<Parameters<typeof TargetBrowser>[0]> = {}) {
  const onPick = vi.fn()
  render(<TargetBrowser mode="ysf" targets={LIST} labels={LABELS} onPick={onPick} {...props} />)
  const grid = () => screen.getByRole('grid', { name: 'Targets' })
  const names = () =>
    within(grid())
      .getAllByRole('row')
      .map((row) => within(row).getAllByRole('button')[0]!.querySelector('.browse-name')!.textContent)
  return { onPick, grid, names }
}

const active = () => document.activeElement as HTMLElement

describe('TargetBrowser', () => {
  it('shows the whole list for an empty search, the current target pinned first', () => {
    const { grid, names, onPick } = ui({ current: 'XX-WORLD', autoFocus: true })
    expect(screen.getByRole('searchbox', { name: 'Search targets' })).toHaveFocus()
    expect(screen.getByRole('search', { name: 'Search and filters' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('5 targets')
    expect(grid()).toHaveAccessibleDescription('Arrow keys move.')
    expect(names()).toEqual(['XX-World', 'DE-Bayern', 'DE-Germany', 'FCS00290', 'US-KCWide'])
    expect(within(grid()).getAllByRole('row')[0]).toHaveTextContent('Linked now')
    fireEvent.click(screen.getByRole('button', { name: /^US-KCWide/ }))
    expect(onPick).toHaveBeenCalledWith(LIST[0])
  })

  it('narrows by search within the type and region filters, and announces the count', () => {
    const { names } = ui()
    const toggle = screen.getByRole('button', { name: 'Filters' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    fireEvent.change(screen.getByLabelText('Country or region'), { target: { value: 'DE' } })
    expect(names()).toEqual(['DE-Bayern', 'DE-Germany'])
    expect(screen.getByRole('button', { name: 'Filters (1)' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('2 of 5 targets')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'bav' } })
    expect(names()).toEqual(['DE-Bayern'])
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'kansas' } })
    expect(screen.queryByRole('grid')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('Nothing matches.')
    // The country filter is on: Clear filters takes it off and keeps the search.
    screen.getByRole('button', { name: 'Clear filters' }).focus()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(names()).toEqual(['US-KCWide'])
    expect(screen.getByRole('searchbox')).toHaveFocus()
    expect(screen.getByRole('searchbox')).toHaveValue('kansas')
    expect(screen.getByLabelText('Country or region')).toHaveValue('')
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
    // Nothing to clear when only the search leaves nothing.
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } })
    expect(screen.getByRole('status')).toHaveTextContent('Nothing matches.')
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Country or region'), { target: { value: 'other' } })
    expect(names()).toEqual(['FCS00290', 'XX-World'])
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'fcs' } })
    expect(names()).toEqual(['FCS00290'])
    expect(screen.getByRole('button', { name: 'Filters (2)' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Filters (2)' }))
    expect(screen.getByRole('button', { name: 'Filters (2)' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('offers only the types the list has', () => {
    const more = { ...LABELS, groups: [...LABELS.groups, { id: 'xlx', label: 'XLX' }] }
    ui({ labels: more })
    const type = screen.getByLabelText('Type')
    expect(within(type).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'All types',
      'YSF reflectors',
      'FCS rooms',
    ])
  })

  it('draws no filter with a single choice, and drops what it had chosen', () => {
    // No YSFHosts.json yet: FCS rooms only, from no country.
    const fcs = LIST.filter((x) => x.group === 'fcs')
    const { names } = ui({ targets: fcs })
    expect(screen.queryByLabelText('Type')).toBeNull()
    expect(screen.queryByLabelText('Country or region')).toBeNull()
    expect(screen.getByLabelText('Sort by')).toBeInTheDocument()
    expect(names()).toEqual(['FCS00290'])
  })

  it('stops filtering by a choice the list no longer offers', () => {
    const onPick = vi.fn()
    const r = render(<TargetBrowser mode="ysf" targets={LIST} labels={LABELS} onPick={onPick} />)
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'ysf' } })
    fireEvent.change(screen.getByLabelText('Country or region'), { target: { value: 'DE' } })
    expect(screen.getByRole('button', { name: 'Filters (2)' })).toBeInTheDocument()
    r.rerender(<TargetBrowser mode="ysf" targets={LIST.slice(4)} labels={LABELS} onPick={onPick} />)
    expect(screen.getByRole('status')).toHaveTextContent('1 targets')
    expect(screen.getByRole('button', { name: 'Filters' })).toBeInTheDocument()
  })

  it('stops filtering by a country the list dropped while others remain', () => {
    const onPick = vi.fn()
    const r = render(<TargetBrowser mode="ysf" targets={LIST} labels={LABELS} onPick={onPick} />)
    fireEvent.change(screen.getByLabelText('Country or region'), { target: { value: 'DE' } })
    expect(screen.getByRole('button', { name: 'Filters (1)' })).toBeInTheDocument()
    // A refresh leaves US and Other: still two options, but no DE.
    const noDe = LIST.filter((x) => x.region !== 'DE')
    r.rerender(<TargetBrowser mode="ysf" targets={noDe} labels={LABELS} onPick={onPick} />)
    expect(within(screen.getByRole('grid')).getAllByRole('row')).toHaveLength(3)
    expect(screen.getByRole('status')).toHaveTextContent('3 targets')
    expect(screen.getByRole('status')).not.toHaveTextContent(' of ')
    expect(screen.getByRole('button', { name: 'Filters' })).toBeInTheDocument()
    expect(screen.getByLabelText('Country or region')).toHaveValue('')
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
  })

  it('stops filtering by a type the list dropped while two others remain', () => {
    const onPick = vi.fn()
    const labels = { ...LABELS, groups: [...LABELS.groups, { id: 'xlx', label: 'XLX' }] }
    const list = [...LIST, target('xlx', 'XLX123', '123')]
    const r = render(<TargetBrowser mode="ysf" targets={list} labels={labels} onPick={onPick} />)
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'fcs' } })
    expect(screen.getByRole('button', { name: 'Filters (1)' })).toBeInTheDocument()
    const noFcs = list.filter((x) => x.group !== 'fcs')
    r.rerender(<TargetBrowser mode="ysf" targets={noFcs} labels={labels} onPick={onPick} />)
    expect(within(screen.getByRole('grid')).getAllByRole('row')).toHaveLength(5)
    expect(screen.getByRole('button', { name: 'Filters' })).toBeInTheDocument()
    expect(screen.getByLabelText('Type')).toHaveValue('')
  })

  it('sorts by ID and by recent use', () => {
    targetPref('ysf', 'recent').set(['FCS00290', 'DE-GERMANY'])
    const { names } = ui()
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'id' } })
    expect(names()).toEqual(['XX-World', 'DE-Germany', 'DE-Bayern', 'US-KCWide', 'FCS00290'])
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'recent' } })
    expect(names()).toEqual(['FCS00290', 'DE-Germany', 'DE-Bayern', 'US-KCWide', 'XX-World'])
    expect(screen.getAllByText('Recent', { selector: '.browse-tag' })).toHaveLength(2)
  })

  it('submits nothing with Enter in the search field, and picks nothing while disabled', () => {
    const { onPick } = ui({ disabled: true })
    expect(fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' })).toBe(false)
    expect(fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'a' })).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /^DE-Germany/ }))
    expect(onPick).not.toHaveBeenCalled()
  })

  it('stars a target, keeps it per browser, and lists favourites and recent ones', () => {
    targetPref('ysf', 'recent').set(['US-KCWIDE'])
    const { names } = ui()
    const star = screen.getByRole('button', { name: 'Favourite DE-Germany' })
    expect(star).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(star)
    expect(star).toHaveAttribute('aria-pressed', 'true')
    expect(localStorage.getItem('ferrospot.links.ysf.favourites')).toBe('["DE-GERMANY"]')
    fireEvent.click(screen.getByRole('button', { name: 'Favourites' }))
    expect(screen.getByRole('button', { name: 'Favourites' })).toHaveAttribute('aria-pressed', 'true')
    expect(names()).toEqual(['DE-Germany'])
    fireEvent.click(screen.getByRole('button', { name: 'Recent' }))
    expect(names()).toEqual(['US-KCWide'])
    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    expect(names()).toHaveLength(5)
  })

  it('unstarring in Favourites moves focus to the star that takes its place, and says when none is left', () => {
    targetPref('ysf', 'favourites').set(['DE-GERMANY', 'US-KCWIDE'])
    ui()
    fireEvent.click(screen.getByRole('button', { name: 'Favourites' }))
    const first = screen.getByRole('button', { name: 'Favourite DE-Germany' })
    first.focus()
    fireEvent.click(first)
    expect(active()).toHaveAccessibleName('Favourite US-KCWide')
    fireEvent.click(active())
    expect(screen.queryByRole('grid')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('No favourites yet. Star one in All to keep it here.')
    // The grid went with the last row: focus is on the Favourites chip, not lost.
    expect(active()).toBe(screen.getByRole('button', { name: 'Favourites' }))
    // And it stays on the chips when the rows come back.
    const all = screen.getByRole('button', { name: 'All' })
    all.focus()
    fireEvent.click(all)
    expect(screen.getByRole('grid')).toBeInTheDocument()
    expect(active()).toBe(all)
  })

  it('says when nothing was linked yet', () => {
    ui()
    fireEvent.click(screen.getByRole('button', { name: 'Recent' }))
    expect(screen.getByRole('status')).toHaveTextContent('Nothing linked yet. What the hotspot links to shows here.')
    expect(screen.queryByRole('grid')).toBeNull()
  })
})
