// The System page (#126): every section from the API and the feed, its
// loading and error states, and the links to the Logs page.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILD } from '../about/info.test.ts'
import type { Feed } from '../feed.ts'
import { DISPLAY_DEFAULTS, displayPref } from '../prefs/display.ts'
import { clearQueries } from '../query.ts'
import { demoSystem } from '../demo/system.ts'
import { resetSystem } from '../system/api.ts'
import System from './System.tsx'

// The shared connection (connection.ts) is replaced by a fixed feed.
const conn = vi.hoisted(() => ({ feed: { stream: 'connecting' } as Feed }))
vi.mock('../connection.ts', () => ({
  feedSlice: () => 'slice',
  useFeedSlice: () => conn.feed,
}))

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let routes: Record<string, () => Response | Promise<Response>>

beforeEach(() => {
  clearQueries()
  resetSystem()
  conn.feed = { stream: 'connecting' }
  routes = {
    '/api/v1/system': () => reply(demoSystem(Date.now())),
    '/api/v1/about': () => reply({ build: BUILD }),
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      const handler = routes[path]
      return handler ? handler() : new Promise<Response>(() => {})
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  clearQueries()
  displayPref.set(DISPLAY_DEFAULTS)
})

const card = (name: string) => screen.getByRole('region', { name })

describe('System page', () => {
  it('shows each service with its uptime, last exit, restarts and log link', async () => {
    render(<System />)
    expect(screen.getByRole('heading', { level: 1, name: 'System' })).toBeInTheDocument()
    const services = card('Services')
    const dmr = await within(services).findByTestId('system-service-dmrgateway')
    expect(dmr).toHaveTextContent('DMRGateway')
    expect(dmr).toHaveTextContent('Running')
    expect(dmr).toHaveTextContent('Last ended: stopped by SIGTERM')
    expect(dmr).toHaveTextContent('Restarted once since FerroSpot started')
    expect(within(dmr).getByRole('link', { name: 'DMRGateway log' })).toHaveAttribute(
      'href',
      '/system/logs?service=dmr-gateway',
    )
    const display = within(services).getByTestId('system-service-mmdvm-display')
    expect(display).toHaveTextContent('Off')
    expect(display).not.toHaveTextContent('Restarted')
  })

  it('links to the Logs page from the Services card, with no Logs card and no line under the h1 (#575)', () => {
    const { container } = render(<System />)
    expect(within(card('Services')).getByRole('link', { name: 'Open the logs' })).toHaveAttribute('href', '/system/logs')
    expect(screen.queryByRole('region', { name: 'Logs' })).toBeNull()
    expect(screen.getByRole('region', { name: 'System' })).toBeInTheDocument()
    expect(container.querySelector('h1 + *')).toHaveClass('system-grid')
  })

  it('runs setup again from the settings in use (#127)', () => {
    render(<System />)
    const card = screen.getByRole('region', { name: 'Station setup' })
    expect(within(card).getByRole('link', { name: 'Run setup again' })).toHaveAttribute('href', '/setup?again')
  })

  it('shows the versions from the About API', async () => {
    render(<System />)
    const versions = card('Versions')
    expect(await within(versions).findByText('0.1.0-dev.42 (0123456)')).toBeInTheDocument()
    expect(versions).toHaveTextContent('main · arm64')
    expect(versions).toHaveTextContent('2026')
    expect(versions).toHaveTextContent('MMDVM-Host0123456')
    expect(versions).toHaveTextContent('DMRGatewayNot recorded')
    expect(within(versions).getByRole('link', { name: 'About FerroSpot, updates and licences' })).toHaveAttribute(
      'href',
      '/about',
    )
  })

  it('shows a build time it cannot read as sent', async () => {
    routes['/api/v1/about'] = () => reply({ build: { ...BUILD, built: 'yesterday' } })
    render(<System />)
    expect(await within(card('Versions')).findByText('yesterday')).toBeInTheDocument()
  })

  it('shows each host file with its source, entries, age and state', async () => {
    render(<System />)
    const files = card('Host files')
    const ids = await within(files).findByTestId('system-hostfile-dmr_ids')
    expect(ids).toHaveTextContent('DMR IDs')
    expect(ids).toHaveTextContent('From radioid.net')
    expect(ids).toHaveTextContent('312,407 entries')
    expect(ids).toHaveTextContent('checked 3 h ago')
    expect(ids).toHaveTextContent('Current')
    expect(within(files).getByTestId('system-hostfile-talkgroups')).toHaveTextContent('Download failed')
    const ysf = within(files).getByTestId('system-hostfile-ysf_hosts')
    expect(ysf).toHaveTextContent('Comes with FerroSpot')
    expect(ysf).toHaveTextContent('dated 4 d ago')
    expect(ysf).toHaveTextContent('Included')
  })

  it('shows the resources against the floor board budgets', async () => {
    render(<System />)
    const res = card('Resources')
    expect(await within(res).findByText('18.6 MiB of 40 MiB budget')).toBeInTheDocument()
    expect(within(res).getByRole('meter', { name: 'Memory (FerroSpot)' })).toBeInTheDocument()
    expect(res).toHaveTextContent('0.4 % of one core (idle budget on a Pi Zero 2 W: 5 %)')
    expect(res).toHaveTextContent('22.4 GiB free of 28.9 GiB')
    expect(res).toHaveTextContent('Open files41')
    expect(res).toHaveTextContent('Running for1 d 2 h')
    // The budgets sentence is behind the (i) on the heading (#575).
    expect(res).not.toHaveTextContent('the whole container stays under')
    fireEvent.click(within(res).getByRole('button', { name: 'About Resources' }))
    expect(res).toHaveTextContent('the whole container stays under 128 MiB')
  })

  it('shows the budgets sentence as a line with Help text: Detailed', async () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' })
    render(<System />)
    const res = card('Resources')
    expect(await within(res).findByText(/the whole container stays under 128 MiB/)).toBeVisible()
    expect(within(res).queryByRole('button', { name: 'About Resources' })).toBeNull()
  })

  it('shows what the feed knows about the modem, read-only', () => {
    conn.feed = {
      stream: 'open',
      snapshot: {
        connected: true,
        services: {},
        last_heard: [],
        modem_open: true,
        modem: {
          protocol: 1,
          firmware: 'MMDVM_HS_Hat-v1.6.1 20231115 14.7456MHz ADF7021 FW by CA6JAU',
          cpu: 'STM32F1',
          port: '/dev/ttyAMA0',
          speed: 115200,
          modes: ['DMR', 'YSF'],
          overflows: { adc: 0, dac: 1, rx: 2, tx: 3, at: '2026-12-20T20:00:00Z' },
        },
      },
    }
    render(<System />)
    const modem = card('Modem')
    expect(modem).toHaveTextContent('Open')
    expect(modem).toHaveTextContent('TCXO14.7456 MHz')
    expect(modem).toHaveTextContent('Protocol version1')
    expect(modem).toHaveTextContent('ProcessorSTM32F1')
    expect(modem).toHaveTextContent('/dev/ttyAMA0 at 115200 baud')
    expect(modem).toHaveTextContent('Modes it supportsDMR, YSF')
    expect(modem).toHaveTextContent('RX 2, TX 3, ADC 0, DAC 1')
    expect(modem).not.toHaveTextContent('Read-only')
  })

  it('says when the modem has not described itself, and a port without a speed', () => {
    render(<System />)
    expect(card('Modem')).toHaveTextContent("The modem hasn't described itself yet.")
    conn.feed = { stream: 'open', snapshot: { connected: true, services: {}, last_heard: [], modem_open: false, modem: { port: '/dev/ttyUSB0' } } }
    render(<System />)
    expect(screen.getAllByRole('region', { name: 'Modem' })[1]).toHaveTextContent('Port/dev/ttyUSB0')
  })

  it('shows loading, then a plain-language error with the Logs link', async () => {
    routes['/api/v1/system'] = () => reply({ error: 'internal' }, 500)
    routes['/api/v1/about'] = () => new Promise<Response>(() => {})
    render(<System />)
    expect(within(card('Versions')).getByText('Loading…')).toBeInTheDocument()
    const alert = await within(card('Services')).findByRole('alert')
    expect(alert).toHaveTextContent('The hotspot ran into a problem answering.')
    expect(within(card('Resources')).getByRole('alert')).toBeInTheDocument()
  })
})
