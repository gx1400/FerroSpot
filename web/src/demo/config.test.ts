import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_CONFIG, demoBandCheck, demoCheck, demoConfigResponse, demoKeyReport, demoPreview, DEMO_IDLE_BOUND_MS, resetDemoConfig, setDemoConfig } from './config.ts'
import { parseToml } from '../settings/toml.ts'
import { PERIOD_S, snapshotAt } from './scenario.ts'

const url = (path: string) => new URL(path, 'http://demo.example')
const busyAt = () => {
  for (let s = 0; s < PERIOD_S; s++) if (snapshotAt(s * 1000).last_heard.some((c) => c.state === 'start' && c.mode === 'DMR')) return s * 1000
  throw new Error('no call in the scenario')
}

beforeEach(resetDemoConfig)
afterEach(() => vi.useRealTimers())

describe('the demo config API', () => {
  it('shows the config with its password hidden, and the schema', async () => {
    const text = await (await demoConfigResponse('GET', url('/api/v1/config'), undefined))!.text()
    expect(text).toContain('callsign = "N0CALL"')
    expect(text).toContain('password = "********"')
    expect(text).not.toContain('demo-password')
    expect(text).toContain('latitude = 39.7817')
    const schema = await (await demoConfigResponse('GET', url('/api/v1/config/schema'), undefined))!.json()
    expect(schema.properties).toHaveProperty('station')
  })

  it('leaves other requests to the rest of the demo', async () => {
    expect(await demoConfigResponse('GET', url('/api/v1/config/status'), undefined)).toBeUndefined()
    expect(await demoConfigResponse('GET', url('/api/v1/health'), undefined)).toBeUndefined()
    expect(await demoConfigResponse('DELETE', url('/api/v1/config'), undefined)).toBeUndefined()
    expect(await demoConfigResponse('POST', url('/api/v1/config/other'), DEMO_CONFIG)).toBeUndefined()
  })

  it('checks a few settings in the words the server uses', async () => {
    const bad = await demoConfigResponse('POST', url('/api/v1/config/validate'), 'not = [toml')
    expect(bad!.status).toBe(422)
    expect((await bad!.json()).errors[0].kind).toBe('syntax')
    const doc = parseToml(DEMO_CONFIG)
    expect(demoCheck(doc)).toEqual([])
    const wrong = parseToml(DEMO_CONFIG.replace('N0CALL', 'n0call').replace('1234567', '0').replace('433800000', '0').replace('name = "BM"', 'name = ""').replace('demo.brandmeister.example', ''))
    expect(demoCheck(wrong).map((e) => e.path)).toEqual([
      'station.callsign',
      'station.dmr_id',
      'rf.tx_frequency_hz',
      'dmr.networks[0].name',
      'dmr.networks[0].address',
    ])
    expect(demoCheck({}).map((e) => e.path)).toEqual(['station.callsign', 'station.dmr_id', 'rf.rx_frequency_hz', 'rf.tx_frequency_hz'])
    expect(demoCheck(parseToml(DEMO_CONFIG.replace('color_code = 1', 'color_code = 15')))).toEqual([])
    expect(demoCheck(parseToml(DEMO_CONFIG.replace('color_code = 1', 'color_code = 16')))).toEqual([
      { path: 'dmr.color_code', kind: 'out_of_range', message: 'must be between 0 and 15', hint: 'Change `color_code`: it must be between 0 and 15.' },
    ])
    // A Nextion backlight is 0 to 100 %, an OLED's contrast a byte (#570).
    const display = (t: string) => demoCheck(parseToml(`${DEMO_CONFIG}\n[display]\n${t}\n`)).map((e) => e.path)
    expect(display('type = "nextion"\nbrightness = 100\nidle_brightness = 0')).toEqual([])
    expect(display('type = "nextion"\nbrightness = 101\nidle_brightness = 255')).toEqual(['display.brightness', 'display.idle_brightness'])
    expect(display('type = "oled"\nbrightness = 255')).toEqual([])
    const ok = await demoConfigResponse('POST', url('/api/v1/config/validate'), DEMO_CONFIG.replace(/password = .*/, 'password = "********"'))
    expect(await ok!.json()).toEqual({ valid: true, errors: [], warnings: [] })
  })

  it('runs the band check as the server does (#172)', () => {
    const doc = (rf: string, duplex = true) => parseToml(DEMO_CONFIG.replace('duplex = true', `duplex = ${duplex}`).replace(/\[rf\][^[]*/, `[rf]\n${rf}\n\n`))
    const paths = (rf: string, duplex = true) => demoBandCheck(doc(rf, duplex)).map((e) => e.path)
    expect(paths('rx_frequency_hz = 438800000\ntx_frequency_hz = 433800000\nregion = "itu2"')).toEqual([])
    expect(paths('rx_frequency_hz = 438800000\ntx_frequency_hz = 433800000\nregion = "itu2"', false)).toEqual(['rf.tx_frequency_hz'])
    expect(paths('rx_frequency_hz = 470000000\ntx_frequency_hz = 470000000\nregion = "itu2"')).toEqual(['rf.tx_frequency_hz', 'rf.rx_frequency_hz'])
    expect(paths('rx_frequency_hz = 438800000\ntx_frequency_hz = 146520000\nregion = "itu2"')).toEqual(['rf.rx_frequency_hz'])
    expect(paths('rx_frequency_hz = 470000000\ntx_frequency_hz = 470000000\nregion = "itu2"\nband_check = "override"')).toEqual([])
    expect(paths('rx_frequency_hz = 470000000\ntx_frequency_hz = 470000000')).toEqual([])
    expect(paths('rx_frequency_hz = 438800000\ntx_frequency_hz = 433800000\nregion = "itu2"\noffset = "standard"')).toEqual([])
    expect(paths('rx_frequency_hz = 438900000\ntx_frequency_hz = 433800000\nregion = "itu2"\noffset = "standard"')).toEqual(['rf.rx_frequency_hz'])
    expect(paths('rx_frequency_hz = 438800000\ntx_frequency_hz = 433800000\nregion = "itu3"\noffset = "standard"')).toEqual(['rf.offset'])
  })

  it('previews the changes, secrets hidden, with the restarts and calls on air', () => {
    const doc = parseToml(
      DEMO_CONFIG.replace('demo-password', 'other')
        .replace('color_code = 1', 'color_code = 2')
        .replace('startup = "DEMO-REFLECTOR"', '')
        .replace('[ysf]', '[mqtt]\nmode = "embedded"\n\n[hostfiles.dmr_ids]\nenabled = false\n\n[ysf]'),
    )
    const p = demoPreview(doc, busyAt())
    expect(p.changes).toEqual([
      { path: 'dmr.color_code', kind: 'changed', old: 1, new: 2, secret: false },
      { path: 'dmr.networks[0].password', kind: 'changed', old: null, new: null, secret: true },
      { path: 'hostfiles.dmr_ids.enabled', kind: 'added', old: null, new: false, secret: false },
      { path: 'mqtt.mode', kind: 'added', old: null, new: 'embedded', secret: false },
      { path: 'ysf.startup', kind: 'removed', old: 'DEMO-REFLECTOR', new: null, secret: false },
    ])
    expect(p.restarts).toEqual(['mosquitto', 'mmdvm-host', 'dmrgateway', 'ysfgateway'])
    expect(p.busy).toContain('DMR')
    const station = demoPreview(parseToml(DEMO_CONFIG.replace('N0CALL', 'N0RC').replace('/dev/ttyAMA0', '/dev/ttyUSB0')), 0)
    expect(station.restarts).toEqual(['mmdvm-host', 'dmrgateway', 'ysfgateway'])
    const ysfOnly = demoPreview(parseToml(DEMO_CONFIG.replace('DEMO-REFLECTOR', 'US-KCWide')), 0)
    expect(ysfOnly.restarts).toEqual(['mmdvm-host', 'ysfgateway'])
    // The screen (#348): only MMDVM-Display restarts.
    expect(demoPreview(parseToml(DEMO_CONFIG.replace('[ysf]', '[display]\ntype = "oled"\n\n[ysf]')), 0).restarts).toEqual(['mmdvm-display'])
    // Your own M17 reflectors (#740): m17-gateway alone, and only where the
    // config runs it (M17 on, on an SX1255), as `m17_own_hosts_file` has it.
    const own = '\n[hostfiles.own]\nm17 = ["M17-ABC m17.example.org 17000"]\n'
    expect(demoPreview(parseToml(DEMO_CONFIG + own), 0).restarts).toEqual([])
    expect(demoPreview(parseToml(`${DEMO_CONFIG}\n[m17]\nenabled = true\n${own}`), 0).restarts).toEqual([])
    const m17 = `${DEMO_CONFIG.replace('kind = "serial"', 'kind = "sx1255"')}\n[m17]\nenabled = true\n`
    setDemoConfig(m17)
    const p17 = demoPreview(parseToml(m17 + own), busyAt())
    expect(p17.restarts).toEqual(['m17-gateway'])
    // It carries M17 (serviceModes.ts): the scenario's DMR call isn't in its way.
    expect(p17.busy).toEqual([])
    resetDemoConfig()
  })

  it('applies, keeping the saved password behind the placeholder', async () => {
    const sent = DEMO_CONFIG.replace('demo-password', '********').replace('N0CALL', 'N0RC')
    const r = await demoConfigResponse('PUT', url('/api/v1/config'), sent)
    expect(await r!.json()).toMatchObject({ applied: true, report: { config_changed: true, restart_errors: [] } })
    const text = await (await demoConfigResponse('GET', url('/api/v1/config'), undefined))!.text()
    expect(text).toContain('N0RC')
    // The password stayed: a preview of the same text with it changes nothing.
    expect(demoPreview(parseToml(DEMO_CONFIG.replace('N0CALL', 'N0RC')), 0).changes).toEqual([])
    // A renamed network doesn't keep it.
    const renamed = await demoConfigResponse('POST', url('/api/v1/config/preview'), sent.replace('name = "BM"', 'name = "BM2"'))
    expect((await renamed!.json()).changes.map((c: { path: string }) => c.path)).toContain('dmr.networks[0].password')
  })

  it('keeps a BrandMeister API key write-only, and says the check found it works (#508)', async () => {
    expect(demoKeyReport()).toEqual({ network: 'BM', status: 'not_set', checked_at: null })
    const sent = DEMO_CONFIG.replace('demo-password', '********').replace('id = 123456701', 'api_key = "fake-demo-key"\nid = 123456701')
    await demoConfigResponse('PUT', url('/api/v1/config'), sent)
    const text = await (await demoConfigResponse('GET', url('/api/v1/config'), undefined))!.text()
    expect(text).toContain('api_key = "********"')
    expect(text).not.toContain('fake-demo-key')
    expect(demoKeyReport()).toMatchObject({ network: 'BM', status: 'valid' })
    // The placeholder keeps it; the preview never says it.
    const kept = await demoConfigResponse('POST', url('/api/v1/config/preview'), text)
    expect((await kept!.json()).changes).toEqual([])
    const removed = await demoConfigResponse('POST', url('/api/v1/config/preview'), text.replace('api_key = "********"\n', ''))
    expect(await removed!.json()).toMatchObject({ changes: [{ path: 'dmr.networks[0].api_key', kind: 'removed', old: null, new: null, secret: true }] })
    // Only the first enabled BrandMeister network, while DMR is on, is checked.
    setDemoConfig(DEMO_CONFIG.replace('name = "BM"', 'name = "BM"\nenabled = false'))
    expect(demoKeyReport()).toBeUndefined()
    setDemoConfig(DEMO_CONFIG.replace('[dmr]\nenabled = true', '[dmr]\nenabled = false'))
    expect(demoKeyReport()).toBeUndefined()
    setDemoConfig(DEMO_CONFIG.replace('name = "BM"', 'name = 7'))
    expect(demoKeyReport()).toBeUndefined()
  })

  it('waits for the call to end with ?when=idle, and gives up after a bound', async () => {
    vi.useFakeTimers()
    let now = busyAt()
    const sent = DEMO_CONFIG.replace('color_code = 1', 'color_code = 5')
    const late = demoConfigResponse('PUT', url('/api/v1/config?when=idle'), sent, () => now)
    await vi.advanceTimersByTimeAsync(1000)
    now = 0 // nobody on air at the loop's start
    while (demoPreview(parseToml(sent), now).busy.length) now += 1000
    await vi.advanceTimersByTimeAsync(1000)
    expect(await (await late)!.json()).toMatchObject({ applied: true, waited: true })

    now = busyAt()
    const never = demoConfigResponse('PUT', url('/api/v1/config?when=idle'), sent.replace('color_code = 5', 'color_code = 6'), () => now)
    await vi.advanceTimersByTimeAsync(DEMO_IDLE_BOUND_MS + 1000)
    const r = (await never)!
    expect(r.status).toBe(409)
    expect((await r.json()).busy).toContain('DMR')

    const ctrl = new AbortController()
    const stopped = demoConfigResponse('PUT', url('/api/v1/config?when=idle'), sent.replace('color_code = 5', 'color_code = 7'), () => now, ctrl.signal)
    ctrl.abort()
    const caught = stopped.catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await caught).toBeInstanceOf(DOMException)

    const quick = await demoConfigResponse('PUT', url('/api/v1/config?when=now'), sent, () => now)
    expect(await quick!.json()).toMatchObject({ applied: true, waited: false })
  })
})
