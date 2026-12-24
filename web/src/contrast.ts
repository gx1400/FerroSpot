// WCAG 2.2 contrast of the design tokens (decision 54, docs/ux.md →
// Accessibility standard). Pure helpers plus the list of colour pairs the UI
// really draws, checked in both themes by contrast.test.ts, so a token
// change that breaks contrast fails CI.

export type Scheme = 'light' | 'dark'
export type Rgb = readonly [number, number, number]

/** Text: 4.5:1 (WCAG 1.4.3). Large text, icons, borders, focus rings and
 * chart marks: 3:1 (WCAG 1.4.3 large, 1.4.11). */
export const TEXT = 4.5
export const NON_TEXT = 3

/** A colour in a pair: a token name (`fg`, without the dashes), a hex
 * literal, or a token drawn at an opacity over another colour (the way
 * `opacity` or `color-mix()` paints it). */
export type Colour = string | { mix: string; over: string; amount: number }

export interface Pair {
  fg: Colour
  bg: Colour
  /** Minimum ratio: TEXT or NON_TEXT. */
  min: number
  /** Where the UI draws it (selector or component). */
  where: string
}

/** Custom properties of `:root` in tokens.css: name (no dashes) → value. */
export function parseTokens(css: string): Map<string, string> {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const root = /:root\s*\{([\s\S]*?)\n\}/.exec(bare)?.[1] ?? ''
  const tokens = new Map<string, string>()
  for (const m of root.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) tokens.set(m[1]!, m[2]!.trim())
  return tokens
}

export function hex(value: string): Rgb {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim())
  if (!m) throw new Error(`not a hex colour: ${value}`)
  const digits = m[1]!
  const h = digits.length === 3 ? [...digits].map((c) => c + c).join('') : digits
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as unknown as Rgb
}

/** A token's colour in one scheme: follows `var()` and picks the
 * `light-dark()` side. */
export function resolve(tokens: Map<string, string>, name: string, scheme: Scheme, seen: string[] = []): Rgb {
  if (name.startsWith('#')) return hex(name)
  const value = tokens.get(name)
  if (value === undefined) throw new Error(`unknown token --${name}`)
  if (seen.includes(name)) throw new Error(`token cycle: ${[...seen, name].join(' → ')}`)
  const ld = /^light-dark\(\s*([^,]+),\s*([^)]+)\)$/.exec(value)
  const v = ld ? ld[scheme === 'light' ? 1 : 2]!.trim() : value
  const ref = /^var\(--([a-z0-9-]+)\)$/.exec(v)
  return ref ? resolve(tokens, ref[1]!, scheme, [...seen, name]) : hex(v)
}

/** `amount` of `a` over `b`, as sRGB blending paints it. */
export function mix(a: Rgb, b: Rgb, amount: number): Rgb {
  return a.map((c, i) => Math.round(c * amount + b[i]! * (1 - amount))) as unknown as Rgb
}

export function colour(tokens: Map<string, string>, c: Colour, scheme: Scheme): Rgb {
  if (typeof c === 'string') return resolve(tokens, c, scheme)
  return mix(colour(tokens, c.mix, scheme), colour(tokens, c.over, scheme), c.amount)
}

/** WCAG 2.x relative luminance. */
export function luminance([r, g, b]: Rgb): number {
  const lin = (v: number) => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

export function ratio(a: Rgb, b: Rgb): number {
  const [la, lb] = [luminance(a), luminance(b)]
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

const SURFACES = ['page', 'surface', 'raised'] as const
const MODES = ['dmr', 'ysf', 'dstar', 'p25', 'nxdn', 'm17', 'other'] as const
const on = (fg: Colour, bgs: readonly string[], min: number, where: string): Pair[] =>
  bgs.map((bg) => ({ fg, bg, min, where }))

/** Every foreground/background pair the UI draws from the tokens. Add a row
 * when a component puts a token on a new background. */
export const PAIRS: readonly Pair[] = [
  // Text.
  ...on('fg', [...SURFACES, 'sunken', 'hover', 'accent-bg'], TEXT, 'body text, inputs, hovered and live rows'),
  ...on('muted', [...SURFACES, 'sunken', 'hover', 'accent-bg', 'pending-bg'], TEXT, 'secondary text, hints, timestamps'),
  ...on('accent', [...SURFACES, 'sunken', 'hover', 'accent-bg'], TEXT, 'links, selected nav item and chip, palette selection'),
  { fg: 'on-accent', bg: 'accent-solid', min: TEXT, where: '.button.primary, pressed .button' },
  { fg: 'on-solid', bg: 'rx-solid', min: TEXT, where: 'RX on-air label' },
  { fg: 'on-solid', bg: 'tx-solid', min: TEXT, where: 'TX on-air label' },
  ...(['ok', 'warn', 'error', 'pending'] as const).flatMap((t) => [
    { fg: `${t}-fg`, bg: `${t}-bg`, min: TEXT, where: `.pill[data-tone=${t}], banners` },
    ...on(`${t}-fg`, SURFACES, TEXT, `${t} text and badges on cards and sheets`),
  ]),
  ...(['warn', 'error'] as const).flatMap((t) => on(`${t}-fg`, ['hover'], TEXT, `a pressable ${t} pill while it is held down (#130)`)),
  { fg: 'rx-fg', bg: 'rx-bg', min: TEXT, where: 'RX chip' },
  { fg: 'tx-fg', bg: 'tx-bg', min: TEXT, where: 'TX chip' },
  ...MODES.flatMap((m) => on(`mode-${m}`, [...SURFACES, 'hover', 'accent-bg'], TEXT, `.mode-tag[data-mode=${m}] in cards, rows and the live row`)),
  { fg: { mix: 'fg', over: 'muted', amount: 0.85 }, bg: 'surface', min: TEXT, where: '.caller-name' },
  { fg: { mix: 'fg', over: 'muted', amount: 0.8 }, bg: 'surface', min: TEXT, where: '.now-call .callsign when idle' },
  // Non-text: focus rings, control borders, marks.
  ...on('focus', [...SURFACES, 'sunken', 'hover', 'accent-bg'], NON_TEXT, ':focus-visible ring (2 px, outside or inset)'),
  ...on('border-control', [...SURFACES, 'sunken'], NON_TEXT, 'input, select and checkbox borders (WCAG 1.4.11), heartbeat minutes not known, sparkline threshold (BER 1 %, #130)'),
  { fg: '#ffffff', bg: 'border-control', min: NON_TEXT, where: '.switch thumb, off (demo prototypes)' },
  { fg: '#ffffff', bg: 'accent-solid', min: NON_TEXT, where: '.switch thumb, on (demo prototypes)' },
  ...on('accent', ['surface', 'accent-bg'], NON_TEXT, 'pressed chip border, sparkline, selected pager dot, the phone tab bar marker (#130)'),
  ...on('muted', ['surface', 'page', 'hover', 'accent-bg'], NON_TEXT, 'unselected pager dot, icons, the RF/Network source icon in call rows (#130)'),
  ...on('accent-solid', ['surface', 'raised'], NON_TEXT, 'checkbox fill (accent-color), primary button'),
  ...MODES.flatMap((m) => on(`mode-${m}`, ['surface'], NON_TEXT, `heartbeat bar and mode swatch, ${m}`)),
  ...(['ok', 'warn', 'error'] as const).flatMap((t) => on(`${t}-fg`, ['surface'], NON_TEXT, `${t} tone icon, invalid-field outline`)),
  ...on('ok-fg', ['page', 'raised', 'sunken', 'hover'], NON_TEXT, 'tick of the quiet healthy pill and badge (#130)'),
  ...on('duck-body', SURFACES, NON_TEXT, 'the rusty duck (DuckIcon), on the page and beside cards (#369)'),
  { fg: 'duck-bubble-fg', bg: 'duck-bubble-bg', min: TEXT, where: 'the duck\'s "Quack!" bubble text (Bubble.tsx, #372)' },
  ...on('duck-bubble-bg', SURFACES, NON_TEXT, 'the duck\'s speech bubble fill, on the page and beside cards (#372)'),
  ...on('duck-bubble-edge', SURFACES, NON_TEXT, 'the duck\'s speech bubble 1 px rust edge, on the page and beside cards'),
]

// --- Colour-vision separation of the mode hues (#312) ----------------------
//
// The heartbeat bar and the mode swatches show modes side by side as small
// marks, so neighbouring hues have to stay apart for colour-blind operators
// too. Each pair of mode hues is simulated for full protanopia, deuteranopia
// and tritanopia (Machado, Oliveira and Fernandes 2009, severity 1.0, applied
// to linear sRGB) and measured with CIEDE2000.

export type Vision = 'normal' | 'protanopia' | 'deuteranopia' | 'tritanopia'
export const VISIONS: readonly Vision[] = ['normal', 'protanopia', 'deuteranopia', 'tritanopia']
type Matrix = readonly [Rgb, Rgb, Rgb]

/** Machado et al. 2009, severity 1.0, for linear RGB. */
export const MACHADO: Record<Exclude<Vision, 'normal'>, Matrix> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
}

const toLinear = (v: number) => {
  const s = v / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

export type Lab = readonly [number, number, number]

/** CIE L*a*b* (D65) of a colour as someone with `vision` sees it. */
export function labAs(c: Rgb, vision: Vision = 'normal'): Lab {
  let rgb = c.map(toLinear) as unknown as Rgb
  if (vision !== 'normal') {
    const m = MACHADO[vision]
    rgb = m.map((row) => Math.min(1, Math.max(0, row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2]))) as unknown as Rgb
  }
  const [r, g, b] = rgb
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116)
  const [fx, fy, fz] = [f(x), f(y), f(z)]
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]
}

const rad = (deg: number) => (deg * Math.PI) / 180

/** CIEDE2000 colour difference (Sharma, Wu and Dalal 2005). */
export function deltaE2000([l1, a1, b1]: Lab, [l2, a2, b2]: Lab): number {
  const cBar = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2
  const g = 0.5 * (1 - Math.sqrt(cBar ** 7 / (cBar ** 7 + 25 ** 7)))
  const [ap1, ap2] = [(1 + g) * a1, (1 + g) * a2]
  const [cp1, cp2] = [Math.hypot(ap1, b1), Math.hypot(ap2, b2)]
  const hue = (b: number, a: number) => (a === 0 && b === 0 ? 0 : ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360)
  const [hp1, hp2] = [hue(b1, ap1), hue(b2, ap2)]
  const dL = l2 - l1
  const dC = cp2 - cp1
  let dh = 0
  if (cp1 * cp2 !== 0) {
    dh = hp2 - hp1
    if (dh > 180) dh -= 360
    else if (dh < -180) dh += 360
  }
  const dH = 2 * Math.sqrt(cp1 * cp2) * Math.sin(rad(dh / 2))
  const lBar = (l1 + l2) / 2
  const cpBar = (cp1 + cp2) / 2
  let hBar = hp1 + hp2
  if (cp1 * cp2 !== 0) {
    if (Math.abs(hp1 - hp2) <= 180) hBar /= 2
    else hBar = hp1 + hp2 < 360 ? (hBar + 360) / 2 : (hBar - 360) / 2
  }
  const t =
    1 -
    0.17 * Math.cos(rad(hBar - 30)) +
    0.24 * Math.cos(rad(2 * hBar)) +
    0.32 * Math.cos(rad(3 * hBar + 6)) -
    0.2 * Math.cos(rad(4 * hBar - 63))
  const dTheta = 30 * Math.exp(-(((hBar - 275) / 25) ** 2))
  const rC = 2 * Math.sqrt(cpBar ** 7 / (cpBar ** 7 + 25 ** 7))
  const sL = 1 + (0.015 * (lBar - 50) ** 2) / Math.sqrt(20 + (lBar - 50) ** 2)
  const sC = 1 + 0.045 * cpBar
  const sH = 1 + 0.015 * cpBar * t
  const rT = -Math.sin(rad(2 * dTheta)) * rC
  return Math.sqrt((dL / sL) ** 2 + (dC / sC) ** 2 + (dH / sH) ** 2 + rT * (dC / sC) * (dH / sH))
}

/** The modes whose heartbeat slots and swatches are striped (shell.css,
 * `--mode-mask`); the others are solid. Each confusable pair (D-Star/M17,
 * P25/NXDN, DMR/YSF) gets one of each, so pattern and hue tell them apart
 * together. */
export const STRIPED_MODES: readonly string[] = ['ysf', 'p25', 'm17']
export const HUED_MODES = MODES.filter((m) => m !== 'other')

/** Minimum CIEDE2000 distance between two mode hues: with normal colour
 * vision, under each simulated dichromacy, and under a dichromacy for two
 * modes that also share a pattern (nothing else tells their marks apart). */
export const MODE_DE = { normal: 25, simulated: 12, samePattern: 15 } as const

export interface ModeDistance {
  scheme: Scheme
  a: string
  b: string
  vision: Vision
  de: number
  min: number
}

/** Every pair of mode hues, in every vision and both schemes, with its floor. */
export function modeDistances(tokens: Map<string, string>): ModeDistance[] {
  const out: ModeDistance[] = []
  for (const scheme of ['light', 'dark'] as const) {
    for (const [i, a] of HUED_MODES.entries()) {
      for (const b of HUED_MODES.slice(i + 1)) {
        const samePattern = STRIPED_MODES.includes(a) === STRIPED_MODES.includes(b)
        const [ca, cb] = [resolve(tokens, `mode-${a}`, scheme), resolve(tokens, `mode-${b}`, scheme)]
        for (const vision of VISIONS) {
          const min = vision === 'normal' ? MODE_DE.normal : samePattern ? MODE_DE.samePattern : MODE_DE.simulated
          out.push({ scheme, a, b, vision, de: deltaE2000(labAs(ca, vision), labAs(cb, vision)), min })
        }
      }
    }
  }
  return out
}

export interface Checked extends Pair {
  scheme: Scheme
  ratio: number
}

/** Every pair in both schemes, with its ratio. */
export function check(tokens: Map<string, string>, pairs: readonly Pair[] = PAIRS): Checked[] {
  return pairs.flatMap((p) =>
    (['light', 'dark'] as const).map((scheme) => ({
      ...p,
      scheme,
      ratio: ratio(colour(tokens, p.fg, scheme), colour(tokens, p.bg, scheme)),
    })),
  )
}
