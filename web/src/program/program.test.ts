// Program your radio (#439): the facts, each only when known, and the copied text.
import { describe, expect, it } from 'vitest'
import type { Call } from '../feed.ts'
import type { Provider } from '../links/api.ts'
import { programSections, programSlots, programText, slotsText, type ProgramSection, type ProgramSnapshot } from './program.ts'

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

describe('the radio side', () => {
  it('is the same frequency both ways on simplex, with no offset', () => {
    const s = programSections(snap({ radio: SIMPLEX }), undefined)
    expect(facts(s, 'radio')).toEqual({
      'Your radio receives': '438.750 MHz',
      'Your radio transmits': '438.750 MHz',
      Offset: 'None',
    })
    expect(s[0]?.note).toBe('Simplex: your radio receives and transmits on the same frequency, with no offset.')
  })

  it("swaps the hotspot's frequencies on duplex: the radio transmits where the hotspot receives", () => {
    const s = programSections(snap({ radio: DUPLEX }), undefined)
    expect(facts(s, 'radio')).toEqual({
      'Your radio receives': '433.650 MHz',
      'Your radio transmits': '438.650 MHz',
      Offset: '+5.000 MHz',
    })
    expect(s[0]?.note).toBe(
      "Duplex: your radio transmits on the hotspot's receive frequency and receives on its transmit frequency.",
    )
  })

  it('says split frequency for a simplex hotspot on two frequencies, with a negative offset', () => {
    const s = programSections(snap({ radio: { rx_frequency_hz: 433_650_000, tx_frequency_hz: 438_650_000, duplex: false } }), undefined)
    expect(facts(s, 'radio')).toMatchObject({ 'Your radio receives': '438.650 MHz', Offset: '−5.000 MHz' })
    expect(s[0]?.note).toBe(
      "Split frequency: your radio transmits on the hotspot's receive frequency and receives on its transmit frequency.",
    )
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
      'Talkgroups on TS2': 'Static: TG 91 (Worldwide), TG 3129 · Heard: TG 313136',
      'Parrot (echo test)': 'Private call 9990 (on TS2)',
      'Admit criteria': 'Colour code',
    })
    expect(s.find((x) => x.id === 'dmr')?.facts.find((f) => f.id === 'tg2')?.wide).toBe(true)
    expect(s.find((x) => x.id === 'dmr')?.note).toMatch(/set Admit criteria to Colour code .* RX group list/)
  })

  it('shows only heard talkgroups without statics, and a parrot without slots', () => {
    const s = programSections(snap({ radio: DUPLEX, station: dmr([1, 2]), last_heard: [call(1, 'TG 91')] }), [
      provider({ parrot: { how: 'radio', privateCall: 9990, slots: [] } }),
    ])
    expect(facts(s, 'dmr')).toMatchObject({ 'Talkgroups on TS1': 'Heard: TG 91', 'Parrot (echo test)': 'Private call 9990' })
    expect(facts(s, 'dmr')).not.toHaveProperty('Talkgroups on TS2')
  })

  it('leaves the parrot out when it is not a private call', () => {
    const s = programSections(snap({ station: dmr([2]) }), [provider({ parrot: { how: 'radio', slots: [2] } })])
    expect(facts(s, 'dmr')).not.toHaveProperty('Parrot (echo test)')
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
    // DMR on, no providers (a viewer): no talkgroups or parrot rows.
    const d = programSections(snap({ station: dmr([2]) }), undefined)
    expect(Object.keys(facts(d, 'dmr'))).toEqual(['Colour code', 'Timeslot', 'Admit criteria'])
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
        "In each channel for this hotspot, set Admit criteria to Colour code and put the talkgroups above in the channel's RX group list (receive group list). The radio stays silent for a talkgroup that isn't on that list.",
      ].join('\n'),
    )
  })

  it('leaves a section without a note at its facts', () => {
    expect(programText([{ id: 'ysf', title: 'YSF', facts: [{ id: 'room', label: 'Room', value: 'X' }] }])).toBe(
      'Program your radio\n\nYSF\nRoom: X',
    )
  })
})
