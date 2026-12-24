// The dashboard's cards wired to their data (#35). Each one subscribes to its
// own slice of the live feed (connection.ts) and its own REST queries
// (queries.ts, services.ts), so a frame that changes one card's fields
// re-renders that card alone; the page around them never re-renders for
// data. Each card sits in its own error boundary (TileBoundary): a fault in
// one card leaves the others up.
import { Suspense } from 'react'
import { useCallHistory } from '../activity/history.ts'
import { lazyPage } from '../chunk.ts'
import { useSignedIn } from '../auth/session.ts'
import { feedSlice, useFeedSlice, useNotLive } from '../connection.ts'
import { useConfigStatus, useHealth } from '../queries.ts'
import { healthRows, useGps } from '../gps/gps.ts'
import { stationIdRows } from '../stationId.ts'
import TileBoundary from '../tiles/TileBoundary.tsx'
import { ActivityCard, HealthCard, ModesCard, NetworksCard, NowCard, RadioCard, ServicesCard } from './cards.tsx'
import {
  ACTIVITY_FIELDS,
  HEALTH_FIELDS,
  MODES_FIELDS,
  NETWORKS_FIELDS,
  NOW_FIELDS,
  RADIO_FIELDS,
  SERVICES_FIELDS,
} from './fields.ts'
import type { CardId, Variant } from './layout.ts'
import { useNoReply } from './parrotReply.ts'

const NOW = feedSlice(...NOW_FIELDS)
const ACTIVITY = feedSlice(...ACTIVITY_FIELDS)
const MODES = feedSlice(...MODES_FIELDS)
const RADIO = feedSlice(...RADIO_FIELDS)
const NETWORKS = feedSlice(...NETWORKS_FIELDS)
const SERVICES = feedSlice(...SERVICES_FIELDS)
const HEALTH = feedSlice(...HEALTH_FIELDS)
const STATION = feedSlice('station')

/** Cards are marked not live while contact is lost (#111) or the stream has
 * gone quiet past two heartbeats (#187), once there are values to call stale. */
const useStale = (hasSnapshot: boolean) => useNotLive() && hasSnapshot

function LiveNow({ variant }: { variant: Variant }) {
  const feed = useFeedSlice(NOW)
  const stale = useStale(feed.snapshot !== undefined)
  return (
    <TileBoundary title="Now" resetKey={feed.snapshot}>
      <NowCard feed={feed} variant={variant} stale={stale} />
    </TileBoundary>
  )
}

function LiveActivity({ variant }: { variant: Variant }) {
  const feed = useFeedSlice(ACTIVITY)
  const { calls: history, knownSince, counts } = useCallHistory()
  const stale = useStale(feed.snapshot !== undefined)
  return (
    <TileBoundary title="Activity" className="activity" resetKey={feed.snapshot}>
      <ActivityCard feed={feed} variant={variant} stale={stale} history={history} knownSince={knownSince} counts={counts} />
    </TileBoundary>
  )
}

function LiveModes({ variant }: { variant: Variant }) {
  const feed = useFeedSlice(MODES)
  const stale = useStale(feed.snapshot !== undefined)
  return (
    <TileBoundary title="Modes" resetKey={feed.snapshot}>
      <ModesCard feed={feed} variant={variant} stale={stale} />
    </TileBoundary>
  )
}

function LiveRadio({ variant }: { variant: Variant }) {
  const feed = useFeedSlice(RADIO)
  const stale = useStale(feed.snapshot !== undefined)
  return (
    <TileBoundary title="Radio" resetKey={feed.snapshot}>
      <RadioCard feed={feed} variant={variant} stale={stale} />
    </TileBoundary>
  )
}

function LiveNetworks({ variant }: { variant: Variant }) {
  const feed = useFeedSlice(NETWORKS)
  const stale = useStale(feed.snapshot !== undefined)
  const noReply = useNoReply()
  return (
    <TileBoundary title="Networks" resetKey={feed.snapshot}>
      <NetworksCard feed={feed} variant={variant} stale={stale} noReply={noReply} />
    </TileBoundary>
  )
}

function LiveServices() {
  const { snapshot } = useFeedSlice(SERVICES)
  const stale = useStale(snapshot !== undefined)
  return (
    <TileBoundary title="Services" resetKey={snapshot}>
      <ServicesCard snapshot={snapshot} stale={stale} />
    </TileBoundary>
  )
}

function LiveHealth() {
  // The config's status is for signed-in users (decision 53): a viewer's
  // card has no Configuration row, and asks the hotspot nothing about it.
  return useSignedIn() ? <SignedInHealth /> : <ViewerHealth />
}

function SignedInHealth() {
  const health = useHealth()
  const config = useConfigStatus()
  const feed = useFeedSlice(HEALTH)
  const gps = useGps()
  // RadioID's word on the DMR ID (#441); the server sends it to the owner only.
  const station = useFeedSlice(STATION).snapshot?.station
  return (
    <TileBoundary title="System health" resetKey={[health, config, feed, gps, station]}>
      <HealthCard health={health} config={config} feed={feed} gps={healthRows(gps)} station={stationIdRows(station)} />
    </TileBoundary>
  )
}

function ViewerHealth() {
  const health = useHealth()
  const feed = useFeedSlice(HEALTH)
  const gps = useGps()
  return (
    <TileBoundary title="System health" resetKey={[health, feed, gps]}>
      <HealthCard health={health} feed={feed} gps={healthRows(gps)} />
    </TileBoundary>
  )
}

/** The optional Satellites card (#284) is its own chunk, with its sky
 * plot: a dashboard that doesn't draw it loads none of it. */
const LiveSatellites = lazyPage(() => import('../gps/SatellitesCard.tsx'))

/** Card `id` in `variant`, with its data. */
export function LiveCard({ id, variant }: { id: CardId; variant: Variant }) {
  switch (id) {
    case 'now':
      return <LiveNow variant={variant} />
    case 'activity':
      return <LiveActivity variant={variant} />
    case 'modes':
      return <LiveModes variant={variant} />
    case 'radio':
      return <LiveRadio variant={variant} />
    case 'networks':
      return <LiveNetworks variant={variant} />
    case 'services':
      return <LiveServices />
    case 'health':
      return <LiveHealth />
    case 'satellites':
      return (
        <Suspense fallback={null}>
          <LiveSatellites />
        </Suspense>
      )
  }
}
