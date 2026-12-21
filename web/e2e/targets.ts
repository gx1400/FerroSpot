// The FerroSpot instances the suite talks to. scripts/ux-test.sh starts them
// from the image under test and sets these variables; each is reached only over
// HTTP, as a phone or laptop on the network would. The test runner has no shell
// on the instances and no container access, so no test can depend on one: the
// Pi is headless (NFR-1, NFR-11).

const env = (name: string, fallback: string) => process.env[name] || fallback

export const TARGETS = {
  /** Simulator config and busy simulated traffic. */
  sim: env('FSP_UX_SIM', 'http://127.0.0.1:18080'),
  /** First start: no config file, nothing written to it. */
  fresh: env('FSP_UX_FRESH', 'http://127.0.0.1:18081'),
  /** A config file with a syntax mistake. */
  invalid: env('FSP_UX_INVALID', 'http://127.0.0.1:18082'),
  /** First start with a writable config, for the operator journey. */
  journey: env('FSP_UX_JOURNEY', 'http://127.0.0.1:18083'),
  /** The simulator under `/ferrospot` behind Caddy (#205 part B), which
   * passes the path through (`[web] base_path`). */
  proxied: env('FSP_UX_PROXIED', 'http://127.0.0.1:18084/ferrospot'),
  /** The simulator with the station's lookup default off (`[web] lookup =
   * "off"`, #304). */
  nolookup: env('FSP_UX_NOLOOKUP', 'http://127.0.0.1:18086'),
}

/** The same instance at `/edge/ferrospot`, through a Caddy site that strips
 * `/edge` and sends `X-Forwarded-Prefix: /edge`. Not in `TARGETS`: one
 * instance, one admin account. */
export const PROXIED_EDGE = env('FSP_UX_PROXIED_EDGE', 'http://127.0.0.1:18085/edge/ferrospot')

/** Host and port of a target URL, for the cuttable proxy. */
export function hostPort(url: string): { host: string; port: number } {
  const u = new URL(url)
  return { host: u.hostname, port: Number(u.port || 80) }
}

/** Issue link for test annotations. */
export const issue = (n: number) => ({
  type: 'issue',
  description: `https://github.com/gx1400/FerroSpot/issues/${n}`,
})
