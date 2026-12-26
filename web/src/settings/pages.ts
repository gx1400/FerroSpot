// The settings pages (#125's page list, docs/ux.md "Settings sub-pages"):
// which settings each task-oriented page shows, in what order, with their
// words. What each setting *is* (type, range, choices, secret, default)
// comes from the JSON Schema (schema.ts), never from here, so this file only
// groups and names. A setting the current variant doesn't have (the port of
// a `null` modem) is left out by itself.
//
// Extension point (#172): a section with `render` draws its own component
// instead of the generic fields, with the same props the generic one gets
// (`SectionProps` in Fields.tsx). The Radio page's frequency section is the
// one #172 replaced with the duplex switch and band check.
//
// Mode sections (#355): a section or list with `mode` belongs to that mode
// (DMR networks, the YSF reflector) and is shown only while the mode is on in
// the draft, so ticking YSF in Modes brings its section back at once. Hiding
// never touches the values: the TOML keeps them, and turning the mode on
// again shows them as they were. A page made only of mode sections leaves
// the settings list while none of its modes is on.
import type { ComponentType } from 'react'
import type { MessageKey } from '../i18n/index.ts'
import type { Messages } from '../i18n/keys.gen.ts'
import type { Scale } from './model.ts'
import { isTable, type Doc } from './toml.ts'
import GpsTest from '../gps/GpsTest.tsx'
import HostfilesCredit from './HostfilesCredit.tsx'
import HostfileSection from './hostfiles/HostfileSection.tsx'
import { HOSTFILE_FIELDS } from './hostfiles/rows.ts'
import { CantRunWarning } from './RadioModes.tsx'
import StationIdWarning from './StationIdWarning.tsx'
import { StationDmrFix } from './DmrFix.tsx'
import FrequencySection from './radio/FrequencySection.tsx'
import StartupSection from './ysf/StartupSection.tsx'
import ScreenSection from './screen/ScreenSection.tsx'
import { isNextion, isOled, layout3, ownPort } from './screen/display.ts'
import { hasRewrites, passwordAdvice, passwordHelp, passwordTip } from './networkLogin.ts'
import { isBrandMeister } from '../dashboard/tiles.ts'

/** A catalogue key without parameters. */
export type Key = { [K in MessageKey]: keyof Messages[K] extends never ? K : never }[MessageKey]

export interface FieldSpec {
  /** Dotted path; inside a list, relative to the entry. */
  path: string
  label: Key
  /** One static line under the field, at most 100 characters: only what
   * is needed to fill it in (docs/ux.md → Help text). */
  help?: Key
  /** Background behind the label's (i), at most 240 characters; shown
   * under the field with Help text: Detailed (#569). Not drawn on slot
   * fields, which have no label line. */
  tip?: Key
  /** A tip that depends on the draft, in place of `tip`: a network's
   * password, by network (#571); none for the rest. */
  tipFor?: (entry?: Doc) => Key | undefined
  /** An empty box means the default: the *Default:* line says it while the
   * box is empty too (#571). `true`: the schema's default; a key: the
   * default in words, where the schema has none to show (no MQTT topic
   * prefix), also said with *Reset to default* while the box isn't empty. */
  emptyDefault?: true | Key
  /** Shown after the field; units like MHz are never translated. */
  unit?: Key
  scale?: Scale
  /** Words for the schema's choices; a choice without one shows its value. */
  options?: Readonly<Record<string, Key>>
  /** Callsigns, IDs, paths, hosts: monospace, no spell check, not translated. */
  mono?: boolean
  /** Slot numbers (1 and 2) as two boxes instead of a list; `choice`: a
   * number picked from `options` in a drop-down (the OLED model);
   * `talkgroups`: a DMR network's per-slot talkgroup choice (#510);
   * `login`: a DMR network's hotspot suffix or login ID (#622). */
  control?: 'slots' | 'choice' | 'talkgroups' | 'login'
  /** The options' words are product names (SSD1306, G4KLX): never
   * translated. */
  names?: boolean
  /** On the field that picks a variant: settings each variant means
   * differently, never carried across a switch (`switchKeep`). */
  perVariant?: readonly string[]
  /** An emptied optional text box stays empty instead of falling back to
   * the default, which would mean something else (a Nextion's own port). */
  keepEmpty?: boolean
  /** A warning of its own under the help, e.g. RadioID's word on a DMR ID. */
  warning?: ComponentType<import('./Fields.tsx').WarningProps>
  /** A block of its own under the field's error, e.g. the DMR ID fix. */
  after?: ComponentType<{ editor: import('./store.ts').Editor }>
  /** Shown only while this holds, e.g. beacon timing only for timed beacons. */
  when?: (doc: Doc, entry?: Doc) => boolean
  autoComplete?: string
  /** The schema's default means "not given" (0° latitude), not a value to
   * reset to: no *Reset to default*. */
  noDefault?: boolean
  /** Help that depends on the draft, in place of `help`: a network's
   * password names that network's secret (#440). */
  helpFor?: (entry?: Doc) => Key
  /** Warnings under the help (the value is still taken), e.g. a password
   * BrandMeister refuses (#440). Never quote a secret value in them. */
  advice?: (value: import('./toml.ts').Value | undefined, entry?: Doc) => Key[]
}

/** A mode that has settings of its own elsewhere (the `<mode>.enabled`
 * switch on the Modes page). */
export type Mode = 'dmr' | 'ysf'

/** The modes' names: protocol names, never translated. */
export const MODE_NAMES: Readonly<Record<Mode, string>> = { dmr: 'DMR', ysf: 'YSF' }

export interface SectionSpec {
  /** Shown only while this mode is on (see the top). */
  mode?: Mode
  /** The section that holds this mode's switch (Modes): left out while the
   * radio can't run the mode and it is off (#724, modeSupport.ts). */
  radioMode?: import('./modeSupport.ts').RadioMode
  title?: Key
  intro?: Key
  /** Background behind the heading's (i), as a field's `tip`; needs a title. */
  tip?: Key
  /** A procedure behind a disclosure under the intro (`HelpDetails`):
   * closed with Help text: Brief, open with Detailed (#570). */
  details?: { summary: Key; paragraphs: readonly Key[] }
  fields: FieldSpec[]
  /** Draws this section instead of the generic fields (see the top). */
  render?: ComponentType<import('./Fields.tsx').SectionProps>
  /** Shown only while this holds, e.g. calibration only for a radio that
   * has some; hiding never touches the values. */
  when?: (doc: Doc) => boolean
  /** A name a link can bring the section into view by: `?section=<anchor>`
   * focuses its heading (#447). */
  anchor?: string
}

/** An editable list of tables, e.g. the DMR networks. */
export interface ListSpec {
  /** Shown only while this mode is on (see the top). */
  mode?: Mode
  path: string
  title: Key
  intro?: Key
  add: Key
  /** The entry field that names an entry in its heading. */
  name: string
  fields: FieldSpec[]
  /** Said at the foot of an entry while `when` holds for it: settings the
   * page doesn't show but keeps as they are (#571). */
  entryNote?: { text: Key; when: (entry: Doc) => boolean }
}

export interface PageSpec {
  page: string
  sections: (SectionSpec | { list: ListSpec })[]
}

const on = (path: string) => (doc: Doc) => {
  let cur: unknown = doc
  for (const seg of path.split('.')) cur = isTable(cur) ? cur[seg] : undefined
  return cur === true
}
const beaconsTimed = (doc: Doc) =>
  isTable(doc.dmr) && isTable(doc.dmr.beacons) && doc.dmr.beacons.mode === 'timed'

export const PAGES: readonly PageSpec[] = [
  {
    page: 'station',
    sections: [
      {
        // Who the station is first, then where it is.
        title: 'settings.station.identityTitle',
        fields: [
          { path: 'station.callsign', label: 'settings.station.callsign', mono: true, autoComplete: 'off' },
          { path: 'station.dmr_id', label: 'settings.station.dmrId', tip: 'settings.station.dmrIdTip', mono: true, warning: StationIdWarning, after: StationDmrFix },
          { path: 'station.description', label: 'settings.station.description', tip: 'settings.station.descriptionTip' },
          { path: 'station.url', label: 'settings.station.url', tip: 'settings.station.urlTip', mono: true },
        ],
      },
      {
        title: 'settings.station.positionTitle',
        intro: 'settings.station.positionIntro',
        fields: [
          { path: 'station.location', label: 'settings.station.location', tip: 'settings.station.locationTip' },
          { path: 'station.latitude', label: 'settings.station.latitude', help: 'settings.station.latitudeHelp', unit: 'settings.unit.deg', noDefault: true },
          { path: 'station.longitude', label: 'settings.station.longitude', help: 'settings.station.longitudeHelp', unit: 'settings.unit.deg', noDefault: true },
          { path: 'station.height_m', label: 'settings.station.height', unit: 'settings.unit.m', noDefault: true },
        ],
      },
      {
        title: 'settings.cwId.title',
        intro: 'settings.cwId.intro',
        fields: [
          { path: 'station.cw_id.enabled', label: 'settings.cwId.enabled' },
          { path: 'station.cw_id.interval_min', label: 'settings.cwId.interval', unit: 'settings.unit.min', when: on('station.cw_id.enabled') },
          { path: 'station.cw_id.callsign', label: 'settings.cwId.callsign', help: 'settings.cwId.callsignHelp', tip: 'settings.cwId.callsignTip', mono: true, when: on('station.cw_id.enabled') },
        ],
      },
      {
        // #304: the default for visitors and for browsers that haven't
        // picked their own in Display settings.
        title: 'settings.station.lookupTitle',
        fields: [
          {
            path: 'web.lookup',
            label: 'settings.station.lookup',
            tip: 'settings.station.lookupTip',
            options: {
              qrz: 'settings.station.lookupQrz',
              hamqth: 'settings.station.lookupHamqth',
              radioid: 'settings.station.lookupRadioid',
              off: 'settings.station.lookupOff',
            },
          },
        ],
      },
    ],
  },
  {
    page: 'radio',
    sections: [
      {
        title: 'settings.radio.modemTitle',
        fields: [
          {
            path: 'modem.kind',
            label: 'settings.radio.modem',
            options: {
              serial: 'settings.radio.modemSerial',
              sx1255: 'settings.radio.modemSx1255',
              null: 'settings.radio.modemNull',
            },
          },
          { path: 'modem.port', label: 'settings.radio.port', help: 'settings.radio.portHelp', tip: 'settings.radio.portTip', mono: true },
          { path: 'modem.speed', label: 'settings.radio.speed', unit: 'settings.unit.baud' },
        ],
      },
      {
        // Its own component (#172): duplex switch, standard offset, band
        // check. The fields still list what it edits, for the diagnostics.
        title: 'settings.radio.frequencyTitle',
        render: FrequencySection,
        fields: [
          { path: 'station.duplex', label: 'settings.freq.duplex' },
          { path: 'rf.tx_frequency_hz', label: 'settings.freq.tx', unit: 'settings.unit.mhz', scale: 'MHz' },
          { path: 'rf.rx_frequency_hz', label: 'settings.freq.rx', unit: 'settings.unit.mhz', scale: 'MHz' },
          {
            path: 'rf.region',
            label: 'settings.radio.region',
            options: { itu1: 'settings.radio.itu1', itu2: 'settings.radio.itu2', itu3: 'settings.radio.itu3' },
          },
          {
            path: 'rf.offset',
            label: 'settings.freq.offset',
            options: { standard: 'settings.freq.offsetStandard', custom: 'settings.freq.offsetCustom' },
          },
          { path: 'rf.band_check', label: 'settings.freq.checkTitle', options: { enforce: 'settings.freq.checkEnforce', override: 'settings.freq.checkOverride' } },
        ],
      },
      {
        // #438: the crystal's error, under the frequencies it corrects. A
        // serial modem has an offset each way (MMDVM-Host), the SX1255 one
        // correction for both (m17-gateway); the schema's variant leaves out
        // the other kind's fields, and a null modem has none to show.
        title: 'settings.radio.calibrationTitle',
        // #570: the procedure once, behind *How to calibrate*; no line
        // under the fields.
        intro: 'settings.radio.calibrationIntro',
        details: {
          summary: 'settings.radio.calibrationHow',
          paragraphs: ['settings.radio.calibrationWhen', 'settings.radio.calibrationSteps', 'settings.radio.calibrationFields', 'settings.radio.calibrationExact'],
        },
        // A parrot call with a poor BER links here (#447).
        anchor: 'calibration',
        when: (doc) => isTable(doc.modem) && doc.modem.kind !== 'null',
        fields: [
          { path: 'modem.rx_offset_hz', label: 'settings.radio.rxOffset', unit: 'settings.unit.hz' },
          { path: 'modem.tx_offset_hz', label: 'settings.radio.txOffset', unit: 'settings.unit.hz' },
          { path: 'modem.frequency_correction_hz', label: 'settings.radio.correction', unit: 'settings.unit.hz' },
        ],
      },
    ],
  },
  {
    page: 'modes',
    sections: [
      {
        title: 'settings.modes.dmrTitle',
        radioMode: 'dmr',
        fields: [
          { path: 'dmr.enabled', label: 'settings.modes.dmr', warning: CantRunWarning },
          { path: 'dmr.color_code', label: 'settings.modes.colorCode', help: 'settings.modes.colorCodeHelp', when: on('dmr.enabled') },
          {
            path: 'dmr.beacons.mode',
            label: 'settings.modes.beacons',
            tip: 'settings.modes.beaconsTip',
            options: { off: 'settings.modes.beaconsOff', network: 'settings.modes.beaconsNetwork', timed: 'settings.modes.beaconsTimed' },
            when: on('dmr.enabled'),
          },
          { path: 'dmr.beacons.interval_s', label: 'settings.modes.beaconInterval', unit: 'settings.unit.s', when: (d) => on('dmr.enabled')(d) && beaconsTimed(d) },
          { path: 'dmr.beacons.duration_s', label: 'settings.modes.beaconDuration', unit: 'settings.unit.s', when: (d) => on('dmr.enabled')(d) && beaconsTimed(d) },
        ],
      },
      {
        title: 'settings.modes.ysfTitle',
        radioMode: 'ysf',
        fields: [
          { path: 'ysf.enabled', label: 'settings.modes.ysf', warning: CantRunWarning },
          { path: 'ysf.suffix', label: 'settings.modes.suffix', help: 'settings.modes.suffixHelp', mono: true, when: on('ysf.enabled') },
          { path: 'ysf.inactivity_timeout_min', label: 'settings.modes.inactivity', help: 'settings.modes.inactivityHelp', tip: 'settings.modes.inactivityTip', unit: 'settings.unit.min', when: on('ysf.enabled') },
          { path: 'ysf.revert', label: 'settings.modes.revert', when: on('ysf.enabled') },
          { path: 'ysf.wires_x_passthrough', label: 'settings.modes.wiresX', when: on('ysf.enabled') },
          { path: 'ysf.options', label: 'settings.modes.ysfOptions', tip: 'settings.modes.ysfOptionsTip', mono: true, when: on('ysf.enabled') },
        ],
      },
    ],
  },
  {
    page: 'networks',
    sections: [
      {
        list: {
          mode: 'dmr',
          path: 'dmr.networks',
          title: 'settings.networks.dmrTitle',
          intro: 'settings.networks.dmrIntro',
          add: 'settings.networks.add',
          name: 'name',
          entryNote: { text: 'settings.networks.rewriteNote', when: hasRewrites },
          fields: [
            { path: 'name', label: 'settings.networks.name' },
            { path: 'enabled', label: 'settings.networks.enabled' },
            { path: 'address', label: 'settings.networks.address', tip: 'settings.networks.addressTip', mono: true },
            { path: 'port', label: 'settings.networks.port' },
            {
              path: 'password',
              label: 'settings.networks.password',
              help: 'settings.networks.passwordHelp',
              helpFor: passwordHelp,
              tipFor: passwordTip,
              advice: passwordAdvice,
              autoComplete: 'new-password',
            },
            // The suffix select, the login it gives and a login of its own
            // (#622, LoginId.tsx); `id` is drawn there and listed only for its
            // name in the review and the mistakes list.
            { path: 'essid', label: 'settings.networks.essid', control: 'login' },
            { path: 'id', label: 'settings.networks.id', when: () => false },
            { path: 'pass_all_tg', label: 'settings.networks.passTg', control: 'slots' },
            { path: 'pass_all_pc', label: 'settings.networks.passPc', control: 'slots' },
            // Per-slot Radio only / Radio and web (#510), BrandMeister only:
            // the preset rule uses its 4000, 5000 and 9990.
            { path: 'tg_dyn_rewrite', label: 'settings.networks.tgTitle', control: 'talkgroups', when: (_doc, entry) => isBrandMeister(entry?.address) },
            { path: 'options', label: 'settings.networks.options', tip: 'settings.networks.optionsTip', mono: true },
            { path: 'location', label: 'settings.networks.location' },
          ],
        },
      },
      {
        mode: 'ysf',
        title: 'settings.networks.ysfTitle',
        // A searchable list from the host files, free text kept (#353).
        render: StartupSection,
        fields: [{ path: 'ysf.startup', label: 'settings.networks.startup', help: 'settings.networks.startupHelp', mono: true }],
      },
    ],
  },
  {
    page: 'mqtt',
    sections: [
      {
        fields: [
          {
            path: 'mqtt.mode',
            label: 'settings.mqtt.mode',
            tip: 'settings.mqtt.modeTip',
            options: { embedded: 'settings.mqtt.embedded', external: 'settings.mqtt.external' },
          },
          { path: 'mqtt.host', label: 'settings.mqtt.host', mono: true },
          { path: 'mqtt.port', label: 'settings.mqtt.port' },
          { path: 'mqtt.username', label: 'settings.mqtt.username', mono: true, autoComplete: 'off' },
          { path: 'mqtt.password', label: 'settings.mqtt.password', autoComplete: 'new-password' },
          // No prefix by default: topics start with the program's name (render.rs).
          { path: 'mqtt.topic_prefix', label: 'settings.mqtt.topicPrefix', emptyDefault: 'settings.mqtt.topicPrefixNone', mono: true },
          { path: 'mqtt.tls', label: 'settings.mqtt.tls', help: 'settings.mqtt.tlsHelp' },
          { path: 'mqtt.tls_port', label: 'settings.mqtt.tlsPort', when: on('mqtt.tls') },
          { path: 'mqtt.ca_file', label: 'settings.mqtt.caFile', help: 'settings.mqtt.caFileHelp', mono: true, when: on('mqtt.tls') },
        ],
      },
    ],
  },
  {
    page: 'hostfiles',
    sections: [
      // #740: one closed row per host file (hostfiles/rows.ts); the fields
      // are listed here too, so a mistake on one is known to be on this page.
      { fields: HOSTFILE_FIELDS, render: HostfileSection },
      // #429: DVRef's credit and the generator that builds the lists.
      { fields: [], render: HostfilesCredit },
    ],
  },
  {
    // #348: one section, type first; its component adds the *No screen*
    // line, the OLED's host note and the Nextion's *Connected to*. The OLED
    // model and layout are numbers in the config, words here.
    page: 'screen',
    sections: [
      {
        title: 'settings.screen.title',
        render: ScreenSection,
        fields: [
          {
            path: 'display.type',
            label: 'settings.screen.type',
            options: { none: 'settings.screen.typeNone', oled: 'settings.screen.typeOled', nextion: 'settings.screen.typeNextion' },
            // OLED contrast 0–255 on one, Nextion backlight % on the other.
            perVariant: ['brightness'],
          },
          {
            path: 'display.oled_type',
            label: 'settings.screen.oledModel',
            control: 'choice',
            names: true,
            options: { 3: 'settings.screen.oled096', 6: 'settings.screen.oled13' },
          },
          { path: 'display.brightness', label: 'settings.screen.oledBrightness', help: 'settings.screen.oledBrightnessHelp', when: isOled },
          { path: 'display.invert', label: 'settings.screen.invert' },
          { path: 'display.rotate', label: 'settings.screen.rotate' },
          { path: 'display.scroll', label: 'settings.screen.scroll' },
          { path: 'display.logo_screensaver', label: 'settings.screen.logo', tip: 'settings.screen.logoTip' },
          {
            path: 'display.port',
            label: 'settings.screen.port',
            mono: true,
            autoComplete: 'off',
            keepEmpty: true,
            // `modem` in words in *Changed, was …* and the review; no reset to it here.
            options: { modem: 'settings.screen.modemHeader' },
            noDefault: true,
            when: ownPort,
          },
          { path: 'display.speed', label: 'settings.screen.speed', unit: 'settings.unit.baud', when: ownPort },
          {
            path: 'display.screen_layout',
            label: 'settings.screen.layout',
            tip: 'settings.screen.layoutTip',
            control: 'choice',
            names: true,
            options: { 0: 'settings.screen.layoutG4klx', 2: 'settings.screen.layoutOn7lds', 3: 'settings.screen.layoutDiy' },
          },
          {
            path: 'display.brightness',
            label: 'settings.screen.backlightCall',
            unit: 'settings.unit.percent',
            when: isNextion,
          },
          { path: 'display.idle_brightness', label: 'settings.screen.backlightIdle', unit: 'settings.unit.percent' },
          { path: 'display.sleep_when_idle', label: 'settings.screen.sleep', help: 'settings.screen.sleepHelp', unit: 'settings.unit.s', when: layout3 },
          { path: 'display.clock', label: 'settings.screen.clock' },
          { path: 'display.utc', label: 'settings.screen.utc' },
          { path: 'display.fahrenheit', label: 'settings.screen.fahrenheit' },
        ],
      },
    ],
  },
  {
    // #284: the gpsd server, how the position is used and shown, the card.
    page: 'gps',
    sections: [
      {
        intro: 'gps.settings.intro',
        fields: [
          { path: 'gps.enabled', label: 'gps.settings.enabled' },
          { path: 'gps.host', label: 'gps.settings.host', mono: true, autoComplete: 'off', when: on('gps.enabled') },
          { path: 'gps.port', label: 'gps.settings.port', when: on('gps.enabled') },
          { path: 'gps.device', label: 'gps.settings.device', help: 'gps.settings.deviceHint', mono: true, autoComplete: 'off', when: on('gps.enabled') },
        ],
      },
      { fields: [], render: GpsTest },
      {
        title: 'gps.settings.positionTitle',
        fields: [
          { path: 'gps.use_location', label: 'gps.settings.useLocation' },
          { path: 'gps.min_fix', label: 'gps.settings.minFix', options: { '3d': 'gps.settings.minFix3d', '2d': 'gps.settings.minFix2d' } },
          {
            path: 'gps.location_precision',
            label: 'gps.settings.precision',
            help: 'gps.settings.precisionHint',
            options: {
              grid6: 'gps.settings.precision.grid6',
              grid4: 'gps.settings.precision.grid4',
              exact: 'gps.settings.precision.exact',
              off: 'gps.settings.precision.off',
            },
          },
          { path: 'gps.sky_card', label: 'gps.settings.skyCard', tip: 'gps.settings.skyCardTip' },
        ],
      },
    ],
  },
]

/** Every settings page's name and one-line summary in the catalogue, in
 * the order of `SETTINGS_PAGES` (routes.ts, whose English they repeat:
 * the route table is still English until phase B, #308). */
export const PAGE_WORDS: Readonly<Record<string, { title: Key; summary: Key }>> = {
  station: { title: 'settings.page.station', summary: 'settings.page.stationSummary' },
  radio: { title: 'settings.page.radio', summary: 'settings.page.radioSummary' },
  modes: { title: 'settings.page.modes', summary: 'settings.page.modesSummary' },
  networks: { title: 'settings.page.networks', summary: 'settings.page.networksSummary' },
  mqtt: { title: 'settings.page.mqtt', summary: 'settings.page.mqttSummary' },
  hostfiles: { title: 'settings.page.hostfiles', summary: 'settings.page.hostfilesSummary' },
  screen: { title: 'settings.page.screen', summary: 'settings.page.screenSummary' },
  profiles: { title: 'settings.page.profiles', summary: 'settings.page.profilesSummary' },
  advanced: { title: 'settings.page.advanced', summary: 'settings.page.advancedSummary' },
  security: { title: 'settings.page.security', summary: 'settings.page.securitySummary' },
  gps: { title: 'settings.page.gps', summary: 'settings.page.gpsSummary' },
  account: { title: 'settings.page.account', summary: 'settings.page.accountSummary' },
}

/** Settings pages built on this engine (routes.ts). */
export const ENGINE_PAGES: readonly string[] = PAGES.map((p) => p.page)

export const pageSpec = (page: string | undefined) => PAGES.find((p) => p.page === page)

type AnySection = PageSpec['sections'][number]

/** The mode a section belongs to, if any. */
export const sectionMode = (s: AnySection): Mode | undefined => ('list' in s ? s.list.mode : s.mode)

/** Whether `mode` is on in `doc` (`<mode>.enabled = true`; off by default,
 * as in the schema). */
export const modeOn = (doc: Doc, mode: Mode): boolean => on(`${mode}.enabled`)(doc)

/** Whether a section shows for `doc`: it belongs to no mode, or its mode is
 * on, and its own condition (`when`) holds. */
export function sectionShown(s: AnySection, doc: Doc): boolean {
  const mode = sectionMode(s)
  if ('fields' in s && s.when && !s.when(doc)) return false
  return mode === undefined || modeOn(doc, mode)
}

/** The modes whose sections this page hides for `doc`, once each, in page order. */
export function hiddenModes(spec: PageSpec, doc: Doc): Mode[] {
  const modes: Mode[] = []
  for (const s of spec.sections) {
    const mode = sectionMode(s)
    if (mode && !modeOn(doc, mode) && !modes.includes(mode)) modes.push(mode)
  }
  return modes
}

/** Whether the page belongs in the settings list for `doc`: not when every
 * section of it belongs to a mode and none of them is on. */
export const pageShown = (spec: PageSpec, doc: Doc): boolean =>
  spec.sections.some((s) => sectionMode(s) === undefined || sectionShown(s, doc))

/** Where each page's fields are, for sending a diagnostic to its page; with
 * `doc`, only the sections that show for it. */
export function pagePaths(spec: PageSpec, doc?: Doc): { fields: string[]; tables: string[] } {
  const fields: string[] = []
  const tables: string[] = []
  for (const s of spec.sections) {
    if (doc && !sectionShown(s, doc)) continue
    if ('list' in s) tables.push(s.list.path)
    else fields.push(...s.fields.map((f) => f.path))
  }
  return { fields, tables }
}
