// Tokens are the only source of sizes, weights, radii, layers and durations
// (decision 103, docs/ux.md "Design tokens"). This test reads every
// stylesheet and fails on a literal where a token belongs, unless the
// declaration is on web/tools/style-allowlist.txt. The allowlist only
// shrinks: an entry that no longer matches anything fails too.
//
// Families checked (#585): type, shape, layers, motion and space. It also
// fails on a physical left/right property where a logical one belongs
// (docs/i18n.md rule 6).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ALLOWLIST = 'tools/style-allowlist.txt'

/** Properties whose numbers must come from a token. */
const TOKEN_PROPS =
  /^(font|font-size|font-weight|line-height|letter-spacing|border(-[a-z]+)*-radius|z-index|opacity|(margin|padding|inset)(-[a-z]+)*|(row-|column-)?gap)$/
/** The space family among them. */
const SPACE_PROPS = /^((margin|padding|inset)(-[a-z]+)*|(row-|column-)?gap)$/
/** Physical properties that have a logical (inline-start/end) form. */
const PHYSICAL_PROPS = /^((margin|padding|border)-(left|right)(-[a-z]+)*|left|right)$/
/** Physical values of text-align. */
const PHYSICAL_ALIGN = /^(left|right)$/i
/** Properties that carry a duration. */
const MOTION_PROPS = /^(animation|transition)(-duration)?$/
/** Literals that are always fine: zero in any unit, and the hairline. */
const ALWAYS_OK = /^(-?0+(\.0+)?[a-z%]*|-?1px)$/
/**
 * Keywords that stand for a weight, size or leading a token gives. Not
 * listed, so accepted: `letter-spacing: normal`, which equals the 0 that is
 * already accepted.
 */
const KEYWORDS: Record<string, RegExp> = {
  'font-weight': /^(normal|bold|bolder|lighter)$/,
  'font-size': /^(xx?-small|small|medium|large|xx?x?-large|smaller|larger)$/,
  'line-height': /^normal$/,
  font: /^(normal|bold|bolder|lighter|xx?-small|small|medium|large|xx?x?-large|smaller|larger)$/,
}
/** Every custom property tokens.css sets; any other var() name is a finding. */
const TOKENS = new Set([...readFileSync('src/tokens.css', 'utf8').matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1] ?? ''))

/** Every .css file under `dir`. */
function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name)
    if (e.isDirectory()) return cssFiles(path)
    return e.name.endsWith('.css') ? [path] : []
  })
}

/** `value` without its var() and env() references (nested ones too). */
function withoutRefs(value: string): string {
  let v = value
  for (let prev = ''; prev !== v; ) {
    prev = v
    v = v.replace(/\b(var|env)\([^()]*\)/gi, ' ')
  }
  return v
}

/**
 * The numbers and keywords in `value` that are not tokens (for motion, only
 * durations), and the var() names tokens.css doesn't set.
 */
function literals(prop: string, value: string, tokens: Set<string>): string[] {
  const unknown = [...value.matchAll(/\bvar\(\s*(--[\w-]+)/gi)].map((m) => m[1] ?? '').filter((n) => !tokens.has(n))
  // A negated space token, `calc(-1 * var(--space-2))`, is still the token.
  const v = SPACE_PROPS.test(prop) ? value.replace(/(^|[(\s])-1\s*\*\s*(?=var\()/gi, '$1') : value
  const words = withoutRefs(v).toLowerCase().split(/[\s,/()*+]+/)
  const numeric = MOTION_PROPS.test(prop) ? /^-?[\d.]+m?s$/ : /^-?[\d.]+[a-z%]*$/
  const keyword = KEYWORDS[prop]
  return [...unknown, ...words.filter((w) => (numeric.test(w) && !ALWAYS_OK.test(w)) || keyword?.test(w))]
}

/**
 * The declarations in `css` that break the token rules, as
 * `<file>: <property>: <value>`: a literal in a token property, a physical
 * left/right property or text-align value, or an animation or transition
 * that neither uses a --motion token nor sits inside
 * `@media (prefers-reduced-motion: no-preference)`.
 */
function violations(file: string, css: string, tokens: Set<string> = TOKENS): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const stack: boolean[] = []
  const found: string[] = []
  let buf = ''
  const declaration = (raw: string) => {
    const m = /^([a-zA-Z-]+)\s*:\s*([\s\S]+)$/.exec(raw.trim())
    if (!m) return
    const [, declaredProp = '', declared = ''] = m
    const prop = declaredProp.toLowerCase()
    const value = declared.replace(/\s+/g, ' ').trim()
    const key = `${file}: ${prop}: ${value}`
    if (PHYSICAL_PROPS.test(prop) || (prop === 'text-align' && PHYSICAL_ALIGN.test(value))) return found.push(key)
    if (TOKEN_PROPS.test(prop) || MOTION_PROPS.test(prop)) {
      if (literals(prop, value, tokens).length > 0) return found.push(key)
    }
    const tokened = /\bvar\(\s*--motion/i.test(value)
    if (MOTION_PROPS.test(prop) && value.toLowerCase() !== 'none' && !tokened && !stack.some(Boolean)) {
      found.push(key)
    }
  }
  for (const ch of text) {
    if (ch === '{') {
      // A no-preference query is a safe block; a negated one is not.
      const prelude = buf.trim()
      stack.push(/^@media[^{]*\(prefers-reduced-motion:\s*no-preference\)/.test(prelude) && !/\bnot\b/.test(prelude))
      buf = ''
    } else if (ch === '}') {
      declaration(buf)
      stack.pop()
      buf = ''
    } else if (ch === ';') {
      declaration(buf)
      buf = ''
    } else {
      buf += ch
    }
  }
  return found
}

/** Findings the allowlist doesn't name, and allowlist entries that match nothing. */
function compare(found: string[], allow: string[]): { unlisted: string[]; stale: string[] } {
  const allowed = new Set(allow)
  const seen = new Set(found)
  return {
    unlisted: [...seen].filter((f) => !allowed.has(f)).sort(),
    stale: allow.filter((a) => !seen.has(a)),
  }
}

function readAllowlist(): string[] {
  return readFileSync(ALLOWLIST, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'))
}

/** The custom properties set in the first block whose prelude matches `prelude`. */
function customProps(css: string, prelude: RegExp): Record<string, string> {
  const start = css.search(prelude)
  const open = css.indexOf('{', start)
  let depth = 0
  let end = open
  for (; end < css.length; end++) {
    if (css[end] === '{') depth++
    if (css[end] === '}' && --depth === 0) break
  }
  const body = css.slice(open + 1, end).replace(/\/\*[\s\S]*?\*\//g, '')
  return Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], (m[2] ?? '').trim()]))
}

/** Decision 103's tokens with their values (#585). */
const NEW_TOKENS: Record<string, string> = {
  '--text-2xl': '2rem',
  '--text-3xl': '2.5rem',
  '--weight-regular': '400',
  '--weight-strong': '600',
  '--weight-data': '700',
  '--leading-tight': '1.15',
  '--leading-snug': '1.3',
  '--leading-normal': '1.5',
  '--tracking-caps': '0.06em',
  '--tracking-tight': '-0.01em',
  '--space-0-5': '0.125rem',
  '--target-touch': '2.75rem',
  '--target-fine': '2.25rem',
  '--target-min': '1.5rem',
  '--pill-h': '1.75rem',
  '--pill-h-sm': '1.375rem',
  '--icon-sm': '1rem',
  '--icon-md': '1.25rem',
  '--radius-sm': '0.25rem',
  '--radius-pill': '999px',
  '--radius-round': '50%',
  '--z-raised': '1',
  '--z-bar': '5',
  '--z-banner': '10',
  '--z-nav': '20',
  '--z-popover': '30',
  '--z-overlay': '40',
  '--z-skip': '50',
  '--motion-beat': '300ms',
  '--motion-loop': '1.6s',
  '--opacity-disabled': '0.45',
}

describe('style token guard', () => {
  it('flags a literal and accepts tokens, zero, the hairline and env()', () => {
    const css = `.a { font-weight: 600; z-index: var(--z-nav); border-radius: 0 var(--radius-pill);
      opacity: 0; letter-spacing: var(--tracking-caps, 0.06em); line-height: 1.4; }
      .b { font: var(--weight-strong) var(--text-xs) / var(--leading-normal) var(--font-sans); border-top-left-radius: 2px; }
      .c { font-size: max(var(--text-xs), env(safe-area-inset-top)); border-radius: -1px; }`
    expect(violations('x.css', css)).toEqual([
      'x.css: font-weight: 600',
      'x.css: line-height: 1.4',
      'x.css: border-top-left-radius: 2px',
    ])
  })

  it('flags keyword weights, sizes and leading, operators without spaces and any letter case', () => {
    const css = `.a { font-weight: bold; font-weight: normal; font-weight: Bolder; font-weight: lighter;
      font-size: small; font-size: xx-small; font-size: xxx-large; font-size: smaller; font-size: larger;
      font: bold var(--text-xs) var(--font-sans); font: var(--weight-strong) medium var(--font-sans);
      font-size: calc(1rem*1.5); font-size: calc(var(--text-xs)+2px); Font-Weight: 600;
      line-height: normal; letter-spacing: normal; font-weight: inherit; }`
    expect(violations('x.css', css)).toEqual([
      'x.css: font-weight: bold',
      'x.css: font-weight: normal',
      'x.css: font-weight: Bolder',
      'x.css: font-weight: lighter',
      'x.css: font-size: small',
      'x.css: font-size: xx-small',
      'x.css: font-size: xxx-large',
      'x.css: font-size: smaller',
      'x.css: font-size: larger',
      'x.css: font: bold var(--text-xs) var(--font-sans)',
      'x.css: font: var(--weight-strong) medium var(--font-sans)',
      'x.css: font-size: calc(1rem*1.5)',
      'x.css: font-size: calc(var(--text-xs)+2px)',
      'x.css: font-weight: 600',
      'x.css: line-height: normal',
    ])
  })

  it('flags a var() that names no tokens.css token', () => {
    const css = `.a { font-weight: var(--weight-stong); z-index: var(--nope, 9999); }
      .b { --w: 650; font-weight: var(--w); transition: color var(--motion-fast); }
      .c { font-weight: var(--weight-strong); z-index: var(--z-nav, 9999); transition: color var(--motion); }`
    expect(violations('x.css', css)).toEqual([
      'x.css: font-weight: var(--weight-stong)',
      'x.css: z-index: var(--nope, 9999)',
      'x.css: font-weight: var(--w)',
      'x.css: transition: color var(--motion-fast)',
    ])
  })

  it('flags an untokened duration and accepts one in a no-preference block', () => {
    const css = `.a { transition: color 160ms; } .b { animation: none; }
      .c { animation: pop var(--motion) var(--ease); transition: color 0s var(--motion); }
      .d { animation: spin linear infinite; }
      @media (prefers-reduced-motion: no-preference) { @media (min-width: 1px) { .e { animation: spin linear infinite; } }
        .f { animation: beat 300ms ease-out; } }
      @media not (prefers-reduced-motion: no-preference) { .g { animation: spin linear infinite; } }`
    expect(violations('x.css', css)).toEqual([
      'x.css: transition: color 160ms',
      'x.css: animation: spin linear infinite',
      'x.css: animation: beat 300ms ease-out',
      'x.css: animation: spin linear infinite',
    ])
  })

  it('flags a space literal and accepts tokens, zero, auto, the hairline and env()', () => {
    const css = `.a { margin: 0 auto; padding: var(--space-2) 1px; gap: var(--space-0-5); inset: 0;
      padding-block: max(var(--space-2), env(safe-area-inset-top)); margin-inline-start: -1px; }
      .b { padding: 0.3rem var(--space-2); gap: 10px; row-gap: 0.6rem; column-gap: var(--space-1);
      margin-block-end: calc(-1 * var(--space-2)); margin-block-start: calc(-2 * var(--space-2));
      inset-inline: 4px auto; scroll-padding: 4rem; z-index: calc(-1 * var(--z-nav)); }`
    expect(violations('x.css', css)).toEqual([
      'x.css: padding: 0.3rem var(--space-2)',
      'x.css: gap: 10px',
      'x.css: row-gap: 0.6rem',
      'x.css: margin-block-start: calc(-2 * var(--space-2))',
      'x.css: inset-inline: 4px auto',
      'x.css: z-index: calc(-1 * var(--z-nav))',
    ])
  })

  it('flags a physical left or right property and text-align value', () => {
    const css = `.a { margin-left: var(--space-2); padding-right: 0; border-left: 1px solid; Border-Right-Color: red;
      left: 0; right: auto; text-align: left; text-align: RIGHT; }
      .b { margin-inline-start: var(--space-2); inset-inline-end: 0; text-align: start; text-align: center;
      border-top-left-radius: var(--radius-sm); top: 0; float: inline-start; }`
    expect(violations('x.css', css)).toEqual([
      'x.css: margin-left: var(--space-2)',
      'x.css: padding-right: 0',
      'x.css: border-left: 1px solid',
      'x.css: border-right-color: red',
      'x.css: left: 0',
      'x.css: right: auto',
      'x.css: text-align: left',
      'x.css: text-align: RIGHT',
    ])
  })

  it('reads var() and env() in any letter case', () => {
    const css = `.a { gap: VAR(--space-2); padding: Env(safe-area-inset-top); margin: Var(--spase-2);
      transition: color VAR(--motion) var(--ease); animation: NONE; }`
    expect(violations('x.css', css)).toEqual(['x.css: margin: Var(--spase-2)'])
  })

  it('ignores comments and custom property definitions, but not a var() of a local one', () => {
    const css = '/* .a { z-index: 3; } */ :root { --z: 3; } .b { z-index: var(--z) }'
    expect(violations('x.css', css)).toEqual(['x.css: z-index: var(--z)'])
  })

  it('reports unlisted findings and stale allowlist entries', () => {
    expect(compare(['a', 'b', 'b'], ['b', 'c'])).toEqual({ unlisted: ['a'], stale: ['c'] })
    expect(compare([], [])).toEqual({ unlisted: [], stale: [] })
  })

  it('finds no literal outside the allowlist, and no stale entry', () => {
    const files = cssFiles('src')
    expect(files.length).toBeGreaterThan(3)
    const found = files.flatMap((f) => violations(f, readFileSync(f, 'utf8')))
    expect(compare(found, readAllowlist())).toEqual({ unlisted: [], stale: [] })
  })

  it('keeps the allowlist sorted with one entry per declaration', () => {
    const allow = readAllowlist()
    expect(allow).toEqual([...new Set(allow)].sort())
    for (const line of allow) expect(line).toMatch(/^src\/\S+\.css: [a-z-]+: \S/)
  })

  it('defines every design system v1 token with its value', () => {
    const root = customProps(readFileSync('src/tokens.css', 'utf8'), /^:root\s*\{/m)
    expect(Object.fromEntries(Object.keys(NEW_TOKENS).map((k) => [k, root[k]]))).toEqual(NEW_TOKENS)
  })

  it('turns every motion token off under prefers-reduced-motion', () => {
    const css = readFileSync('src/tokens.css', 'utf8')
    const reduce = css.slice(css.search(/@media \(prefers-reduced-motion: reduce\)/))
    expect(customProps(reduce, /:root\s*\{/)).toMatchObject({
      '--motion': '0ms',
      '--motion-beat': '0ms',
      '--motion-loop': '0ms',
    })
  })
})
