// Every message the dashboard can show for a problem, produced by the real
// code paths (status.ts, api.ts), checked for plain language and a next step
// (NFR-11, #95). Add a row for every new message.
//
// Rows marked `gap` fail the check today. They run as `it.fails`, so they
// pass while the gap is open and fail once the wording is fixed: then delete
// the `gap` field. Never add a `gap` to make a new message pass.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getConfigStatus, getHealth, SIGNED_OUT_MESSAGE, TIMEOUT_MESSAGE, UNREADABLE_MESSAGE } from './api.ts'
import { checkSummary } from './about/info.ts'
import { httpErrorMessage, noAnswer } from './httpError.ts'
import type { Feed, Snapshot } from './feed.ts'
import { BACK_TEXT, LOST_TEXT, LOST_TITLE } from './ConnectionBanner.tsx'
import { callNote } from './format.ts'
import { plainLanguageProblems, type Message } from './plain-language.ts'
import { waitStatus } from './serviceActivity.ts'
import { serviceStatus } from './services.ts'
import {
  configStatus,
  dmrNetworkStatus,
  feedStatus,
  healthStatus,
  modemStatus,
  modeStatus,
  summaryStatus,
  ysfLinkStatus,
  type Load,
} from './status.ts'
import { liveStatus } from './live.ts'
import { connectionStatus as gpsConnection, type Gps } from './gps/gps.ts'
import { t } from './i18n/index.ts'
import { connectionStatus } from './statusBar.ts'

/** Issue that rewrites the dashboard's problem messages. */
const WORDING = '#108'

/** The message a failed API call leaves on screen (what `useApi` stores). */
async function apiError(
  call: () => Promise<unknown>,
  respond: () => Promise<Response>,
): Promise<Load<never>> {
  vi.stubGlobal('fetch', vi.fn(respond))
  try {
    await call()
  } catch (err) {
    return { state: 'error', message: err instanceof Error ? err.message : String(err) }
  }
  throw new Error('expected the call to fail')
}

const serverError = () => Promise.resolve(new Response('oops', { status: 500 }))
const offline = () => Promise.reject(new TypeError('Failed to fetch'))

const SNAPSHOT: Snapshot = { connected: true, services: {}, last_heard: [] }
const feed = (s: Partial<Snapshot>): Feed => ({ stream: 'open', snapshot: { ...SNAPSHOT, ...s } })

interface Row {
  name: string
  message: () => Message | Promise<Message>
  /** Reports a problem, so it must say what to do next. */
  problem: boolean
  /** Issue tracking a known failure of this row. */
  gap?: string
}

const ROWS: Row[] = [
  // Backend (System card).
  {
    name: 'backend answers with an error',
    message: async () => healthStatus(await apiError(() => getHealth(), serverError)),
    problem: true,
  },
  {
    name: 'backend unreachable',
    message: async () => healthStatus(await apiError(() => getHealth(), offline)),
    problem: true,
  },
  {
    name: 'backend degraded',
    message: () => healthStatus({ state: 'ok', data: { status: 'starting', version: '0.1.0' } }),
    problem: true,
  },
  // Configuration (System card).
  {
    name: 'config status unavailable',
    message: async () => configStatus(await apiError(() => getConfigStatus(), serverError)),
    problem: true,
  },
  {
    name: 'first start, no config yet',
    message: () => configStatus({ state: 'ok', data: { present: false, valid: false } }),
    problem: true,
    gap: WORDING,
  },
  {
    name: 'first start card, signed in (#109)',
    message: () => ({
      text: t('dashboard.firstStart.chip'),
      detail: t('dashboard.firstStart.owner'),
    }),
    problem: true,
  },
  {
    name: 'first start card, anonymous viewer (#109)',
    message: () => ({
      text: t('dashboard.firstStart.chip'),
      detail: t('dashboard.firstStart.viewer'),
    }),
    problem: false,
  },
  {
    name: 'config breaks a rule',
    message: () =>
      configStatus({
        state: 'ok',
        data: {
          present: true,
          valid: false,
          error:
            'config failed validation: station.callsign: must be 3-8 uppercase letters and digits, containing at least one digit and one letter',
        },
      }),
    problem: true,
  },
  {
    // What the server sends since #110: where the mistake is and how to fix it.
    name: 'config syntax mistake by line and column',
    message: () =>
      configStatus({
        state: 'ok',
        data: {
          present: true,
          valid: false,
          error: 'config is not valid TOML: expected `=` (at bytes 12..13)',
          errors: [
            {
              path: '',
              kind: 'syntax',
              line: 3,
              column: 8,
              message: 'expected `=` after the key',
              hint: 'Add `=` between the key and its value, for example `dmr_id = 1234567`.',
            },
          ],
        },
      }),
    problem: true,
  },
  {
    name: 'config value mistake by line and column',
    message: () =>
      configStatus({
        state: 'ok',
        data: {
          present: true,
          valid: false,
          errors: [
            {
              path: 'station.callsign',
              line: 2,
              column: 12,
              message: 'must be 3-8 uppercase letters and digits',
              hint: 'Change `callsign`: it must be 3-8 uppercase letters and digits.',
            },
          ],
          more: 2,
        },
      }),
    problem: true,
  },
  {
    // A server from before #110 sends only the parser's own text.
    name: 'config is not valid TOML, parser text only',
    message: () =>
      configStatus({
        state: 'ok',
        data: {
          present: true,
          valid: false,
          error: 'config is not valid TOML: expected `=` (at bytes 12..13)',
        },
      }),
    problem: true,
  },
  {
    name: 'config invalid without a reason',
    message: () => configStatus({ state: 'ok', data: { present: true, valid: false } }),
    problem: true,
  },
  // Live feed (System card).
  {
    name: 'live feed lost',
    message: () => feedStatus({ stream: 'error' }),
    problem: true,
  },
  {
    name: 'live feed connecting',
    message: () => feedStatus({ stream: 'connecting' }),
    problem: false,
  },
  {
    name: 'radio services not reporting',
    message: () => feedStatus(feed({ connected: false })),
    problem: true,
  },
  // Radio card.
  {
    name: 'modem not reported yet',
    message: () => modemStatus(feed({})),
    problem: false,
  },
  {
    name: 'modem closed',
    message: () => modemStatus(feed({ modem_open: false })),
    problem: true,
  },
  {
    name: 'modem closed with a reason',
    message: () => modemStatus(feed({ modem_open: false, modem_problem: 'No answer from modem' })),
    problem: true,
  },
  {
    name: 'modem open with a problem',
    message: () => modemStatus(feed({ modem_open: true, modem_problem: 'Firmware is old' })),
    problem: true,
  },
  { name: 'mode error', message: () => modeStatus(feed({ mode: 'error' })), problem: true },
  {
    name: 'mode lockout',
    message: () => modeStatus(feed({ mode: 'lockout' })),
    problem: true,
  },
  { name: 'reflector not linked', message: () => ysfLinkStatus(feed({})), problem: false },
  // DMR network login (#193): every reason DMRGateway gives, and none.
  ...(['auth', 'login', 'config', 'session', 'closed', 'timeout', 'socket', 'lookup', 'stopped', 'starting', undefined] as const).map(
    (reason): Row => ({
      name: `DMR network not logged in (${reason ?? 'no reason'})`,
      message: () =>
        dmrNetworkStatus(
          feed({ dmr_networks: { BM: { action: 'failed', state: 'failed', since: 't', ...(reason && { reason }) } } }),
        ),
      problem: true,
    }),
  ),
  // Link control (#241).
  { name: 'link: no change reported', message: () => ({ text: t('links.noChange', { logs: 'System → Logs' }) }), problem: true },
  { name: 'link: call on air', message: () => ({ text: t('links.busy') }), problem: false },
  { name: 'link: slot from the radio', message: () => ({ text: t('links.dmr.keyUp') }), problem: false },
  { name: 'link: 4000 drops a dynamic talkgroup', message: () => ({ text: t('links.dmr.drop4000') }), problem: false },
  { name: 'link: switched', message: () => ({ text: t('links.dmr.switched', { slot: 2, tg: '91' }) }), problem: false },
  // The Live pill (#187).
  { name: 'live pill: stale', message: () => liveStatus('stale', 12_000), problem: true },
  { name: 'live pill: offline', message: () => liveStatus('offline'), problem: true },
  { name: 'live pill: reconnecting', message: () => liveStatus('reconnecting'), problem: false },
  // Lost contact (#111): the banner on every page and the status bar's slot.
  {
    name: 'lost-contact banner',
    message: () => ({ text: LOST_TITLE, detail: LOST_TEXT }),
    problem: true,
  },
  { name: 'back in contact', message: () => ({ text: BACK_TEXT }), problem: false },
  // Restart held for a call (#179, the notice under the status bar): not a
  // problem, the hotspot does it on purpose and ends it by itself.
  {
    name: 'restart waits for a call',
    message: () =>
      waitStatus([{ job: 'dmr_ids', services: ['mmdvm-host'], modes: ['DMR'], since: 0, until: 600 }], () => '14:32:05')!,
    problem: false,
  },
  {
    // Shown only with the banner above, which carries the next step (as the
    // summary line below points at its rows).
    name: 'status bar: not live',
    message: () => connectionStatus({ stream: 'error' }, true),
    problem: false,
  },
  {
    name: 'status bar: reconnecting',
    message: () => connectionStatus({ stream: 'error' }, false),
    problem: false,
  },
  // Services card: run state from the supervisor (#115).
  ...(['waiting_for_config', 'off', 'restarting', 'starting', 'stopping'] as const).map(
    (state): Row => ({
      name: `service ${state}`,
      message: () => serviceStatus({ name: 'mmdvm-host', state }, undefined, 0),
      problem: false,
    }),
  ),
  {
    name: 'service stopped',
    message: () => serviceStatus({ name: 'mmdvm-host', state: 'stopped' }, undefined, 0),
    problem: true,
  },
  // Summary line: points at the rows above, which carry the next step.
  {
    name: 'summary with problems',
    message: () => summaryStatus([{ tone: 'error', text: 'x' }, { tone: 'warn', text: 'y' }]),
    problem: false,
  },
  // Every failed request (httpError.ts, #108): each status, signed in or not.
  ...[400, 403, 404, 409, 413, 422, 429, 500, 502, 503].flatMap((status): Row[] => [
    { name: `request failed: ${status}`, message: () => ({ text: httpErrorMessage(status) }), problem: true },
    {
      name: `request failed: ${status}, signed in`,
      message: () => ({ text: httpErrorMessage(status, { logs: true }) }),
      problem: true,
    },
  ]),
  { name: 'request: no answer', message: () => ({ text: noAnswer() }), problem: true },
  { name: 'request: timed out', message: () => ({ text: TIMEOUT_MESSAGE }), problem: true },
  { name: 'request: unreadable reply', message: () => ({ text: UNREADABLE_MESSAGE }), problem: true },
  { name: 'request: session ended', message: () => ({ text: SIGNED_OUT_MESSAGE }), problem: true },
  {
    name: 'request: server reason without a step',
    message: () => ({ text: httpErrorMessage(422, { reply: { error: 'The password must be at least 12 characters long.' } }) }),
    problem: true,
  },
  {
    name: 'request: developer text from the server',
    message: () => ({ text: httpErrorMessage(500, { reply: { error: 'failed to render configuration; see server logs' } }) }),
    problem: true,
  },
  { name: 'sign-in: wrong password', message: () => ({ text: t('auth.signIn.wrong') }), problem: true },
  {
    name: 'about: update check failed',
    message: () => checkSummary({ status: 'error', error: 'unexpected answer HTTP 304', checked_at: 't', automatic: false } as never),
    problem: true,
  },
  {
    name: 'settings: reflector list failed',
    message: () => ({ text: t('settings.ysfPick.loadFailed', { error: noAnswer() }) }),
    problem: true,
  },
  // A DMR network's own login ID (#622): the warning under it.
  { name: 'settings: login on another DMR ID', message: () => ({ text: t('settings.networks.idOtherBase', { id: '1234567' }) }), problem: true },
  { name: 'settings: BrandMeister suffix 00', message: () => ({ text: t('settings.networks.idSuffix00') }), problem: true },
  { name: 'settings: repeater ID takes no suffix', message: () => ({ text: t('settings.networks.repeaterNoSuffix') }), problem: false },
  // The DMR ID fix (#490): a 9-digit DMR ID, what keeping it does. The two
  // choices are the next step; a kept backup value leaves nothing to do.
  ...(
    [
      ['typed', t('settings.dmrFix.legendDraft', { value: '123456701' }), t('settings.dmrFix.keepDraft', { value: '123456701' }), true],
      ['backup', t('settings.dmrFix.legendBackup', { value: '123456701' }), t('settings.dmrFix.keepBackup', { current: '1234567', currentLogin: '123456702', value: '123456701' }), false],
      ['backup, no DMR ID', t('settings.dmrFix.legendBackup', { value: '123456701' }), t('settings.dmrFix.keepBackupEmpty'), true],
    ] as const
  ).map(([what, text, detail, problem]): Row => ({ name: `settings: 9-digit DMR ID (${what})`, message: () => ({ text, detail }), problem })),
  { name: 'settings: DMR ID fix on air', message: () => ({ text: t('settings.dmrFix.onAir', { network: 'BrandMeister' }) }), problem: false },
  {
    name: 'settings: DMR ID fix applied',
    message: () => ({ text: t('settings.dmrFix.done', { station: '1234567', network: 'BrandMeister', login: '123456701' }) }),
    problem: false,
  },
  // GPS (System health): every gpsd connection problem (#284).
  ...(['silent', 'unreachable', 'closed', 'not_gpsd', 'refused'] as const).map(
    (state): Row => ({
      name: `gps: ${state}`,
      message: () =>
        gpsConnection({
          enabled: true,
          sky_card: false,
          precision: 'grid6',
          connection:
            state === 'silent'
              ? { state: 'silent', devices: 1, no_receiver: false, device_missing: false }
              : { state: 'error', error: state, devices: 0, no_receiver: false, device_missing: false },
        } as Gps),
      problem: true,
    }),
  ),
  // The error screen (ErrorBoundary.tsx): a page that failed to draw, and a
  // page chunk that didn't load even after one reload (#365).
  { name: 'error screen', message: () => ({ text: t('crash.title'), detail: t('crash.next') }), problem: true },
  {
    name: 'error screen: part of the page did not load',
    message: () => ({ text: t('crash.chunk.title'), detail: t('crash.chunk.next') }),
    problem: true,
  },
  // The Logs page (#28).
  { name: 'logs: unreachable', message: () => ({ text: t('logs.unreachable') }), problem: true },
  { name: 'logs: copy refused', message: () => ({ text: t('logs.copyFailed') }), problem: true },
  { name: 'logs: empty', message: () => ({ text: t('logs.empty') }), problem: false },
  { name: 'logs: no match', message: () => ({ text: t('logs.noMatch') }), problem: false },
  { name: 'logs: reconnecting', message: () => ({ text: t('logs.state.reconnecting') }), problem: false },
  // How a call ended: information about someone else's transmission.
  ...['lost', 'timeout', 'rejected', 'superseded'].map(
    (state): Row => ({
      name: `call ended: ${state}`,
      message: () => ({ text: callNote({ state } as never) ?? '' }),
      problem: false,
    }),
  ),
]

describe('user-facing messages are plain and say what to do next', () => {
  afterEach(() => vi.unstubAllGlobals())

  for (const row of ROWS) {
    const check = async () => {
      const msg = await row.message()
      expect(plainLanguageProblems(msg, { problem: row.problem }), JSON.stringify(msg)).toEqual([])
    }
    if (row.gap) {
      it.fails(`${row.name} (known gap ${row.gap})`, check)
    } else {
      it(row.name, check)
    }
  }
})
