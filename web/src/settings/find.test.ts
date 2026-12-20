import { describe, expect, it } from 'vitest'
import { fieldSelector, findHref, findSettings } from './find.ts'

describe('find a setting', () => {
  it('finds by name first, then by help, heading and page, every word', () => {
    expect(findSettings('')).toEqual([])
    expect(findSettings('   ')).toEqual([])
    const cc = findSettings('colour')
    expect(cc[0]).toEqual({ page: 'modes', path: 'dmr.color_code', label: 'Colour code', group: 'DMR' })
    // Accents and case don't matter.
    expect(findSettings('COLOÜR')[0]?.path).toBe('dmr.color_code')
    // Names come before help text: "port" names Port fields before it is in help.
    const port = findSettings('port')
    expect(port[0]?.label).toBe('Port')
    expect(port.map((f) => f.path)).toContain('dmr.networks.port')
    // At the start of a word: "port" isn't in "report".
    expect(port.map((f) => f.label)).not.toContain('Message bus')
    // Every word must match; a page name narrows it.
    expect(findSettings('password mqtt').map((f) => f.path)).toEqual(['mqtt.password'])
    expect(findSettings('password networks')[0]?.path).toBe('dmr.networks.password')
    expect(findSettings('zzzz')).toEqual([])
    expect(findSettings('e', 3)).toHaveLength(3)
  })

  it('links to the page with the field, a list field in its first entry', () => {
    expect(findHref({ page: 'modes', path: 'dmr.color_code', label: 'Colour code' })).toBe('/settings/modes?find=dmr.color_code')
    expect(fieldSelector('dmr.color_code', [])).toBe('.cfg-field[data-path="dmr.color_code"]')
    expect(fieldSelector('dmr.networks.password', ['dmr.networks'])).toBe('.cfg-field[data-path="dmr.networks[0].password"]')
    expect(fieldSelector('a"b', [])).toBe('.cfg-field[data-path="a\\"b"]')
  })
})
