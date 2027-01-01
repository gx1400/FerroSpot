// The strip's address rules (#972, fs-ux's UI criteria lines 3 to 15).
import { describe, expect, it } from 'vitest'
import { addressLine } from './addresses.ts'

const eth0 = { name: 'eth0', ipv4: '192.168.1.20', ipv6: '2001:db8:a1b2:10::20' }
const wlan0 = { name: 'wlan0', ipv4: '192.168.1.31' }

describe('addressLine', () => {
  it('shows nothing while unknown, and says when there is no address', () => {
    expect(addressLine(undefined)).toEqual({ kind: 'none' })
    expect(addressLine([])).toEqual({ kind: 'missing', spoken: 'No network address' })
    expect(addressLine([{ name: 'eth0' }])).toEqual({ kind: 'missing', spoken: 'No network address' })
  })

  it('names no interface when only one has an address', () => {
    expect(addressLine([eth0])).toEqual({
      kind: 'shown',
      segments: [{ ips: ['192.168.1.20', '2001:db8:a1b2:10::20'] }],
      more: 0,
      spoken: 'IP addresses: 192.168.1.20, 2001:db8:a1b2:10::20',
    })
    expect(addressLine([{ name: 'wlan0', ipv6: '2001:db8::9' }, { name: 'eth1' }])).toMatchObject({
      segments: [{ ips: ['2001:db8::9'] }],
    })
  })

  it('names each interface when there are several, in the order sent', () => {
    expect(addressLine([eth0, wlan0])).toEqual({
      kind: 'shown',
      segments: [
        { name: 'eth0', ips: ['192.168.1.20', '2001:db8:a1b2:10::20'] },
        { name: 'wlan0', ips: ['192.168.1.31'] },
      ],
      more: 0,
      spoken: 'IP addresses: eth0 192.168.1.20, 2001:db8:a1b2:10::20; wlan0 192.168.1.31',
    })
  })

  it('shows three and counts the rest, and reads every one', () => {
    const vpn = (name: string, ipv4: string) => ({ name, ipv4 })
    const line = addressLine([eth0, wlan0, vpn('tailscale0', '100.64.0.7'), vpn('wg0', '10.8.0.2'), vpn('zt0', '10.9.0.3')])
    expect(line).toMatchObject({ kind: 'shown', more: 2 })
    if (line.kind !== 'shown') throw new Error(line.kind)
    expect(line.segments.map((s) => s.name)).toEqual(['eth0', 'wlan0', 'tailscale0'])
    expect(line.spoken).toContain('wg0 10.8.0.2; zt0 10.9.0.3')
  })
})
