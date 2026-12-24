// The help-text rule (#569, docs/ux.md → Help text): a static line under a
// field is at most 100 characters, an (i) tip at most 240 (English). Station
// and Modes follow UI criteria 12 and 13 exactly.
import { describe, expect, it } from 'vitest'
import { t } from '../i18n/index.ts'
import { PAGES, pageSpec, type FieldSpec, type Key, type PageSpec, type SectionSpec } from './pages.ts'

/** Pages not converted yet: #571 (Network logins, MQTT, Host files)
 * empties this list. */
const NOT_CONVERTED: readonly string[] = ['networks', 'mqtt', 'hostfiles']

/** Every help line over 100 and tip over 240 characters; the help lines of
 * pages in `skip` are not checked yet, their tips are. */
function tooLong(pages: readonly PageSpec[], skip: readonly string[], say: (k: Key) => string = t): string[] {
  const long: string[] = []
  for (const page of pages) {
    for (const s of page.sections) {
      const tip = 'list' in s ? undefined : s.tip
      if (tip && say(tip).length > 240) long.push(`${page.page} section ${tip}`)
      for (const f of 'list' in s ? s.list.fields : s.fields) {
        if (f.tip && say(f.tip).length > 240) long.push(`${page.page} ${f.path} tip`)
        if (!skip.includes(page.page) && f.help && say(f.help).length > 100) long.push(`${page.page} ${f.path} help`)
      }
    }
  }
  return long
}

describe('help text', () => {
  it('lists only real pages as not converted, and never a converted one', () => {
    const pages = PAGES.map((p) => p.page)
    for (const p of NOT_CONVERTED) expect(pages).toContain(p)
    for (const p of ['station', 'modes', 'radio', 'screen', 'gps']) expect(NOT_CONVERTED).not.toContain(p)
  })

  it('keeps static lines to 100 characters and tips to 240', () => {
    expect(tooLong(PAGES, NOT_CONVERTED)).toEqual([])
  })

  it('reports a help line over 100 and a tip over 240, and skips only the help of a listed page', () => {
    // A made-up key says as many characters as its number.
    const k = (n: number) => String(n) as Key
    const say = (key: Key) => 'x'.repeat(Number(key))
    const page = (name: string, help: number, tip: number): PageSpec => ({
      page: name,
      sections: [
        { tip: k(tip), fields: [{ path: 'a', label: k(1), help: k(help), tip: k(tip) }] },
        { list: { path: 'l', title: k(1), fields: [{ path: 'b', label: k(1), help: k(help) }] } } as PageSpec['sections'][number],
      ],
    })
    expect(tooLong([page('ok', 100, 240)], [], say)).toEqual([])
    expect(tooLong([page('over', 101, 241)], [], say)).toEqual(['over section 241', 'over a tip', 'over a help', 'over b help'])
    expect(tooLong([page('skipped', 101, 241)], ['skipped'], say)).toEqual(['skipped section 241', 'skipped a tip'])
  })
})

const fieldsOf = (page: string): FieldSpec[] =>
  pageSpec(page)!.sections.flatMap((s) => ('list' in s ? s.list.fields : s.fields))

/** What a field shows: its static line and its (i) text, `null` for none. */
const shown = (page: string, path: string) => {
  const f = fieldsOf(page).find((x) => x.path === path)!
  const words = (k: Key | undefined) => (k ? t(k) : null)
  return { label: t(f.label), help: words(f.help), tip: words(f.tip) }
}

describe('Station (UI criterion 12)', () => {
  it('has exactly the lines and tips of the criteria', () => {
    expect(shown('station', 'station.callsign')).toEqual({ label: 'Callsign', help: null, tip: null })
    // #622 (fs-ux's line 2): the help line went behind the (i).
    expect(shown('station', 'station.dmr_id')).toEqual({
      label: 'DMR ID',
      help: null,
      tip: "Your 7-digit ID from RadioID.net (6 digits for a repeater). Each network in Network logins adds this hotspot's suffix to it.",
    })
    expect(shown('station', 'station.description')).toEqual({
      label: 'Description',
      help: null,
      tip: 'Networks show this with your station. At most 64 characters.',
    })
    expect(shown('station', 'station.url')).toEqual({
      label: 'Web page',
      help: null,
      tip: 'Networks show this link with your station, for example your QRZ.com page.',
    })
    expect(shown('station', 'station.location')).toEqual({
      label: 'Location',
      help: null,
      tip: 'The town or grid square networks show, for example Springfield, IL.',
    })
    expect(shown('station', 'station.latitude')).toEqual({ label: 'Latitude', help: 'North is positive, e.g. 39.78.', tip: null })
    expect(shown('station', 'station.longitude')).toEqual({ label: 'Longitude', help: 'East is positive, e.g. -89.65.', tip: null })
    expect(shown('station', 'station.height_m')).toEqual({ label: 'Antenna height above ground', help: null, tip: null })
    expect(shown('station', 'station.cw_id.callsign')).toEqual({
      label: 'Callsign to send',
      help: 'Empty sends the station callsign.',
      tip: 'Add a suffix if you need one, for example N0CALL/P.',
    })
    expect(shown('station', 'web.lookup')).toEqual({
      label: 'Default lookup site',
      help: null,
      tip: "For visitors who aren't signed in, and for every browser that hasn't picked its own in Display settings. A browser's own choice wins.",
    })
    const [, position] = pageSpec('station')!.sections
    expect('intro' in position! && t(position.intro!)).toBe('Networks and maps show these publicly. Round them to hide your exact address.')
  })
})

describe('Modes (UI criterion 13)', () => {
  it('has exactly the lines and tips of the criteria', () => {
    expect(shown('modes', 'dmr.color_code')).toEqual({ label: 'Colour code', help: "Must match your radio's channel.", tip: null })
    expect(shown('modes', 'dmr.beacons.mode')).toEqual({
      label: 'Roaming beacons',
      help: null,
      tip: 'Short idle transmissions that let roaming radios find the hotspot.',
    })
    expect(shown('modes', 'ysf.suffix')).toEqual({ label: 'Callsign suffix', help: 'RPT or ND, as your reflector expects.', tip: null })
    expect(shown('modes', 'ysf.inactivity_timeout_min')).toEqual({
      label: 'Unlink after',
      help: '0 never unlinks.',
      tip: 'Minutes without traffic before the reflector is unlinked.',
    })
    expect(shown('modes', 'ysf.options')).toEqual({
      label: 'DG-ID bookings',
      help: null,
      tip: 'Sent to the reflector, for example 20;21;. Leave empty if your reflector needs none.',
    })
  })
})

const sectionOf = (page: string, title: Key) => pageSpec(page)!.sections.find((s) => !('list' in s) && s.title === title) as SectionSpec

describe('Radio (UI criteria 1 to 5, #570)', () => {
  it('says the calibration intro once, with the procedure behind How to calibrate', () => {
    const cal = sectionOf('radio', 'settings.radio.calibrationTitle')
    expect(t(cal.intro!)).toBe("Corrects the radio's crystal. Most hotspots need 0.")
    expect(t(cal.details!.summary)).toBe('How to calibrate')
    const procedure = cal.details!.paragraphs.map((k) => t(k)).join(' ')
    expect(procedure).toMatch(/try -100 first; if it gets worse, try \+100/)
    expect(procedure).toMatch(/MMDVMCal/)
    for (const path of ['modem.rx_offset_hz', 'modem.tx_offset_hz', 'modem.frequency_correction_hz']) {
      expect(shown('radio', path)).toMatchObject({ help: null, tip: null })
    }
  })

  it('keeps the port help', () => {
    expect(shown('radio', 'modem.port').help).toBe('For example /dev/ttyAMA0 for a hat, or /dev/serial/by-id/… for USB.')
  })

  it('has the duplex, region and band-check words of the criteria', () => {
    expect(t('settings.freq.duplexOn')).toBe('Separate receive and transmit frequencies. Needs a duplex board.')
    expect(t('settings.freq.duplexOff')).toBe('One frequency for receive and transmit.')
    expect(t('settings.freq.regionTip')).toBe("Where the hotspot is. The band check and the standard offsets follow this region's band plan.")
    expect(t('settings.freq.checkOn', { region: 'ITU Region 1' })).toBe('Both frequencies must be in an amateur band of ITU Region 1.')
  })
})

describe('Screen (UI criterion 6, #570)', () => {
  it('has exactly the lines and tips of the criteria', () => {
    expect(shown('screen', 'display.brightness')).toMatchObject({ help: "0 keeps the screen's own.", tip: null })
    expect(shown('screen', 'display.idle_brightness')).toEqual({ label: 'Backlight while idle', help: null, tip: null })
    expect(shown('screen', 'display.rotate')).toEqual({ label: 'Upside down', help: null, tip: null })
    expect(shown('screen', 'display.sleep_when_idle')).toMatchObject({ help: '0 never sleeps.', tip: null })
    expect(shown('screen', 'display.screen_layout')).toMatchObject({
      help: null,
      tip: 'The WPSD screens need ON7LDS DIY for the IP address, CPU temperature and frequencies.',
    })
    expect(shown('screen', 'display.logo_screensaver')).toMatchObject({ help: null, tip: 'With scrolling on, this spares the OLED from burn-in.' })
    // Both brightness fields (OLED contrast, Nextion backlight %) share the path.
    const percent = fieldsOf('screen').filter((f) => f.unit === 'settings.unit.percent')
    expect(percent).toHaveLength(2)
    for (const f of percent) expect(f.help).toBeUndefined()
  })
})

describe('APRS (#236: one opt-in section, short static lines)', () => {
  it('shows only the switch until APRS-IS is on, and the SSID only with the beacon', () => {
    const spec = pageSpec('aprs')!
    expect(spec.sections).toHaveLength(1)
    const [section] = spec.sections
    const fields = 'fields' in section! ? section.fields : []
    const visible = (doc: Parameters<NonNullable<(typeof fields)[number]['when']>>[0]) => fields.filter((f) => !f.when || f.when(doc)).map((f) => f.path)
    expect(visible({})).toEqual(['aprs.enabled'])
    expect(visible({ aprs: { enabled: true } })).toEqual(['aprs.enabled', 'aprs.passcode', 'aprs.beacon.enabled', 'aprs.server', 'aprs.port'])
    expect(visible({ aprs: { enabled: true, beacon: { enabled: true } } })).toContain('aprs.beacon.ssid')
    expect(visible({ aprs: { enabled: false, beacon: { enabled: true } } })).toEqual(['aprs.enabled'])
  })

  it('says that APRS-IS is public, and keeps the beacon details behind the (i)', () => {
    const [section] = pageSpec('aprs')!.sections
    expect('intro' in section! && t(section.intro!)).toBe('APRS-IS is public, and sites such as aprs.fi keep what it carries.')
    expect(shown('aprs', 'aprs.passcode')).toEqual({ label: 'Passcode', help: 'The APRS-IS passcode for your callsign. Without one, nothing is sent.', tip: null })
    expect(shown('aprs', 'aprs.beacon.enabled')).toEqual({
      label: 'Send a station beacon',
      help: null,
      tip: "This hotspot's position, frequency, offset and modes, every 30 minutes. The position is only as exact as Position shown to visitors (Settings → GPS) allows.",
    })
    expect(shown('aprs', 'aprs.beacon.ssid').help).toBe('10 sends as your callsign with -10. Empty sends the callsign alone.')
  })
})

describe('GPS (UI criterion 7, #570)', () => {
  it('has exactly the lines and tips of the criteria', () => {
    const [server] = pageSpec('gps')!.sections
    expect('intro' in server! && t(server.intro!)).toBe("Position and time from a gpsd server. The hotspot's clock is checked, never set.")
    expect(shown('gps', 'gps.host')).toEqual({ label: 'gpsd host', help: null, tip: null })
    expect(shown('gps', 'gps.device')).toMatchObject({ help: 'Only when gpsd serves several receivers. Empty uses any.', tip: null })
    expect(shown('gps', 'gps.sky_card')).toMatchObject({
      help: null,
      tip: 'A sky plot of the satellites in view, the fix and the clock offset. Each browser can still fold or hide it in its display settings.',
    })
    expect(shown('gps', 'gps.location_precision').help).toBe('Signed-in users always see it exactly.')
  })
})
