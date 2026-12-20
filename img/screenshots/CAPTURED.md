Captured 2026-12-19T12:58Z from image `localhost/ferrospot:login` at commit `1826697`.

Refreshed for #313 (*Announce new calls*, the *Screen readers* section of
display settings) on 2026-12-19 from `npm run build:demo` (simulated,
made-up data) with Playwright 1.66 (Chromium, the pinned
`mcr.microsoft.com/playwright` image, `--disable-dev-shm-usage`), dark
scheme, 2× pixels, clock pinned to 12:00:20Z: `display-settings-desktop`
(1280×800) and `display-settings-mobile` (390×844), scrolled to the new
section. The announcement itself is spoken, not shown. The others are
unchanged.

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

Refreshed for #337 (Settings polish, PR C: *Find a setting* over the Settings list) on 2026-12-20 from `npm run build:demo` with Playwright 1.66, 1280×800 and 390×844 at 2×, with the same script and scenario as below: every `settings-*` image except `settings-security-*` (the desktop ones show the box in the left column), plus the new `settings-find-desktop` and `settings-find-mobile` (`port` typed on `/settings`).

Refreshed for #337 (Settings polish, PR B: the bar and review sheet name the modes that go off the air, changes grouped by page, the leave dialog, the wait kept in the bar) on 2026-12-20 from `npm run build:demo` with Playwright 1.66, 1280×800 and 390×844 at 2×, with the same script and scenario as below: every `settings-*` image except `settings-security-*`, plus the new `settings-leave-desktop`, `settings-leave-mobile` (callsign and location changed, then the Activity link) and `settings-waiting-bar-mobile` (*Apply when the call ends*, then Escape).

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
