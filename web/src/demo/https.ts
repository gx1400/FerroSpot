// The demo's `GET /api/v1/https` (#100 part C1): HTTPS on with own files and
// a Let's Encrypt-style certificate (fs-ux's UI criteria line 15), and
// `?demo-https=<state>` for the other states the tests and screenshots use.
import type { HttpsStatus } from '../https/api.ts'

export const DEMO_HTTPS_STATES = ['on', 'off', 'starting', 'selfsigned', 'degraded', 'error'] as const
export type DemoHttpsState = (typeof DEMO_HTTPS_STATES)[number]

const DAY = 86_400

const FINGERPRINT =
  '3F:A2:91:0C:5B:7E:44:D8:19:6A:E3:02:BC:7F:58:91:0D:A4:66:2E:F1:83:C9:57:0B:3D:E8:14:A6:72:9F:C5'
const PIN = '8C:1E:D7:42:A9:30:6F:B5:E2:17:9C:48:0A:D3:65:BE:71:F4:2C:89:56:0E:AB:D1:38:C6:4F:97:23:E0:7A:15'

export function demoHttps(state: DemoHttpsState, now: number): HttpsStatus {
  const secs = Math.floor(now / 1000)
  const files: HttpsStatus = {
    enabled: true,
    source: 'files',
    state: 'serving',
    port: 8443,
    redirect_http: false,
    overridden_by_env: [],
    certificate: {
      names: ['hotspot.example.net', 'pi5.local'],
      not_before: secs - 4 * DAY,
      not_after: secs + 86 * DAY,
      fingerprint_sha256: FINGERPRINT,
      spki_sha256: PIN,
      issuer: "C=US, O=Let's Encrypt, CN=E7",
      self_signed: false,
    },
  }
  switch (state) {
    case 'on':
      return files
    case 'off':
      return { enabled: false, state: 'off', redirect_http: false, overridden_by_env: [] }
    case 'starting':
      return { enabled: true, source: 'self_signed', state: 'starting', redirect_http: false, overridden_by_env: [] }
    case 'selfsigned':
      return {
        ...files,
        source: 'self_signed',
        certificate: {
          ...files.certificate!,
          names: ['pi5', 'pi5.local', '192.168.1.40', 'fe80::1', 'hotspot.lan', 'pi5.home.arpa'],
          not_after: secs + 365 * DAY,
          issuer: 'CN=pi5',
          self_signed: true,
        },
      }
    case 'degraded':
      return {
        ...files,
        last_error: {
          code: 'keyMismatch',
          params: {},
          message: "The private key doesn't belong to the certificate.",
          next_step: 'Choose the key file that was created together with this certificate.',
        },
        last_error_at: secs - 25 * 60,
      }
    case 'error':
      return {
        enabled: true,
        source: 'files',
        state: 'error',
        redirect_http: false,
        overridden_by_env: [],
        last_error: {
          code: 'portInUse',
          params: { port: '8443' },
          message: 'Port 8443 is already used by another program.',
          next_step: 'Choose a different HTTPS port, or stop the program using it.',
        },
        last_error_at: secs - 40 * 60,
      }
  }
}

/** `?demo-https=` read as a state; anything else is the default, *on*. */
export const demoHttpsState = (param: string | null): DemoHttpsState =>
  (DEMO_HTTPS_STATES as readonly string[]).includes(param ?? '') ? (param as DemoHttpsState) : 'on'
