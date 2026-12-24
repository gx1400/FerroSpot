// Program your radio (#439): the facts, each only when known, and the copied text.
import { describe, expect, it } from 'vitest'
import type { Call } from '../feed.ts'
import type { Provider } from '../links/api.ts'
import {
  linksGap,
  programSections,
  programSlots,
  programText,
  slotsText,
  type ProgramSection,
  type ProgramSnapshot,
} from './program.ts'

const SIMPLEX = { rx_frequency_hz: 438_750_000, tx_frequency_hz: 438_750_000, duplex: false }
const DUPLEX = { rx_frequency_hz: 438_650_000, tx_frequency_hz: 433_650_000, duplex: true }
const dmr = (slots: number[], color_code = 1) => ({ dmr_id: 1234567, modem: 'serial', dmr: { color_code, slots, networks: [] } })

const call = (slot: number, to: string, mode = 'DMR'): Call => ({
  mode,
  source: 'network',
  slot,
  from: 'N0CALL',
  to,
  started: '2026-12-20T12:00:00Z',
  state: 'end',
})

const snap = (over: Partial<ProgramSnapshot> = {}): ProgramSnapshot => ({ last_heard: [], ...over })

const provider = (over: Partial<Provider>): Provider => ({
  mode: 'dmr',
  callMode: 'DMR',
  how: 'unavailable',
  actions: [],
  slots: [],
  selected: {},
  ...over,
})

/** label → value (detail) of one section. */
function facts(sections: ProgramSection[], id: ProgramSection['id']): Record<string, string> {
  const sec = sections.find((s) => s.id === id)
  return Object.fromEntries((sec?.facts ?? []).map((f) => [f.label, f.detail ? `${f.value} (${f.detail})` : f.value]))
}

const radio = (rx_frequency_hz: number, tx_frequency_hz: number, duplex: boolean) => ({
  rx_frequency_hz,
  tx_frequency_hz,
  duplex,
})
const REVERSE = (tx: string, rx: string) =>
  `The hotspot is the other end of the link, so its own numbers are the reverse: it transmits on ${tx} MHz and listens on ${rx} MHz. The Radio card and Settings show those as the hotspot's TX and RX.`

describe('the radio side', () => {
  // The three cases of the UI criteria (#439, line 7), in full, so nobody has to work out the swap again.
  it('hotspot TX 433.800 · RX 438.800: the radio receives 433.800, transmits 438.800, +5.000 above', () => {
    const s = programSections(snap({ radio: radio(438_800_000, 433_800_000, true) }), undefined)
    expect(facts(s, 'radio')).toEqual({
      'Your radio receives': '433.800 MHz',
      'Your radio transmits': '438.800 MHz',
      Offset: '+5.000 MHz (Transmit is 5.000 MHz above receive.)',
    })
    expect(s[0]?.note).toBe(REVERSE('433.800', '438.800'))
    expect(s[0]?.facts.map((f) => [f.id, !!f.wide, !!f.mono])).toEqual([
      ['rx', false, true],
      ['tx', false, true],
      ['offset', true, true],
    ])
  })

  it('hotspot TX 438.800 · RX 433.800: the radio receives 438.800, transmits 433.800, −5.000 below', () => {
    const s = programSections(snap({ radio: radio(433_800_000, 438_800_000, false) }), undefined)
    expect(facts(s, 'radio')).toEqual({
      'Your radio receives': '438.800 MHz',
      'Your radio transmits': '433.800 MHz',
      Offset: '−5.000 MHz (Transmit is 5.000 MHz below receive.)',
    })
    // The same note for a duplex hotspot and a simplex one on two frequencies.
    expect(s[0]?.note).toBe(REVERSE('438.800', '433.800'))
  })

  it('438.800 simplex: one frequency both ways, offset None, no reverse note', () => {
    const s = programSections(snap({ radio: radio(438_800_000, 438_800_000, false) }), undefined)
    expect(facts(s, 'radio')).toEqual({
      'Your radio receives': '438.800 MHz',
      'Your radio transmits': '438.800 MHz',
      Offset: 'None',
    })
    expect(s[0]?.note).toBe('Simplex: your radio receives and transmits on the same frequency, with no offset.')
  })

  it('shows the frequencies exactly as configured, never rounded', () => {
    const s = programSections(snap({ radio: radio(438_806_250, 438_812_500, false) }), undefined)
    expect(facts(s, 'radio')).toEqual({
      'Your radio receives': '438.8125 MHz',
      'Your radio transmits': '438.80625 MHz',
      Offset: '−0.00625 MHz (Transmit is 0.00625 MHz below receive.)',
    })
    expect(s[0]?.note).toBe(REVERSE('438.8125', '438.80625'))
  })
})

describe('timeslots', () => {
  it("uses the config's slots: TS2 on simplex, both on duplex", () => {
    expect(facts(programSections(snap({ radio: SIMPLEX, station: dmr([2]) }), undefined), 'dmr')).toMatchObject({
      'Colour code': '1',
      Timeslot: 'TS2 (Simplex hotspot: set every channel to this slot.)',
    })
    expect(facts(programSections(snap({ radio: DUPLEX, station: dmr([2, 1], 7) }), undefined), 'dmr')).toMatchObject({
      'Colour code': '7',
      Timeslot: 'TS1 and TS2 (Duplex hotspot: both slots work.)',
    })
  })

  it('falls back to the rule while DMR is on without its settings, and to nothing while it is off', () => {
    const on = { DMR: { enabled: true } }
    expect(programSlots(snap({ radio: SIMPLEX, modes: on }))).toEqual([2])
    expect(programSlots(snap({ radio: DUPLEX, modes: on }))).toEqual([1, 2])
    expect(programSlots(snap({ modes: on }))).toBeUndefined()
    expect(programSlots(snap({ radio: DUPLEX, modes: { DMR: { enabled: false } } }))).toBeUndefined()
    expect(programSlots(snap({ radio: DUPLEX }))).toBeUndefined()
    expect(programSlots(snap({ radio: DUPLEX, station: dmr([]), modes: on }))).toEqual([1, 2])
    // Without its settings there is no colour code to show.
    expect(Object.keys(facts(programSections(snap({ radio: SIMPLEX, modes: on }), undefined), 'dmr'))).toEqual([
      'Timeslot',
      'Admit criteria',
    ])
  })

  it('words one or two slots', () => {
    expect(slotsText([1])).toBe('TS1')
    expect(slotsText([1, 2])).toBe('TS1 and TS2')
    expect(slotsText([])).toBe('TS0')
  })
})

describe('talkgroups and the parrot', () => {
  it('lists the statics, then the talkgroups heard, per slot in use', () => {
    const s = programSections(
      snap({
        radio: SIMPLEX,
        station: dmr([2]),
        last_heard: [call(2, 'TG 313136'), call(2, 'TG 91'), call(1, 'TG 3100'), call(2, 'TG 9', 'YSF')],
      }),
      [
        provider({
          slots: [
            { slot: 2, how: 'radio', ranges: [], statics: [{ talkgroup: 91, name: 'Worldwide' }, { talkgroup: 3129 }] },
          ],
          parrot: { how: 'radio', privateCall: 9990, slots: [1, 2] },
        }),
      ],
    )
    expect(facts(s, 'dmr')).toEqual({
      'Colour code': '1',
      Timeslot: 'TS2 (Simplex hotspot: set every channel to this slot.)',
      'Talkgroups on TS2': 'Static: TG\u00a091 (Worldwide), TG\u00a03129 · Heard: TG\u00a0313136',
      'Parrot (echo test)': 'Private call 9990 (on TS2)',
      'Admit criteria': 'Colour code',
    })
    expect(s.find((x) => x.id === 'dmr')?.facts.find((f) => f.id === 'tg2')?.wide).toBe(true)
    expect(s.find((x) => x.id === 'dmr')?.note).toBe(
      "In each channel for this hotspot, set Admit criteria to Colour code and put the talkgroups above in the channel's RX group list (receive group list). The radio stays silent for a talkgroup that isn't on that list.",
    )
  })

  it('shows only heard talkgroups without statics, and a parrot without slots', () => {
    const s = programSections(snap({ radio: DUPLEX, station: dmr([1, 2]), last_heard: [call(1, 'TG 91')] }), [
      provider({ parrot: { how: 'radio', privateCall: 9990, slots: [] } }),
    ])
    expect(facts(s, 'dmr')).toMatchObject({ 'Talkgroups on TS1': 'Heard: TG\u00a091', 'Parrot (echo test)': 'Private call 9990' })
    expect(facts(s, 'dmr')).not.toHaveProperty('Talkgroups on TS2')
  })

  // "TG" and its number never wrap apart on a 360 px phone.
  it('keeps TG and its number together with a no-break space', () => {
    const s = programSections(snap({ station: dmr([2]), last_heard: [call(2, 'TG 91')] }), [
      provider({ slots: [{ slot: 2, how: 'radio', ranges: [], statics: [{ talkgroup: 3100, name: 'USA' }] }] }),
    ])
    const row = s[0]?.facts.find((f) => f.id === 'tg2')?.value
    expect(row).toBe('Static: TG\u00a03100 (USA) · Heard: TG\u00a091')
    expect(row).not.toMatch(/TG \d/)
  })

  it('leaves the parrot out when it is not a private call', () => {
    const s = programSections(snap({ station: dmr([2]) }), [provider({ parrot: { how: 'radio', slots: [2] } })])
    expect(facts(s, 'dmr')).not.toHaveProperty('Parrot (echo test)')
  })
})

// A slot on *Radio and web* (#510): calls for the talkgroup chosen on the
// Networks page come back to the radio on TG 9 (fs-ux's #510 addendum).
describe('a slot on Radio and web', () => {
  const web = (how: 'live' | 'radio', key?: number) =>
    provider({ slots: [{ slot: 2, how, ranges: [], statics: [{ talkgroup: 3100 }], ...(key !== undefined && { key }) }] })
  const heard = [call(2, 'TG 9'), call(2, 'TG 91')]

  it('lists TG 9 on the slot and says once to put it in the RX group list', () => {
    const s = programSections(snap({ radio: DUPLEX, station: dmr([1, 2]), last_heard: heard }), [web('live', 9)])
    const sec = s.find((x) => x.id === 'dmr')
    expect(facts(s, 'dmr')['Talkgroups on TS2']).toBe('Radio and web: TG\u00a09 · Static: TG\u00a03100 · Heard: TG\u00a091')
    expect(sec?.hints).toEqual(["TS2 uses Radio and web: put TG\u00a09 in that channel's RX group list."])
    expect(programText(s)).toContain(
      "\nAdmit criteria: Colour code\nTS2 uses Radio and web: put TG\u00a09 in that channel's RX group list.\nIn each channel",
    )
  })

  it.each([
    ['Radio only', web('radio')],
    ['a custom rule keyed on another talkgroup', web('live', 8)],
  ])('has no TG 9 line for %s', (_, p) => {
    const s = programSections(snap({ station: dmr([2]), last_heard: heard }), [p])
    expect(s[0]?.hints).toBeUndefined()
    expect(facts(s, 'dmr')['Talkgroups on TS2']).toBe('Static: TG\u00a03100 · Heard: TG\u00a09, TG\u00a091')
  })
})

describe('what is left out', () => {
  it('has nothing before the hotspot says anything', () => {
    expect(programSections(undefined, undefined)).toEqual([])
    expect(programSections(snap(), undefined)).toEqual([])
  })

  it('shows only the sections and facts it knows', () => {
    const s = programSections(snap({ radio: SIMPLEX }), [])
    expect(s.map((x) => x.id)).toEqual(['radio'])
    // DMR on, no providers (signed out, or not loaded yet): no talkgroups or parrot rows.
    const d = programSections(snap({ station: dmr([2]) }), undefined)
    expect(Object.keys(facts(d, 'dmr'))).toEqual(['Colour code', 'Timeslot', 'Admit criteria'])
    // So the advice doesn't point at talkgroups above: there are none.
    expect(d.find((x) => x.id === 'dmr')?.note).toBe(
      "In each channel for this hotspot, set Admit criteria to Colour code and put the talkgroups you use in the channel's RX group list (receive group list). The radio stays silent for a talkgroup that isn't on that list.",
    )
  })

  it('shows what applies to YSF: the room and the parrot when known', () => {
    const on = { YSF: { enabled: true } }
    const bare = programSections(snap({ radio: SIMPLEX, modes: on }), undefined)
    expect(bare.map((x) => x.id)).toEqual(['radio', 'ysf'])
    expect(bare[1]?.facts).toEqual([])
    expect(bare[1]?.note).toBe('YSF has no colour code or timeslot: set your radio to C4FM digital on the frequencies above.')
    const linked = programSections(snap({ modes: on, ysf_link: 'US-KCWide' }), [
      provider({ mode: 'ysf', callMode: 'YSF', parrot: { how: 'link', search: 'Parrot', slots: [] } }),
    ])
    expect(facts(linked, 'ysf')).toEqual({
      Room: 'US-KCWide',
      'Parrot (echo test)': 'Link to a parrot room (Search the rooms for "Parrot")',
    })
    expect(programSections(snap({ modes: { YSF: { enabled: false } } }), undefined)).toEqual([])
  })
})

describe('when the links call failed', () => {
  const failedDmr = { text: "The static talkgroups and the parrot couldn't be loaded.", warn: true }
  const failedYsf = { text: "The parrot couldn't be loaded.", warn: true }

  it('says so with the warning icon in each section that lost rows, never in the frequencies', () => {
    const both = { DMR: { enabled: true }, YSF: { enabled: true } }
    const s = programSections(snap({ radio: SIMPLEX, modes: both }), undefined, 'failed')
    expect(s.map((x) => [x.id, x.notice])).toEqual([
      ['radio', undefined],
      ['dmr', failedDmr],
      ['ysf', failedYsf],
    ])
    expect(programSections(snap({ station: dmr([2]) }), [])[0]?.notice).toBeUndefined()
  })

  // fs-ux's line-16 ruling: the YSF parrot row never goes missing without a word.
  it('says so in the YSF section with DMR off', () => {
    const s = programSections(snap({ radio: SIMPLEX, modes: { YSF: { enabled: true } } }), undefined, 'failed')
    expect(s.map((x) => x.id)).toEqual(['radio', 'ysf'])
    expect(s[1]?.notice).toEqual(failedYsf)
    expect(programText(s)).toContain("\n\nYSF\nThe parrot couldn't be loaded.\nYSF has no colour code")
  })

  it('tells the gap from the links call: failed only without providers', () => {
    expect(linksGap({ providers: [] })).toBeUndefined()
    expect(linksGap({ error: 'offline' })).toBe('failed')
    expect(linksGap({ providers: [], error: 'offline' })).toBeUndefined()
    // Loading: nothing yet, the rows arrive below the frequencies.
    expect(linksGap({})).toBeUndefined()
  })
})

describe('the copied text', () => {
  it('is every fact and note as plain lines', () => {
    const s = programSections(snap({ radio: SIMPLEX, station: dmr([2]) }), undefined)
    expect(programText(s)).toBe(
      [
        'Program your radio',
        '',
        'Frequencies',
        'Your radio receives: 438.750 MHz',
        'Your radio transmits: 438.750 MHz',
        'Offset: None',
        'Simplex: your radio receives and transmits on the same frequency, with no offset.',
        '',
        'DMR',
        'Colour code: 1',
        'Timeslot: TS2 (Simplex hotspot: set every channel to this slot.)',
        'Admit criteria: Colour code',
        "In each channel for this hotspot, set Admit criteria to Colour code and put the talkgroups you use in the channel's RX group list (receive group list). The radio stays silent for a talkgroup that isn't on that list.",
      ].join('\n'),
    )
  })

  it("names the hotspot first and leaves out the note with the hotspot's frequencies", () => {
    const s = programSections(snap({ radio: DUPLEX, station: dmr([2]) }), undefined, 'failed')
    expect(programText(s, 'ferro-pi5')).toBe(
      [
        'Program your radio for ferro-pi5',
        '',
        'Frequencies',
        'Your radio receives: 433.650 MHz',
        'Your radio transmits: 438.650 MHz',
        'Offset: +5.000 MHz (Transmit is 5.000 MHz above receive.)',
        '',
        'DMR',
        'Colour code: 1',
        'Timeslot: TS2 (Simplex hotspot: set every channel to this slot.)',
        'Admit criteria: Colour code',
        "The static talkgroups and the parrot couldn't be loaded.",
        "In each channel for this hotspot, set Admit criteria to Colour code and put the talkgroups you use in the channel's RX group list (receive group list). The radio stays silent for a talkgroup that isn't on that list.",
      ].join('\n'),
    )
  })

  it('leaves a section without a note at its facts', () => {
    expect(programText([{ id: 'ysf', title: 'YSF', facts: [{ id: 'room', label: 'Room', value: 'X' }] }])).toBe(
      'Program your radio\n\nYSF\nRoom: X',
    )
  })
})
