// How the dashboard leads to the first-run setup (#127, Cygnet's idea 4):
// with no config, or one that parses but has mistakes, someone signed in is
// sent to `/setup` once per browser tab, never in a loop (Back returns to the
// dashboard, which then stays). A file that doesn't parse isn't sent: setup
// can't open it (`GET /config` answers 409), and the dashboard's
// Configuration row already says where the mistake is. An anonymous viewer
// can't set anything up and is never sent; the first-start card tells them
// (#109, decision 53).
import { useEffect } from 'react'
import type { ConfigStatus } from '../api.ts'
import { useAuth } from '../auth/session.ts'
import { navigate } from '../location.ts'
import { useConfigStatus } from '../queries.ts'
import { sentBefore, SETUP_PATH } from './redirect.ts'

// `LoadError::Parse` in ferrospot-config: the file doesn't deserialise as a
// config, the same check that makes `GET /config` answer 409. The kinds
// can't tell it apart: a parse failure can be `unclosed_table`, `unknown_key`
// or `out_of_range`, and the last is also a validation kind.
const NOT_TOML = 'config is not valid TOML:'

/** Whether setup can open this config: none, or one that parses. */
const setupCanOpen = (c: ConfigStatus): boolean => !c.present || !c.error?.startsWith(NOT_TOML)

function SendToSetup() {
  const config = useConfigStatus()
  const needed =
    config.state === 'ok' && (!config.data.present || !config.data.valid) && setupCanOpen(config.data)
  useEffect(() => {
    if (needed && !sentBefore()) navigate(SETUP_PATH)
  }, [needed])
  return null
}

/** On the dashboard: the redirect, for someone signed in. */
export default function SetupEntry() {
  return useAuth().status === 'signed-in' ? <SendToSetup /> : null
}
