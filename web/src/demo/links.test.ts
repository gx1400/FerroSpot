// The demo's simulated link control (#241).
import { afterEach, describe, expect, it } from 'vitest'
import { snapshotAt } from './scenario.ts'
import { DEMO_LINK_DELAY_MS, demoLinksResponse, resetDemoLinks, withDemoLinks } from './links.ts'

afterEach(() => resetDemoLinks())

/** A moment of the scenario with no call on air. */
const quiet = (() => {
  for (let t = Date.parse('2026-12-20T20:00:00Z'); ; t += 1000) {
    if (!snapshotAt(t).last_heard.some((c) => c.state === 'start')) return t
  }
})()
const onAir = (mode: string) => {
  for (let t = quiet; ; t += 1000) {
    if (snapshotAt(t).last_heard.some((c) => c.state === 'start' && c.mode === mode)) return t
  }
}

const post = (mode: string, body: unknown, now = quiet) =>
  demoLinksResponse('POST', `/api/v1/links/${mode}`, now, typeof body === 'string' ? body : JSON.stringify(body))!

describe('demo link control', () => {
  it('links YSF a moment later and unlinks again', async () => {
    let r = post('ysf', { action: 'link', target: 'us-kcwide' })
    expect(r.status).toBe(202)
    expect((await r.json()).sent).toEqual(['LinkYSF 32453'])
    expect(withDemoLinks(snapshotAt(quiet), quiet).ysf_link).toBe(snapshotAt(quiet).ysf_link)
    const later = quiet + DEMO_LINK_DELAY_MS
    expect(withDemoLinks(snapshotAt(later), later)).toMatchObject({ ysf_link: 'US-KCWide', ysf_gateway: { protocol: 'ysf' } })
    r = post('ysf', { action: 'link', target: 'FCS00290' })
    expect((await r.json()).sent).toEqual(['LinkFCS 00290'])
    expect(withDemoLinks(snapshotAt(later), later).ysf_gateway?.protocol).toBe('fcs')
    post('ysf', { action: 'unlink' })
    const s = withDemoLinks(snapshotAt(later), later)
    expect(s.ysf_link).toBeUndefined()
    expect(s.ysf_gateway?.action).toBe('unlinked')
    expect(post('ysf', { action: 'link', target: 'nowhere' }).status).toBe(422)
    expect(post('ysf', { action: 'link' }).status).toBe(422)
  })

  it('switches DMR slot 2 and lists the providers', async () => {
    expect((await post('dmr', { action: 'link', target: '91' }).json()).sent).toEqual(['DynTG 2 91'])
    const list = await demoLinksResponse('GET', '/api/v1/links', quiet)!.json()
    expect(list.providers.map((p: { mode: string }) => p.mode)).toEqual(['ysf', 'dmr', 'dstar'])
    // The demo's BrandMeister network has no API key yet (#508).
    expect(list.providers[1].capabilities.targets.api_key).toEqual({ network: 'BM', status: 'not_set', checked_at: null })
    expect(list.providers[1].state.selected).toEqual({ 2: 91 })
    expect((await post('dmr', { action: 'unlink', slot: 2 }).json()).sent).toEqual(['DynTG 2 4000'])
    expect(post('dmr', { action: 'link', slot: 1, target: '91' }).status).toBe(422)
    expect(post('dmr', { action: 'link', target: '4000' }).status).toBe(422)
    expect(post('dmr', { action: 'link', target: 'x' }).status).toBe(422)
  })

  it('refuses what a hotspot refuses', () => {
    expect(post('m17', { action: 'unlink' }).status).toBe(404)
    expect(post('ysf', 'not json').status).toBe(400)
    expect(post('ysf', { action: 'jump' }).status).toBe(400)
    expect(post('ysf', { action: 'unlink' }, onAir('YSF')).status).toBe(409)
    expect(post('ysf', { action: 'unlink', confirm: true }, onAir('YSF')).status).toBe(202)
    expect(demoLinksResponse('GET', '/api/v1/other', quiet)).toBeUndefined()
    expect(demoLinksResponse('PUT', '/api/v1/links/ysf', quiet)).toBeUndefined()
  })
})
