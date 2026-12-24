// `ferrospot/no-literal-strings` (decision 55, docs/i18n.md rule 1): user-facing
// text in web/src comes from t(), never a literal. An ESLint-style rule that
// oxlint loads as a JS plugin (.oxlintrc.json `jsPlugins`), so no new
// dependency.
//
// Flags, in JSX: text with a letter in it, a string or template literal as a
// child expression (also either side of `? :`, `&&`, `||`, `??`), and the same
// in user-facing attributes (`aria-label`, `title`, `placeholder`, `alt`, …).
// Not flagged: text inside `<code>`, `<samp>` or `<pre>` (commands, paths,
// log lines) or under an element with `translate="no"` (callsigns, IDs, mode
// names: docs/i18n.md rule 7); text without letters (`—`, `→`, `·`); tests,
// e2e, test helpers and the demo's simulated data; and files listed in
// tools/i18n-allowlist.txt, which held every file with literals when the
// rule came in (#307) and only ever shrinks (phase B, #308, empties it).
import { readFileSync } from 'node:fs'
import { dirname, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const WEB = dirname(dirname(fileURLToPath(import.meta.url)))

export const ATTRIBUTES = new Set([
  'alt',
  'aria-description',
  'aria-label',
  'aria-placeholder',
  'aria-roledescription',
  'aria-valuetext',
  'hint',
  'label',
  // Text props of the setting components (DisplaySettings.tsx): a legend,
  // the line under a setting and the text behind its (i) (#572).
  'legend',
  'placeholder',
  'tip',
  'title',
])
const VERBATIM_TAGS = new Set(['code', 'pre', 'samp'])
const LETTER = /\p{L}/u
const EXCLUDED = [/\.test\.[jt]sx?$/, /^src\/demo\//, /^src\/fixtures\//, /^src\/test-setup\.ts$/, /\/test-[^/]*\.[jt]sx?$/]

/** Allowlisted paths relative to web/, one per line; `#` starts a comment.
 * `FERROSPOT_I18N_ALLOWLIST` names another file (the allowlist test runs
 * the rule with an empty one, to see every listed file still needs it). */
export function readAllowlist(file = process.env.FERROSPOT_I18N_ALLOWLIST || `${WEB}/tools/i18n-allowlist.txt`) {
  return new Set(
    readFileSync(file, 'utf8')
      .split('\n')
      .map((l) => l.replace(/#.*/, '').trim())
      .filter(Boolean),
  )
}

let allowlist
/** Whether the rule applies to `filename` (absolute, or relative to web/). */
export function checked(filename, allowed = (allowlist ??= readAllowlist())) {
  const rel = relative(WEB, filename).split(sep).join('/')
  if (!rel.startsWith('src/')) return false
  return !EXCLUDED.some((re) => re.test(rel)) && !allowed.has(rel)
}

/** The literal in `expr` that would reach the screen, if any. */
function literalIn(expr) {
  if (!expr) return undefined
  switch (expr.type) {
    case 'Literal':
      return typeof expr.value === 'string' && LETTER.test(expr.value) ? expr : undefined
    case 'TemplateLiteral':
      return expr.quasis.some((q) => LETTER.test(q.value.cooked ?? q.value.raw)) ? expr : undefined
    case 'ConditionalExpression':
      return literalIn(expr.consequent) ?? literalIn(expr.alternate)
    case 'LogicalExpression':
      return literalIn(expr.right) ?? (expr.operator === '&&' ? undefined : literalIn(expr.left))
    default:
      return undefined
  }
}

const nameOf = (n) => (n?.type === 'JSXIdentifier' ? n.name : n?.type === 'JSXNamespacedName' ? `${n.namespace.name}:${n.name.name}` : undefined)

/** Inside `<code>`, `<pre>`, `<samp>` or an element with `translate="no"`. */
function verbatim(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (n.type !== 'JSXElement') continue
    const open = n.openingElement
    if (VERBATIM_TAGS.has(nameOf(open.name))) return true
    if (open.attributes.some((a) => a.type === 'JSXAttribute' && nameOf(a.name) === 'translate' && a.value?.value === 'no')) {
      return true
    }
  }
  return false
}

export const noLiteralStrings = {
  meta: {
    type: 'problem',
    docs: { description: 'User-facing text comes from t() (docs/i18n.md), not a literal' },
    messages: {
      text: 'Literal UI text: put it in src/i18n/en.json and use t() (docs/i18n.md).',
      attribute: 'Literal {{name}}: put it in src/i18n/en.json and use t() (docs/i18n.md).',
    },
    schema: [],
  },
  create(context) {
    if (!checked(context.filename)) return {}
    const report = (node, messageId, data) => {
      if (!verbatim(node)) context.report({ node, messageId, data })
    }
    const child = (p) => p?.type === 'JSXElement' || p?.type === 'JSXFragment'
    return {
      JSXText(node) {
        if (LETTER.test(node.value)) report(node, 'text')
      },
      JSXExpressionContainer(node) {
        if (!child(node.parent)) return
        const lit = literalIn(node.expression)
        if (lit) report(lit, 'text')
      },
      JSXAttribute(node) {
        const name = nameOf(node.name)
        if (!ATTRIBUTES.has(name) || !node.value) return
        const lit = node.value.type === 'Literal' ? literalIn(node.value) : literalIn(node.value.expression)
        if (lit) report(lit, 'attribute', { name })
      },
    }
  },
}

export default {
  meta: { name: 'ferrospot' },
  rules: { 'no-literal-strings': noLiteralStrings },
}
