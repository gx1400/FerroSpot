// Which digital modes a service restart interrupts (`apply/idle.rs`): the
// one map behind the review sheet's off-the-air line (settings/words.ts) and
// the System page's Restart (#126), so both say the same.

/** A mode and the gateway that carries it. `key` is its config table,
 * `name` the protocol's name (never translated), as the feed keys it. */
export interface CarriedMode {
  key: string
  name: string
  service: string
}

/** MMDVM-Host carries them all. */
const CARRIED: readonly CarriedMode[] = [
  { key: 'dmr', name: 'DMR', service: 'dmrgateway' },
  { key: 'ysf', name: 'YSF', service: 'ysfgateway' },
  { key: 'dstar', name: 'D-Star', service: 'dstargateway' },
  { key: 'm17', name: 'M17', service: 'm17-gateway' },
]

/** Services that carry no mode: the screen, and the broker (the feed and
 * the remote commands, not the radio). */
const CARRY_NONE: readonly string[] = ['mmdvm-display', 'mosquitto']

/** What restarting `service` cuts: the radio itself (`air`, every mode), a
 * mode's network (`network`, a gateway) or nothing (`none`). A service this
 * page doesn't know counts as `air`, as the hotspot takes it. */
export function carries(service: string): 'air' | 'network' | 'none' {
  if (CARRY_NONE.includes(service)) return 'none'
  return CARRIED.some((m) => m.service === service) ? 'network' : 'air'
}

/** The modes that are on (`isOn`) and interrupted while `services` restart. */
export function interrupted(services: readonly string[], isOn: (mode: CarriedMode) => boolean): string[] {
  const all = services.some((s) => carries(s) === 'air')
  return CARRIED.filter((m) => isOn(m) && (all || services.includes(m.service))).map((m) => m.name)
}
