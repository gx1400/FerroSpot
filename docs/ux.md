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
| **System** | `/system` | Services, logs, versions, host files, resources, modem. Signed in only (logs, restarts; decision 53). | #126, #28 |
| **Settings** | `/settings/<page>` | Station, Radio, Modes, Networks (credentials), MQTT, Host files, Screen, Profiles, Advanced (TOML), Security. Signed in only (decision 53). | #40, #125, #43, #217, #228 |
| Kiosk | `/simple` | Full screen, no navigation: the live caller, big. For a 7" display. | #36 |
| First-run setup | `/setup` | Guided setup, opened automatically when no valid config exists. | #127 |
| Sign-in | `/login?next=<page>` for an anonymous viewer (decision 53); any path while signed out with the anonymous view off | The sign-in page, or on first run the page that creates the admin account ([below](#signing-in)). After signing in, back to `next`. | #10, #228 |
| About | `/about`, `/about/attributions` | The large lockup, version and build facts with *Copy*, the update check, the project's links, and the third-party notices ([below](#about-page)). Not a section: reached from the sidebar tools, the phone status sheet and the palette. | #259 |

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
| Screen | The hotspot's own screen (`[display]`, decision 28/43), in plain words: *Screen type* (none, small OLED, Nextion touch screen), *OLED model* by size and chip (0.96″ SSD1306, 1.3″ SH1106; never MMDVM-Display's type numbers), *Brightness* (1 to 255, 0 keeps the screen's own), *Dark text on white*, *Upside down*, *Scroll the mode banner*, *Logo while idle*; Nextion's port, speed, layout and backlight when that type is picked. Points to host preparation step 10 for an OLED (I2C bus, `i2c` group, `/dev/i2c-1`). Named *Screen* because *Display settings* is the browser's own sheet. Clickable prototype in the demo (#217); the real form comes with #125 | MMDVM-Display |
| Display | Not a settings page: how a browser shows things is not hotspot configuration (the hotspot's own screen is *Screen*, above). It is the [Display settings](#display-settings) sheet beside the theme toggle, stored in that browser only (#178). UTC instead of local time is still open | None |
| Profiles | Later (#43) | Depends |
| Advanced | The raw TOML editor, with the same validation and preview | Depends |
| Security | *Show the dashboard without signing in* (`[auth] anonymous_view`, decision 53); later users, API keys and sign-in (#183, #204) | None |

### The settings editor (#40, decision 62)

Station, Radio, Modes, Networks, MQTT and Host files are built (`web/src/settings/`). Screen, Profiles and Advanced are still demo prototypes, and Security has its own page. Every page works the same way:

- **Generated from the schema.** `GET /api/v1/config/schema` (the Rust model's JSON Schema) says what each setting is: its type, range, choices, default, whether it is a secret, and which variant a table is (a serial or a `null` modem, the embedded or an external broker). `settings/pages.ts` only groups the settings by task and names them through the catalogue (`settings.*` in `en.json`), so a new setting or a changed range in `model.rs` reaches the form without a change in the web code. A setting the current variant doesn't have is left out by itself: no port for a `null` modem, no server fields for the embedded broker. Some fields show only while they apply, e.g. beacon timing for timed beacons. Choosing a variant keeps the settings both variants share, and going back to the saved variant brings its saved settings back.
- **Fields.** Each field follows the form rules above, with these controls:
  - switches for on/off;
  - drop-downs whose choices are in words, with *Not set* for an optional one;
  - number fields that read what you type and say what is wrong (*Enter a number from 0 to 15.*); frequencies are typed in MHz and stored in Hz;
  - two boxes for DMR slots.

  Callsigns, IDs, hosts and paths are monospace and `translate="no"`.
- **One draft for all pages.** Edits on Station and on Networks are reviewed and applied together. Moving between pages keeps them, and leaving the page with unsaved changes asks first (`beforeunload`).
- **Checked as you type.** About 400 ms after the last change, the draft goes to `POST /config/validate`. Each diagnostic shows at the field its `path` names, in the hotspot's words plus its hint (#108). It shows once the field has been left, and at once for a mistake that was already in the saved config. A mistake on another page is listed under *Mistakes on other pages*, with a link to that page. A valid draft that differs from the saved config then goes to `POST /config/preview`.
- **Review bar.** A sticky bar at the foot of the page sums the draft up in a polite status line: *1 change · restarts MMDVM-Host, DMRGateway and YSFGateway*, or *2 mistakes to fix before applying*. It has *Discard changes* and *Review and apply*, which stays disabled until the draft is valid and changes something.
- **Review sheet.** It shows what changes (each setting by its page's name, `old → new`, a secret only as *Changed (hidden)*) and what restarts. When a call is on air on a mode those restarts would cut off (the preview's `busy`, #179), it warns *A call is on air on DMR. Applying now cuts it off.* and offers *Apply when the call ends* (primary) and *Apply now (interrupts the call)*. The first sends `PUT /api/v1/config?when=idle` and the sheet's status line says *Waiting for the call on DMR to end. Nothing is changed until then.*, with *Apply now instead* and *Stop waiting* (which aborts the request, so nothing is applied). The answer is announced in the same line: *Applied. Restarted DMRGateway.*, a service that didn't restart, the call still going after the server's 10 minutes, or the mistakes the hotspot found (shown at their fields).
- **Secrets are write-only.** A stored password shows *Saved (hidden)* and *Change*. *Change* opens an empty password field with *Show password* and *Keep the saved one*. The placeholder the API sends (`********`, decision 36) goes back unchanged unless something is typed, so the hotspot keeps the stored value.
- **Comments survive.** Saving keeps the comments and layout of a hand-edited `ferrospot.toml` (#320).
- **Radio-scoped** (decision 32): the pages ask `configBase(useCurrentRadio())` for the API, so a hub changes that one function.
- **Extension point for #172.** A section in `pages.ts` can name its own component (`render`), which gets the same props as the generic one. The Radio page's *Frequencies* section is the one #172 replaces with the duplex switch, the standard offset and the band-check override.
- **Mode sections follow the modes (#355).** A section that belongs to one mode says so in `pages.ts` (`mode: 'dmr'` on the DMR networks, `mode: 'ysf'` on the YSF reflector; D-Star, M17, P25 and NXDN sections do the same when they come) and shows only while that mode is on **in the draft**: switching YSF off in Modes takes the YSF section off Networks at once, switching it on brings it back. Hiding never touches a value: the TOML keeps it, the section comes back as it was, and the review lists only the `enabled` change. Where a section is hidden, one muted line says *YSF settings appear when YSF is on in Modes.* with an *Open Modes* link. A page made only of mode sections (Networks) leaves the settings list while none of its modes is on, except while it is open; opened from a bookmark, it shows the lines. A mistake in a hidden section isn't shown at a field; when the hotspot still refuses one (with a mode off it still checks what guards the file, such as control characters, #356), every page lists it under *Mistakes in modes that are off*, naming the mode (*YSF is off, but Startup reflector has a mistake the hotspot still refuses: …*) with *Open Modes*. The command palette lists pages, not sections, so it is unchanged.
- **YSF startup reflector (#353).** Networks' *YSF reflector* section is its own component (`render`, `settings/ysf/`), loaded on a chunk of its own: a combobox (ARIA 1.2, `role="combobox"` with `aria-autocomplete="list"`, a `listbox` with `group`s) filled from the host files the hotspot parses (`GET /api/v1/hostfiles/ysf-reflectors`). The list opens on typing, ArrowDown/ArrowUp (Alt+ArrowDown opens without moving) or the chevron button (`tabindex=-1`, *Show reflectors*); arrows move the active option (`aria-activedescendant`, shown with the accent fill and a bar at its start, not colour alone), Enter picks it, Escape closes, and a second Escape puts the stored value back. Options: *None (stay unlinked)* while nothing is typed, *Use “…” as typed* when what is typed isn't listed, then *YSF reflectors* and *FCS rooms*, each with the name in monospace and its ID (the room's server) and description beside it. Typing filters by name, ID and description, with names and IDs that start with it first. At most 40 options per group are drawn, so ~4,000 entries stay quick on a phone; a polite status line says *12 matches* or *Showing 80 of 3,901 matches. Type more to narrow them.* It stores exactly what YSFGateway matches: `<country>-<name>` for a reflector, `FCS00290` for a room, nothing for *None*. Free text stays: what is typed is kept on Enter or when the field is left. Under the field: the chosen entry (*YSF reflector 32453 · Kansas City Wide*), or *Not in the host file. It is kept as typed …* (warn tone and icon) for a value the list doesn't have; the help; the hotspot's verdict; and the host file's state: *1,532 YSF reflectors and 3,001 FCS rooms, list updated 2 d ago.*, or, with *Open Host files*, *The reflector list is 45 days old …* (older than 30 days) or *The YSF reflector list (YSFHosts.json) isn't on the hotspot yet, so only FCS rooms are listed.* When the list doesn't load, typing still works and *Try again* asks again.
- **Not yet:** a readable editor for the DMR rewrite rules (they are kept as they are, and the page says so), host-file freshness (System, #126), and the Advanced raw TOML editor.
- **Demo:** `demo/config.ts` answers the config API in the tab, as the server words it. It runs a few of the server's checks, a preview against the applied config with the server's restart rules, and `?when=idle` that waits for the scenario's call to end.

### System sections

From #126, one page with sections in this order (most urgent first), each a tile with its own loading, empty and error state. On a phone the sections are collapsible and the first unhealthy one opens by itself.

1. **Services**: each service's state and uptime (#115, #122), its last message, a *Restart* button (#112) and a link to its log. The dashboard's Services card already shows the run state (#122), and a *Display* row for the OLED or Nextion screen (#217): *Off* when `[display]` is `none`, left out entirely when nothing can tell whether there is one.
2. **Logs**: per-service live log with filter, pause and a download that leaves out secrets (#28). *Built as its own page, [`/system/logs`](#logs-page)*; the System page links to it.
3. **Versions**: FerroSpot, image digest, each G4KLX program's pinned commit, with a *Copy for a bug report* button. The [About page](#about-page) has them since #259; this section can link there.
4. **Host files**: age of each list, last refresh result, *Refresh now* within decision 12's limits.
5. **Resources**: memory and CPU against decision 22's budgets, SD-card write rate.
6. **Modem**: firmware, protocol version, TCXO, recent modem problems.
7. Later, as placeholders: Backup and restore (#12), Sign-in (#10), Updates.

### Logs page

`/system/logs` (#28, decision 69), signed in only (decision 53): every
service's log, live, from the typed stream's `log` topic. The hotspot keeps
the last 300 lines of MMDVM-Host, DMRGateway, YSFGateway, MMDVM-Display,
Mosquitto and FerroSpot each, in memory, and masks anything credential-like
before it keeps a line (decision 64). So the page, a copy and a download
can't show one.

- **Filters**, kept in the address so a link can open one service's log
  (`?service=dmr-gateway&level=warning&q=login`):
  - *Service*: all, or one of the six.
  - *Level*: everything (debug too), info and up (the default), warnings and
    errors, or errors only.
  - *Search*: text in the line or the service's name, in any case.
  - *Clear filters* appears once one is set, and again in the "No lines
    match" state.
- **Lines**: oldest first, newest at the bottom, in monospace: time, service,
  level in words, message.
  - The time is `HH:MM:SS.mmm` in the display settings' clock style and
    *Time zone*, and the count line says which zone, with a link to change it.
  - Warnings and errors have their level word in the tone and a bar at the
    row's start. The message stays plain, and the word carries the meaning.
  - Every row has the same height and only the rows in view are drawn
    (`activity/virtual.ts`, no library), so a fast stream doesn't freeze the
    page. The page keeps at most 3,000 lines.
  - On a desktop a long line scrolls sideways inside the box, like a
    terminal, never the page.
  - On a phone the time, service and level sit above the message, which
    wraps to three lines and is cut with an ellipsis after that. A screen
    reader, Copy and Download get the whole line.
- **Following and pausing**: the box follows the newest line until the user
  scrolls up from it or presses *Pause*. Paused, the view is frozen: lines
  are still collected, the chip says *Paused* and the button says
  *Resume, 12 new lines*. *Resume* jumps back to the newest line and follows
  again.
- **Copy** and **Download** take the lines the filters show (not only the
  rows drawn), one per line, as
  `2026-12-19T16:40:00.123Z DMRGateway warning BM, Login to the master has failed`.
  The time is ISO 8601 in UTC or with the local offset, as the time zone
  setting says. The file is `ferrospot-logs-<host>-<YYYYMMDD-HHMM>.txt`, and
  the result is said in a polite status line.
- **Connection**: a chip says *Connecting*, *Live*, *Paused* or
  *Reconnecting*. After a drop the page opens a new stream, whose snapshot
  brings the hotspot's whole history again. Log lines have no event id, so
  a resumed stream would skip lines.
- **Keyboard and screen readers**: the log box is one Tab stop, a region
  named *Log lines, oldest first*. Arrow keys, Page Up/Down, Home and End
  scroll it, and its hidden description says so. Rows carry
  `aria-posinset`/`aria-setsize` of the filtered list. The box is not a live
  region, so nothing announces every line. An opt-in *Announce new lines*
  (off by default) says politely, at most every 10 s, how many lines came
  and how many were warnings or errors.

Screenshots: `img/screenshots/logs-desktop.png`, `logs-dark-desktop.png`,
`logs-filtered-desktop.png` (warnings and errors, paused), `logs-mobile.png`,
`display-settings-zone-mobile.png`.

## Navigation

| Width | Pattern |
|---|---|
| ≥ 1024 px | **Left sidebar**, 220 px, icon and label for each section. Collapses to a 64 px icon rail (choice saved per device). Settings sits at the bottom, apart from the operating sections, with the theme toggle, the *Display settings* button (sliders icon), *About* (info icon) and *Sign out*. |
| 600–1023 px | **Icon rail** (64 px), labels as tooltips. |
| < 600 px | **Bottom tab bar** with the five sections, icon above a short label, 48 px or more per target. The sidebar is not shown. |

Bottom tabs switch sections; on the dashboard, a horizontal swipe switches
dashboard pages only (see [Small screens](#small-screens-curate-then-page)).

- **Command palette** (Ctrl/Cmd+K, plus a search button in the status bar):
  jump to any section or settings page and find a callsign in the activity.
  The button's name is *Search, Ctrl K*, the words it shows, so a
  speech-input user can say what they see (WCAG 2.5.3, #155); the shortcut
  is announced through `aria-keyshortcuts`.
  Actions (link a reflector, restart a service) are listed as *Coming soon*
  and disabled until they are built. *Sign out* is an action there too, so
  phones (no sidebar tools) can sign out. *About FerroSpot* is a *Go to*
  entry (it also matches version, update, licence, attributions, credits).
- **Phone status sheet** (the health pill): the theme toggle, *Display
  settings* and *About* sit at its foot, as the sidebar tools do on wider
  screens.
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

**The large mark** (#259) stands above the card on every one of these pages:
the tagline lockup (radio with the duck whip, *FerroSpot*, *Digital voice
hotspot in one container*) 22rem wide on tablets and desktops, and the stacked
lockup (mark above the wordmark) 6.5rem high on phones (< 600 px), so the
whole sign-in form stays above the fold at 360×640. Both are the unchanged
files of `img/brand/svg/`, served as static files from `web/public/brand/`
(outside the JS bundle, from `'self'` under the CSP), in their light or dark
version as the theme toggle or the system says (`useDarkTheme`). BRAND.md's
rules hold: the radio is at least 64 px high (about 92 px in the tagline
lockup, 73 px in the stacked one), the clear space around it is at least a
duck head (the gap to the card), and one side is set with the other `auto`,
so nothing stretches. The small rust tile that used to sit inside the card is
gone: the large mark replaces it.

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
  command palette. It ends the session on the server; with the anonymous view
  on, the page stays on the read-only dashboard.
- **Anonymous viewer** (decision 53, #228; on by default): with no session
  and `[auth] anonymous_view` on, the server says so in the session reply and
  the app shows itself **read-only** instead of the sign-in card. The header
  gets a primary *Sign in* button (`/login?next=<this page>`; the palette has
  *Sign in* instead of *Sign out*); the sidebar has no *Sign out*. On phones
  (< 600 px) the button is the lock alone (the words stay for screen readers)
  and takes the search button's place, so the *Now* slot keeps its room. Settings,
  System and setup stay in the navigation, but opening one replaces the URL
  with `/login?next=<page>` and shows the sign-in card with *Back to the
  dashboard* under it; after signing in the app goes to `next` (same-origin
  paths only, never back to `/login`). Change controls are not rendered for a
  viewer at all (About's update check and its settings, Settings pages), and
  the health card has no *Configuration* row (the config's status is for
  signed-in users) and doesn't ask for it. The Radio card names DMR masters
  without their address, which the server leaves out for viewers. If the
  owner turns the view off, the viewer's next `401` or stream end brings up
  the sign-in card.
- **Settings → Security** (`/settings/security`, a built page, not a
  prototype): one checkbox, *Show the dashboard without signing in*, with what
  on and off mean and the TOML setting it writes, and *Save* (enabled once
  changed). The result shows below in plain words (*Saved. Every page now
  needs a sign-in.*); errors from the server (no config yet, a config that
  isn't TOML) are shown as sent.
- **Settings → GPS** (`/settings/gps`, a page of the settings editor,
  #284): *Use GPS from gpsd*, then (while on) the gpsd host and port (2947)
  and an optional device for a gpsd with several receivers; *Test
  connection* tries the draft's host, port and device without saving
  (*gpsd 3.25 answers with 1 receiver. Fix: 3D fix.*, that no receiver is
  attached, or the problem, in a polite status line). *Position and
  dashboard*: *Use the GPS position as the station position*, *Minimum
  fix* (3D or 2D), *Position shown to visitors* (grid square, large grid
  square, exact, hidden; signed-in users always see it exactly) and *Offer
  the Satellites card*. Changes go through the review bar like every other
  page; `[gps]` restarts nothing.
- **Can't reach the hotspot**: if the session check gets no answer, a card
  says so with *Try again*.

The demo (decision 21) starts signed in; `?demo-viewer` opens as an anonymous
viewer (the status without device paths and master addresses, as the server
sends it), `?demo-login` on the sign-in page with the anonymous view off and
`?demo-setup` on the first-run page, where anything is accepted. Settings →
Security works in the demo and keeps its setting in the tab.
Screenshots: `img/screenshots/login-*.png`, `setup-*.png`.

## About page

`/about` (#259, decision 49), linked from the sidebar tools, the phone status
sheet and the command palette. It loads as a lazy chunk with
`/about/attributions`, so the dashboard's bundle hardly grows. Signed-in users
only for now; once anonymous viewing (#228) lands it may be shown to anyone,
without the update settings.

1. **The tagline lockup**, 28rem wide (the full column on a phone),
   theme-aware like the sign-in page's, centred on the page's column (#271):
   the lockup and the page share one 48rem column, itself centred in the
   main area, so on wide screens the lockup sits on the text's centre line
   rather than at the main area's left edge. The UX suite checks this at
   1280–2560 px, tablet and phone, both themes, the sidebar expanded and
   collapsed, together with no sideways scrolling and no status-bar pill cut
   off at the right.
2. **Version**: FerroSpot's version, commit (a link to it on GitHub) and
   branch or tag, build time, image (`ghcr.io/gx1400/ferrospot:<tag>`), the
   image's architecture, the commit of each pinned upstream (MMDVM-Host,
   DMRGateway, YSFGateway, MMDVM-Display) and the modem firmware MMDVM-Host
   reports. The image digest can't be seen from inside the container, so it
   isn't there. **Copy** puts all of it on the clipboard as plain text
   (`navigator.clipboard` over HTTPS or localhost, the older copy command over
   plain HTTP on the LAN); *Show as text* is there for when both are refused.
3. **Updates**: *Check for updates* asks the server, which asks GitHub
   (decision 49), and says *Up to date with main; no release has been
   published yet.*, *Update available: v0.2.0.* with the release notes, or
   *Update available: main is at abc1234.* with what changed, or why the check
   failed. It shows when the last check ran (and whether the daily check ran
   it), whether the daily check is on, and how updates arrive (Podman
   auto-update, or a pull and restart); the page never updates anything.
4. **Project**: source code, *Report a problem* (a new GitHub issue with the
   version text filled in), the licence (GPL-3.0-or-later, LICENSE),
   *Attributions*, contributors, the AI declaration and the code of conduct.
   Links that leave FerroSpot open in a new tab and say so to screen readers.

**Attributions** (`/about/attributions`) lists, from `'self'`: the programs,
screens, fonts and data FerroSpot ships with or uses (G4KLX programs,
ArduiPi_OLED, the WPSD Nextion screens, Space Grotesk, s6-overlay, Mosquitto,
Debian, DVRef data, RadioID.net data; `web/src/about/components.ts`), then the
npm packages of the web UI and the Rust crates of the server, each with its
licence and the licence texts (opened one at a time). The package lists are
made at build time by `scripts/third-party-notices.mjs`: from
`package-lock.json` in `npm run build`, and from cargo-about's output in the
image build. Everything on both pages but the update check and the outside
links works without internet. Screenshots: `img/screenshots/about-*.png`,
`attributions-desktop.png`.

## Status bar

Always at the top of every page except the kiosk view, 48 px:

| Slot | Shows |
|---|---|
| Live | First in the bar on every screen size (#187): whether this page is in contact with its hotspot right now, from the stream's `heartbeat` event (every 5 s). **Live** (green dot that pulses once, ~300 ms, on each heartbeat; nothing moves in between or with `prefers-reduced-motion`), **Stale** (amber, no event for two intervals: values may be out of date, the live cards get the *Not live* styling), **Offline** (red, contact lost after the grace period, or no event for 30 s: the page reopens the stream with backoff), **Reconnecting** (within the grace period) and **Connecting**. Always icon + words. Accessible name *Live connection, last update 2 seconds ago*; a polite live region announces only going stale and coming back. Tapping it opens a sheet: last heartbeat, connected since, reconnects, the hotspot's clock against this device's, hotspot version, the interval, and *Retry now* when not live. |
| Station | Callsign (and hotspot name if set). Not shown yet: the API doesn't provide the callsign (see [Requirements found](#requirements-found), item 2). |
| Now | Idle, or the active call: **RX** (green) or **TX** (red, the ham convention), mode, caller, target and a running timer. A subtle pulse while active; nothing moves when idle. Now shows what its own width allows (a container query, so the pills beside it never squeeze the caller away): the direction, caller and timer always, the mode from 15rem and the target from 18rem; the target gives way first, and a callsign that still doesn't fit ends in an ellipsis, never cut mid-letter (#269). The mode is in the Now card and the mode pills too. |
| Host | Which hotspot this is (#186): the snapshot's `host` (the host name; with host networking the Pi's own), later the radio's display name from the current-radio context (decision 32, #181). Neutral styling, accessible name *Hotspot ferro-pi5*; it also leads the page title (`ferro-pi5 · FerroSpot`) so browser tabs and windows of two hotspots differ. Its sheet explains where the name comes from. |
| Frequency | Simplex `438.750 MHz`; split or duplex `TX 433.650 · RX 438.650 MHz`, the hotspot's side as in the config, tabular figures, neutral. Below 1280 px, and on the full bar below 1440 px while a call is on air, the short form `433.650 ↔ 438.650`; hidden on phones (folded, below). Accessible name *Frequency TX 433.650 · RX 438.650 MHz*, its visible text after a hidden word. Its sheet adds what to program in a radio (radio RX = hotspot TX, radio TX = hotspot RX) and the radio's offset. |
| Modem | Open / closed / problem pill. |
| Mode pills | One per enabled mode (#186; the link pills grew into them), toned by the link state, then the values an operator checks first. **DMR**: the logged-in network's name (*BM*), *Login failed* (red) or *Not logged in* (amber, e.g. while DMRGateway restarts) with the reason and a next step; *Gateway up* or *No report* before DMRGateway names a network (#193); then the colour code and the talkgroups heard per slot, newest first: `DMR BM · CC1 · TS2 313136 +1`. The hotspot doesn't learn BrandMeister's static talkgroups, so the sheet lists the talkgroups heard per slot and says statics show once traffic arrives on them. **YSF**: the linked room or *Unlinked*, the protocol in the sheet. D-Star/M17 module and reflector when those modes land (#13, #16). |
| Feed problem | Replaced by the Live pill for the connection itself (#187). A *Feed* pill shows only for a problem behind a live stream: *Broker unreachable* or *Unreadable update*. The lost-contact banner stays the message when contact is lost. |
| Applying | The service-activity slot that already exists (#33), around the editor's own apply. |

**Restart notice** (#179, `RestartNotice.tsx`). While the hotspot holds a
service restart back so it doesn't cut off a call (an apply *when idle*, a
DMR ID update), a one-line strip under the status bar (and under the lost-contact
banner when that shows, on every page but the kiosk view) says *Waiting for the call
on DMR to end before restarting MMDVM-Host. The hotspot waits until
14:32:05 at most.* (the display settings' clock). It comes from the server's `waiting`
list, so every page shows it, also for automatic jobs no page asked for. A
strip and not a status-bar pill: at 1280 px the full bar is already full,
and on a phone a pill would squeeze Now while the very call it waits for is
on air. Pending tone (`--pending-fg` on `--pending-bg`, checked in
`contrast.ts`), icon plus words, wraps on narrow screens; a polite live
region (not a second `role="status"`) announces it once when it appears.
The demo shows it from 82 to 114 s of each 3-minute loop.

Below 1280 px (phones, tablets, and desktop windows where the sidebar
leaves too little room for every pill) the bar shows the Live pill, the host
pill (and the short frequency pill from 600 px), Now and one combined health
pill. What doesn't fit folds into a `+N` on the health pill (fixed per
device class, so nothing is measured and nothing scrolls sideways at
360 px; the tablet bar also folds the frequency by measurement, below); while a call is on air a phone and the tablet bar fold the host pill too,
and a healthy health pill shows only its tick and `+N` (its name stays
*Status: Healthy, 3 more*; a problem keeps its words), so Now keeps the room
for the direction, a whole callsign and the timer; tapping it opens a sheet with the host, frequency, Now, the modem,
the mode pills, the live feed, the theme toggle, *Display settings* (which
replaces the status sheet, so two sheets never stack), *About* and
*Customise status bar*.

**Which pills show** (#186) is a display setting: the *Status bar* section of
the display settings sheet (#178) turns every pill (Live, host, frequency,
modem, each mode) on or off; all are on by default. It's kept per browser
through the prefs store (`prefs/store.ts`, key `ferrospot.statusbar.hidden`),
applied at once and followed across tabs; no server state or auth scope, and
*Reset to defaults* shows them all again. *Customise status bar* (the gear at
the end of the desktop bar, every pill's sheet and the phone status sheet)
opens that sheet. A hotspot-wide default can come with Settings (#125).
Problems (the *Feed* pill, the lost-contact banner) can't be turned off.

The pills are the shared `tiles/Pill.tsx` at full size (the folded cards use
it small, #260), so tones, icons and words match everywhere. A pill button's
accessible name is its visible text (with a word that isn't shown in front
for the host and frequency pills, "Hotspot ferro-pi5"), never an
`aria-label` that could drift from what is on screen (WCAG 2.5.3). Up to
1440 px the *Search* button shows only its icon (same name and shortcut)
and Now keeps a minimum width (11rem while a call is on air, where the
host pill gives way first with an ellipsis), so the full bar fits from
1280 px.

**The bar never ends past its edge** (#324, decision 65). The pills' widths
come from live data (two DMR networks with talkgroups on both slots, a long
YSF room, a split frequency), so on the tablet bar and the full bar a pill
folds into the health pill's `+N` whenever the bar's contents are wider
than the bar: the last first (YSF, DMR, modem, then the frequency; Live and
the host pill stay, the host shrinks with an ellipsis instead). On the full
bar the health pill then shows with its `+N`, and its sheet lists what
folded. Search and *Sign in* are never pushed out or squeezed: Search keeps
its 44 px target and its name *Search, Ctrl K*. The fold is measured in an
animation frame before the bar is painted and set as attributes, with only
the count rendered afterwards (not in React's commit, which would lengthen
the first load's longest task), only when the contents or a
size change (never on the timer's tick), and not at all on phones, whose
fixed fold already fits.
`e2e/statusbar.e2e.ts` pins the stream to the widest realistic contents and
checks 1024, 1280, 1366, 1440 and 1600 px, both themes, sidebar expanded
and collapsed. Phones use a little less padding and gap, so a 360 px bar holds a
whole callsign beside the Live, status and search controls.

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
columns. Cards keep their own height and the grid is **packed** (masonry):
each card goes, in order, into the column that is free highest up, so a
folded card frees its space and the cards under it move up, with no row as
tall as its tallest card (`web/src/dashboard/masonry.ts`). The pack runs in a
ResizeObserver's reports, the first one included, which comes after the browser
has laid the cards out and before it paints, so the first frame is already
packed without a forced layout in React's render (#267). Phones and tablets
get curated pages instead of the grid squeezed into one column (below).

Default order:
1. **Now:** the live caller, large (callsign, then the name and location
   from the DMR ID database when it knows them, mode, target, RSSI/BER live),
   or the last caller and how long ago.
2. **Activity:** the last 8 calls (6 on phone and tablet pages; another
   number in [Display settings](#display-settings)), with
   All/RF/Network filters on desktop, plus a **heartbeat bar**: the last 60
   minutes as thin slots, coloured by mode (YSF, P25 and M17 slots also
   striped), empty when quiet (the Uptime Kuma idea), with a key of the modes
   heard under it. Tapping a call opens its detail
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
7. **System health:** folded to its header (an *OK* pill) when healthy,
   opened and moved first when degraded; it folds again by itself once
   healthy (*Open on problems*, below). With `[gps]` on (#284) it has three
   more rows: *GPS* (*Connected*, *Connecting*, *No GPS receiver* when gpsd
   answers but has none attached, *Device not found*, *No data*, or the
   connection problem in words), *GPS fix* (*3D fix* / *2D fix* / *No fix*,
   with satellites used of visible and ±metres; a warning while the fix is
   below *Minimum fix*), and *Clock* (*In step*, or *Off by 2.4 s* as a
   warning above 1 s: FerroSpot only checks the host clock, chrony sets it).
8. **Satellites** *(optional, #284)*: only while the hotspot offers it
   (Settings → GPS, *Offer the Satellites card*, off by default) and this
   browser's display settings keep it. The fix, satellites used and
   visible, HDOP/PDOP, the position (exact when signed in; the grid
   square's centre, or nothing, for visitors, per *Position shown to
   visitors*), the locator and the clock offset, beside a small sky plot
   (SVG drawn in the browser, no chart library: north up, rings at 0°,
   30° and 60°; a filled dot is used in the fix, a ring is not, larger is
   stronger; its text alternative gives the counts) and a *Satellite list*
   table behind a disclosure. No history graphs, SNR series or trails.
   Until the card catalogue (#296) it is not a layout card: it comes last
   in the desktop grid, is not on the phone/tablet pages, and is hidden or
   folded from the display settings rather than *Edit layout*. The
   catalogue should list it as an optional card and drop that setting.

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

### Card anatomy

The tile kit (#34, `web/src/tiles/Tile.tsx`):

- **Header row:** the title; where the card has one, a status pill
  (*2/3 running*, *1 fault*, *Not live*); and a **chevron** that folds the
  card (#260). The chevron is a button with `aria-expanded` and
  `aria-controls` (the body), named "*Card* details", keyboard operable
  (Enter, Space) with the focus ring, 44 px on touch screens (36 px with a
  mouse, like every icon button).
- **Body**, then a drill-down link in the footer of Activity, Networks and
  Services (hiding is in "Edit layout", so cards carry no menu).
- **Folded** (collapsed): the header row only, about one line high (in a
  narrow column the pills may wrap to a second row), with **summary pills**
  in place of the status pill. They are drawn from the same values as the
  open card, so they follow the live stream while folded:

  | Card | Folded header |
  |---|---|
  | Now, Activity | the live or last caller and when: *W0RLM · 2 min ago*; on air the RX/TX tag and the running time |
  | Radio | `438.650/433.650 · duplex` (RX/TX; `438.800 · simplex`), the TRX state (*Listening*, or the RX/TX tag), and the modem when it is not open |
  | Modes | one pill per mode that is on: *DMR*, *YSF*, in the state's tone (fault, paused) |
  | Networks | one pill per network: *BM*, *YSF US-KCWide* once linked, the state in words when it needs a look (*BM Auth failed*) |
  | Services | one tiny pill per service with a short name: *mqtt host dmrgw ysfgw* (`display` once it is listed and not *Off*: a hotspot without a screen keeps four pills, so the folded card stays two lines in a desktop column) |
  | System health | *OK*, *Checking*, or the number of rows that need a look (⚠ *2*) |
  | Satellites | the fix, used/visible and the error estimate: *3D · 9/14 · ±4 m* (read out as *3D fix: 9 satellites used of 14 visible, ±4 m*) |

  Pills use the status bar's pill style and tones (`.pill`, `status.ts`,
  #186) through `tiles/Pill.tsx`: a per-tone symbol and text, never colour
  alone (WCAG 1.4.1), contrast checked by axe in both themes. Each pill's
  full state (*DMRGateway: Stopped*) is its hover text and what a screen
  reader reads. A tap on the pills opens the card (the chevron is the
  keyboard's way, so the pills add no Tab stop). While contact is lost a
  folded header starts with a *Not live* pill.
- **Fold and open** with a short height transition (160 ms), none with
  `prefers-reduced-motion`. The folded body stays mounted but `inert`, so
  it leaves the Tab order and the screen reader, and the card keeps its
  state (the Activity filter, an open call sheet).
- **Remembered per browser and per card** in the prefs store (#178,
  `ferrospot.dashboard.cards`): System health starts folded, the others open.
  The same state applies on every device class.
- **Open on problems:** a folded card that shows a problem (a fault, a
  failed login, a stopped service, a degraded health row) opens by itself
  and folds again once it clears; folding it while the problem lasts is
  kept for that problem only. On by default for System health and Services;
  Radio, Modes and Networks can be turned on in [Display
  settings](#display-settings). Now and Activity have no problem state.
- **Expand all / Collapse all** in Display settings and the command palette
  (*Expand all cards*, *Collapse all cards*).
- **Layout:** on desktop the packed grid closes up under a folded card; on
  phone and tablet pages a folded card is a compact row and the next card
  on the page moves up (pages keep their cards; nothing moves between pages).

Every card has loading, empty and error states. A failing card shows its own
error and never takes the page down (tile error boundaries); a page that
fails to draw shows *Try again* and *Reload page* (the page error boundary),
and the shell keeps working.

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
  The dashboard's Activity card rows work the same way; on narrow cards the
  target and source columns are visually hidden but stay in the row's name.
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
| Time zone | This device's, UTC | Call times and log lines (#28; hams often log in UTC) |
| Short key-ups (kerchunks) | Under 1.5 s, Show them, under 1, 2 or 3 s | The Activity card and page, the heartbeat bar |
| Calls on the Activity card | Automatic (8, 6 on phones), 5, 8, 12, 20 | The dashboard card |
| History window | Last 24 hours, last hour, last 7 days, everything kept | The Activity page; the station map and messages when they land |
| Units | Metric (km), US (mi), both | Distances (station map) |
| Show the duck | On, off | The [rusty duck](#easter-eggs) easter egg |
| Status bar | Every pill shown: Live, hotspot name, frequency, modem, DMR, YSF (each can be turned off; problems always show) | The [status bar](#status-bar) (#186), also opened by *Customise status bar* |
| Callsign lookup links | QRZ.com, HamQTH, RadioID.net, Off | The [lookup links](#callsign-lookup-links) on the Now card, in a call's details and in *Latest per station* |
| Dashboard cards | *Expand all*, *Collapse all*; *Open on problems* per card (System health and Services on; Radio, Modes, Networks off) | The dashboard's cards (see [Card anatomy](#card-anatomy)) |
| Screen readers: *Announce new calls* | Off, on | The [new-call announcement](#announcing-new-calls) (#313), on every page and in kiosk view |
| Satellites card | Open, Folded, Hidden | The optional [Satellites card](#dashboard) (#284), while the hotspot offers it; until the card catalogue (#296) |

The preferences live in a small shared module (`web/src/prefs/`): each is one
`localStorage` key, checked on read (a missing, old or hand-edited value falls
back to its default), kept for the page when storage refuses a write, and
followed across tabs. Other per-browser choices (the status bar's pills,
#186) use the same module.

## Announcing new calls

Sighted operators see a caller in the status bar and on the Now card the
moment a call starts; a screen reader hears nothing unless it goes looking.
*Announce new calls* (Display settings, under *Screen readers*; off by
default, kept in this browser, `ferrospot.announce`, #313) adds one polite
live region (`role="status"`, atomic, visually hidden) that says who started
a call: **"A B 0 S I M on DMR, TG 91"**.

- **Only call starts.** A call is announced once, when it first shows up
  on air; its end, its timer, the on-air counter and every other stream
  update say nothing. Calls already there when the page loads or the setting
  is turned on, and calls first seen already ended, are never announced.
- **The callsign is spelled out** in the region's text, one character at a
  time: read as a word, "AB0SIM" comes out as "ab-zero-sim" in most voices.
  The text is the only thing a live region reads (an `aria-label` on a span
  inside it is ignored by most screen readers and forbidden by ARIA), so
  the spelling has to be in it. Only the callsign's first word, at most 12
  characters (a DMR talker alias can carry a sentence). The mode and the
  talkgroup, room or reflector are read as written (never translated).
- **Rate limit:** at most one announcement every 10 s. Calls that start in
  between are summarised when the 10 s are up: the newest call and a count,
  *"W 1 A W on YSF, ALL, and 2 more calls"*.
- **Never while typing:** while focus is in a text field, a text area or an
  editable region (the palette's search, Activity's filter, a settings
  form), announcements wait until it leaves; held calls older than 30 s are
  dropped, because they would sound current.
- The region empties 5 s after it speaks, so the old text isn't found again
  when reading the page. It is independent of `prefers-reduced-motion`
  (nothing moves). On the Activity page the result count is announced too, as
  before.

## Callsign lookup links

A link to the caller's page on a public callsign site (QRZ.com by default;
HamQTH or RadioID.net, or Off, in [Display settings](#display-settings);
decision 56, #297):

- **Now card:** an external-link icon right after the caller's callsign,
  always visible while the setting is on, 44 px on touch screens (36 px with
  a mouse), labelled "QRZ profile for W0RLM, opens in a new tab" (also its
  tooltip).
- **Call detail sheet** (from any call row): *Look up on QRZ* beside the
  callsign, above the name and location from RadioID.
- **Activity, Latest per station** (`?view=stations`): the icon at the end
  of each station's row, beside it rather than inside the row's button. It
  is a Tab stop only for the current row, right after it, so the list stays
  one Tab stop plus one.
- **Nowhere else:** not in the dashboard's Activity card or the full
  Activity list (no column, no hover-only control: hover fails on touch, for
  the keyboard and for screen readers, and an icon on every row is noise;
  the detail sheet is one tap away), the status bar or the Networks card.

Only for something that looks like an amateur callsign, looked up as its
base call: `NZ0P-DEREK`, `NZ0P/P` and `VE3/NZ0P` all link to `NZ0P`. No link
for a DMR ID with no callsign, a talkgroup, a reflector, `N0CALL` or
`PARROT` (`web/src/lookup.ts`). Links open in a new tab with
`rel="noopener noreferrer"`; nothing is prefetched and neither the hotspot
nor the browser contacts the site until the link is opened (no API, no
login, no proxy). A station-wide default for viewers who aren't signed in
follows with #228.

## Easter eggs

**The rusty duck** (#334, decision 66). Now and then a small rubber-duck
antenna, the stubby whip of a handheld without the radio, in rust tones (a
Rust pun) with a tiny bill at its tip, turns up in an empty spot of the
main area for 5 to 30 seconds (random). Clicking it plays a short quack
through the browser and it hops away.

- **Where:** only on empty space in `<main>`. A random spot in its visible
  part is checked with `document.elementsFromPoint` every 8 px over the
  40 px box and an 8 px margin: every point must hit `<main>` with nothing
  above it but plain layout boxes (no text, control, image, list item or
  table, nothing with a background, border or shadow, i.e. no card, and
  nothing outside `<main>`: status bar, sidebar, sheets). The phone
  dashboard's swipe pages (`role="tabpanel"`) count as layout.
  If its code fails to load, there is simply no duck; the page carries on. Twelve tries, else
  it skips that visit. It is `position: fixed` (no layout shift, no scroll)
  and leaves when the window resizes, the page scrolls, or a once-a-second
  check finds something under it (a card grew, a sheet opened).
- **When:** not before 2 minutes after load, then 3 to 15 minutes apart
  (random), counting only while the tab is visible; a hidden tab sends it
  away. It stays while it has focus or the pointer is on it. It fades in
  with a little waddle and hops on a click; with `prefers-reduced-motion`
  it just appears and disappears.
- **Quack:** synthesised with Web Audio (a sawtooth through a band-pass with
  a quick pitch drop, 0.3 s, modest level), so there is no sound file. Only
  on a click, never on its own; if the browser has no audio it stays silent.
- **Accessibility:** a real `<button>` named *Rubber duck antenna. Quack!*,
  40 × 40 px, with the usual focus ring, outlined in the text colour (so it
  stands out on both themes and in forced colours). It is the last element
  of `<main>`, so it never sits between a page's controls in the Tab order,
  it never takes focus, and when it leaves while focused, focus goes back
  to `<main>`. Nothing is announced when it appears: it is a joke, not news.
- **Switching it off:** Display settings → *Show the duck* (on by default,
  per browser), or `?duck=0` in the URL for a kiosk (`?duck=1` turns it on).
  `?duck=now` brings it in after a second and every 10 to 30 seconds, to
  show someone. It is always off under automation (`navigator.webdriver`:
  the UX suite, `scripts/screenshots.sh`), so screenshots and axe runs stay
  the same; tests force it on with `window.__ferrospotDuck`
  (`web/e2e/duck.e2e.ts`).
- **Cost:** its code (`web/src/duck/`) is a separate chunk of about 2.6 KiB
  gzip, fetched only once the page is idle; the first load carries only the
  setting and the loader.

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
   endless infinite scroll: prototype lists are paginated, and the Activity
   and [Logs](#logs-page) pages draw only the rows in view of a history
   that is capped (see [Activity page](#activity-page)), so nothing loads as
   you scroll.

## Visual language

- **Theme:** follows the system, with the manual toggle kept. Dark mode is
  tuned first for shack and kiosk use: deep neutral surfaces, not pure black.
- **Surfaces:** page < card < raised (sheets, palette), separated by tone and
  a 1 px border, with little shadow.
- **Type:** system UI font. Big numbers in Stat tiles; tabular figures
  everywhere numbers update; monospace for callsigns, IDs and talkgroups.
- **Colour:** neutral UI with one accent. Status tones stay as defined in
  `tokens.css` (4.5:1; every pair checked by `web/src/contrast.test.ts`, see
  [Accessibility standard](#accessibility-standard)). Mode hues (DMR, YSF, D-Star, P25, NXDN, M17), always
  with the mode label; YSF, P25 and M17 marks (heartbeat slots, mode swatches)
  are striped, the others solid, and the hues stay apart with colour-blindness
  too (decision 63). RX green, TX red.
- **Icons:** one consistent line icon set, bundled as SVG with no web font or
  CDN (the CSP allows only `self`).
- **Brand:** two marks from one drawing (decision 45). The large mark (the
  handheld radio with the duck whip) is for 64 px and up; below that, the
  small mark (the duck whip alone) is used: the favicon, the app icons and the
  rust tile in the sidebar (`BrandIcon` in `web/src/BrandMark.tsx`). The
  sign-in pages and the About page show the large tagline lockup (stacked on
  phones on the sign-in pages), as static files in the theme's version
  (`web/src/BrandLockup.tsx`, #259). Rust `#C8501E` is a brand colour for the logo,
  app icon and favicon, not the UI accent. Files and usage rules:
  [`img/brand/BRAND.md`](../img/brand/BRAND.md).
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
| Satellites | none | "Waiting for gpsd." while connecting; "No satellites reported yet." in place of the sky plot |

## Component conventions

- **Status:** `StatusChip` for any state, `Stat`/`StatGroup` for figures, `Callsign` for any callsign. Remote-station text in `<bdi>` (PR #119).
- **Buttons:** one primary (accent fill) per view at most, e.g. *Apply*; secondary is outlined; destructive actions (*Restart*, *Restore*) are secondary with error-tone text and always confirm. Labels are verbs that say what happens ("Restart DMRGateway", not "OK").
- **Confirmations:** a native `<dialog>` that says what will happen and for how long ("DMRGateway restarts. DMR is off the air for about 5 s."), with the safe choice focused first. Restarts and applies only; never for harmless actions.
- **Forms:** label above the field, help text below it, the error below that with the error icon and what to do ("Enter a 7-digit DMR ID, e.g. 3100000"). Validate when a field loses focus, then live while the user fixes it. Errors from the server map onto fields (#110, #120). Secrets are write-only: the field shows "Saved (hidden)" and a *Change* button, never the value.
- **Saving settings:** edits collect into a sticky *Review changes* bar ("3 changes · restarts DMRGateway"). Review shows the diff (secrets masked) and the services that restart, then *Apply*. Leaving with unsaved changes asks first.
- **Live figures:** `Stat` for a number, `Sparkline` for its recent trend (Grafana, Netdata). Charts update at most once a second, without animation, and never reflow the card.
- **Hover:** hover styles (a button's background, a row's tint) sit inside `@media (hover: hover)`, so on a touch screen a tapped button doesn't keep its hover background; pressed and focus states stay for everyone. `hover.test.ts` checks every stylesheet.
- **Sheets and panels:** see [Navigation](#navigation); one sheet at a time, never a sheet on a sheet.
- **Lists:** bounded on screen (the dashboard shows the last 8, 6 on phone and tablet pages; long lists virtualise, #39). Times are relative and tick ("12 s ago") with the absolute time on focus or hover.
- **Messages:** plain language, say what happened and what to do next, no stack traces or internal names (#108, the plain-language check in PR #113). Hardware the UI has not been tried with says "untested" (NFR-10).
- **Text is translatable** ([i18n](i18n.md), NFR-14): every visible string and accessible name comes from `t()` and `web/src/i18n/en.json`, as one whole sentence with its plural forms, never pieced together; callsigns, IDs and mode names sit in `translate="no"`. A new component that renders a literal fails `npm run lint`. The sign-in and setup pages are the worked example.
- **Prototype marker (demo only):** prototype pages carry a warn-tone "Prototype" chip next to the `h1` and a line saying "Not built yet. Nothing here is saved; this shows the planned page for feedback.", linking to the issue that builds it.

## Requirements found

Interactions in this page map that `docs/requirements.md` and the open issues don't cover yet. They are listed for the maintainer to accept, turn into issues or reject; none is built by #124.

1. **Change links at runtime** (Networks page): link or unlink the YSF reflector and add or drop dynamic DMR talkgroups without a config apply, through the gateways' existing remote-command interfaces over the local MQTT bus (decisions 6 and 11), with no new listener. No issue covers it; #41 covers only pausing modes.
2. **Station identity from the API:** the header and tab title need the callsign (and DMR ID) without reading the whole config, which returns secrets (#10, #65). Proposed: add them to `GET /api/v1/config/status` or the status snapshot.
3. **`/settings` replaces `/config`**, with a redirect from the old path so bookmarks keep working. *Built in #129.*
4. **UTC or local time:** hams log in UTC; the UI should show times in either, chosen per browser in Settings → Display. *Built in #28*: *Time zone* in [Display settings](#display-settings).
5. **Kiosk view without sign-in:** settled by decision 53 (#228): with the anonymous view on (the default), `/simple` and the read-only status work on a kiosk nobody signs in to, without config, secrets, logs or control actions. With it off, a kiosk needs a session (a read-only API key arrives with #183).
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

## Accessibility standard

Decision 54: for every UI change this is a **critical review item**, checked like a failing test.

- **Target:** WCAG 2.2 level AA, in the light and the dark theme, at phone, tablet and desktop sizes.
- **Names:** every control, link, landmark, dialog and form field has an accessible name; the name contains the visible text (WCAG 2.5.3), and icon-only buttons carry `aria-label`. Status pills and chips expose their full state in words (*DMRGateway: Stopped*).
- **Images and icons:** meaningful images have alt text that says what they show or do; decorative ones (`BrandIcon` next to the product name, icons next to a text label) are `alt=""` or `aria-hidden="true"`.
- **Colour:** 4.5:1 for text, 3:1 for large text (24 px, or 18.7 px bold), icons, borders, focus rings and chart marks against their background, in both themes. Mode hues and status tones never carry meaning alone: each has a symbol or word.
- **Colour-blindness:** marks that sit side by side and differ only by mode (heartbeat slots, mode swatches) stay apart for colour-blind operators (decision 63). Every pair of mode hues, in both themes, keeps a CIEDE2000 distance of at least 25 with normal vision and 12 with full protanopia, deuteranopia or tritanopia (Machado 2009), and 15 there for two modes drawn in the same pattern: YSF, P25 and M17 are striped, DMR, D-Star and NXDN solid, so each pair that comes closest (D-Star/M17, P25/NXDN, DMR/YSF) also differs in shape. The heartbeat bar has a key of the modes heard. `contrast.test.ts` checks the distances (`modeDistances` in `web/src/contrast.ts`); a new mode needs its hue and pattern to pass them.
- **Colour pairs:** every foreground/background pair the UI draws from `tokens.css` is listed in `web/src/contrast.ts` and checked in both themes by `contrast.test.ts`, so a token change that drops a pair below its ratio fails CI; a component that puts a token on a new background adds its row there. Edges that identify a control (inputs, selects, switch tracks) use `--border-control` (3:1 against every surface and the sunken fill); `--border` and `--border-strong` are for decorative card and divider lines only. Labels on `--accent-solid` use `--on-accent`: white in light mode, dark ink in dark mode, where white on the brand blue is 4.1:1 (decision 59). No meaning comes from opacity: a faded mark or label is checked at the colour it paints.
- **Keyboard and focus:** everything works with the keyboard alone, in a logical order, with no trap and a visible focus ring; sheets and dialogs move focus in and give it back.
- **Touch:** targets at least 24 × 24 px, 44 px for primary actions on phones.
- **Forced colours:** in Windows high contrast and other forced-colour modes every mark stays visible and every state stays apart: filled marks (heartbeat bars, mode swatches, the live dot) are drawn in `CanvasText` (striped ones keep their stripes, a mask), pressed, current and selected items use `Highlight`/`HighlightText`, badges get an edge and the call on air a bar at its start (`web/src/forced-colors.css`, loaded last; nothing in it applies outside `@media (forced-colors: active)`).
- **Live data:** the stream updates regions politely (`aria-live="polite"`) and summarises (a new call, not every timer tick); nothing flashes more than 3 times a second. New calls are announced only when the user turns it on ([Announcing new calls](#announcing-new-calls)); the on-air timer is never in a live region.
- **Motion:** transitions are short and off under `prefers-reduced-motion`.
- **Checks:** the UX suite's axe tests (both themes, every page, plus the call sheet, palette, display settings and edit mode), keyboard journeys, and a manual screen-reader pass named in the PR. Known gaps live in `web/e2e/gaps.ts` with their issue, only with the maintainer's agreement.
  - axe runs every WCAG 2.0, 2.1 and 2.2 level A and AA rule, including `target-size`, which axe ships turned off, and a finding of any impact fails (`web/e2e/budgets.ts`): axe's impact rates how much one element hurts, not whether the criterion is met.
  - The accessible-name check (`web/e2e/lib/names.ts`) reads the page's ARIA snapshot and fails on any button, link, field, tab, option, dialog, image or navigation landmark without a name or with a generic one (*button*, *icon*, *click here*); it runs on every page, both error states and the open sheets.
  - Colour pairs: `web/src/contrast.test.ts` (see Colour pairs above, #311).

