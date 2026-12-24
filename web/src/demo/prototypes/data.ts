// Mock data of the demo prototypes. Callsigns, IDs, servers and passwords are
// made up; any match with a real station is a coincidence.
import type { Field } from './hooks.tsx'

export const TOML = `[station]
callsign = "N0CALL"
dmr_id = 1234567
name = "Shack hotspot"
locator = "EM48"

[modem]
type = "mmdvm_hs_hat"
port = "/dev/ttyAMA0"
rx_frequency_hz = 438800000
tx_frequency_hz = 438800000

[modes]
dmr = true
ysf = true

[dmr.network]
name = "Demo network"
password = "********"

[ysf]
startup = "DEMO-REFLECTOR"
`

export const FORMS: Record<string, { fields: Field[]; note?: string }> = {
  station: {
    fields: [
      { kind: 'text', label: 'Callsign', value: 'N0CALL', mono: true, hint: 'Shown on networks and in the status bar.' },
      { kind: 'number', label: 'DMR ID', value: '1234567', mono: true },
      { kind: 'text', label: 'Hotspot name', value: 'Shack hotspot' },
      { kind: 'text', label: 'Maidenhead locator', value: 'EM48', mono: true },
      { kind: 'number', label: 'Latitude', value: '38.6270' },
      { kind: 'number', label: 'Longitude', value: '-90.1994' },
      { kind: 'select', label: 'Time zone', value: 'America/Chicago', options: ['UTC', 'America/Chicago', 'Europe/London'] },
    ],
  },
  radio: {
    fields: [
      { kind: 'select', label: 'Modem', value: 'MMDVM HS hat (simplex)', options: ['MMDVM HS hat (simplex)', 'MMDVM HS dual hat (duplex)', 'Generic MMDVM'] },
      { kind: 'text', label: 'Port', value: '/dev/ttyAMA0', mono: true },
      { kind: 'number', label: 'RX frequency', value: '438.800000', unit: 'MHz', mono: true },
      { kind: 'number', label: 'TX frequency', value: '438.800000', unit: 'MHz', mono: true, hint: 'Same as RX for a simplex hotspot.' },
      { kind: 'number', label: 'RX offset', value: '0', unit: 'Hz' },
      { kind: 'number', label: 'TX offset', value: '0', unit: 'Hz' },
      { kind: 'number', label: 'RF power', value: '50', unit: '%' },
    ],
  },
  modes: {
    fields: [
      { kind: 'toggle', label: 'DMR', mode: 'dmr', value: true, hint: 'Through DMRGateway.' },
      { kind: 'toggle', label: 'YSF', mode: 'ysf', value: true, hint: 'Through YSFGateway.' },
      { kind: 'toggle', label: 'D-Star', mode: 'dstar', value: false, hint: 'Not supported yet.' },
      { kind: 'toggle', label: 'P25', mode: 'p25', value: false, hint: 'Not supported yet.' },
      { kind: 'toggle', label: 'NXDN', mode: 'nxdn', value: false, hint: 'Not supported yet.' },
      { kind: 'toggle', label: 'M17', mode: 'm17', value: false, hint: 'Not supported yet.' },
      { kind: 'number', label: 'DMR colour code', value: '1' },
      { kind: 'number', label: 'Mode hang time', value: '20', unit: 's', hint: 'How long a mode holds after a call before others may take over.' },
    ],
  },
  networks: {
    fields: [
      { kind: 'select', label: 'DMR network', value: 'Demo network', options: ['Demo network', 'Custom server'] },
      { kind: 'text', label: 'Server', value: 'dmr.example.net:62031', mono: true },
      { kind: 'secret', label: 'Hotspot password', value: 'not-a-real-password', hint: 'Stored on the hotspot only; never in logs or exports.' },
      { kind: 'text', label: 'Static talkgroups', value: '91, 3100', mono: true },
      { kind: 'text', label: 'YSF startup reflector', value: 'DEMO-REFLECTOR', mono: true },
      { kind: 'toggle', label: 'Relink to the startup reflector after inactivity', value: true },
    ],
  },
  mqtt: {
    fields: [
      { kind: 'text', label: 'Broker host', value: '127.0.0.1', mono: true, hint: 'The bundled broker; point elsewhere to use your own.' },
      { kind: 'number', label: 'Port', value: '1883' },
      { kind: 'text', label: 'Username', value: 'ferrospot' },
      { kind: 'secret', label: 'Password', value: 'demo-secret' },
      { kind: 'text', label: 'Topic prefix', value: 'ferrospot/', mono: true },
    ],
  },
  hostfiles: {
    note: 'Fetched straight from each upstream; the URLs are yours to change.',
    fields: [
      { kind: 'text', label: 'DMR IDs source', value: 'https://example.org/dmrids.dat', mono: true },
      { kind: 'text', label: 'YSF reflectors source', value: 'https://example.org/ysf_hosts.json', mono: true },
      { kind: 'select', label: 'Update every', value: '1 day', options: ['6 hours', '1 day', '1 week', 'Never'] },
    ],
  },
  screen: {
    note:
      'An OLED on the hat\'s I2C pins needs the host prepared first: the I2C bus, the i2c group and ' +
      '/dev/i2c-1 in the container (host preparation, step 10).',
    fields: [
      {
        kind: 'select',
        label: 'Screen type',
        value: 'Small OLED (128×64, I2C)',
        options: ['None', 'Small OLED (128×64, I2C)', 'Nextion touch screen'],
        hint: 'None turns the screen service off.',
      },
      {
        kind: 'select',
        label: 'OLED model',
        value: '0.96″ SSD1306',
        options: ['0.96″ SSD1306', '1.3″ SH1106'],
        hint: 'The size and chip are on the board or in its listing.',
      },
      { kind: 'number', label: 'Brightness', value: '0', hint: '1 (dim) to 255 (bright); 0 keeps the screen\'s own.' },
      { kind: 'toggle', label: 'Dark text on white', value: false },
      { kind: 'toggle', label: 'Upside down', value: false, hint: 'For a screen mounted the other way up.' },
      { kind: 'toggle', label: 'Scroll the mode banner', value: true },
      {
        kind: 'toggle',
        label: 'Logo while idle',
        value: true,
        hint: 'With scrolling on, the idle screen moves, which spares the OLED from burn-in.',
      },
    ],
  },
  advanced: {
    note: 'The whole configuration. Checked as you type on a real hotspot.',
    fields: [{ kind: 'textarea', label: 'ferrospot.toml', value: TOML }],
  },
}

export const PROFILES = [
  { name: 'Home', detail: 'DMR + YSF, 438.800 MHz', active: true },
  { name: 'Portable', detail: 'DMR only, phone hotspot Wi-Fi', active: false },
  { name: 'Club net', detail: 'YSF, linked to DEMO-REFLECTOR', active: false },
]

