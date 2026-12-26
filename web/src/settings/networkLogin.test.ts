// A DMR network's login help and password warnings (#440).
import { describe, expect, it } from 'vitest'
import { t } from '../i18n/index.ts'
import { linkedNetwork, networkLoginPath } from './loginLink.ts'
import { PLACEHOLDER } from './model.ts'
import { BM_PASSWORD_MAX, hasRewrites, networkKind, passwordAdvice, passwordHelp, passwordTip } from './networkLogin.ts'
import type { Doc } from './toml.ts'

const BM: Doc = { name: 'BM', address: '3104.master.brandmeister.network', enabled: true }
const TGIF: Doc = { name: 'TGIF', address: 'tgif.network', enabled: true }
const OTHER: Doc = { name: 'FreeDMR', address: 'freedmr.example.org', enabled: true }

describe('network kind', () => {
  it('follows the address, as the server tells BrandMeister', () => {
    expect(networkKind('3104.master.brandmeister.network')).toBe('brandmeister')
    expect(networkKind('BrandMeister.example')).toBe('brandmeister')
    expect(networkKind('tgif.network')).toBe('tgif')
    expect(networkKind('Prime.TGIF.network')).toBe('tgif')
    expect(networkKind('freedmr.example.org')).toBeUndefined()
    expect(networkKind('')).toBeUndefined()
    expect(networkKind(undefined)).toBeUndefined()
    expect(networkKind(62031)).toBeUndefined()
  })
})

describe('password help', () => {
  it('names the secret of the network the address points at', () => {
    expect(passwordHelp(BM)).toBe('settings.networks.passwordHelpBm')
    expect(passwordHelp(TGIF)).toBe('settings.networks.passwordHelpTgif')
    expect(passwordHelp(OTHER)).toBe('settings.networks.passwordHelp')
    expect(passwordHelp(undefined)).toBe('settings.networks.passwordHelp')
    expect(t('settings.networks.passwordHelpBm')).toMatch(/Hotspot Security password from BrandMeister SelfCare.*not your SelfCare login/)
    expect(t('settings.networks.passwordHelpTgif')).toMatch(/not your account password\.$/)
    expect(t('settings.networks.essidTip')).toMatch(/Two logins with the same ID knock each other off/)
  })

  it('puts the rest behind the (i), for BrandMeister and TGIF only (#571)', () => {
    expect(passwordTip(BM)).toBe('settings.networks.passwordTipBm')
    expect(passwordTip(TGIF)).toBe('settings.networks.passwordTipTgif')
    expect(passwordTip(OTHER)).toBeUndefined()
    expect(passwordTip(undefined)).toBeUndefined()
    // What BrandMeister does without Hotspot Security, not what an empty
    // field sends: the hotspot writes no Password= line for one (#455).
    const accepts = /Without Hotspot Security, BrandMeister accepts its public default password, which anyone can use with your ID/
    expect(t('settings.networks.passwordTipBm')).toMatch(accepts)
    expect(t('settings.networks.passwordTipBm')).toMatch(/^One per DMR ID, and case-sensitive\./)
    expect(t('settings.networks.passwordTipBm')).toMatch(/set your own in SelfCare and enter it here\.$/)
    expect(t('settings.networks.passwordTipBm')).not.toMatch(/Leave it empty|logs in with/)
    expect(t('settings.networks.passwordTipTgif')).toMatch(/isn't the Static TG API token\. One key covers every hotspot on your DMR ID\.$/)
  })
})

describe('rewrite rules', () => {
  it('finds the rules the page keeps, and not the talkgroup choice it edits', () => {
    expect(hasRewrites({})).toBe(false)
    expect(hasRewrites({ tg_rewrite: [] })).toBe(false)
    expect(hasRewrites({ tg_dyn_rewrite: [[2, 1, 4000, 5000, 9, 999_999]] })).toBe(false)
    for (const k of ['tg_rewrite', 'pc_rewrite', 'type_rewrite', 'src_rewrite']) expect(hasRewrites({ [k]: [[2, 9, 2, 9, 1]] }), k).toBe(true)
    expect(hasRewrites({ id_rewrite: [[1, 2]] })).toBe(true)
  })
})

describe('password warnings', () => {
  it('warns about spaces at either end, on any network', () => {
    expect(passwordAdvice(' secret', OTHER)).toEqual(['settings.networks.passwordSpaces'])
    expect(passwordAdvice('secret ', TGIF)).toEqual(['settings.networks.passwordSpaces'])
    expect(passwordAdvice('\tsecret', OTHER)).toEqual(['settings.networks.passwordSpaces'])
    expect(passwordAdvice('sec ret', OTHER)).toEqual([])
    expect(passwordAdvice('secret', OTHER)).toEqual([])
  })

  it('warns about a BrandMeister password over 20 characters, not at 20', () => {
    expect(BM_PASSWORD_MAX).toBe(20)
    expect(passwordAdvice('a'.repeat(20), BM)).toEqual([])
    expect(passwordAdvice('a'.repeat(21), BM)).toEqual(['settings.networks.bmPasswordLong'])
    // Characters, not bytes or UTF-16 units.
    expect(passwordAdvice('😀'.repeat(10), BM)).not.toContain('settings.networks.bmPasswordLong')
    // Only BrandMeister has the limit.
    expect(passwordAdvice('a'.repeat(21), TGIF)).toEqual([])
    expect(passwordAdvice('a'.repeat(21), OTHER)).toEqual([])
  })

  it('warns about special characters on BrandMeister only', () => {
    expect(passwordAdvice('Abc123', BM)).toEqual([])
    expect(passwordAdvice('abc!123', BM)).toEqual(['settings.networks.bmPasswordSpecial'])
    expect(passwordAdvice('abc 123', BM)).toEqual(['settings.networks.bmPasswordSpecial'])
    expect(passwordAdvice('pässwort', BM)).toEqual(['settings.networks.bmPasswordSpecial'])
    expect(passwordAdvice('abc!123', TGIF)).toEqual([])
    // Spaces at the ends are said once, as spaces.
    expect(passwordAdvice(' abc123 ', BM)).toEqual(['settings.networks.passwordSpaces'])
    expect(passwordAdvice(` ${'a'.repeat(19)}!`, BM)).toEqual([
      'settings.networks.passwordSpaces',
      'settings.networks.bmPasswordLong',
      'settings.networks.bmPasswordSpecial',
    ])
  })

  it('says nothing about a missing password: the server refuses it (#457)', () => {
    // Its error, under the same field, says what to enter.
    expect(passwordAdvice(undefined, BM)).toEqual([])
    expect(passwordAdvice('', BM)).toEqual([])
    expect(passwordAdvice(undefined, { address: BM.address })).toEqual([])
    expect(passwordAdvice(undefined, TGIF)).toEqual([])
    expect(passwordAdvice(undefined, OTHER)).toEqual([])
    expect(passwordAdvice(undefined, undefined)).toEqual([])
  })

  it('says nothing about a saved password it cannot read', () => {
    expect(passwordAdvice(PLACEHOLDER, BM)).toEqual([])
    expect(passwordAdvice(12345 as never, BM)).toEqual([])
  })

  it('never puts the password in a message', () => {
    const values = [' Hunter2!secret ', 'x'.repeat(25), 'pa$$w0rd', ' Qx7', 'Qx8 ']
    for (const value of values) {
      for (const entry of [BM, TGIF, OTHER]) {
        const keys = passwordAdvice(value, entry)
        for (const text of keys.map((k) => t(k))) {
          expect(text).not.toContain(value)
          expect(text).not.toContain(value.trim())
        }
      }
    }
    // Every warning has words of its own.
    for (const k of ['settings.networks.passwordSpaces', 'settings.networks.bmPasswordLong', 'settings.networks.bmPasswordSpecial'] as const) {
      expect(t(k)).not.toBe(k)
    }
  })
})

describe('login link', () => {
  it('names the network in the query, and reads it back', () => {
    expect(networkLoginPath('BM')).toBe('/settings/networks?network=BM')
    expect(networkLoginPath('TGIF & Co')).toBe('/settings/networks?network=TGIF+%26+Co')
    expect(linkedNetwork('?network=TGIF+%26+Co')).toBe('TGIF & Co')
    expect(linkedNetwork('?network=')).toBeUndefined()
    expect(linkedNetwork('')).toBeUndefined()
  })
})
