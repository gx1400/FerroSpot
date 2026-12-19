# UX: page map, navigation and visual language

Decisions 25 and 27. This is the design the web UI follows: what the pages
are, how you move between them, and what they look like. Screens built for
#36–#40, #125–#127 and later follow it, and a change to it is a change to
decision 27. Decision 25 (#128) set the page map, navigation and visual
language; decision 27 (the UX pass, #129) builds on it and changes three
things that building the shell showed: the runtime page is **Networks**
(`/links` redirects), screens of 1024 px and wider get a labelled **sidebar**
(collapsible to the icon rail), and phones and tablets get a **curated, paged
dashboard** instead of one column. Sections below from decision 25 keep its
wording where it still holds.

**References** (the maintainer's design input on #124): Mainsail/Fluidd
(rearrangeable cards, slim sidebar), UniFi (dashboard first, drill down, icon
sidebar, status badges), Home Assistant (operate vs configure), Victron
(phone-readable live state, online/offline), Grafana and Netdata (dense live
data that stays calm), Uptime Kuma (heartbeat bar), Flightradar24 (detail
sheet), Linear (command palette), Tailscale admin (few top-level sections).

## Principles

1. **Operate first, configure second.** The dashboard is the root and answers
   "is my hotspot working, and who is talking?" in one glance. Settings are one
   section, out of the way.
2. **Few top-level sections.** Five in the main navigation. Everything else
   is a drill-down, a sub-page or a sheet.
3. **What always matters is always visible.** A persistent status bar shows
   connection, mode, TX/RX and links on every page.
4. **Live, but calm.** Values update in place without layout shift. Motion
   only means "something is happening now" (an active call). Numbers use
   tabular figures so they don't jitter.
5. **Never colour alone.** Every status has an icon and text (as today).
   Modes have a label as well as a hue.
6. **Phone-first.** Every page works one-handed on a phone. Details open in
   a sheet that slides up, not on a new page.

## Who uses it, and where

FerroSpot runs on a headless Pi (NFR-1): nobody sits at the hotspot. People reach the UI from another device on their network, so the UI is designed for these, in order of importance:

| Device | Typical use | Constraints |
| --- | --- | --- |
| **Phone**, 360 px wide and up, often one-handed | Glance at who is on air and whether the hotspot is healthy; fix a problem; first-run setup from the couch | Low-end CPU, weak Wi-Fi, thumb reach, no hover, 44 px touch targets |
| **7" kiosk display**, 800 × 480 landscape, often a spare tablet or a second Pi with a browser | Shows `/simple` or the dashboard all day, rarely touched | Only 480 px of height, read from 1–2 m away, must not burn in or need interaction to stay current |
| **Tablet**, 600–1023 px | Dashboard on the desk next to the radio; occasional settings | Touch, landscape or portrait |
| **Desktop or laptop**, 1024 px and up | Setup, settings, logs and troubleshooting | Keyboard and mouse; room for two or three columns |

Operators are licensed hams, not software specialists. They know DMR IDs, talkgroups, reflectors and colour codes; they should not need to know s6, MQTT topics or INI files to run the hotspot.

## Page map

| Section | Path | Purpose | Built by |
|---|---|---|---|
| **Dashboard** | `/` | Live overview: rearrangeable cards (below). | #36, #38 |
| **Activity** | `/activity` | Full last-heard history: filters, callsign search, time range, a detail sheet per call ([below](#activity-page)). | #39 |
| **Networks** | `/networks` | DMR networks (login state, talkgroups), the YSF reflector (link and unlink, reflector picker), later P25/NXDN/M17 and a station map. | new |
| **System** | `/system` | Services, logs, versions, host files, resources, modem. | #126, #28 |
| **Settings** | `/settings/<page>` | Station, Radio, Modes, Networks (credentials), MQTT, Host files, Profiles, Advanced (TOML). | #40, #125, #43 |
| Kiosk | `/simple` | Full screen, no navigation: the live caller, big. For a 7" display. | #36 |
| First-run setup | `/setup` | Guided setup, opened automatically when no valid config exists. | #127 |

`/links` redirects to `/networks`, `/config` to `/settings`, and `/profiles`
to `/settings/profiles`. Profiles are configuration, so they live under
Settings instead of taking a top-level slot.

### Settings sub-pages

Task-oriented, from #125. Each page shows only its own fields, validates as you type and shows what an apply will restart before you save.

| Sub-page | Fields | Restarts |
| --- | --- | --- |
| Station | Callsign, DMR ID, location (grid or lat/long), description, URL | Everything that announces the station |
| Radio | Modem port and type, RX/TX frequency, offsets, power, duplex | MMDVM-Host |
| Modes | One switch per mode, with that mode's options beside it (DMR colour code, slots; YSF options) | The mode's services |
| Networks | DMR networks (BrandMeister, TGIF, others) with masked, write-only passwords; DMR rewrite rules in a readable editor; YSF startup reflector picked from the host files | DMRGateway, YSFGateway |
| MQTT | Embedded or external broker, TLS | Every service |
| Host files | Sources, refresh interval, last refresh and freshness | None |
| Display *(planned)* | Clock in UTC or local time; stored in this browser only. The theme (system, light, dark) is not here: its toggle is in the sidebar, and in the status sheet below 1024 px | None |
| Profiles | Later (#43) | Depends |
| Advanced | The raw TOML editor, with the same validation and preview | Depends |

### System sections

From #126, one page with sections in this order (most urgent first), each a tile with its own loading, empty and error state. On a phone the sections are collapsible and the first unhealthy one opens by itself.

1. **Services**: each service's state and uptime (#115, #122), its last message, a *Restart* button (#112) and a link to its log. The dashboard's Services card already shows the run state (#122).
2. **Logs**: per-service live log with filter, pause and a download that leaves out secrets (#28).
3. **Versions**: FerroSpot, image digest, each G4KLX program's pinned commit, with a *Copy for a bug report* button.
4. **Host files**: age of each list, last refresh result, *Refresh now* within decision 12's limits.
5. **Resources**: memory and CPU against decision 22's budgets, SD-card write rate.
6. **Modem**: firmware, protocol version, TCXO, recent modem problems.
7. Later, as placeholders: Backup and restore (#12), Sign-in (#10), Updates.

## Navigation

| Width | Pattern |
|---|---|
| ≥ 1024 px | **Left sidebar**, 220 px, icon and label for each section. Collapses to a 64 px icon rail (choice saved per device). Settings sits at the bottom, apart from the operating sections, with the theme toggle. |
| 600–1023 px | **Icon rail** (64 px), labels as tooltips. |
| < 600 px | **Bottom tab bar** with the five sections, icon above a short label, 48 px or more per target. The sidebar is not shown. |

Bottom tabs switch sections; on the dashboard, a horizontal swipe switches
dashboard pages only (see [Small screens](#small-screens-curate-then-page)).

- **Command palette** (Ctrl/Cmd+K, plus a search button in the status bar):
  jump to any section or settings page and find a callsign in the activity.
  Actions (link a reflector, restart a service) are listed as *Coming soon*
  and disabled until they are built.
- Settings has its own second-level list (a left column on desktop, a list
  page on phones), the same split Home Assistant uses.
- On phones, pages with several sections use **segmented tabs** between them
  (System: Services | Logs | Versions | Host files | Resources | Modem)
  instead of one long scroll. Settings stays a list that drills down.
- Keyboard: every target is reachable by Tab; `aria-current` marks the
  section; after navigation, focus moves to the page heading (as now).

## Status bar

Always at the top of every page except the kiosk view, 48 px:

| Slot | Shows |
|---|---|
| Live | First in the bar on every screen size (#187): whether this page is in contact with its hotspot right now, from the stream's `heartbeat` event (every 5 s). **Live** (green dot that pulses once, ~300 ms, on each heartbeat; nothing moves in between or with `prefers-reduced-motion`), **Stale** (amber, no event for two intervals: values may be out of date, the live cards get the *Not live* styling), **Offline** (red, contact lost after the grace period, or no event for 30 s: the page reopens the stream with backoff), **Reconnecting** (within the grace period) and **Connecting**. Always icon + words. Accessible name *Live connection, last update 2 seconds ago*; a polite live region announces only going stale and coming back. Tapping it opens a sheet: last heartbeat, connected since, reconnects, the hotspot's clock against this device's, hotspot version, the interval, and *Retry now* when not live. |
| Station | Callsign (and hotspot name if set). Not shown yet: the API doesn't provide the callsign (see [Requirements found](#requirements-found), item 2). |
| Now | Idle, or the active call: **RX** (green) or **TX** (red, the ham convention), mode, caller, target and a running timer. A subtle pulse while active; nothing moves when idle. |
| Host | Which hotspot this is (#186): the snapshot's `host` (the host name; with host networking the Pi's own), later the radio's display name from the current-radio context (decision 32, #181). Neutral styling, accessible name *Hotspot ferro-pi5*; it also leads the page title (`ferro-pi5 · FerroSpot`) so browser tabs and windows of two hotspots differ. Its sheet explains where the name comes from. |
| Frequency | Simplex `438.750 MHz`; split or duplex `TX 433.650 · RX 438.650 MHz`, the hotspot's side as in the config, tabular figures, neutral. Below 1024 px the short form `433.650 ↔ 438.650`; hidden on phones (folded, below). Accessible name *Transmit 433.650 MHz, receive 438.650 MHz*. Its sheet adds what to program in a radio (radio RX = hotspot TX, radio TX = hotspot RX) and the radio's offset. |
| Modem | Open / closed / problem pill. |
| Mode pills | One per enabled mode (#186; the link pills grew into them), toned by the link state, then the values an operator checks first. **DMR**: the logged-in network's name (*BM*), *Login failed* (red) or *Not logged in* (amber, e.g. while DMRGateway restarts) with the reason and a next step; *Gateway up* or *No report* before DMRGateway names a network (#193); then the colour code and the talkgroups heard per slot, newest first: `DMR BM · CC1 · TS2 313136 +1`. The hotspot doesn't learn BrandMeister's static talkgroups, so the sheet lists the talkgroups heard per slot and says statics show once traffic arrives on them. **YSF**: the linked room or *Unlinked*, the protocol in the sheet. D-Star/M17 module and reflector when those modes land (#13, #16). |
| Feed problem | Replaced by the Live pill for the connection itself (#187). A *Feed* pill shows only for a problem behind a live stream: *Broker unreachable* or *Unreadable update*. The lost-contact banner stays the message when contact is lost. |
| Applying | The service-activity slot that already exists (#33). |

Below 1024 px (phones and tablets) the bar shows the Live pill, the host
pill (and the short frequency pill from 600 px), Now and one combined health
pill. What doesn't fit folds into a `+N` on the health pill (fixed per
device class, so nothing is measured and nothing scrolls sideways at
360 px); tapping it opens a sheet with the host, frequency, Now, the modem,
the mode pills, the live feed, the theme toggle and *Customise status bar*.

**Customise status bar** (#186): every pill (Live, host, frequency, modem,
each mode) can be turned off; all are on by default. It's a display
preference, so it's kept per browser in `localStorage`
(`ferrospot.statusbar.hidden`), applied at once and followed across tabs; no
server state or auth scope. Reached from the gear button at the end of the
desktop bar, from every pill's sheet and from the phone status sheet; the
display settings sheet (#178) gets the same control when it lands, and a
hotspot-wide default can come with Settings (#125). Problems (the *Feed*
pill, the lost-contact banner) can't be turned off.

**Lost-contact banner** (#111): after 2 s without contact with the hotspot, a
`role="alert"` banner sits directly under the status bar, above the page (on
the kiosk view, at the top), on every page and every screen size. It says
what happened and what to do next, has *Try now*, goes away by itself and
announces "Back in contact". While it shows, the live dashboard cards (Now,
Activity, Radio, Networks, Services) keep their last values, get a dashed
border and a *Not live: last known values* chip in place of their own, and a
call that was on air shows *Was on air* with its timer stopped.

**Alerts, in order of precedence.** Only one thing shouts at a time:

1. Lost contact with the hotspot: the banner. Data on screen is marked *Not live*.
2. Setup incomplete or config invalid: a banner on the dashboard with *Finish setup* / *Fix settings* *(planned)*.
3. Something unhealthy: the System nav dot *(planned)* and the dashboard System health card.
4. The result of something the user did (apply, restart, refresh): inline next to the button that started it, and announced through the status region.

**No toasts.** Messages that vanish by themselves are missed on a phone and hard for screen readers; results stay where the user acted until they act again or leave the page.

## Dashboard

A grid of **cards** the user can rearrange, hide and restore: "Edit layout"
toggles drag handles and keyboard Move up/down, and "Reset layout" (shown
while editing) restores the
default. The layout is saved per device in `localStorage`, separately per
device class (the phone pages and the desktop grid never overwrite each
other); saving it to the hotspot can come later. On desktop the grid fills as
many columns of at least 19rem as fit (two at 1024 px), and Activity spans two
columns and two rows; phones and tablets get curated pages instead of the
grid squeezed into one column (below).

Default order:
1. **Now:** the live caller, large (callsign, name if known, mode, target,
   RSSI/BER live), or the last caller and how long ago.
2. **Activity:** the last 8 calls (6 on phone and tablet pages), with
   All/RF/Network filters on desktop, plus a **heartbeat bar**: the last 60
   minutes as thin slots, coloured by mode,
   empty when quiet (the Uptime Kuma idea). Tapping a call opens its detail
   sheet. "Show all" goes to Activity.
3. **Radio:** Modem and Mode rows, and RSSI and BER sparklines on desktop.
4. **Networks:** DMR (*Logged in* with the network's name, *Login failed* or *Not logged in* with the network, the reason and what to do; *Gateway reporting* until DMRGateway names a network, #193)
   and the YSF reflector; the reflector quick switch is shown disabled (*Soon*)
   until the link API lands.
5. **Services:** a compact list with status pills; drill down to System.
6. **System health:** one "All OK" line when healthy, expanded when not (as now).

Each card declares where it appears and in which variant: `phone`
(`compact` or left out), `tablet` and `desktop` (`full`). Left-out cards stay
reachable from their section page; nothing is lost on desktop.

| Card | Phone | Tablet | Desktop |
|---|---|---|---|
| Now | compact (with the combined health line) | full | full |
| Activity | compact (about 6 calls and the heartbeat bar) | compact | full |
| Radio | compact (no sparklines) | compact | full |
| Networks | compact (no reflector switch) | compact | full |
| Services | left out (System) | compact | full |
| System health | left out (the status bar's health pill) | full | full |

Card anatomy (the tile kit from #34): a header row with the title and, where
the card has one, a status pill; a body; a drill-down link in the footer of
Activity, Networks and Services (hiding is in "Edit layout", so cards carry
no menu); and loading, empty and error
states for every card. A failing card shows its own error and never takes
the page down (tile error boundaries); a page that fails to draw shows
*Try again* and *Reload page* (the page error boundary), and the shell keeps
working.

## Activity page

`/activity` (#39) answers "who was on, and when?" beyond the dashboard's last
8 calls.

- **History.** Everything the call history holds, newest first. Today that is
  the status feed's recent calls (50 on the server) plus every call heard
  while FerroSpot is open in the browser, up to the last 500; a reload starts
  again from the feed. The page says so under the list. The screens read
  history through one small interface (`web/src/activity/history.ts`), so the
  live stream's in-memory history (#146) replaces the source without changing
  them. The dashboard's heartbeat bar and the command palette's callsigns
  read the same history.
- **Filters**, in one row on desktop, wrapping on phones: callsign or DMR ID
  (part of the callsign in any case, or the start of the ID), mode, target
  (both listed most heard first), time range (any time, last 15 minutes, last
  hour, last 24 hours) and source (All / RF / Network chips). *Clear filters*
  shows while any is on. The filters live in the query string
  (`/activity?call=N0CALL&source=rf`), so the palette links straight to a
  callsign, a view can be bookmarked and a reload keeps it; changing one
  replaces the history entry instead of adding one.
- **Above the list:** a heartbeat bar of the matching calls (the last 60
  minutes, as on the dashboard) and a polite status line, "Showing 12 of 50
  calls".
- **The list** is windowed: only the rows in view, plus a few either side,
  are in the DOM, inside the page's own scroll (no nested scroll box). Rows
  have one fixed height. On desktop it reads as a table (time, callsign and
  DMR ID, mode, target, RF/Net, duration) under a column header; where the
  list is narrower than 40 rem (phones, a portrait tablet with the rail) each
  call is a two-line card: callsign, mode and duration, then time, target and
  RF/Net, with the DMR ID left to the sheet and the end state shrunk to its
  icon. Long text is cut with an ellipsis; nothing scrolls sideways.
- **Keyboard:** the list is one Tab stop (roving tabindex); arrow keys, Page
  Up/Down, Home and End move between rows, the focused row stays drawn
  however far the list scrolls, and Enter opens it. Each row's accessible
  name is its visible text in order, with hidden words where the layout
  carries the meaning ("to", "on air"), never a separate `aria-label` (#151).
  Rows carry their position (`aria-posinset`/`aria-setsize`).
- **Detail sheet** per call, the same one the dashboard opens, with *Show
  calls from N0CALL* to filter to that station.
- **States:** a skeleton until the first data, "Calls show here once the live
  feed reconnects." if the feed fails first, "No radio activity yet." and "No
  calls match these filters." (with *Clear filters*); while contact is lost,
  a *Not live: last known values* chip by the heading, and a call that was on
  air shows *Was on air*.

## Small screens: curate, then page

Phones and tablets never get the desktop dashboard squeezed into one long
vertical scroll.

1. **Curate per screen size.** Each card declares its variant per device
   class (table above). Cards that don't make sense on a phone (full charts,
   the Services list, System health detail) are left out there and stay
   reachable from their own section page.
2. **Phone (< 600 px): swipeable pages.** The dashboard is a row of pages,
   each fitting the viewport between the status bar and the bottom tab bar
   with no vertical scrolling. Default pages: (1) Now: the live caller and a
   combined health line; (2) Activity: the last ~6 calls and the heartbeat
   bar, "Show all" goes to Activity; (3) Radio & Networks: modem, mode, link
   state and reflector. CSS `scroll-snap-type: x mandatory`, no carousel
   library.
   - Pagination dots below the pages are a tab list (`role="tablist"`/`tab`,
     `aria-selected`, labelled "Page 2 of 3: Activity"), with previous/next
     buttons so it works without swiping, and ArrowLeft/ArrowRight.
   - The last page shown is remembered per device. With
     `prefers-reduced-motion` the snap is instant.
   - The pages keep a margin from the screen edges so they don't fight the
     browser's back-swipe gesture. Bottom tabs switch sections; swipe
     switches dashboard pages only.
3. **Tablet (600–1023 px):** the same paged model with two cards side by side
   per page, each page fitting the viewport. Desktop keeps the full
   rearrangeable grid.
4. **Layouts per device class.** Phone pages, tablet pages and the desktop
   grid are saved separately. "Edit layout" on a phone or tablet moves cards
   between pages and reorders them within a page; a page that overflows
   pushes its last cards on to the next page.
5. **Long lists are paginated** (pages of about 20 with page controls), end
   in a bounded "Show more", or are a windowed list with a fixed bound. No
   endless infinite scroll: logs and prototype lists are paginated, and the
   Activity page draws only the rows in view of a history that is capped
   (see [Activity page](#activity-page)), so nothing loads as you scroll.

## Visual language

- **Theme:** follows the system, with the manual toggle kept. Dark mode is
  tuned first for shack and kiosk use: deep neutral surfaces, not pure black.
- **Surfaces:** page < card < raised (sheets, palette), separated by tone and
  a 1 px border, with little shadow.
- **Type:** system UI font. Big numbers in Stat tiles; tabular figures
  everywhere numbers update; monospace for callsigns, IDs and talkgroups.
- **Colour:** neutral UI with one accent. Status tones stay as defined in
  `tokens.css` (4.5:1). Mode hues (DMR, YSF, D-Star, P25, NXDN, M17), always
  with the mode label. RX green, TX red.
- **Icons:** one consistent line icon set, bundled as SVG with no web font or
  CDN (the CSP allows only `self`).
- **Density:** comfortable on desktop, compact on phones; the kiosk view
  scales type up.
- **Motion:** at most 200 ms, only for sheets, the palette and an active call.
  Respect `prefers-reduced-motion`.

## Prototypes and requirements discovery

Screens not built yet get **clickable prototypes in the public demo**
(decision 21): Settings, System and first-run setup, on mock data, each with a
visible "Prototype" marker. They exist only in `vite build --mode demo`; the
image keeps its placeholders until the real screen lands. Each interaction a
prototype exposes that isn't in [requirements](requirements.md) becomes a
requirement line or an issue, listed on #124.

## Tile states: loading, empty, error

Every tile has the same four states, built from the tile kit in `web/src/tiles/` (#34, #118). The tile keeps its heading and place in the grid in every state, so the layout never jumps.

| State | When | How it looks | Kit |
| --- | --- | --- | --- |
| **Loading** | No data yet since the page opened | Grey skeleton lines in the shape of the content, `aria-busy`, "Loading…" for screen readers | `Tile loading skeletonLines={n}` → `Skeleton` |
| **Empty** | Data arrived, there is nothing to show | One muted sentence saying why and what will appear, with a link if the user can do something | `p.empty` in the tile body |
| **Stale / data error** | Data stopped arriving or a request failed | Last good data stays, a `warn`/`error` chip in the header (*Not live*, *Couldn't refresh*), a one-line reason and next step | `StatusChip` in `actions` |
| **Crashed** | The tile threw while drawing | Same heading, *Not shown* chip, "This part of the page hit a problem. The rest still works.", *Try again* | `TileBoundary` fallback |

Copy for the current and planned tiles:

| Tile | Skeleton lines | Empty text |
| --- | --- | --- |
| Now | 2 | "Nobody heard yet. The live caller shows here." |
| Activity | 4 | "No radio activity yet."; with a filter on, "No RF calls in the recent list." or "No network calls in the recent list." |
| Radio | none | n/a (always has rows; unknown rows are `pending`) |
| Modes (#38) *(planned)* | 1 | "No modes are on. Turn one on in Settings → Modes." |
| Networks | none | n/a (always has the DMR and YSF rows) |
| Services | none | n/a (the known services are always listed) |
| System health | none | n/a (always has rows) |

## Component conventions

- **Status:** `StatusChip` for any state, `Stat`/`StatGroup` for figures, `Callsign` for any callsign. Remote-station text in `<bdi>` (PR #119).
- **Buttons:** one primary (accent fill) per view at most, e.g. *Apply*; secondary is outlined; destructive actions (*Restart*, *Restore*) are secondary with error-tone text and always confirm. Labels are verbs that say what happens ("Restart DMRGateway", not "OK").
- **Confirmations:** a native `<dialog>` that says what will happen and for how long ("DMRGateway restarts. DMR is off the air for about 5 s."), with the safe choice focused first. Restarts and applies only; never for harmless actions.
- **Forms:** label above the field, help text below it, the error below that with the error icon and what to do ("Enter a 7-digit DMR ID, e.g. 3100000"). Validate when a field loses focus, then live while the user fixes it. Errors from the server map onto fields (#110, #120). Secrets are write-only: the field shows "Saved (hidden)" and a *Change* button, never the value.
- **Saving settings:** edits collect into a sticky *Review changes* bar ("3 changes · restarts DMRGateway"). Review shows the diff (secrets masked) and the services that restart, then *Apply*. Leaving with unsaved changes asks first.
- **Live figures:** `Stat` for a number, `Sparkline` for its recent trend (Grafana, Netdata). Charts update at most once a second, without animation, and never reflow the card.
- **Sheets and panels:** see [Navigation](#navigation); one sheet at a time, never a sheet on a sheet.
- **Lists:** bounded on screen (the dashboard shows the last 8, 6 on phone and tablet pages; long lists virtualise, #39). Times are relative and tick ("12 s ago") with the absolute time on focus or hover.
- **Messages:** plain language, say what happened and what to do next, no stack traces or internal names (#108, the plain-language check in PR #113). Hardware the UI has not been tried with says "untested" (NFR-10).
- **Prototype marker (demo only):** prototype pages carry a warn-tone "Prototype" chip next to the `h1` and a line saying "Not built yet. Nothing here is saved; this shows the planned page for feedback.", linking to the issue that builds it.

## Requirements found

Interactions in this page map that `docs/requirements.md` and the open issues don't cover yet. They are listed for the maintainer to accept, turn into issues or reject; none is built by #124.

1. **Change links at runtime** (Networks page): link or unlink the YSF reflector and add or drop dynamic DMR talkgroups without a config apply, through the gateways' existing remote-command interfaces over the local MQTT bus (decisions 6 and 11), with no new listener. No issue covers it; #41 covers only pausing modes.
2. **Station identity from the API:** the header and tab title need the callsign (and DMR ID) without reading the whole config, which returns secrets (#10, #65). Proposed: add them to `GET /api/v1/config/status` or the status snapshot.
3. **`/settings` replaces `/config`**, with a redirect from the old path so bookmarks keep working. *Built in #129.*
4. **UTC or local time:** hams log in UTC; the UI should show times in either, chosen per browser in Settings → Display.
5. **Kiosk view without sign-in:** once authentication lands (#10), `/simple` and read-only status must keep working on a kiosk that nobody logs in to (a read-only token or a "public status" switch), or the kiosk use case breaks. Any public-status mode is off by default, read-only, and never exposes config, secrets or control actions; #65 and #10 decide the mechanism.
6. **Unhealthy-state summary for the nav:** one cheap signal (in the status snapshot) that says whether anything on the System page needs attention, so every page can show the System nav dot without loading the System page's data.
7. **Copy versions for a bug report** (System → Versions): one button that copies FerroSpot's version, image digest, pinned upstream commits and the board, with no secrets.
8. **Where the dashboard layout is stored** (pattern 4), **for the maintainer to choose:** (a) per browser (no server state; a kiosk and a phone can differ), or (b) on the hotspot through a small API (one layout on every device). Both keep *Reset to default*. Chosen: (a), per browser and per device class in `localStorage` (decision 27, #129).
9. **Detail sheets need detail data:** a call, service, network or station sheet needs more than the list row shows (for a call: BER and RSSI over the call, talker alias; for a station: name and location from host files, #11).
10. **Command palette** (Ctrl+K / Cmd+K) over pages, settings sections and recent callsigns. *Built in #129.*
11. **Station map** (Flightradar24) *(open question)*: needs station locations (#11) and map tiles. Tiles from an outside server would be a new external source, so under the no-phone-home rule they would need a URL in config and an opt-in, or an offline outline map in the bundle within the size budget.
12. **Activity time ranges** (Grafana): last hour / 24 h / 7 days on Activity needs history beyond the feed's 50 entries (#39). *Built in #39* for the history the browser holds (15 minutes, 1 hour, 24 hours); longer and complete ranges come with the live stream's server-side history (#146).

## Design input

The maintainer's input on #124, which this document applies. The products are references for patterns and features only; nothing is copied from them.

| Reference | Taken from it | Where |
| --- | --- | --- |
| Mainsail / Fluidd | Rearrangeable cards; slim left sidebar; config edited in the browser | Rearrangeable cards, icon rail, Settings |
| UniFi Network | Dashboard first, details on drill-down; icon sidebar; status badges at a glance | Page map, icon rail, `StatusChip` |
| Home Assistant | Cards; operate (Dashboard) kept apart from configure (Settings) | Page map |
| Victron VRM | Live screens readable on a phone; clear online/offline | Status bar, lost-contact banner |
| Grafana | Time ranges, drill-down, stat tiles and sparklines | Activity, `Stat`, `Sparkline` |
| Netdata | Charts that update every second without chaos | Live figures |
| Uptime Kuma | Status pills with a heartbeat bar | Live activity feed |
| Flightradar24 | Live feed with a detail panel that slides up; station map | Detail sheets; map is an open question |
| Linear | Keyboard-first, command palette, calm hierarchy | Command palette |
| Tailscale admin | A minimal top level for a technical product | Five destinations |

| Pattern | How it is applied |
| --- | --- |
| 1. Dashboard at the root, five to seven sections, settings behind them | Five destinations; Settings and System hold the detail |
| 2. Persistent status bar: connection, mode, TX/RX | [Status bar](#status-bar) |
| 3. Live activity feed with filters on the dashboard | [Dashboard](#dashboard) |
| 4. Rearrangeable cards | [Dashboard](#dashboard) |
| 5. Phones: bottom tabs, details in a slide-up sheet | [Navigation](#navigation) |
