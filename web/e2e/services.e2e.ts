// The Services card's run state comes over the live stream (#146, decision
// 44): the `snapshot` and each `service` event carry it, so while the stream
// is up the page doesn't ask `GET /api/v1/services` again and again (it
// used to, every 3 s). Only a stream that fails and reopens lets the REST
// fallback ask, once per failure.
import { expect, test, type Page } from '@playwright/test'
import { issue, TARGETS } from './targets.ts'

/** Requests whose path ends in `suffix`, counted as they are made. */
function countRequests(page: Page, suffix: string): () => number {
  let n = 0
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.endsWith(suffix)) n++
  })
  return () => n
}

/** Longer than two of the old 3 s polls, with room to spare. */
const WINDOW_MS = 8_000

test('the Services card follows the live stream without polling', { annotation: issue(146) }, async ({ page }) => {
  const services = countRequests(page, '/api/v1/services')
  const streams = countRequests(page, '/api/v1/stream')
  await page.goto(`${TARGETS.sim}/`)
  await expect(page.getByTestId('feed')).toContainText('Live', { timeout: 30_000 })
  // The supervisor's run state is on the card ("N/M running", not the
  // feed's "reporting"), so it has arrived.
  const card = page.getByRole('region', { name: 'Services' })
  await expect(card).toContainText(/\d+\/\d+ running/, { timeout: 30_000 })

  const asked = services()
  const opened = streams()
  // A measuring window, not a wait for something to happen.
  await page.waitForTimeout(WINDOW_MS)
  await expect(card).toContainText(/\d+\/\d+ running/)
  // Each reopen of the stream may ask once (the stream was down meanwhile);
  // with the stream up throughout, nothing is asked at all.
  const reopened = streams() - opened
  expect(services() - asked, `the run state was asked for during ${WINDOW_MS} ms`).toBeLessThanOrEqual(reopened)
})
