Captured 2026-12-19T12:58Z from image `localhost/ferrospot:login` at commit `1826697`.

Refreshed for #445 (Settings → Networks renamed *Network logins*) on
2026-12-21: only the images where the page's name is in view, in the
settings list or as the heading. `settings-security-desktop` with
`scripts/screenshots.sh` from PR #470's CI image (`image-amd64`, commit
`37d1a06`). The rest from `npm run build:demo` with Playwright 1.66
(Chromium, the pinned image), reduced motion, signed in, 1280×800 and
390×844 (touch) at 2×, clock from 2026-12-19 12:02:30Z, in the scheme and
state each had before: `settings-networks-desktop`,
`settings-networks-mobile`, `settings-station-desktop`,
`settings-networks-dark-desktop`, `settings-modes-desktop`,
`settings-mqtt-desktop`, `settings-hostfiles-desktop`,
`settings-radio-desktop`, `settings-radio-standard-desktop` (Standard, TX
442.1), `settings-radio-band-error-dark-desktop` (TX 470),
`settings-gps-desktop` (after *Test connection*), `settings-changed-desktop`
and `settings-review-desktop` (callsign N0RC, location Peoria, IL). axe (WCAG
2.x A/AA plus `target-size`) found nothing in these states. Shots scrolled past
the list or behind a sheet (login help, YSF picker and YSF off, calibration,
lookup links, the override sheet) and the phone shots of other pages don't show
the name and are unchanged.

Refreshed for #413 (BrandMeister statics, brief help) on 2026-12-20 from
`npm run build:demo` with Playwright 1.66 (Chromium, the pinned image),
reduced motion, signed in: `networks-desktop`, `networks-mobile` (390×844,
2×, touch) and their `-dark` versions with Help text: Detailed (the
default), and `networks-brief-desktop` / `networks-brief-mobile` with Brief
(*How this works* closed). The demo's DMR slots carry a static talkgroup
each. axe (WCAG 2.x A/AA plus `target-size`) found nothing in any of the
eight states.

Added for #241 (link control) on 2026-12-20 from `npm run build:demo` with
Playwright 1.66 (Chromium, the pinned `mcr.microsoft.com/playwright` image,
`--disable-dev-shm-usage`), reduced motion, signed in (the demo default):
`networks-desktop` (1280×900) and `networks-mobile` (390×844, 2×, touch), each
also `-dark`, with *us* typed in the YSF search; `networks-linked-desktop` and
`networks-linked-mobile` after *Link to US-KCWide* and the simulated gateway's
answer; `change-reflector-desktop` (the Networks card's sheet) and a refreshed
`dashboard-card-networks` (the card now has *Change reflector*). axe (WCAG 2.x
A/AA plus `target-size`) found nothing in any of these states, in both themes.

Added for #108 (failed requests say what to do) on 2026-12-20 from `npm run
build` (not the demo: the demo answers in the tab, so it can't fail a request)
with Playwright 1.66 (Chromium, the pinned `mcr.microsoft.com/playwright`
image, `--disable-dev-shm-usage`), reduced motion, 2× pixels, every `/api`
answer mocked with `page.route` (signed in, one stream snapshot):
`settings-load-failed-mobile` (390×844, light, touch: Station with the config
read answering 500) and `security-save-failed-desktop` (1280×800, dark:
Security, the switch changed and *Save* answered 500). Both show the message
with *System → Logs* as a link; axe (WCAG 2.x A/AA plus `target-size`) found
nothing in either state, in both themes. The others are unchanged.

Added for #108 (dashboard rows and the error screen say what to do) on
2026-12-20 from `npm run build` (not the demo, whose simulated hotspot is
healthy) with Playwright 1.66 (Chromium, the pinned
`mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), reduced
motion, 2× pixels, every `/api` answer mocked with `page.route` and one stream
snapshot from a stand-in `EventSource`: `dashboard-problems-desktop`
(1280×800, dark: the radio programs not reporting, the backend *starting*, an
invalid config without a line, the modem closed and MMDVM-Host in *error*)
and `crash-chunk-mobile` (390×844, dark, touch: `/about` with its page chunk
answered as HTML, after the one reload). axe (WCAG 2.x A/AA plus
`target-size`) found nothing in either. The others are unchanged.

Added for #355 (mode sections follow the modes) on 2026-12-20 from `npm run
build:demo` (simulated, made-up data) with Playwright 1.66 (Chromium, the
pinned `mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), dark
scheme, reduced motion, 2× pixels, clock pinned to 2026-12-19 12:02:30Z:
`settings-networks-ysf-off-desktop` (1280×800) and
`settings-networks-ysf-off-mobile` (390×844), YSF switched off on Modes in
the draft, then Networks opened from the settings list and scrolled to the
hint. The others are unchanged.

Refreshed and added for #172 (Settings → Radio → Frequencies) on 2026-12-20
from `npm run build:demo` (the demo hotspot: duplex, TX 433.800 / RX 438.800,
Region 2) with Playwright 1.66 (Chromium, the pinned `mcr.microsoft.com/playwright`
image, `--disable-dev-shm-usage`), reduced motion, 2× pixels, 1280×800 and
390×844: `settings-radio-desktop` and `settings-radio-mobile` (light, as
saved, refreshed), `settings-radio-standard-desktop` (light) and
`settings-radio-standard-dark-mobile` (Standard chosen, TX 442.1),
`settings-radio-band-error-{dark-desktop,mobile}` (TX 470 refused),
`settings-radio-override-{dark-desktop,mobile}` (the confirmation sheet) and
`settings-radio-override-on-{dark-desktop,mobile}` (override in the draft).
Strict axe ran on each state in the same run. The others are unchanged.

Added for #353 (the YSF startup reflector picker) on 2026-12-20 from `npm run
build:demo` (simulated, made-up data; the demo's reflector list,
`web/src/demo/reflectors.ts`) with Playwright 1.66 (Chromium, the pinned
`mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), reduced
motion, 2× pixels, clock pinned to 2026-12-19 12:02:30Z:
`settings-ysf-startup-desktop` and `settings-ysf-picker-desktop` (1280×800,
dark), `settings-ysf-startup-mobile` and `settings-ysf-picker-mobile`
(390×844, light): Networks scrolled to the YSF reflector section, closed,
then open after typing `us` with the first reflector active. The others are
unchanged.

Refreshed for #369 (a larger duck in theme colours) on 2026-12-20 from `npm
run build:demo` with Playwright 1.66 (the pinned `mcr.microsoft.com/playwright`
image), reduced motion, the duck forced on with `window.__ferrospotDuck`:
`duck-desktop` and, new, `duck-desktop-dark` (1280×800 at 2×,
`/about?duck=now`: a dark rust duck on light, a white one on dark, 64 px),
and, new, `duck-mobile` and `duck-mobile-dark` (iPhone 15 profile,
`/?duck=now`: 48 px in the dashboard header's free space). The others are
unchanged (the duck is off under automation).

Refreshed for #334 (the rusty duck easter egg) on 2026-12-19 from `npm run
build:demo` (simulated, made-up data) with Playwright 1.66 (Chromium, the
pinned `mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), dark
scheme, 2× pixels, clock pinned to 12:00:20Z: `display-settings-desktop`
(1280×800) and `display-settings-mobile` (390×844), scrolled to the new *Show
the duck* setting (re-taken after merging #313, whose *Screen readers*
section is further down the sheet). Added `duck-desktop` (1280×800 at 2×, `/about?duck=now`,
real clock): the duck in an empty spot. The others are unchanged (the duck is
off under automation, so no other page changes).

Added for #28 (System → Logs, decision 69) on 2026-12-20 from `npm run
build:demo` (simulated, made-up log lines that follow the demo scenario)
with Playwright 1.66 (Chromium, the pinned `mcr.microsoft.com/playwright`
image, `--disable-dev-shm-usage`), 2× pixels, clock pinned to 12:00:20Z,
times in UTC: `logs-desktop` (1280×800, light), `logs-dark-desktop`,
`logs-filtered-desktop` (warnings and errors, paused), `logs-mobile`
(360×740, dark, scrolled to the log) and `display-settings-zone-mobile`
(the new *Time zone* choice). `scripts/screenshots.sh` now also takes
`logs-desktop` and `logs-mobile` from an image.

Refreshed for the UI polish pass (decision 71: on phones the Activity
filters other than the callsign search fold behind *Filters*; the source
chips are pills) on 2026-12-19 from `npm run build:demo` (simulated,
made-up data) with Playwright 1.66 (Chromium, the pinned
`mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), clock
pinned to 12:00:20Z, reduced motion, 2× pixels: `activity-mobile` (390×844,
dark), the new `activity-filters-mobile` (390×844, light, *Filters*
opened), `activity-desktop` and `activity-stations-desktop` (1280×800,
dark). The others are unchanged.

Refreshed for the UI polish pass (#339: disclosure summaries 44 px tall on
touch screens) on 2026-12-19 from `npm run build:demo` (simulated, made-up
data) with Playwright 1.66 (Chromium, the pinned `mcr.microsoft.com/playwright`
image, `--disable-dev-shm-usage`, touch emulated), clock pinned to 12:00:20Z,
reduced motion, 360×640 at 2× pixels: `login-mobile` (`/login?demo-login`),
`setup-mobile` (`/?demo-setup`), `about-mobile` (light) and
`about-dark-mobile`. The others are unchanged.

Refreshed for the UI polish pass (#339: a caller name that fits fewer
than about three letters is left out instead of showing `A…`) on
2026-12-19 from `npm run build:demo` (simulated, made-up data) with
Playwright 1.66 (Chromium, the pinned `mcr.microsoft.com/playwright`
image, `--disable-dev-shm-usage`), clock pinned to 12:00:20Z, reduced
motion, dark scheme, 1280×800 at 2× pixels: `dashboard-desktop`. The
others are unchanged.

Refreshed for #313 (*Announce new calls*, the *Screen readers* section of
display settings) on 2026-12-19 from `npm run build:demo` (simulated,
made-up data) with Playwright 1.66 (Chromium, the pinned
`mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), dark
scheme, 2× pixels, clock pinned to 12:00:20Z: `display-settings-desktop`
(1280×800) and `display-settings-mobile` (390×844), scrolled to the new
section. The announcement itself is spoken, not shown. The others are
unchanged.

Added for #284 (GPS from gpsd) on 2026-12-19 from `npm run build:demo`
(simulated gpsd at a made-up point; no real station) with Playwright 1.66
(Chromium, the pinned `mcr.microsoft.com/playwright` image,
`--disable-dev-shm-usage`), 2× pixels, clock fixed at 2026-12-19 12:00:20Z:
`dashboard-satellites-desktop` (dark) and `dashboard-satellites-desktop-light`
(1280×800, scrolled to the card), `dashboard-health-gps-desktop` (System
health opened, scrolled to the GPS rows), `settings-gps-desktop` (after
*Test connection*) and `settings-gps-mobile` (390×844). The demo now offers
the Satellites card, so it also sits last in the desktop grid below the fold
of `dashboard-desktop`; that image is otherwise unchanged and was not
re-taken.

Refreshed for #312 (mode hues retuned for colour-blind operators; YSF, P25
and M17 heartbeat slots and mode swatches striped; a key of the modes heard
under the heartbeat bar) on 2026-12-19 from `npm run build:demo` (simulated,
made-up data: only DMR and YSF, so only the YSF stripes show) with Playwright
1.66 (Chromium, the pinned `mcr.microsoft.com/playwright` image,
`--disable-dev-shm-usage`), clock pinned to 12:00:20Z, dark scheme, 2× pixels:
`dashboard-desktop`, `dashboard-tablet`, `dashboard-mobile`,
`activity-desktop`, `activity-mobile`, `dashboard-card-modes`, and the new
`dashboard-card-activity` plus `dashboard-card-activity-light` (light
scheme); `forced-colors-dashboard-desktop` and
`forced-colors-activity-desktop` (1×, clock from 12:00Z) show the stripes
surviving forced colours. The others are unchanged (their mode swatches and
hues are the old ones until their next refresh).

Refreshed for #337 (Settings polish, PR A: *Changed, was …* with *Undo*, *Default: …* with *Reset to default*, Station's *Identity* and *Position* sections, the new page summaries) on 2026-12-20 from `npm run build:demo` with Playwright 1.66, 1280×800 and 390×844 at 2×, with the same script and scenario as below: every `settings-*` image except `settings-security-*`.

Added for #40 (the settings editor, decision 62) on 2026-12-19 from `npm run
build:demo` (simulated, made-up data; the demo's own config API,
`web/src/demo/config.ts`) with Playwright 1.66 (Chromium, the pinned
`mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), 2× pixels
(1280×800, 390×844), reduced motion, clock pinned to 2026-12-19 12:00Z plus
the scenario's second 150 (nobody on air) or 80 (a DMR call on air, for
`settings-busy-mobile` and `settings-waiting-*`): `settings-station-*`,
`settings-radio-*`, `settings-modes-desktop`, `settings-networks-*` (light and
dark), `settings-mqtt-desktop`, `settings-hostfiles-desktop`,
`settings-mistake-mobile` (callsign `n0 rc`, left), `settings-changed-desktop`
(callsign and location changed: the review bar), `settings-review-*`,
`settings-applied-mobile`, `settings-busy-mobile` and `settings-waiting-*`.
`prototype-settings-mobile` is gone: Station is built. The others are
unchanged.

Refreshed for #186 (status bar pills: host, frequency, DMR/YSF mode pills on
the shared `tiles/Pill.tsx`; the *Status bar* section in display settings) on
2026-12-19 from `npm run build:demo` (simulated, made-up data: host
`demo-hotspot`) with Playwright 1.66 (Chromium, the pinned
`mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), dark scheme,
2× pixels (1280×800, 820×1180, 390×844), clock pinned to 12:00:20Z so
K0DEMO's network call is on air (the Now card's lookup link, #301, and the
on-air bar: host folded on phones and tablets, caller whole, #269):
`dashboard-desktop`, `dashboard-tablet`, `dashboard-mobile`,
`activity-desktop`, `activity-mobile`, `display-settings-desktop` and
`display-settings-mobile` (scrolled to the new section). Re-taken after
merging main (#300, #301, #310, #314, #317). The others are unchanged.

Refreshed for #311 (contrast tokens: control edges in `--border-control`, dark
ink on the dark theme's primary buttons) on 2026-12-19 from `npm run
build:demo` (simulated, made-up data) with Playwright 1.66 (Chromium, the
pinned `mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), dark
scheme, clock fixed at 2026-12-19 12:00Z: `login-dark-desktop` (1280×800) and
`login-dark-mobile` (360×640 at 2×, `/login?demo-viewer`; the *Sign in* label
in dark ink), `activity-filtered-desktop` (1280×800 at 2×,
`/activity?call=K0&source=network`; the field and select edges),
`prototype-settings-mobile` (`/settings/station`), `prototype-settings-screen-desktop`
and `prototype-settings-screen-mobile` (390×844 at 2×). The darker
edges also show on the display-settings selects and the phone dashboard's
pager dots; those images are left to #210, which refreshes them; the others
are unchanged.

Added for #311 (forced colours) on 2026-12-19 from `npm run build:demo`
(simulated, made-up data) with Playwright 1.66 (Chromium, the pinned
`mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`) emulating
`forced-colors: active`, 1280×800, clock from 2026-12-19 12:00Z:
`forced-colors-dashboard-desktop` (dark: heartbeat bars, mode swatches,
Live dot, the current page and the pressed *All* chip in the selection
colour) and `forced-colors-activity-desktop` (light, a call on air: the bar
at its start, the bordered RX tag). The others are unchanged.

Refreshed for #228 (anonymous read-only view, decision 53) on 2026-12-19 from
`npm run build:demo` (simulated, made-up data; `?demo-viewer` for the
anonymous viewer) with Playwright 1.66 (Chromium, the pinned
`mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`): the new
`viewer-dashboard-desktop` and `viewer-dashboard-mobile` (dark, 390×844 at 2×:
the header's *Sign in*, the lock alone on phones in the search button's place,
no *Sign out*, the Radio card without the modem port), `login-desktop`,
`login-mobile`, `login-dark-desktop`, `login-dark-mobile` (`/login`, as a
viewer reaches it, with *Back to the dashboard*; phones 360×640 as for #259),
and the new `settings-security-desktop` and `settings-security-mobile`
(Settings → Security, signed in). The others are unchanged.

Refreshed for #217 (the *Display* row in the Services card) on 2026-12-19 from
`npm run build:demo` (simulated data; the demo's display is *Off*, as on a
hotspot without one) with Playwright 1.66 (Chromium, the pinned
`mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), dark scheme,
2× pixels, clock fixed in the demo loop as for #260: `dashboard-tablet-page3`
and `prototype-system-desktop`, the two images that show the Services rows. The
folded Services pills leave an *Off* display out, so the `dashboard-collapsed-*`
images don't change; nor do the others.

Added for #217 (the *Screen* settings prototype) on 2026-12-19 from `npm run
build:demo` (simulated data) with Playwright 1.66 (Chromium, the pinned
`mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), dark scheme,
2× pixels: the new `prototype-settings-screen-desktop` (1280×800) and
`prototype-settings-screen-mobile` (390×844). The other images are unchanged.

Refreshed for the status bar callsign ellipsis (phones: Now drops the mode tag
and the caller ends in `…` when it doesn't fit) on 2026-12-19 from `npm run
build:demo` (simulated, made-up data) with Playwright 1.66 (Chromium, the
pinned `mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), dark
scheme, 2× pixels, clock pinned so an RF call is on air: `dashboard-mobile`
and `activity-mobile`. The others are unchanged.

Refreshed for #259 (large mark on sign-in, About page) on 2026-12-19 from
`npm run build:demo` (simulated data; `?demo-login` and `?demo-setup` for the
sign-in pages) with Playwright 1.66 (Chromium, the pinned
`mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), 2× pixels on
phones: `login-desktop`, `login-mobile`, `setup-desktop`, `setup-mobile` (light
scheme), and the new `login-dark-desktop`, `login-dark-mobile`,
`about-desktop`, `about-dark-desktop` (full page, after "Check for updates";
the demo answers "up to date"), `about-mobile`, `about-dark-mobile` and
`attributions-desktop`. Phones are 360×640 here, the smallest the sign-in page
must fit. The demo build has no Rust crate list (the image build makes it).

Refreshed for #271 (About lockup centred on the page's column) on 2026-12-19
from `npm run build:demo` with Playwright 1.66 (Chromium, the pinned
`mcr.microsoft.com/playwright` image), as for #259: `about-desktop`,
`about-dark-desktop`, `about-mobile`, `about-dark-mobile`, and the new
`about-dark-wide` (1920×1080, dark, sidebar expanded) showing the lockup on the
column's centre line at a wide desktop.

Refreshed for #260 (collapsible cards: a chevron on every card, folded cards
with summary pills, the packed desktop grid) on 2026-12-19 from `npm run
build:demo` (simulated, made-up data) with Playwright 1.66 (Chromium, the
pinned `mcr.microsoft.com/playwright` image), dark scheme, 2× pixels, the clock
fixed in the demo loop as for #247: every `dashboard-*` image (all cards show
their chevron, System health folded), `display-settings-desktop` (the new
*Dashboard cards* section, scrolled into view), `palette-desktop` (the
*Expand/Collapse all cards* actions), and the new `dashboard-collapsed-desktop`,
`dashboard-collapsed-desktop-light`, `dashboard-collapsed-tablet` and
`dashboard-collapsed-mobile`. The others are unchanged.

Refreshed for #247 (brand: the rust duck tile in the sidebar and sign-in card)
on 2026-12-19: `setup-*` and `login-*` with `scripts/screenshots.sh
localhost/ferrospot:brand` at commit `d68b191` (run through a `podman` wrapper
that drops `--shm-size`, which this toolbox's Podman rejects with
`--network container:`); every desktop and tablet image that shows the sidebar
from `npm run build:demo` in the states of the earlier captures (dark scheme,
2× pixels, clock fixed in the demo loop): `dashboard-desktop`,
`dashboard-edit-desktop`, `dashboard-tablet`, `dashboard-tablet-page2`,
`dashboard-tablet-page3`, `palette-desktop`, `display-settings-desktop`,
`activity-desktop`, `activity-filtered-desktop`,
`activity-sheet-unknown-desktop`, `activity-stations-desktop` and
`prototype-system-desktop`. Phone images other than sign-in show no brand
tile and are unchanged.

Refreshed for #178 (Activity noise filters, display settings) on 2026-12-19T12:27Z
from `npm run build:demo` (simulated data), with Playwright 1.66 (Chromium, the
pinned `mcr.microsoft.com/playwright` image), dark scheme, 2× pixels:
`dashboard-desktop`, `dashboard-mobile-page2`, `activity-desktop`,
`activity-mobile`, `activity-filtered-desktop`, `activity-sheet-mobile`, and the
new `activity-stations-desktop`, `display-settings-desktop` and
`display-settings-mobile`. The others are unchanged.

Refreshed for #38 at 2026-12-19T12:44Z: the dashboard images (`dashboard-*.png` except `dashboard-edit-desktop.png`) from the demo build (`npm run build:demo`, clock pinned to a loop's 8th second, an RF call on air) with Playwright 1.66, for #38; the rest from image `localhost/ferrospot:live` at commit `2ff0b2f`. `scripts/screenshots.sh` fails under this toolbox's Podman (`cannot set shmsize when running in the host IPC namespace`).

Refreshed for #184 (caller names from the DMR ID database) on 2026-12-19 from
`npm run build:demo` (simulated data, made-up names), with Playwright 1.66
(Chromium, the pinned `mcr.microsoft.com/playwright` image), dark scheme, 2×
pixels, clock fixed at 2026-12-19 ~12:00Z: `dashboard-desktop`,
`dashboard-mobile`, `activity-desktop`, `activity-mobile`,
`activity-filtered-desktop`, `activity-sheet-mobile`, and the new
`activity-sheet-unknown-desktop`. The others are unchanged.

Refreshed for #297 (callsign lookup links) on 2026-12-19 from `npm run
build:demo` (simulated, made-up data) with Playwright 1.66 (Chromium, the
pinned `mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), dark
scheme, 2× pixels: `dashboard-desktop` and `dashboard-mobile` (the Now card's
lookup icon), `activity-stations-desktop` (an icon per station, an empty slot
for a bare DMR ID and for N0CALL), `activity-sheet-mobile` (*Look up on QRZ*
in the detail sheet), `display-settings-desktop` and `display-settings-mobile`
(scrolled to *Callsign lookup links*). The others are unchanged.

Refreshed for decision 81 (phone and tablet pages by height, #375) on
2026-12-20 from `npm run build:demo` (simulated, made-up data) with
Playwright 1.66 (Chromium, the pinned `mcr.microsoft.com/playwright` image,
`--disable-dev-shm-usage`), dark scheme, 2× pixels, reduced motion:
`dashboard-mobile` and `dashboard-mobile-page2` to `-page5` (390×844; the
Satellites card last), `dashboard-tablet` and `dashboard-tablet-page2`
(820×1180, two columns filled top to bottom). `dashboard-tablet-page3` is
gone: the tablet pages now fit on two. The others are unchanged.

Added for #126 (the System page) on 2026-12-20 from `npm run build:demo`
(simulated data) with Playwright 1.66 (Chromium, the pinned
`mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), dark scheme,
2× pixels, full page: `system-desktop` (1280 px) and `system-mobile` (390 px).
They replace `prototype-system-desktop`, removed with the prototype. axe
(WCAG 2.2 AA tags plus `target-size`) was clean on both, dark and light.

Added for #438 (calibration offsets) on 2026-12-21: demo build, interim per
#461. `npm run build:demo` with Playwright 1.66 (Chromium), reduced motion,
signed in: `settings-radio-calibration-desktop-{light,dark}` (1280×800, 2×)
and `-mobile-{light,dark}` (Pixel 7): Settings › Radio › *Calibration* with
the demo's serial modem and a fixture config with offsets RX −150 / TX +275.

Added for #459 (tiles scroll within the tile) on 2026-12-21: demo build,
interim per #461. `npm run build:demo` with Playwright 1.66 (Chromium), signed
in, the clock paused in an idle moment: `dashboard-satellites-scrolled-*`
(the Satellites page, *Satellite list* open, the body scrolled part way, the
fade at its foot) on `-mobile-` (Pixel 7) and `-tablet-` (768×1024, 2×), and
`dashboard-pager-tablet-*` (a plain tablet page), each `light` and `dark`. No
desktop shots: the desktop dashboard is unchanged.

Added for #440 (network login help) on 2026-12-21: demo build, interim per
#461. `npm run build:demo` with Playwright 1.66 (Chromium), reduced motion,
signed in, the demo's stream rewritten in the tab so DMR network BM reports
*Auth failed*: `dashboard-networks-auth-failed-*` (the Networks card and its
*Check the password for BM* link) and `settings-networks-login-help-*`
(Settings › Networks after that link, server `master.brandmeister.example`,
a password typed with a trailing space), each `-desktop-` (1280×800, 2×) and
`-mobile-` (Pixel 7) in `light` and `dark`.

Added for #304 (station default lookup site) on 2026-12-21: demo build,
interim per #461. `npm run build:demo` with Playwright 1.66 (Chromium),
reduced motion, signed in, desktop (1280×800, 2×) and Pixel 7, light and
dark: `display-settings-lookup-default-*` (the Display settings sheet at
*Station default (QRZ.com)* and its hint) and `settings-station-lookup-*`
(Settings › Station, *Callsign lookup links*).

Added for #383 (heartbeat beyond the call cap) on 2026-12-21: demo build,
interim per #461. `npm run build:demo` with Playwright 1.66 (Chromium),
reduced motion, signed in, clock pinned to 12:00:20Z, desktop (1280×800, 2×)
and Pixel 7, light and dark: `dashboard-heartbeat-partial-*`, the Activity
card knowing only the last 15 minutes, the earlier ones dashed.

Added for #441 (RadioID station ID check) on 2026-12-21: demo build,
interim per #461. `npm run build:demo` with Playwright 1.66 (Chromium),
reduced motion, signed in, desktop (1280×800, 2×) and Pixel 7, light and
dark, with an injected `station.radioid`: `settings-station-id-missing-*`
and `settings-station-id-other-*` (Settings › Station, the DMR ID not in
RadioID / listed for N0CALX), and `settings-networks-id-missing-*` and
`settings-networks-id-other-*` (Settings › Networks, BM's own ID 310000101
with the same two warnings).

Added for #439 (Program your radio) on 2026-12-21: demo build, interim per
#461. `npm run build:demo` with Playwright 1.66 (Chromium), reduced motion,
signed in, clock pinned to 12:00:20Z, desktop (1280×800, 2×) and Pixel 7,
light and dark: `dashboard-card-radio-program-*` (the Radio card's *Program
your radio* button) and `program-radio-sheet-*` (the open sheet).
