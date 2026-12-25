// The help-text rule (#569, docs/ux.md → Help text): a static line under a
// field is at most 100 characters, an (i) tip at most 240 (English). Station
// and Modes follow UI criteria 12 and 13 exactly.
import { describe, expect, it } from 'vitest'
import { t } from '../i18n/index.ts'
import { HOSTFILE_ROWS } from './hostfiles/rows.ts'
import { PAGES, pageSpec, type FieldSpec, type Key, type PageSpec, type SectionSpec } from './pages.ts'

/** Lines and tips the page lists don't name: a network's password, by
 * network (`helpFor`, `tipFor`), and Security's own form. */
const OTHER_KEYS = [
  'settings.networks.passwordHelpBm',
  'settings.networks.passwordHelpTgif',
  'settings.networks.passwordTipBm',
  'settings.networks.passwordTipTgif',
  'settings.security.anonymousHelp',
  'settings.security.anonymousTip',
] as const

/** Every help line over 100 and tip over 240 characters, on every page:
 * since #571 no page is left out. */
function tooLong(pages: readonly PageSpec[], say: (k: Key) => string = t): string[] {
  const long: string[] = []
  for (const page of pages) {
    for (const s of page.sections) {
      const tip = 'list' in s ? undefined : s.tip
      if (tip && say(tip).length > 240) long.push(`${page.page} section ${tip}`)
      for (const f of 'list' in s ? s.list.fields : s.fields) {
        if (f.tip && say(f.tip).length > 240) long.push(`${page.page} ${f.path} tip`)
        if (f.help && say(f.help).length > 100) long.push(`${page.page} ${f.path} help`)
      }
    }
  }
  return long
}

describe('help text', () => {
  it('keeps static lines to 100 characters and tips to 240, on every page', () => {
    expect(tooLong(PAGES)).toEqual([])
    for (const k of OTHER_KEYS) expect(t(k).length, k).toBeLessThanOrEqual(/Tip/.test(k) ? 240 : 100)
  })

  it('reports a help line over 100 and a tip over 240', () => {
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
    expect(tooLong([page('ok', 100, 240)], say)).toEqual([])
    expect(tooLong([page('over', 101, 241)], say)).toEqual(['over section 241', 'over a tip', 'over a help', 'over b help'])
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

  it('names the GPIO hat port first and the stable USB name, with the UART note behind (i) (#738)', () => {
    const port = shown('radio', 'modem.port')
    expect(port.help).toBe('Usually /dev/ttyAMA0 for a GPIO hat, or /dev/serial/by-id/… for USB.')
    expect(port.help).not.toMatch(/ttyUSB/)
    expect(port.tip).toBe(
      '/dev/serial0 is another name for /dev/ttyAMA0. On a Pi 3, Pi 4 or Zero 2 W, the hat answers only once Bluetooth is moved off that port: see Host preparation.',
    )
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

describe('GPS (UI criterion 7, #570)', () => {
  it('has exactly the lines and tips of the criteria', () => {
    const [server] = pageSpec('gps')!.sections
    expect('intro' in server! && t(server.intro!)).toBe("Position and time from a gpsd server. The hotspot's clock is checked, never set.")
    expect(shown('gps', 'gps.host')).toEqual({ label: 'gpsd host', help: null, tip: null })
    expect(shown('gps', 'gps.device')).toMatchObject({ help: 'Only when gpsd serves several receivers. Empty uses any.', tip: null })
    expect(shown('gps', 'gps.sky_card')).toMatchObject({
      help: null,
      tip: 'A sky plot of the satellites in view, the fix and the clock offset. Each browser can still move, fold or hide it on its dashboard, with Edit layout.',
    })
    expect(shown('gps', 'gps.location_precision').help).toBe('Signed-in users always see it exactly.')
  })
})

describe('Host files → Talkgroup names (#615)', () => {
  it('has exactly the line and tip of the criteria, within 100 and 240 characters', () => {
    const tg = shown('hostfiles', 'hostfiles.talkgroups.enabled')
    expect(tg).toEqual({
      label: 'Download talkgroup names',
      help: 'Shows talkgroups by name. From BrandMeister weekly, if DMR uses BrandMeister or a layout-3 Nextion.',
      tip:
        "Shown next to the talkgroup number where the number is BrandMeister's own; " +
        'other networks keep the number alone. When off, the file already on the hotspot is still used.',
    })
    expect(tg.help!.length).toBeLessThanOrEqual(100)
    expect(tg.tip!.length).toBeLessThanOrEqual(240)
    // Unchanged: the heading (the list's row since #740) and the URL field (criterion 5).
    expect(t(HOSTFILE_ROWS.find((r) => r.id === 'talkgroups')!.name)).toBe('Talkgroup names')
    expect(shown('hostfiles', 'hostfiles.talkgroups.url')).toEqual({
      label: 'Download the talkgroup names from',
      help: null,
      tip: null,
    })
  })
})

describe('Network logins (#571, UI criteria 1 to 5)', () => {
  it('has exactly the lines and tips of the criteria', () => {
    const [dmr, ysf] = pageSpec('networks')!.sections
    expect('list' in dmr! && t(dmr.list.intro!)).toBe('In routing order: traffic goes to the first network that takes it.')
    expect(shown('networks', 'name')).toEqual({ label: 'Name', help: null, tip: null })
    expect(shown('networks', 'address')).toEqual({ label: 'Server', help: null, tip: "The master server, from your network's self-care page." })
    expect(shown('networks', 'options')).toEqual({
      label: 'Options',
      help: null,
      tip: 'For example static talkgroups, TS2=91. A password in it shows as [hidden] and is kept.',
    })
    expect(t('settings.networks.passwordHelpBm')).toBe('Your Hotspot Security password from BrandMeister SelfCare, not your SelfCare login.')
    expect(t('settings.networks.passwordHelpTgif')).toBe('The Hotspot Security Key from your TGIF account, not your account password.')
    expect(t('settings.networks.passwordHelp')).toBe("The hotspot password from your network's self-care page.")
    expect('list' in dmr! && t(dmr.list.entryNote!.text)).toBe("This network's rewrite rules are kept as they are.")
    expect('fields' in ysf! && t(ysf.fields[0]!.help!)).toBe("Search by name, ID or place, or type one that isn't listed.")
  })
})

describe('MQTT (#571, UI criterion 6)', () => {
  it('has exactly the lines and tips of the criteria', () => {
    expect(shown('mqtt', 'mqtt.mode')).toMatchObject({
      help: null,
      tip: "The hotspot's programs report to it, and the dashboard reads it. The built-in one needs no setup.",
    })
    expect(shown('mqtt', 'mqtt.topic_prefix')).toMatchObject({ help: null, tip: null })
    expect(fieldsOf('mqtt').find((f) => f.path === 'mqtt.topic_prefix')!.emptyDefault).toBe('settings.mqtt.topicPrefixNone')
    expect(shown('mqtt', 'mqtt.ca_file').help).toBe("A path inside the container. Empty uses the system's list.")
    expect(shown('mqtt', 'mqtt.tls').help).toBe('The radio programs always connect without encryption, so keep the server on a trusted network.')
  })
})

describe('Host files (#571, UI criterion 7)', () => {
  it('has the short source line with the rest behind (i), and the default as an empty source says it', () => {
    expect(shown('hostfiles', 'hostfiles.dmr_ids.enabled')).toEqual({
      label: 'Download the DMR ID database',
      help: 'From RadioID.net, once a day.',
      tip: 'Callsign, name and location of DMR callers. When off, a copy already downloaded is still used.',
    })
    for (const path of ['hostfiles.dmr_ids.url', 'hostfiles.talkgroups.url']) {
      expect(fieldsOf('hostfiles').find((f) => f.path === path)!.emptyDefault).toBe(true)
    }
  })
})

describe('Account → New password (#701, criterion 9)', () => {
  it('has the rules behind its (i), within 240 characters', () => {
    const tip = t('settings.account.newTip')
    expect(tip).toBe(
      "At least 12 characters. Up to 256 bytes, which is fewer characters in some scripts. No tabs or line breaks. A password manager's long random password is best.",
    )
    expect(tip.length).toBeLessThanOrEqual(240)
  })
})
