// Pure helpers for the About page (#259): the version text for bug reports,
// the "Report a problem" link and what an update check found, in words.
import type { Build, Check } from './api.ts'
import { logsPlace } from '../httpError.ts'
import { t } from '../i18n/index.ts'

export const REPO_URL = 'https://github.com/gx1400/FerroSpot'
export const IMAGE = 'ghcr.io/gx1400/ferrospot'

/** `ghcr.io/gx1400/ferrospot:<tag>`, when the build's ref publishes one. */
export function imageName(build: Build): string | undefined {
  return build.image_tag ? `${IMAGE}:${build.image_tag}` : undefined
}

export const shortCommit = (sha: string) => sha.slice(0, 7)

/** The version first, without its build metadata (the commit follows in
 * brackets), then the short commit (#420, decision 86):
 * `0.1.0-dev.42+gfbe8c29` → "0.1.0-dev.42 (fbe8c29)"; the version alone
 * when the build didn't say its commit. */
export function versionWithCommit(version: string, commit?: string): string {
  const shown = version.split('+')[0] || version
  return commit ? t('version.withCommit', { version: shown, commit: shortCommit(commit) }) : shown
}

/** "FerroSpot 0.1.0-dev.42 (fbe8c29)": what the About page, the status
 * sheets and the health row show. */
export const versionLabel = (version: string, commit?: string) =>
  t('version.named', { version: versionWithCommit(version, commit) })

/** Everything a bug report needs, as plain text (the Copy button). */
export function versionText(build: Build, firmware?: string): string {
  const lines = [versionLabel(build.version, build.commit)]
  if (build.commit) lines.push(`Commit: ${build.commit}${build.ref ? ` (${build.ref})` : ''}`)
  else if (build.ref) lines.push(`Ref: ${build.ref}`)
  if (build.built) lines.push(`Built: ${build.built}`)
  const image = imageName(build)
  if (image) lines.push(`Image: ${image}`)
  lines.push(`Architecture: ${build.arch}`)
  for (const u of build.upstream) lines.push(`${u.name}: ${u.commit ?? 'unknown'}`)
  lines.push(`Modem firmware: ${firmware ?? 'not reported yet'}`)
  return lines.join('\n')
}

/** A new issue on GitHub with the version text filled in. */
export function issueUrl(version: string): string {
  const body = `**What happened**\n\n\n**What you expected**\n\n\n**Version**\n\n\`\`\`\n${version}\n\`\`\`\n`
  return `${REPO_URL}/issues/new?body=${encodeURIComponent(body)}`
}

export interface CheckSummary {
  tone: 'ok' | 'warn' | 'error'
  text: string
  /** Where to read more: the release notes or the changes on the branch. */
  link?: { href: string; label: string }
}

/** What an update check found, in one line. */
export function checkSummary(check: Check): CheckSummary {
  if (check.status === 'error') {
    // The server's reason is technical (the hotspot's log has it in full).
    return { tone: 'error', text: t('about.checkFailed', { logs: logsPlace() }) }
  }
  const { release, branch } = check
  if (release?.newer) {
    return {
      tone: 'warn',
      text: `Update available: ${release.tag}.`,
      link: release.url ? { href: release.url, label: 'Release notes' } : undefined,
    }
  }
  if (branch?.newer) {
    return {
      tone: 'warn',
      text: `Update available: ${branch.name} is at ${shortCommit(branch.commit)}.`,
      link: branch.url ? { href: branch.url, label: 'What changed' } : undefined,
    }
  }
  const latest = release ? `the latest release is ${release.tag}` : 'no release has been published yet'
  return {
    tone: 'ok',
    text: branch ? `Up to date with ${branch.name}; ${latest}.` : `Up to date; ${latest}.`,
  }
}

/** "19 Dec 2026, 18:00" in the browser's time zone. */
export function when(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}
