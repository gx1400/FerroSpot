// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { RuleTester } from 'oxlint/plugins-dev'
import { describe, expect, it } from 'vitest'
import plugin, { checked, readAllowlist } from '../../tools/eslint-plugin-i18n.mjs'

const web = fileURLToPath(new URL('../../', import.meta.url))
const file = (rel: string) => `${web}${rel}`

RuleTester.describe = describe
RuleTester.it = it

const rule = plugin.rules['no-literal-strings']
const tester = new RuleTester({ languageOptions: { parserOptions: { lang: 'tsx' } } })
const NEW = file('src/NewThing.tsx')

tester.run('ferrospot/no-literal-strings', rule, {
  valid: [
    { filename: NEW, code: "const a = <p>{t('auth.signIn.title')}</p>" },
    { filename: NEW, code: "const a = <button aria-label={t('auth.signIn.submit')} title={label} />" },
    // No letters: punctuation, arrows, numbers.
    { filename: NEW, code: "const a = <p>— → · {' '} 42</p>" },
    // Commands, paths and log lines; callsigns and other never-translated text.
    { filename: NEW, code: 'const a = <p>{x}<code>podman logs ferrospot</code><pre>a b</pre></p>' },
    { filename: NEW, code: 'const a = <span className="callsign" translate="no">NZ0P <b>DMR</b></span>' },
    { filename: NEW, code: 'const a = <bdi translate="no" title="NZ0P">x</bdi>' },
    // Attributes that never reach the screen.
    { filename: NEW, code: 'const a = <div className="pill big" data-testid="Live pill" role="status" aria-hidden="true" />' },
    { filename: NEW, code: "const a = <input placeholder={hint} alt={undefined} title={n > 1 ? name : other} label />" },
    { filename: NEW, code: "const a = <p>{ok && value}{flag ? a : b}{`${n}`}{n || 0}</p>" },
    // Excluded files: tests, the demo, fixtures, helpers, allowlisted files, outside src.
    { filename: file('src/NewThing.test.tsx'), code: 'const a = <p>Hello</p>' },
    { filename: file('src/demo/prototypes/X.tsx'), code: 'const a = <p>Hello</p>' },
    { filename: file('src/activity/test-feed.tsx'), code: 'const a = <p>Hello</p>' },
    { filename: file('src/pages/About.tsx'), code: 'const a = <p>Hello</p>' },
    { filename: file('e2e/flows.e2e.tsx'), code: 'const a = <p>Hello</p>' },
    // Literals outside JSX are not this rule's business.
    { filename: NEW, code: "const label = 'Modem'; f('Hello')" },
  ],
  invalid: [
    { filename: NEW, code: 'const a = <p>Hello there</p>', errors: [{ messageId: 'text' }] },
    { filename: NEW, code: "const a = <p>{'Hello'}</p>", errors: [{ messageId: 'text' }] },
    { filename: NEW, code: 'const a = <p>{`${n} calls`}</p>', errors: [{ messageId: 'text' }] },
    { filename: NEW, code: "const a = <p>{busy ? 'Signing in…' : t('x')}</p>", errors: [{ messageId: 'text' }] },
    { filename: NEW, code: "const a = <p>{busy ? t('x') : 'Sign in'}</p>", errors: [{ messageId: 'text' }] },
    { filename: NEW, code: "const a = <p>{ok && 'Done'}{a ?? 'None'}</p>", errors: [{ messageId: 'text' }, { messageId: 'text' }] },
    { filename: NEW, code: "const a = <p>{'None' || x}</p>", errors: [{ messageId: 'text' }] },
    { filename: NEW, code: '<><kbd>Ctrl K</kbd></>', errors: [{ messageId: 'text' }] },
    {
      filename: NEW,
      code: 'const a = <img alt="Logo" aria-label="Close" title="Hint" placeholder="Name" label="Modem" />',
      errors: ['alt', 'aria-label', 'title', 'placeholder', 'label'].map((name) => ({ messageId: 'attribute', data: { name } })),
    },
    {
      filename: NEW,
      code: "const a = <b aria-label={'Close'} title={`Show ${x}`} aria-description={x ? 'More' : y} />",
      errors: [{ messageId: 'attribute' }, { messageId: 'attribute' }, { messageId: 'attribute' }],
    },
    // The setting components' text props (#572).
    { filename: NEW, code: 'const a = <Choice legend="Theme" />', errors: [{ messageId: 'attribute', data: { name: 'legend' } }] },
    { filename: NEW, code: "const a = <Choice hint={'Kept here'} />", errors: [{ messageId: 'attribute', data: { name: 'hint' } }] },
    { filename: NEW, code: 'const a = <Choice tip={`At most ${n}`} />', errors: [{ messageId: 'attribute', data: { name: 'tip' } }] },
    // translate="no" on a sibling doesn't cover the text.
    { filename: NEW, code: '<p><span translate="no">NZ0P</span> is on air</p>', errors: [{ messageId: 'text' }] },
    { filename: NEW, code: '<p translate="yes">Hi</p>', errors: [{ messageId: 'text' }] },
  ],
})

describe('the allowlist', () => {
  const list = readAllowlist()

  it('names only existing files, sorted, never one already migrated', () => {
    const entries = [...list]
    expect(entries.length).toBeGreaterThan(0)
    expect(entries).toEqual([...entries].sort())
    for (const rel of entries) expect(existsSync(file(rel)), rel).toBe(true)
    expect(list.has('src/auth/AuthGate.tsx')).toBe(false)
  })

  it('only names files that still have literal text (it only shrinks)', () => {
    const run = spawnSync(file('node_modules/.bin/oxlint'), ['-f', 'unix', ...list], {
      cwd: web,
      encoding: 'utf8',
      env: { ...process.env, FERROSPOT_I18N_ALLOWLIST: '/dev/null' },
    })
    const flagged = new Set(
      run.stdout
        .split('\n')
        .filter((l) => l.includes('ferrospot(no-literal-strings)'))
        .map((l) => l.split(':')[0]),
    )
    expect([...list].filter((rel) => !flagged.has(rel))).toEqual([])
  })

  it('reads comments and blank lines away, and leaves files outside it checked', () => {
    expect(readFileSync(file('tools/i18n-allowlist.txt'), 'utf8')).toMatch(/^# /)
    expect(checked(file('src/auth/AuthGate.tsx'))).toBe(true)
    expect(checked(file('src/pages/About.tsx'))).toBe(false)
    expect(checked('src/NewThing.tsx', new Set())).toBe(true)
    expect(checked('src/pages/About.tsx', new Set(['src/pages/About.tsx']))).toBe(false)
  })
})
