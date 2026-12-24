// Checks that a message shown to a user is written for a ham, not a developer
// (NFR-11, docs/style-guide.md "Writing for users"): plain words, no internal
// paths, status codes or stack traces, and, for a problem, what to do next.
// Used by messages.test.ts over every message the UI can show, and by the
// end-to-end tests over what is on screen.

/** Words a user should not need to know. Matched as whole words, any case. */
export const JARGON = [
  'MQTT',
  'SSE',
  'EventSource',
  'JSON',
  'broker',
  'undefined',
  'null',
  'NaN',
  'errno',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'fetch',
  'stack',
  'panicked',
  'HTTP',
  'CSRF',
] as const

/** Verbs that start a next step ("Check the cable", "Open Settings"). */
export const NEXT_STEP_VERBS = [
  'Check',
  'Try',
  'Open',
  'Go to',
  'Enter',
  'Set up',
  'Set',
  'Fix',
  'Correct',
  'Change',
  'Edit',
  'Restart',
  'Reload',
  'Wait',
  'Plug',
  'Connect',
  'Turn',
  'Add',
  'Remove',
  'Choose',
  'Select',
  'Pick',
  'Apply',
  'Update',
  'Make sure',
  'See',
  'Use',
  'Start',
  'Sign in',
  'Create',
] as const

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const JARGON_RE = new RegExp(`\\b(${JARGON.map(escape).join('|')})\\b`, 'i')
// A next step starts the message or a sentence, or follows a dash, colon or bracket.
const NEXT_STEP_RE = new RegExp(
  `(^|[.!?:;—–-]\\s*|\\(\\s*)(${NEXT_STEP_VERBS.map(escape).join('|')})\\b`,
  'i',
)
// `/api/v1/health`, `/etc/x`, `C:\x`, `src/app.rs:12`.
const PATH_RE = /(^|[\s"'(“])(\/[\w.-]+\/[\w./-]*|[A-Za-z]:\\|[\w-]+\/[\w./-]+\.(rs|ts|tsx|js|c|cpp|h)\b)/
const STACK_RE = /(\n\s+at\s|\bat\s+\S+\s+\(\S+:\d+|\b\w*Error:|thread '.+' panicked|RUST_BACKTRACE)/
const STATUS_CODE_RE = /\b(HTTP\s*[1-5]\d\d|(status|code|error)\s*:?\s*[1-5]\d\d)\b/i

export interface Message {
  /** Short status or headline, e.g. "Unreachable". */
  text: string
  /** Optional longer line under it. */
  detail?: string
}

/** Everything wrong with a message, empty when it is fine.
 * `problem`: the message reports a problem, so it must say what to do next. */
export function plainLanguageProblems(msg: Message, opts: { problem: boolean }): string[] {
  const all = [msg.text, msg.detail].filter((s): s is string => !!s).join('. ')
  const out: string[] = []
  const jargon = JARGON_RE.exec(all)
  if (jargon) out.push(`uses the technical term “${jargon[1]}”`)
  const path = PATH_RE.exec(all)
  if (path) out.push(`shows an internal path “${path[2]}”`)
  if (STACK_RE.test(all)) out.push('shows a stack trace or error type')
  const code = STATUS_CODE_RE.exec(all)
  if (code) out.push(`shows a status code “${code[0].trim()}”`)
  // The headline is a state ("Open", "Closed"); with a detail line, the next
  // step belongs there.
  if (opts.problem && !NEXT_STEP_RE.test(msg.detail ?? msg.text)) {
    out.push(`does not say what to do next (start a sentence with e.g. ${NEXT_STEP_VERBS.slice(0, 4).join(', ')})`)
  }
  return out
}
