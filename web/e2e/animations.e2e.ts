// The shared wait for animations (#951): before axe or a screenshot, every
// test waits with `animationsDone`, never its own `getAnimations()` copy.
// Here on a blank page, so nothing else is animating.
import { expect, test } from '@playwright/test'
import { animationsDone } from './lib/browser.ts'
import { issue } from './targets.ts'

test('animationsDone waits for finite animations and leaves endless ones running', { annotation: issue(951) }, async ({ page }) => {
  await page.setContent('<div id="pulse">on air</div><div id="sheet">sheet</div><div id="gone">gone</div>')
  await page.evaluate(() => {
    const el = (id: string) => document.getElementById(id)!
    // The on-air pulse: never finishes.
    el('pulse').animate([{ opacity: 1 }, { opacity: 0.4 }], { duration: 400, iterations: Infinity })
    // A sheet fading in: finishes after 600 ms.
    el('sheet').animate([{ opacity: 0 }, { opacity: 1 }], { duration: 600 })
    // Cancelled before it ends: its `finished` rejects.
    el('gone').animate([{ opacity: 0 }, { opacity: 1 }], { duration: 60_000 }).cancel()
  })

  const started = Date.now()
  await animationsDone(page)
  // It returned, so the endless one didn't hold it and the cancelled one
  // didn't throw. Well under the test's timeout, too.
  expect(Date.now() - started).toBeLessThan(5_000)

  const states = await page.evaluate(() =>
    Object.fromEntries(document.getAnimations().map((a) => [(a.effect as KeyframeEffect).target!.id, a.playState])),
  )
  // The finite one had ended; the endless one still runs.
  expect(states).toEqual({ pulse: 'running' })
  expect(await page.evaluate(() => getComputedStyle(document.getElementById('sheet')!).opacity)).toBe('1')
})
