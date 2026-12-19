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
| Sign-in | any path, while signed out | The sign-in page, or on first run the page that creates the admin account ([below](#signing-in)). | #10 |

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
| Display | Not a settings page: how a browser shows things is not hotspot configuration. It is the [Display settings](#display-settings) sheet beside the theme toggle, stored in that browser only (#178). UTC instead of local time is still open | None |
| Profiles | Later (#43) | Depends |
| Advanced | The raw TOML editor, with the same validation and preview | Depends |

### System sections

From #126, one page with sections in this order (most urgent first), each a tile with its own loading, empty and error state. On a phone the sections are collapsible and the first unhealthy one opens by itself.

1. **Services**: each service's state and uptime (#115, #122), its last message, a *Restart* button (#112) and a link to its log. The dashboard's Services card already shows the run state (#122), and a *Display* row for the OLED or Nextion screen (#217): *Off* when `[display]` is `none`, left out entirely when nothing can tell whether there is one.
2. **Logs**: per-service live log with filter, pause and a download that leaves out secrets (#28).
3. **Versions**: FerroSpot, image digest, each G4KLX program's pinned commit, with a *Copy for a bug report* button.
4. **Host files**: age of each list, last refresh result, *Refresh now* within decision 12's limits.
5. **Resources**: memory and CPU against decision 22's budgets, SD-card write rate.
6. **Modem**: firmware, protocol version, TCXO, recent modem problems.
7. Later, as placeholders: Backup and restore (#12), Sign-in (#10), Updates.

## Navigation

| Width | Pattern |
|---|---|
| ≥ 1024 px | **Left sidebar**, 220 px, icon and label for each section. Collapses to a 64 px icon rail (choice saved per device). Settings sits at the bottom, apart from the operating sections, with the theme toggle and the *Display settings* button (sliders icon). |
| 600–1023 px | **Icon rail** (64 px), labels as tooltips. |
| < 600 px | **Bottom tab bar** with the five sections, icon above a short label, 48 px or more per target. The sidebar is not shown. |

Bottom tabs switch sections; on the dashboard, a horizontal swipe switches
dashboard pages only (see [Small screens](#small-screens-curate-then-page)).

- **Command palette** (Ctrl/Cmd+K, plus a search button in the status bar):
  jump to any section or settings page and find a callsign in the activity.
  Actions (link a reflector, restart a service) are listed as *Coming soon*
  and disabled until they are built. *Sign out* is an action there too, so
  phones (no sidebar tools) can sign out.
- Settings has its own second-level list (a left column on desktop, a list
  page on phones), the same split Home Assistant uses.
- On phones, pages with several sections use **segmented tabs** between them
  (System: Services | Logs | Versions | Host files | Resources | Modem)
  instead of one long scroll. Settings stays a list that drills down.
- Keyboard: every target is reachable by Tab; `aria-current` marks the
  section; after navigation, focus moves to the page heading (as now).

## Signing in

Decision 33, #10. The page asks the server who is signed in
(`GET /api/v1/auth/session`). While it waits, it shows the app straight away,
because most loads are signed in and a round trip before the first paint costs
too much on a slow phone link; the app's data needs the session anyway, so
nothing is shown that the server didn't send. A browser that was signed out
last time (a `localStorage` flag, no secret) shows *Loading…* instead. When
signed out, one centred card replaces the app, on any path, so a bookmark or
deep link lands on the right page after signing in.

- **First run** (no admin account yet): *Create the admin account*. It asks
  for the **setup code** from the container log, with an open *Where is the
  setup code?* hint (`podman logs ferrospot` / `docker logs ferrospot`, the
  `Setup code: XXXX-XXXX` line, valid 30 minutes, renewed after 5 wrong tries
  and at every restart), a user name (default `admin`), and the password twice
  (at least 12 characters; mismatches and short passwords are caught before
  sending). The code field takes any case and dashes. Only the admin step is
  here; the guided setup of the station is #127.
- **Sign in**: user name (default `admin`) and password, with
  `autocomplete` set for password managers. Wrong password and rate-limit
  messages come from the server in plain words. *Forgot the password?*
  explains the recovery: delete `accounts.json` in the data volume and
  restart, which brings back the setup code (a log-based recovery code
  follows with #204).
- **Session expiry**: when the server answers `401` (12 h idle, 30 days at
  most, a restart, or a sign-out in another tab), the app gives way to the
  sign-in page with *Your session ended. Sign in again to carry on.* A failing
  live stream makes the page ask the server again (at most every 5 s), since
  `EventSource` hides the status code.
- **Sign out**: in the sidebar tools (tooltip *Sign out (admin)*) and in the
  command palette. It ends the session on the server.
- **Can't reach the hotspot**: if the session check gets no answer, a card
  says so with *Try again*.

The demo (decision 21) starts signed in; `?demo-login` opens on the sign-in
page and `?demo-setup` on the first-run page, where anything is accepted.
Screenshots: `img/screenshots/login-*.png`, `setup-*.png`.

## Status bar

Always at the top of every page except the kiosk view, 48 px:

| Slot | Shows |
|---|---|
| Live | First in the bar on every screen size (#187): whether this page is in contact with its hotspot right now, from the stream's `heartbeat` event (every 5 s). **Live** (green dot that pulses once, ~300 ms, on each heartbeat; nothing moves in between or with `prefers-reduced-motion`), **Stale** (amber, no event for two intervals: values may be out of date, the live cards get the *Not live* styling), **Offline** (red, contact lost after the grace period, or no event for 30 s: the page reopens the stream with backoff), **Reconnecting** (within the grace period) and **Connecting**. Always icon + words. Accessible name *Live connection, last update 2 seconds ago*; a polite live region announces only going stale and coming back. Tapping it opens a sheet: last heartbeat, connected since, reconnects, the hotspot's clock against this device's, hotspot version, the interval, and *Retry now* when not live. |
| Station | Callsign (and hotspot name if set). Not shown yet: the API doesn't provide the callsign (see [Requirements found](#requirements-found), item 2). |
| Now | Idle, or the active call: **RX** (green) or **TX** (red, the ham convention), mode, caller, target and a running timer. A subtle pulse while active; nothing moves when idle. |
| Modem | Open / closed / problem pill. |
| Links | Pills per network: DMR the logged-in network's name (*BM*), *Login failed* (red) or *Not logged in* (amber, e.g. while DMRGateway restarts), with the reason and a next step in the detail; *Gateway up* or *No report* before DMRGateway names a network (#193). YSF the linked *reflector* or *Unlinked*. |
| Feed problem | Replaced by the Live pill for the connection itself (#187). A *Feed* pill shows only for a problem behind a live stream: *Broker unreachable* or *Unreadable update*. The lost-contact banner stays the message when contact is lost. |
| Applying | The service-activity slot that already exists (#33). |

Below 1024 px (phones and tablets) the bar shows the Live pill, Now and one
combined health pill; tapping it opens a sheet with Now, the modem, the link pills, the live
feed, the theme toggle and *Display settings* (which replaces the status sheet,
so two sheets never stack).

**Lost-contact banner** (#111): after 2 s without contact with the hotspot, a
`role="alert"` banner sits directly under the status bar, above the page (on
the kiosk view, at the top), on every page and every screen size. It says
what happened and what to do next, has *Try now*, goes away by itself and
announces "Back in contact". While it shows, the live dashboard cards (Now,
Activity, Radio, Networks, Services) keep their last values, get a dashed
border and a *Not live: last known values* chip in place of their own, and a
call that was on air shows *Was on air* with its timer stopped. Modes is a
live card too and is marked the same way.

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
1. **Now:** the live caller, large (callsign, then the name and location
   from the DMR ID database when it knows them, mode, target, RSSI/BER live),
   or the last caller and how long ago.
2. **Activity:** the last 8 calls (6 on phone and tablet pages; another
   number in [Display settings](#display-settings)), with
   All/RF/Network filters on desktop, plus a **heartbeat bar**: the last 60
   minutes as thin slots, coloured by mode,
   empty when quiet (the Uptime Kuma idea). Tapping a call opens its detail
   sheet. "Show all" goes to Activity. Kerchunks are always left out here,
   with a link under the list (*3 short key-ups (under 1.5 s) hidden*) to
   Activity showing them; the call on air is the top row (see
   [Noise reduction](#noise-reduction)).
3. **Radio** (#38): Modem, **TRX** (*Listening*; *RX* green or *TX* red,
   the ham convention, while a call is on; *Off air* without a modem or in
   MMDVM-Host's error state; *Lockout*) and Mode rows, then the facts: RX and
   TX frequency, operation (duplex with the TX split, or simplex), the modem
   type (its board) and port (UART, baud), firmware, TCXO and, while DMR is on, the DMR ID
   (with each network's ESSID), colour code, timeslots (*TS1 + TS2* duplex,
   *TS2* simplex) and the masters. The modem board and the TCXO come from the
   firmware description; what it doesn't say reads *Not reported*. RSSI and
   BER sparklines and the facts' details (CPU, protocol, baud rate, the TX
   split) on desktop only; the full firmware text shows on hover.
4. **Modes** (#38): one chip per mode with its hue and label: *Enabled*
   (*In use* while MMDVM-Host is in it, desktop), *Disabled*, *Paused*
   (runtime pause, #41) or *Fault*, with the reason and what to do on its
   own line. A header chip counts the faults.
5. **Networks** (#38): one row per DMR network (*DMR BM*), the configured
   ones in routing order (then any other DMRGateway reports): *Logged in*, *Linked*
   (an XLX module), *Auth failed* (wrong password) or *Login failed* with
   the reason and what to do, *Not logged in*, *Logging in* while
   DMRGateway restarts, *Off* for a network turned off, *Waiting* until it
   reports (#193); and the YSF reflector (*YSF*): *Linked to* the reflector once it
   answers, *Linking to* it until then (upstream's `linking` means asked
   for), *Relinking*, *Idle* when unlinked (with why), *Link failed*. A mode
   that is off has no rows. The reflector quick switch is shown disabled
   (*Soon*) until the link API lands.
6. **Services:** a compact list with status pills; drill down to System.
7. **System health:** one "All OK" line when healthy, expanded and moved
   first when degraded; it folds again by itself once healthy.

Each card declares where it appears and in which variant: `phone`
(`compact` or left out), `tablet` and `desktop` (`full`). Left-out cards stay
reachable from their section page; nothing is lost on desktop.

| Card | Phone | Tablet | Desktop |
|---|---|---|---|
| Now | compact (with the combined health line) | full | full |
| Activity | compact (about 6 calls and the heartbeat bar) | compact | full |
| Radio | compact (no sparklines or fact details; a page of its own) | compact | full |
| Modes | compact (no *In use*; shares a page with Networks) | compact | full |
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
- **Caller names** (#184, decision 42): when the hotspot's DMR ID database
  knows a caller, the row shows the callsign, then the first name (muted, the
  first thing cut when the row is narrow), then the DMR ID; an ID the
  database doesn't know stays a number. The detail sheet adds *Name* and
  *Location* rows and a "Callsign data from RadioID.net" link; for a DMR
  caller with no name it says why instead: "Not in the RadioID.net
  database", or, before the first download, "Names appear once the hotspot
  has downloaded the DMR ID database". The dashboard's Activity rows and the
  Now card show the same (Now: name and location on a line under the
  callsign). The demo uses made-up names.
- **Keyboard:** the list is one Tab stop (roving tabindex); arrow keys, Page
  Up/Down, Home and End move between rows, the focused row stays drawn
  however far the list scrolls, and Enter opens it. Each row's accessible
  name is its visible text in order, with hidden words where the layout
  carries the meaning ("to", "on air"), never a separate `aria-label` (#151).
  Rows carry their position (`aria-posinset`/`aria-setsize`).
- **Detail sheet** per call, the same one the dashboard opens, with *Show
  calls from N0CALL* to filter to that station. It lists only what was
  measured: BER and RSSI for RF calls (the hotspot measures them itself),
  packet loss for network calls, and *Heard: from the middle* for a late
  entry. No row says "N/A".
- **Noise reduction** (#178), see below: kerchunks hidden, *Latest per
  station*, the live row on top, late entries marked.
- **History window:** the page shows calls from the window chosen in
  [Display settings](#display-settings) (24 hours by default); the note under
  the list says which.
- **States:** a skeleton until the first data, "Calls show here once the live
  feed reconnects." if the feed fails first, "No radio activity yet." and "No
  calls match these filters." (with *Clear filters*); while contact is lost,
  a *Not live: last known values* chip by the heading, and a call that was on
  air shows *Was on air*.

### Noise reduction

Busy talkgroups bring many key-ups of a fraction of a second (the test bed
saw dozens of 0.2–0.4 s ones on TG 313136), which push the real calls off the
card. Ideas from Cygnet's m17-web dashboard, rebuilt here (#178):

- **Kerchunks:** a finished voice call shorter than the threshold (1.5 s by
  default, Cygnet's figure; *Show them*, 1, 2 or 3 s in Display settings) is
  a kerchunk. The dashboard card always leaves them out; `/activity` hides
  them unless *Hide key-ups under 1.5 s* is unticked (`?kerchunks=show`).
  The heartbeat bar still counts them: a minute with only kerchunks is drawn
  shorter and faded, and the summary says "(3 short key-ups)". The status
  line says how many are hidden. A call the user focused or opened on
  `/activity` stays when it ends as a kerchunk (a live key-up), so it never
  vanishes under the focus or from behind its sheet.
- **Late entry:** a call MMDVM-Host heard from the middle (no header, its
  `late_entry` action; the server's `late_entry: true`) carries a *Late*
  badge (an icon on narrow rows) and is never a kerchunk, because its
  duration misses the start.
- **Latest per station** (`?view=stations`): one row per station per mode,
  its newest call, with *×5* for the calls it stands for (read as "5
  calls"). Stations are grouped by callsign without what a radio adds after
  `-` or `/`, so YSF's `N0CALL-DEREK` from the radio and `N0CALL` from the
  network are one station; rows show the callsign as sent.
- **Live row:** a call on air is always the top row, tinted, with a running
  timer, on the card and the page.
- **Context columns:** RF and Net are small neutral chips; an unknown
  duration is an empty cell, not a dash.

## Display settings

How this browser shows things, behind the sliders button beside the theme
toggle (sidebar; the status sheet below 600 px). Everything is stored in
`localStorage` and nothing on the hotspot, so a kiosk and a phone can differ.
The sheet says so. Every choice applies at once, app-wide, and in other open
tabs; *Reset to defaults* puts all of them back.

| Setting | Choices (default first) | Used by |
|---|---|---|
| Theme | System, Light, Dark | Every page (the same preference as the toggle) |
| Clock | 24-hour, 12-hour | Every call time; the time columns widen for AM/PM |
| Short key-ups (kerchunks) | Under 1.5 s, Show them, under 1, 2 or 3 s | The Activity card and page, the heartbeat bar |
| Calls on the Activity card | Automatic (8, 6 on phones), 5, 8, 12, 20 | The dashboard card |
| History window | Last 24 hours, last hour, last 7 days, everything kept | The Activity page; the station map and messages when they land |
| Units | Metric (km), US (mi), both | Distances (station map) |

The preferences live in a small shared module (`web/src/prefs/`): each is one
`localStorage` key, checked on read (a missing, old or hand-edited value falls
back to its default), kept for the page when storage refuses a write, and
followed across tabs. Other per-browser choices (the status bar's pills,
#186) use the same module.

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
   bar, "Show all" goes to Activity; (3) Radio: modem, TRX, mode and the
   radio's facts; (4) Modes & Networks: the mode chips, the network logins
   and the reflector. CSS `scroll-snap-type: x mandatory`, no carousel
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
| Modes | 1 | "No modes are on. Turn one on in Settings → Modes."; before any snapshot, if the feed fails, "The modes show here once the live feed reconnects." |
| Networks | none | "No networks: DMR and YSF are off. Turn a mode on in Settings → Modes." (a row per network while a mode is on) |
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
9. **Detail sheets need detail data:** a call, service, network or station sheet needs more than the list row shows (for a call: BER and RSSI over the call, talker alias; for a station: name and location from host files, #11). *Name and location built in #184* (DMR ID database, decision 42).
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
