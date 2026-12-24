import { describe, expect, it } from 'vitest'
import type { Call, Snapshot } from '../feed.ts'
import { m17On, m17RowStatus, m17Target } from '../status.ts'
import {
  masterText,
  dmrRowStatus,
  mhz,
  modeChips,
  networkRows,
  split,
  parseFirmware,
  radioFacts,
  trxState,
  ysfRowStatus,
  type NetworksSnapshot,
} from './tiles.ts'

// The two test beds' firmware, as MMDVM-Host reports it.
const DUAL = 'MMDVM_HS_Dual_Hat-v1.6.1 20231115_WPSD 14.7456MHz dual ADF7021 FW by CA6JAU, G4KLX, W0CHP. GitID #7e16099'
const SIMPLEX = 'MMDVM_HS_Hat-v1.6.1 20231115_WPSD 14.7456MHz ADF7021 FW by CA6JAU, G4KLX, W0CHP. GitID #7e16099'

describe('mode chips', () => {
  it('has one chip per mode, in the usual order, with its state in words', () => {
    const chips = modeChips({
      mode: 'DMR',
      modes: {
        YSF: { enabled: false, supported: true },
        Foo: { enabled: true },
        DMR: { enabled: true, supported: true },
        'D-Star': { enabled: true, paused: true },
        Bar: { enabled: true },
      },
    })
    expect(chips.map((c) => [c.mode, c.state, c.tone, c.text])).toEqual([
      ['D-Star', 'paused', 'warn', 'Paused'],
      ['DMR', 'enabled', 'ok', 'Enabled'],
      ['YSF', 'disabled', 'pending', 'Disabled'],
      ['Bar', 'enabled', 'ok', 'Enabled'],
      ['Foo', 'enabled', 'ok', 'Enabled'],
    ])
    expect(chips[1]).toMatchObject({ key: 'dmr', detail: 'In use' })
    expect(chips[0]!.key).toBe('dstar')
    expect(chips[3]!.detail).toBeUndefined()
  })

  it('shows a fault on an enabled mode with the reason and a next step', () => {
    const chips = modeChips({
      modes: {
        DMR: { enabled: true, fault: 'freq' },
        YSF: { enabled: true, fault: 'something new' },
        P25: { enabled: false, fault: 'unsupported' },
      },
    })
    expect(chips[0]).toMatchObject({ state: 'fault', tone: 'error', text: 'Fault' })
    expect(chips[0]!.detail).toMatch(/refused the frequency/)
    expect(chips[1]!.detail).toBe('something new')
    // A disabled mode is disabled, whatever the modem says.
    expect(chips[2]!.state).toBe('disabled')
  })

  it('is empty before the config is known', () => {
    expect(modeChips(undefined)).toEqual([])
    expect(modeChips({})).toEqual([])
  })
})

describe('DMR network rows', () => {
  const link = (over: Partial<Parameters<typeof dmrRowStatus>[0] & object>) => ({ action: 'linking', since: 't', ...over })

  it('reads upstream linking as logged in, with or without the server state', () => {
    expect(dmrRowStatus(link({ state: 'logged_in' }), true)).toEqual({ tone: 'ok', text: 'Logged in' })
    expect(dmrRowStatus(link({}), true)).toEqual({ tone: 'ok', text: 'Logged in' })
    expect(dmrRowStatus(link({ module: 'D' }), true)).toEqual({ tone: 'ok', text: 'Linked', detail: 'XLX module D' })
  })

  it('tells a wrong password from other refusals', () => {
    expect(dmrRowStatus(link({ action: 'failed', reason: 'auth' }), true)).toMatchObject({ tone: 'error', text: 'Auth failed', detail: expect.stringMatching(/password/) })
    expect(dmrRowStatus(link({ action: 'failed', reason: 'login' }), true)).toMatchObject({ tone: 'error', text: 'Login failed', detail: expect.stringMatching(/DMR ID/) })
    expect(dmrRowStatus(link({ action: 'failed' }), true).detail).toMatch(/Settings → Network logins/)
  })

  it('adds that a new BrandMeister account waits for approval when BrandMeister refuses the login (#441)', () => {
    const note = /approve new accounts by hand: it usually takes about a day, sometimes more than two/
    expect(dmrRowStatus(link({ action: 'failed', reason: 'login' }), true, true).detail).toMatch(note)
    expect(dmrRowStatus(link({ action: 'failed', reason: 'login' }), true).detail).not.toMatch(note)
    expect(dmrRowStatus(link({ action: 'failed', reason: 'timeout' }), true, true).detail).not.toMatch(note)
    // On the card: by the master's address, as the server tells BrandMeister.
    const rows = networkRows({
      services: { 'dmr-gateway': 't' },
      modes: { DMR: { enabled: true }, YSF: { enabled: false } },
      station: {
        dmr_id: 1234567,
        modem: 'serial',
        dmr: {
          color_code: 1,
          slots: [2],
          networks: [
            { name: 'BM', enabled: true, address: '3104.master.BrandMeister.network', port: 62031 },
            { name: 'TGIF', enabled: true, address: 'tgif.network', port: 62031 },
            { name: 'Viewer', enabled: true },
          ],
        },
      },
      dmr_networks: Object.fromEntries(
        ['BM', 'TGIF', 'Viewer'].map((n) => [n, { action: 'failed', state: 'failed', reason: 'login', since: 't' }]),
      ),
    })
    expect(rows.map((r) => [r.id, r.status.text, note.test(r.status.detail ?? '')])).toEqual([
      ['dmr-BM', 'Login failed', true],
      ['dmr-TGIF', 'Login failed', false],
      ['dmr-Viewer', 'Login failed', false],
    ])
  })

  it('logging in again after a restart is not a fault; other unlinks warn', () => {
    expect(dmrRowStatus(link({ action: 'unlinked', reason: 'starting' }), true)).toMatchObject({ tone: 'pending', text: 'Logging in' })
    expect(dmrRowStatus(link({ action: 'unlinked', reason: 'timeout' }), true)).toMatchObject({ tone: 'warn', text: 'Not logged in' })
    expect(dmrRowStatus(link({ action: 'weird', state: 'unknown' }), true)).toMatchObject({ tone: 'pending', text: 'Unknown', detail: 'DMRGateway reports “weird”' })
  })

  it('waits for a first report', () => {
    expect(dmrRowStatus(undefined, true)).toMatchObject({ text: 'Waiting' })
    expect(dmrRowStatus(undefined, false)).toMatchObject({ text: 'No report' })
  })
})

describe('YSF reflector row', () => {
  const ysf = (action: string, reason?: string, reflector = 'US-KCWIDE', protocol = 'ysf') => ({
    action,
    since: 't',
    reflector,
    protocol,
    ...(reason && { reason }),
  })

  it('is linked once the reflector answers, linking until then', () => {
    // *Over FCS*, never *YSF … Over YSF* (#415 UI criteria 20).
    expect(ysfRowStatus(ysf('linking', 'established'), 'US-KCWIDE', true)).toEqual({ tone: 'ok', text: 'Linked to US-KCWIDE' })
    expect(ysfRowStatus(ysf('linking', 'established', 'FCS00120', 'fcs'), 'FCS00120', true)).toEqual({
      tone: 'ok',
      text: 'Linked to FCS00120',
      detail: 'Over FCS',
    })
    expect(ysfRowStatus({ action: 'linking', reason: 'established', since: 't' }, undefined, true)).toEqual({ tone: 'ok', text: 'Linked' })
    expect(ysfRowStatus(ysf('linking', 'startup', 'FCS00120', 'fcs'), 'FCS00120', true)).toMatchObject({ tone: 'pending', text: 'Linking to FCS00120' })
    expect(ysfRowStatus(ysf('relinking'), undefined, true)).toMatchObject({ tone: 'warn', text: 'Relinking to US-KCWIDE' })
  })

  it('is idle when unlinked, says why, and fails loudly', () => {
    expect(ysfRowStatus(ysf('unlinked', 'timer'), undefined, true)).toMatchObject({ tone: 'pending', text: 'Idle', detail: expect.stringMatching(/without traffic/) })
    expect(ysfRowStatus(ysf('unlinked'), undefined, true).detail).toBe('Not linked to a reflector')
    expect(ysfRowStatus(ysf('failed'), undefined, true)).toMatchObject({ tone: 'error', text: 'Link failed', detail: expect.stringMatching(/US-KCWIDE/) })
    expect(ysfRowStatus({ action: 'failed', since: 't' }, undefined, true).detail).toBe('Could not link. Check the reflector in Settings → Network logins.')
    expect(ysfRowStatus(ysf('odd'), undefined, true)).toMatchObject({ text: 'Unknown' })
  })

  it('falls back to the linked reflector, then the gateway', () => {
    expect(ysfRowStatus(undefined, 'FCS00290', false)).toEqual({ tone: 'ok', text: 'Linked to FCS00290' })
    expect(ysfRowStatus(undefined, undefined, true)).toMatchObject({ text: 'Idle' })
    expect(ysfRowStatus(undefined, undefined, false)).toMatchObject({ text: 'No report' })
  })
})

describe('M17 reflector row (#275)', () => {
  // `null` leaves a field out.
  const m17 = (action: string, reason?: string, reflector: string | null = 'M17-M17', module: string | null = 'C') => ({
    action,
    since: 't',
    ...(reflector && { reflector }),
    ...(module && { module }),
    ...(reason && { reason }),
  })

  it('writes the reflector and module as M17 does', () => {
    expect(m17Target(m17('linking'))).toBe('M17-M17 C')
    expect(m17Target(m17('linking', undefined, 'M17-M17', null))).toBe('M17-M17')
    expect(m17Target(m17('linking', undefined, null))).toBeUndefined()
    expect(m17Target(undefined)).toBeUndefined()
  })

  it('is linked once the reflector answers, linking until then', () => {
    expect(m17RowStatus(m17('linking', 'established'), true)).toEqual({ tone: 'ok', text: 'Linked to M17-M17 C' })
    expect(m17RowStatus(m17('linking', 'established', null), true)).toEqual({ tone: 'ok', text: 'Linked' })
    expect(m17RowStatus(m17('linking', 'startup'), true)).toEqual({
      tone: 'pending',
      text: 'Linking to M17-M17 C',
      detail: 'Waiting for the reflector to answer',
    })
    expect(m17RowStatus(m17('relinking', 'timer'), true)).toMatchObject({ tone: 'warn', text: 'Relinking to M17-M17 C', detail: expect.stringMatching(/links again by itself/) })
  })

  it('is idle when unlinked, says why, and fails loudly', () => {
    expect(m17RowStatus(m17('unlinked', 'shutdown'), true)).toEqual({ tone: 'pending', text: 'Idle', detail: 'Unlinked: m17-gateway stopped.' })
    expect(m17RowStatus(m17('unlinked', 'timer'), true).detail).toBe('Unlinked after the reflector stopped answering.')
    expect(m17RowStatus(m17('unlinked'), true).detail).toBe('Not linked to a reflector')
    expect(m17RowStatus(m17('failed', 'rejected'), true)).toEqual({
      tone: 'error',
      text: 'Link failed',
      detail: 'M17-M17 C refused the link. Check the reflector and module.',
    })
    expect(m17RowStatus(m17('failed'), true).detail).toBe('Could not link to M17-M17 C. Check the reflector and module.')
    // A failure that names no reflector says so without one.
    expect(m17RowStatus(m17('failed', 'rejected', null, null), true).detail).toBe(
      'The reflector refused the link. Check the reflector and module.',
    )
    expect(m17RowStatus(m17('failed', undefined, null, null), true).detail).toBe('Could not link. Check the reflector and module.')
    expect(m17RowStatus(m17('odd'), true)).toEqual({ tone: 'pending', text: 'Unknown', detail: 'm17-gateway reports “odd”' })
  })

  it('waits for m17-gateway before its first link report', () => {
    expect(m17RowStatus(undefined, true)).toEqual({ tone: 'pending', text: 'Idle', detail: 'Not linked to a reflector' })
    expect(m17RowStatus(undefined, false)).toEqual({ tone: 'pending', text: 'No report', detail: 'm17-gateway has not reported yet' })
  })

  it('follows the config; only a snapshot without modes falls back to m17-gateway', () => {
    expect(m17On({ services: {}, modes: { M17: { enabled: true } } })).toBe(true)
    expect(m17On({ services: { 'm17-gateway': 't' }, modes: { M17: { enabled: false } } })).toBe(false)
    // A DMR hotspot with a stale retained m17-gateway report: the config wins.
    expect(
      m17On({ services: { 'm17-gateway': 't' }, m17_gateway: m17('linking'), modes: { DMR: { enabled: true } } }),
    ).toBe(false)
    // An older server sends no modes at all.
    expect(m17On({ services: {} })).toBe(false)
    expect(m17On({ services: { 'm17-gateway': 't' } })).toBe(true)
    expect(m17On({ services: {}, m17_gateway: m17('linking') })).toBe(true)
  })
})

describe('network rows', () => {
  const base: NetworksSnapshot = { services: { 'dmr-gateway': 't', 'ysf-gateway': 't' } }

  it('waits for the first snapshot', () => {
    expect(networkRows(undefined).map((r) => [r.id, r.status.text])).toEqual([
      ['dmr', 'Waiting'],
      ['ysf', 'Waiting'],
    ])
  })

  it('lists configured networks in order, then reported ones, then YSF', () => {
    const rows = networkRows({
      ...base,
      modes: { DMR: { enabled: true }, YSF: { enabled: true } },
      station: {
        dmr_id: 1234567,
        modem: 'serial',
        dmr: {
          color_code: 1,
          slots: [1, 2],
          networks: [
            { name: 'BM', enabled: true, address: 'bm', port: 62031 },
            { name: 'TGIF', enabled: false, address: 'tgif', port: 62031 },
            { name: 'FreeDMR', enabled: true, address: 'fd', port: 62031 },
          ],
        },
      },
      dmr_networks: {
        XLX: { action: 'linking', state: 'logged_in', module: 'A', since: 't' },
        BM: { action: 'failed', state: 'failed', reason: 'auth', since: 't' },
      },
      ysf_gateway: { action: 'linking', reason: 'established', reflector: 'US-KCWIDE', since: 't' },
    })
    expect(rows.map((r) => [r.id, r.label, r.status.text])).toEqual([
      ['dmr-BM', 'DMR BM', 'Auth failed'],
      ['dmr-TGIF', 'DMR TGIF', 'Off'],
      ['dmr-FreeDMR', 'DMR FreeDMR', 'Waiting'],
      ['dmr-XLX', 'DMR XLX', 'Linked'],
      ['ysf', 'YSF', 'Linked to US-KCWIDE'],
    ])
  })

  it('leaves out modes that are off; without a network list DMR is one row', () => {
    expect(networkRows({ ...base, modes: { DMR: { enabled: false }, YSF: { enabled: false } } })).toEqual([])
    const rows = networkRows({ ...base, modes: { DMR: { enabled: true }, YSF: { enabled: false } } })
    expect(rows.map((r) => [r.id, r.status.text])).toEqual([['dmr', 'Gateway reporting']])
    // No config at all: both rows.
    expect(networkRows({ services: {} }).map((r) => [r.id, r.status.text])).toEqual([
      ['dmr', 'No report'],
      ['ysf', 'No report'],
    ])
  })

  it('adds the M17 reflector on an M17 hotspot (#275)', () => {
    const rows = networkRows({
      services: { 'm17-gateway': 't' },
      modes: { DMR: { enabled: false }, YSF: { enabled: false }, M17: { enabled: true } },
      m17_gateway: { action: 'linking', reason: 'established', reflector: 'M17-M17', module: 'C', since: 't' },
    })
    expect(rows).toEqual([{ id: 'm17', label: 'M17', status: { tone: 'ok', text: 'Linked to M17-M17 C' } }])
    // M17 on in the config before m17-gateway says anything.
    expect(networkRows({ services: {}, modes: { M17: { enabled: true } } }).map((r) => [r.id, r.status.text])).toContainEqual(['m17', 'No report'])
  })
})

describe('firmware description', () => {
  it('reads the board, version and TCXO of MMDVM_HS firmware', () => {
    expect(parseFirmware(DUAL)).toEqual({ board: 'MMDVM_HS_Dual_Hat', version: 'v1.6.1 (20231115_WPSD)', tcxo: '14.7456 MHz' })
    expect(parseFirmware(SIMPLEX)).toEqual({ board: 'MMDVM_HS_Hat', version: 'v1.6.1 (20231115_WPSD)', tcxo: '14.7456 MHz' })
    expect(parseFirmware('ZUMspot-v1.4.17 12.2880 MHz')).toEqual({ board: 'ZUMspot', version: 'v1.4.17', tcxo: '12.2880 MHz' })
  })

  it('leaves out what it cannot read', () => {
    expect(parseFirmware(undefined)).toEqual({})
    expect(parseFirmware('MMDVM_HS_Hat')).toEqual({})
    expect(parseFirmware('MMDVM 20200101 (Repeater) 12MHz')).toEqual({ tcxo: '12 MHz' })
  })
})

describe('radio facts', () => {
  it('formats frequencies and the duplex split', () => {
    expect(mhz(438_650_000)).toBe('438.650000 MHz')
    // The hotspot's split in words, no sign: the only signed offset is the radio's (#439).
    expect(split(438_650_000, 433_650_000)).toBe('TX 5.000 MHz below RX')
    expect(split(433_650_000, 438_650_000)).toBe('TX 5.000 MHz above RX')
    expect(split(438_800_000, 438_812_500)).toBe('TX 0.0125 MHz above RX')
  })

  it('lists the duplex DMR test bed (Pi 5, MMDVM_HS_Dual_Hat, BrandMeister)', () => {
    const facts = radioFacts({
      radio: { rx_frequency_hz: 438_650_000, tx_frequency_hz: 433_650_000, duplex: true },
      modem: { protocol: 1, firmware: DUAL, connection: 'uart', port: '/dev/ttyAMA0', speed: 115200, cpu: 'STM32' },
      station: {
        dmr_id: 3137136,
        modem: 'serial',
        modem_port: '/dev/ttyAMA0',
        dmr: {
          color_code: 1,
          slots: [1, 2],
          networks: [
            { name: 'BM', enabled: true, address: '3104.master.brandmeister.network', port: 62031, id: 313713601 },
            { name: 'TGIF', enabled: false, address: 'tgif.network', port: 62031, id: 1234 },
          ],
        },
      },
    })
    // The hotspot's own frequencies, labelled as its own (#439).
    expect(facts.slice(0, 2).map((f) => f.label)).toEqual(['Hotspot RX', 'Hotspot TX'])
    expect(Object.fromEntries(facts.map((f) => [f.id, [f.value, f.detail]]))).toEqual({
      rx: ['438.650000 MHz', undefined],
      tx: ['433.650000 MHz', undefined],
      duplex: ['Duplex', 'TX 5.000 MHz below RX'],
      'modem-kind': ['MMDVM_HS_Dual_Hat', 'STM32'],
      port: ['/dev/ttyAMA0', 'UART, 115200 baud'],
      firmware: ['v1.6.1 (20231115_WPSD)', 'Protocol 1'],
      tcxo: ['14.7456 MHz', undefined],
      'dmr-id': ['3137136', 'ESSID 01 on BM, ID 1234 on TGIF'],
      cc: ['CC 1', undefined],
      slots: ['TS1 + TS2', undefined],
      masters: ['BM: 3104.master.brandmeister.network:62031', undefined],
    })
    expect(facts.find((f) => f.id === 'masters')!.label).toBe('Master')
    expect(facts.find((f) => f.id === 'firmware')!.full).toBe(DUAL)
  })

  it('lists the simplex YSF test bed (Pi Zero 2 W): no DMR facts', () => {
    const facts = radioFacts({
      radio: { rx_frequency_hz: 438_750_000, tx_frequency_hz: 438_750_000, duplex: false },
      modem: { protocol: 1, firmware: SIMPLEX, port: '/dev/ttyAMA0' },
      station: { dmr_id: 3137136, modem: 'serial', modem_port: '/dev/ttyAMA0' },
    })
    expect(facts.map((f) => [f.id, f.value])).toEqual([
      ['rx', '438.750000 MHz'],
      ['tx', '438.750000 MHz'],
      ['duplex', 'Simplex'],
      ['modem-kind', 'MMDVM_HS_Hat'],
      ['port', '/dev/ttyAMA0'],
      ['firmware', 'v1.6.1 (20231115_WPSD)'],
      ['tcxo', '14.7456 MHz'],
    ])
    expect(facts.find((f) => f.id === 'port')!.detail).toBeUndefined()
  })

  it('names an SPI radio and says it has no MMDVM firmware (#275)', () => {
    const facts = radioFacts({
      radio: { rx_frequency_hz: 433_475_000, tx_frequency_hz: 433_475_000, duplex: false },
      modem: { firmware: 'SX1255', modes: ['M17'], connection: 'spi', port: '/dev/spidev0.0' },
    })
    expect(facts.map((f) => [f.id, f.value, f.detail])).toEqual([
      ['rx', '433.475000 MHz', undefined],
      ['tx', '433.475000 MHz', undefined],
      ['duplex', 'Simplex', undefined],
      ['modem-kind', 'SX1255', 'Radio on SPI, driven by m17-gateway'],
      ['port', '/dev/spidev0.0', 'SPI'],
      ['firmware', 'None', 'An SPI radio runs no MMDVM firmware'],
    ])
    // No MMDVM TCXO on an SPI radio: no row, not *Not reported*.
    expect(facts.some((f) => f.id === 'tcxo')).toBe(false)
    // A viewer gets no port (decision 53); a radio without a description.
    const viewer = radioFacts({ modem: { connection: 'spi' } })
    expect(viewer.find((f) => f.id === 'modem-kind')?.value).toBe('Not reported')
    expect(viewer.find((f) => f.id === 'port')?.value).toBe('Not reported')
  })

  it('says what is not reported, and uses the config before the modem answers', () => {
    expect(radioFacts(undefined)).toEqual([])
    const bare = radioFacts({})
    expect(bare.map((f) => [f.id, f.value])).toEqual([
      ['modem-kind', 'Not reported'],
      ['port', 'Not reported'],
      ['firmware', 'Not reported'],
      ['tcxo', 'Not reported'],
    ])
    const configured = radioFacts({ station: { dmr_id: 1, modem: 'serial', modem_port: '/dev/ttyUSB0' } })
    expect(configured.find((f) => f.id === 'port')).toMatchObject({ value: '/dev/ttyUSB0', detail: 'Configured' })
    const none = radioFacts({ station: { dmr_id: 1, modem: 'null' } })
    expect(none.find((f) => f.id === 'modem-kind')!.value).toBe('No modem')
    expect(none.find((f) => f.id === 'port')).toMatchObject({ value: 'None' })
    // A viewer's snapshot has no port (decision 53): no row, not "Not reported".
    const viewer = radioFacts({ station: { dmr_id: 1, modem: 'serial' } })
    expect(viewer.find((f) => f.id === 'port')).toBeUndefined()
    // A firmware text it can't read is shown as it is.
    const odd = radioFacts({ modem: { firmware: 'Some modem' } })
    expect(odd.find((f) => f.id === 'modem-kind')!.value).toBe('MMDVM modem')
    expect(odd.find((f) => f.id === 'firmware')).toEqual({ id: 'firmware', label: 'Firmware', value: 'Some modem' })
    expect(radioFacts({ modem: { firmware: 'Some modem', protocol: 2 } }).find((f) => f.id === 'firmware')!.detail).toBe('Protocol 2')
  })

  it('names a master alone where the address isn\'t shown (a viewer, decision 53)', () => {
    expect(masterText({ name: 'BM', enabled: true })).toBe('BM')
    expect(masterText({ name: 'BM', enabled: true, address: 'a' })).toBe('BM: a')
    expect(masterText({ name: 'BM', enabled: true, address: 'a', port: 1 })).toBe('BM: a:1')
  })

  it('lists several masters, a simplex slot and none', () => {
    const dmr = (slots: number[], networks: NonNullable<NonNullable<Snapshot['station']>['dmr']>['networks']) =>
      radioFacts({ station: { dmr_id: 1234567, modem: 'serial', dmr: { color_code: 7, slots, networks } } })
    const two = dmr([2], [
      { name: 'BM', enabled: true, address: 'a', port: 1 },
      { name: 'TGIF', enabled: true, address: 'b', port: 2 },
    ])
    expect(two.find((f) => f.id === 'masters')).toMatchObject({ label: 'Masters', value: 'BM: a:1, TGIF: b:2', mono: true })
    expect(two.find((f) => f.id === 'slots')).toMatchObject({ value: 'TS2', detail: 'Simplex: one slot' })
    expect(two.find((f) => f.id === 'dmr-id')!.detail).toBeUndefined()
    const none = dmr([], [])
    expect(none.find((f) => f.id === 'masters')).toMatchObject({ label: 'Masters', value: 'None', mono: false })
    expect(none.find((f) => f.id === 'slots')!.value).toBe('None')
  })
})

describe('TRX state', () => {
  const call = (source: string, state = 'start'): Call => ({ mode: 'DMR', source, from: 'N0CALL', to: 'TG 9', started: 't', state })

  it('listens, receives and transmits', () => {
    const s = { modem_open: true, mode: 'idle', last_heard: [] as Call[] }
    expect(trxState(s, true)).toEqual({ tone: 'ok', text: 'Listening' })
    expect(trxState({ ...s, last_heard: [call('rf')] }, true)).toMatchObject({ dir: 'RX', text: 'RX', detail: 'DMR from a radio' })
    expect(trxState({ ...s, last_heard: [call('network')] }, true)).toMatchObject({ dir: 'TX', text: 'TX', detail: 'DMR from the network' })
    // Not live: an active call may have ended.
    expect(trxState({ ...s, last_heard: [call('rf')] }, false)).toEqual({ tone: 'ok', text: 'Listening' })
    expect(trxState({ ...s, last_heard: [call('rf', 'end')] }, true).dir).toBeUndefined()
  })

  it('is off the air without a modem or in an error state', () => {
    expect(trxState(undefined, true)).toEqual({ tone: 'pending', text: 'Waiting' })
    expect(trxState({ last_heard: [] }, true)).toEqual({ tone: 'pending', text: 'Unknown' })
    expect(trxState({ modem_open: false, last_heard: [] }, true)).toMatchObject({ tone: 'error', text: 'Off air' })
    expect(trxState({ modem_open: true, mode: 'error', last_heard: [] }, true)).toMatchObject({ tone: 'error', text: 'Off air' })
    expect(trxState({ modem_open: true, mode: 'lockout', last_heard: [] }, true)).toMatchObject({ tone: 'warn', text: 'Lockout' })
  })
})
