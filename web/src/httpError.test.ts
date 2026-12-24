// Every way a request can fail, in words (#108): one row per status, the
// server's reason when it is fit to show, and what goes to the console.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { httpErrorMessage, noAnswer, requestFailed, serverReason } from './httpError.ts'
import { plainLanguageProblems } from './plain-language.ts'

afterEach(() => vi.restoreAllMocks())

describe('httpErrorMessage', () => {
  it.each([
    [400, /^The hotspot refused the request\. Reload the page/],
    [401, /^The hotspot refused the request\./],
    [403, /^This needs another account\. Sign in/],
    [404, /^The hotspot doesn't offer this yet\. Update FerroSpot/],
    [409, /^Something changed on the hotspot in the meantime\. Reload/],
    [413, /^That is more than the hotspot accepts in one go\. Remove some of it/],
    [422, /^The hotspot refused the request\./],
    [429, /^Too many requests in a short time\. Wait a minute/],
    [500, /^The hotspot ran into a problem answering\. Try again in a minute/],
    [502, /^The hotspot ran into a problem answering\. Try again in a minute/],
    [503, /^The hotspot is starting up or shutting down\. Wait a minute/],
  ])('%i without a reason', (status, text) => {
    const msg = httpErrorMessage(status)
    expect(msg).toMatch(text)
    expect(plainLanguageProblems({ text: msg }, { problem: true })).toEqual([])
  })

  it('points a signed-in user at the log for a server fault', () => {
    expect(httpErrorMessage(500, { logs: true })).toBe(
      'The hotspot ran into a problem answering. Open System → Logs to see why, then try again.',
    )
    // Busy is busy, whoever asks.
    expect(httpErrorMessage(503, { logs: true })).toMatch(/^The hotspot is starting up/)
  })

  it("shows the server's sentence when it already says what to do", () => {
    const full = 'Too many changes are already waiting for a call to end. Try again later.'
    expect(httpErrorMessage(503, { reply: { error: full } })).toBe(full)
    // The sign-in page's busy answer (#564), not "starting up".
    const busy = 'The hotspot is busy with other sign-ins. Try again in a few seconds.'
    expect(httpErrorMessage(503, { reply: { error: busy } })).toBe(busy)
    expect(httpErrorMessage(500, { reply: { message: full } })).toBe(full)
  })

  it("adds a next step to the server's plain reason", () => {
    const reply = { error: 'The password must be at least 12 characters long.' }
    expect(httpErrorMessage(422, { reply })).toBe(
      'The password must be at least 12 characters long. Correct it, then try again.',
    )
    expect(httpErrorMessage(400, { reply })).toMatch(/Correct it, then try again\.$/)
    expect(httpErrorMessage(403, { reply: { error: 'Only an admin can set the default layout.' } })).toBe(
      'Only an admin can set the default layout. Reload the page, then try again.',
    )
    expect(httpErrorMessage(409, { reply: { error: 'This account has no layout file.' } })).toMatch(
      /Reload the page, then try again\.$/,
    )
    // A reason on a status without its own step falls back to the status.
    expect(httpErrorMessage(500, { reply })).toMatch(/^The hotspot ran into a problem/)
  })

  it.each([
    ['developer text', 'internal server error'],
    ['lower case with a hint', 'failed to write configuration; see server logs'],
    ['a path', 'The config file has mistakes. See /api/v1/config/status.'],
    ['a security token', 'Missing or wrong CSRF token.'],
    ['a status code', 'Upstream answered HTTP 502.'],
    ['a dump', `A${'x'.repeat(400)}.`],
  ])('keeps %s off the page', (_, error) => {
    for (const status of [400, 403, 409, 422, 500]) {
      expect(httpErrorMessage(status, { reply: { error } })).not.toContain(error)
    }
  })
})

describe('requestFailed', () => {
  it('logs the path, status and reason for whoever opens the console', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(requestFailed('/api/v1/x', 500, { reply: { error: 'internal server error' } })).toMatch(/^The hotspot ran/)
    expect(warn).toHaveBeenCalledWith('/api/v1/x: HTTP 500: internal server error')
    requestFailed('/api/v1/x', 404)
    expect(warn).toHaveBeenLastCalledWith('/api/v1/x: HTTP 404')
  })
})

describe('serverReason', () => {
  it('reads error, then message, trimmed', () => {
    expect(serverReason({ error: ' Nope. ', message: 'x' })).toBe('Nope.')
    expect(serverReason({ message: 'Hm.' })).toBe('Hm.')
    expect(serverReason({ error: 3 })).toBeUndefined()
    expect(serverReason({ error: '  ' })).toBeUndefined()
    expect(serverReason('text')).toBeUndefined()
    expect(serverReason(null)).toBeUndefined()
  })
})

it('says what to do when nothing answered', () => {
  expect(plainLanguageProblems({ text: noAnswer() }, { problem: true })).toEqual([])
})
