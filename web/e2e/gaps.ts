// Known UX gaps: issues for what today's UI cannot do yet. Tests that need
// one are `test.fixme` with the issue linked, so the gap shows in every report
// instead of a test quietly passing. When the issue lands, remove the fixme.

export const GAPS = {
  /** Config editor: enter settings, apply with progress and result (#40). */
  configEditor: 40,
  /** Log viewer (#28). */
  logs: 28,
  /** Restart a service from the dashboard (#112). */
  restart: 112,
} as const

/**
 * Known accessibility findings, each with its issue: axe still reports them,
 * but only on the elements named here, so every other finding on the same
 * page still fails. They show as `axe known gap` in every report, and
 * `known axe gaps are still open` (a11y.e2e.ts) fails once one is fixed, so
 * the entry is removed in the PR that fixes it. Never add one to make a new
 * finding pass: fix it, or open an issue and ask the maintainer first.
 */
export interface AxeGap {
  /** axe rule id. */
  rule: string
  /** Matches the CSS path axe reports for each affected element. */
  target: RegExp
  issue: number
  /** Where it shows, for the still-open check. */
  path: string
  /** Instance (e2e/targets.ts) for the still-open check; the simulator if absent. */
  instance?: 'sim' | 'fresh' | 'invalid'
  /** Colour scheme for the still-open check; light if absent. */
  scheme?: 'light' | 'dark'
  /** Viewport width for the still-open check; desktop if absent. */
  width?: number
}

export const AXE_GAPS: readonly AxeGap[] = []
