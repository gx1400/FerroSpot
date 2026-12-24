// Clickable prototypes of screens not built yet, for the public demo only
// (docs/ux.md, decision 21). App.tsx lazy-loads this module when `MODE` is
// `demo`; normal builds keep the placeholder pages and never contain it.
import type { Route } from '../../routes.ts'
import './prototypes.css'
import SettingsPrototype from './Settings.tsx'

export default function Prototype({ route }: { route: Route }) {
  return <SettingsPrototype page={route.id.startsWith('settings-') ? route.id.slice(9) : undefined} />
}
