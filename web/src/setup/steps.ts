// The setup's steps (#127, docs/ux.md "First-run setup"). Each step but the
// last is a few sections of the settings pages (settings/pages.ts), drawn
// with the same fields, checks and words, so a setting is described once.
// Later parts give a step its own sections here: the modem probe and the
// offsets (C), the network help and checks (D), the parrot test (E). The
// review's end already has *Program your radio* (Setup.tsx, #439).
import type { ConfigDiagnostic } from '../api.ts'
import { shownOn } from '../settings/model.ts'
import { pagePaths, pageSpec, type Key, type PageSpec } from '../settings/pages.ts'
import type { Doc } from '../settings/toml.ts'

export type StepId = 'station' | 'modem' | 'network' | 'review'

export interface SetupStep {
  id: StepId
  title: Key
  intro: Key
  /** The settings it shows; none on the review. */
  spec?: PageSpec
  /** Holds a password, which the saved progress leaves out (decision 96). */
  secrets?: boolean
}

type AnySection = PageSpec['sections'][number]
const titleOf = (s: AnySection) => ('list' in s ? s.list.title : s.title)

/** The sections of a settings page with these titles, in this order. */
function sections(page: string, titles: Key[]): AnySection[] {
  const all = pageSpec(page)?.sections ?? []
  return titles.flatMap((title) => all.filter((s) => titleOf(s) === title))
}

export const STEPS: readonly SetupStep[] = [
  {
    id: 'station',
    title: 'setup.step.station',
    intro: 'setup.step.stationIntro',
    spec: { page: 'station', sections: sections('station', ['settings.station.identityTitle', 'settings.station.positionTitle']) },
  },
  {
    id: 'modem',
    title: 'setup.step.modem',
    intro: 'setup.step.modemIntro',
    spec: { page: 'radio', sections: sections('radio', ['settings.radio.modemTitle', 'settings.radio.frequencyTitle']) },
  },
  {
    id: 'network',
    title: 'setup.step.network',
    intro: 'setup.step.networkIntro',
    spec: {
      page: 'networks',
      sections: [
        ...sections('modes', ['settings.modes.dmrTitle', 'settings.modes.ysfTitle']),
        ...sections('networks', ['settings.networks.dmrTitle', 'settings.networks.ysfTitle']),
      ],
    },
    secrets: true,
  },
  { id: 'review', title: 'setup.step.review', intro: 'setup.step.reviewIntro' },
]

export const FIRST_STEP: StepId = 'station'

export const isStepId = (s: string | undefined): s is StepId => STEPS.some((x) => x.id === s)

export const stepIndex = (id: StepId) => STEPS.findIndex((s) => s.id === id)

/** Whether `step` shows the setting at `path` for `doc`. */
function shows(step: SetupStep, path: string, doc: Doc): boolean {
  if (!step.spec) return false
  const { fields, tables } = pagePaths(step.spec, doc)
  return shownOn(path, fields, tables)
}

/** The step that shows the setting at `path`, if one does. */
export const stepOf = (path: string, doc: Doc): StepId | undefined => STEPS.find((s) => shows(s, path, doc))?.id

/** The mistakes a step shows. */
export const stepErrors = (step: SetupStep, errors: readonly ConfigDiagnostic[], doc: Doc) =>
  errors.filter((d) => shows(step, d.path, doc))
