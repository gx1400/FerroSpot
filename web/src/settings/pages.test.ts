// Mode sections (#355): which sections and pages show for a draft.
import { describe, expect, it } from 'vitest'
import { hiddenModes, modeOn, pagePaths, pageShown, pageSpec, PAGES, sectionMode, sectionShown, type PageSpec } from './pages.ts'
import type { Doc } from './toml.ts'

const doc = (dmr: boolean | undefined, ysf: boolean | undefined): Doc => ({
  dmr: dmr === undefined ? {} : { enabled: dmr },
  ysf: ysf === undefined ? { startup: 'US-KCWide' } : { enabled: ysf, startup: 'US-KCWide' },
})

const networks = pageSpec('networks')!

describe('mode sections', () => {
  it('belong to the DMR networks and the YSF reflector', () => {
    const modes = PAGES.flatMap((p) => p.sections.map(sectionMode)).filter(Boolean)
    expect(modes).toEqual(['dmr', 'ysf'])
  })

  it('show while their mode is on, which is off unless set', () => {
    expect(modeOn(doc(true, false), 'dmr')).toBe(true)
    expect(modeOn(doc(true, false), 'ysf')).toBe(false)
    expect(modeOn(doc(undefined, undefined), 'ysf')).toBe(false)
    expect(modeOn({}, 'dmr')).toBe(false)
    // Only a real `true` counts.
    expect(modeOn({ ysf: { enabled: 'yes' } } as unknown as Doc, 'ysf')).toBe(false)
    const [dmrList, ysf] = networks.sections
    expect(sectionShown(dmrList!, doc(true, false))).toBe(true)
    expect(sectionShown(ysf!, doc(true, false))).toBe(false)
    expect(sectionShown(ysf!, doc(false, true))).toBe(true)
    // A section without a mode always shows.
    expect(sectionShown(pageSpec('station')!.sections[0]!, doc(false, false))).toBe(true)
  })

  it('show a section with its own condition only while it holds (#438)', () => {
    const calibration = pageSpec('radio')!.sections.find((s) => 'title' in s && s.title === 'settings.radio.calibrationTitle')!
    expect(sectionShown(calibration, { modem: { kind: 'serial' } })).toBe(true)
    expect(sectionShown(calibration, { modem: { kind: 'sx1255' } })).toBe(true)
    expect(sectionShown(calibration, { modem: { kind: 'null' } })).toBe(false)
    expect(sectionShown(calibration, {})).toBe(false)
    // Its fields go to the Radio page's diagnostics only while it shows.
    expect(pagePaths(pageSpec('radio')!, { modem: { kind: 'serial' } }).fields).toContain('modem.rx_offset_hz')
    expect(pagePaths(pageSpec('radio')!, { modem: { kind: 'null' } }).fields).not.toContain('modem.rx_offset_hz')
  })

  it('name the modes a page hides, once each', () => {
    expect(hiddenModes(networks, doc(true, true))).toEqual([])
    expect(hiddenModes(networks, doc(true, false))).toEqual(['ysf'])
    expect(hiddenModes(networks, doc(false, false))).toEqual(['dmr', 'ysf'])
    const twice: PageSpec = { page: 'x', sections: [...networks.sections, ...networks.sections] }
    expect(hiddenModes(twice, doc(false, true))).toEqual(['dmr'])
    expect(hiddenModes(pageSpec('modes')!, doc(false, false))).toEqual([])
  })

  it('take a page made only of mode sections out of the list while none is on', () => {
    expect(pageShown(networks, doc(true, false))).toBe(true)
    expect(pageShown(networks, doc(false, true))).toBe(true)
    expect(pageShown(networks, doc(false, false))).toBe(false)
    // A page with any section of its own stays.
    expect(pageShown(pageSpec('modes')!, doc(false, false))).toBe(true)
    expect(pageShown(pageSpec('station')!, {})).toBe(true)
  })

  it('send diagnostics only to the sections that show', () => {
    expect(pagePaths(networks)).toEqual({ fields: ['ysf.startup'], tables: ['dmr.networks'] })
    expect(pagePaths(networks, doc(true, true))).toEqual({ fields: ['ysf.startup'], tables: ['dmr.networks'] })
    expect(pagePaths(networks, doc(true, false))).toEqual({ fields: [], tables: ['dmr.networks'] })
    expect(pagePaths(networks, doc(false, false))).toEqual({ fields: [], tables: [] })
  })
})
