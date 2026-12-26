Captured 2026-12-19T12:58Z from image `localhost/ferrospot:login` at commit `1826697`.

Taken for #426 part B2 (editing the desktop grid without dragging) on
2026-12-26 from `vite build --mode demo` of the branch, the same way as part
B1's below (Playwright 1.66, Chromium, the pinned image, reduced motion, signed
in, UTC, demo notice dismissed, 2× pixels). Refreshed, each as its own entry
describes: `dashboard-edit-desktop` (1280×800, dark: each card's edit bar with
the move handle, *Fit to content*, *Position and size* and Hide, and the resize
handle in its end corner) and `dashboard-edit-add-card-desktop-{dark,light}`
and `dashboard-edit-unavailable-desktop-{dark,light}` (the same bars). New:
`dashboard-edit-place-desktop` (1440×900, light: *Position and size* open on
Activity, which is in the first column and row, so *Column, smaller* and *Row,
smaller* are disabled). axe (WCAG 2.x A/AA plus `target-size`) found nothing in
any of them. The cell guides and the drag placeholder come with the next part.

Taken for #426 part B1 (the desktop dashboard as a grid of placed cards,
viewing; decision 132) on 2026-12-25 from `vite build --mode demo` of the
branch on #768's head `172ebf9e`, Playwright 1.66 (Chromium, the pinned image,
`--disable-dev-shm-usage`), reduced motion, signed in, UTC, clock 2026-12-23
12:00:24Z (a DMR call on air), demo notice dismissed, 2× pixels, dark unless
named light. Refreshed at 1280×800: `dashboard-desktop` and
`dashboard-desktop-dark` (the default layout: Activity and Now on top, each
half one width), `dashboard-edit-desktop` (the edit bars with Move up/down and
Hide; the grid's own handles come with the next parts) and
`dashboard-collapsed-desktop{,-light}` (Activity folded: only Networks, Modes
and Services under it moved up). New: `dashboard-desktop-1440-{dark,light}` and
`dashboard-desktop-1830-{dark,light}` (the whole page, the window grown to it:
the same arrangement at both widths, the width rule visible),
`dashboard-narrow-desktop` (1024×768 grown to the page: 8 columns, the wide
layout scaled) and `dashboard-scroll-desktop` (1440×900, motion allowed: Radio
set to 8 rows, scrolling inside under its header, with the fade). axe found
nothing in any of them.

Shot again for #426 part B1's review round 1 on 2026-12-25, from builds of the
branch (`vite build --mode demo`, and `vite build` for the mocked scenes),
same Playwright image, reduced motion, UTC, demo notice dismissed. The default
layout changed in that round (Networks and Modes 8 rows, Services 13, taller
cells on the 8-column grid; a card under 20rem wide puts each status under
its label, and the Networks pill wraps instead of cutting the reflector's
name), so the eleven images above were taken again the same way
(`dashboard-desktop` and `dashboard-desktop-dark` came out byte for byte the
same: the top 800 px didn't change), and with them **every other desktop
dashboard scene**, each the way its own entry below describes, now on the
grid (axe, WCAG 2.x A/AA plus `target-size`, found nothing in any):
- 1280×800 at 2×, dark and light, the demo's loop at the second named:
  `dashboard-card-radio-program-desktop-*` (20; scrolled to Radio),
  `dashboard-networks-auth-failed-desktop-*` (20; BM's snapshot rewritten in
  the tab to `failed` / `auth`, later `link` events dropped; scrolled to
  Networks, which holds more than its default cell with the help text and
  scrolls inside for *Open Networks*), `dashboard-edit-add-card-desktop-*`
  (20; *Hide Satellites* pressed), `dashboard-edit-unavailable-desktop-*`
  (20; the demo's `sky_card` rewritten to off in the tab),
  `dashboard-status-normal-desktop-*` (34), `dashboard-activity-labels-desktop-*`
  and `dashboard-heartbeat-desktop-*` (115), `dashboard-heartbeat-partial-desktop-*`
  (20; the snapshot rewritten in the tab to the hotspot's list at its cap of
  50 calls reaching 15 minutes back, with no per-minute counters),
  `dashboard-first-start-desktop-*` (`?demo-fresh`, the tab marked as already
  sent to setup once, #127), `dashboard-first-start-viewer-desktop-*`
  (`?demo-fresh&demo-viewer`), `dashboard-m17-desktop-*` and
  `dashboard-m17-networks-desktop-*` (`?demo-m17`, 34; the second scrolled to
  Networks, Modes and Services).
- 1280×800 at 2×: `dashboard-satellites-desktop` (dark) and `-light`
  (scrolled to the card), `dashboard-health-gps-desktop` (dark, System health
  opened, scrolled to it). At 1×, dark: `viewer-dashboard-desktop`
  (`?demo-viewer`) and `forced-colors-dashboard-desktop` (`forced-colors:
  active`, clock 12:00:00Z).
- **One card alone** (1280×1100 window at 2×; the card is as wide as its
  cell now, 506 px for a half and 245 px for a quarter, where it was 332 px):
  `dashboard-card-now-network-desktop-light` (20),
  `dashboard-radio-sparklines-desktop-{dark,light}` (115), and, with the state
  put into the demo's snapshot in the tab as in the #634 entry (clock
  2026-12-24 19:31:00Z, the last attempt at 19:29:00Z),
  `dashboard-card-networks-dstar-{linked-desktop-light,refused-desktop-dark,no-ref-hosts-desktop-light}`
  and `dashboard-health-config-dplus-desktop-light`. With D-Star beside DMR
  and YSF the Networks card holds more rows than its default cell, and System
  health with that Config text more than its own, so these four were shot in
  a taller cell (a stored layout: Networks 17 rows, System health 12); in the
  default cell they scroll inside.
- **From `vite build` with every `/api` answer mocked** and one stream
  snapshot: `dashboard-problems-desktop` (the #108 scene; the tab marked as
  already sent to setup; scrolled to System health, which opens in its cell
  at the foot of the right half and no longer goes first),
  `dashboard-card-now-dstar-wrong-rpt1-desktop-light` and
  `-not-repeater-desktop-dark` (the #633 fixture; Now in a 22-row cell, since
  the notice is taller than the default one) and
  `dashboard-card-now-links-mixed-desktop-light` (1×: W0RLM on air on TS2 by
  RF, TS1 not reported, TGIF's login failed beside BM logged in, YSF linking
  to FCS00290).

New for #713 part A1 (the short class: one column at natural height, the
document scrolls; fs-ux's UI criteria lines 1 to 10, 13, 28, 29 and 39) on
2026-12-24, from `vite build --mode demo` of the branch merged with `main` @
`3930997f` (#659 merged; #130's tab bar marker in), Playwright 1.66 (Chromium,
the pinned image, `--disable-dev-shm-usage`), reduced motion, signed in, UTC,
clock 2026-12-23 12:00:24Z (a DMR call on air), demo notice dismissed, 1×,
viewport only: `dashboard-short-844x390-dark` (touch) and
`dashboard-short-800x480-dark` (mouse): the Now card whole in one column, the
page scrolling on below; `dashboard-short-320x256-light` (touch, a desktop at
400 %): Now's top under the bar and the tab bar, nothing sideways. The bar is
still 48 px and the pencil and dots rows stay (parts A2 and B). No other image
changes: no existing scene is at most 500 px tall below 1024 px wide. All
three were shot again on that merge: only `dashboard-short-320x256-light`
changed (the marker over *Dashboard*); the other two came out byte for byte
the same. Checked again on 2026-12-25 on the branch merged with `main` @
`68305ba8` (the takeover of #719): the three scenes look the same, apart
from the on-air timer, which follows the moment of capture, so the images
are kept. Measured in that build: the Now card whole in one column (468, 462
and 522 px tall), the bar 48 px, nothing sideways.

Taken for #490 part C (the DMR ID fix's confirm block) on 2026-12-25 from
`vite build --mode demo` of the branch on `main` @ `7579b4e7`, Playwright 1.66
(Chromium, the pinned image), reduced motion, 2× pixels, demo clock as it ran.
The demo's config API now answers a 9-digit station ID as the hotspot does
(a refused draft with a `fix`, made with `?fix=dmr_id`). New, each with
`123456701` typed in Settings → Station's *DMR ID* (the demo's BM network logs
in as `123456701`): `settings-station-dmrfix-mobile` and `-mobile-dark`
(390×844, *Keep my current IDs* checked, rows stacked), `-desktop-dark`
(1280×800, Keep), `-desktop` and `-800x480` (*Use the suggested IDs* chosen,
three columns), `settings-review-dmrfix-desktop` (the review with that
choice: one *BM: Login ID* row) and `settings-dmrfix-applied-mobile` (the
result line *DMR ID set to 1234567; BM login ID set to 123456701. Applied. …*).
axe (WCAG 2.x A/AA plus `target-size`) found nothing in any of these states.
At 320 px nothing scrolls sideways, the radio labels are 44 px tall, and
ArrowDown moves from Keep to Use. No other screenshot was retaken: the block
shows only while the hotspot proposes a fix. The import preview's screenshots
(criteria lines 23–26) belong to #501's PR.

Taken for #701 part B (Settings → Account → Change password, fs-ux's UI
criteria) on 2026-12-24 from the PR's CI image (`image-amd64` of 14ce5128) in
simulator mode, signed in as `admin` through first-run setup with a random
password, Playwright 1.66 (Chromium, the pinned image, `--disable-dev-shm-usage`),
reduced motion, Help text Brief unless named. Desktop 1280×800 at 2×; the new
phone shots 360×640 touch at 2× (the criteria's size); the list shots 390×844
touch at 2× as before. New: `settings-account-desktop-light`,
`settings-account-mobile-dark` (empty form), `settings-account-tip-mobile-light`
(New password's (i) tapped open), `settings-account-detailed-desktop-dark` (Help
text Detailed: the rules under the field, no (i)),
`settings-account-errors-mobile-light` (too short and the mismatch after
leaving each field), `settings-account-wrong-current-desktop-light` (the real
server's `403`: the field emptied and focused, still on Settings),
`settings-account-rate-limited-mobile-dark` (a `429` with `Retry-After: 300`
answered by the test, since the real limit takes many failures; the clock time
is the container's UTC), `settings-account-changed-desktop-dark` (a real
change; the live stream back on the new session). Retaken:
`settings-list-release-{desktop,mobile}-{light,dark}` (Account listed last).
axe (WCAG 2.x A/AA plus `target-size`) found nothing on any of them; at
320 px with 200 % text there is no sideways scroll, and the phone button is
44 px tall.

Taken for #740 part C (the *Yours* tag in the M17 picker) on 2026-12-25 from
`vite build --mode demo` of the branch on `main` @ `68305ba8`, same set-up as
the entries below (Playwright 1.66, Chromium, reduced motion, 2× pixels, clock
2026-12-19 12:02:30Z, light). New: `links-browse-yours-desktop` (1280×800) and
`links-browse-yours-mobile` (390×844): `?demo-m17`, signed in, with two made-up
entries of its own saved through the demo's config API (`M17-ABC`, which only
the entries have, and `M17-USA`, which replaces a downloaded one), `m17-` typed
in *Find an M17 reflector*. `links-not-listed-add-own-mobile` (390×844): the
same hotspot, `m17-sec` typed and Enter pressed. axe (WCAG 2.x A/AA plus
`target-size`) found nothing in the M17 tile in these states or with a match
of yours chosen, light or dark. No other screenshot was retaken: no other
state of the panel changes.

Taken for #740 part B3 (the box's lines in *Review changes*) on 2026-12-25
from `vite build --mode demo` of the branch on `main` @ `2dea2150`, same
set-up as the entries below (Playwright 1.66, Chromium, reduced motion, 2×
pixels, clock 2026-12-19 12:02:30Z). New: `settings-review-hostfiles-desktop`
(1280×800, light). The demo's saved config was changed through its config API
to a hotspot that runs M17 (`[modem] kind = "sx1255"`, `[m17] enabled = true`)
with two made-up entries of its own, so the sheet shows what such a hotspot
says: one line removed, a note and a line added, and *M17 goes off the air for
a few seconds while m17-gateway restarts.* axe (WCAG 2.x A/AA plus
`target-size`) found nothing on the page with the sheet open, light or dark.
No other screenshot was retaken: the sheet's other rows keep their markup and
styles.

Taken for #634 part B (D-Star on the Networks card and the status bar, fs-ux's
UI criteria line 25) on 2026-12-25 from `vite build --mode demo` of the branch
on `main` @ `6b589449`, Playwright 1.66 (Chromium, the pinned image), reduced
motion, signed in, 2× pixels, clock 2026-12-24 19:31:00Z (UTC). The demo has
D-Star off, so each state was put into the demo's snapshot in the tab (D-Star
on, `dstar_links` and `dstar_gateway`, the last attempt at 19:29:00Z, and for
the Config row the server's `dstar.dplus` warning). New, the Networks card
alone: `dashboard-card-networks-dstar-linked-desktop-light` (*Linked to REF030
C* / *Over DPlus*), `-refused-desktop-dark` and `-refused-mobile-light` (*Link
refused* and the *D-Star REF login* · *Read-only* row; 360×780),
`-unreachable-mobile-dark` and `-no-ref-hosts-desktop-light` (*Not linked*
and *D-Star REF hosts* · *No host list*); desktop 1280×800.
`dashboard-health-config-dplus-desktop-light`: System health with the Config
row's *Needs attention*. `statusbar-dstar-refused-mobile-light`: 360×780, the
bar's *1 problem* and the status sheet listing *D-Star · Link refused*. No
existing image changes: no demo state has D-Star on. axe (WCAG 2.x A/AA plus
`target-size`) found nothing in the card, the health card or the sheet.

Taken for #740 part B2a (the *Your own entries* box in the *M17 reflectors*
row) on 2026-12-24 from `vite build --mode demo` of the branch on `main` @
`f29b5d0c`, same set-up as the entries below (Playwright 1.66, Chromium,
reduced motion, 2× pixels, clock 2026-12-19 12:02:30Z). The demo's saved
config was given two made-up M17 entries through its config API; it checks
no line of the box, so for the error shots the check was answered in the test
with a 422 carrying `list_line`, as the hotspot does (#749). Retaken at
1280×800: `settings-hostfiles-desktop`, `-dark-desktop` (*2 of your own*).
New: `settings-hostfiles-own-desktop`, `-own-dark-desktop` (the row open),
`-own-errors-desktop` (three bad lines), `-own-tip-desktop` (the (i) open),
`-own-errors-mobile` (390×844, touch) and `-own-short-844x390` (touch: six
lines in a box 4 lines tall, the focus on its error). Retaken as before,
because the M17 row now has a header button: `settings-hostfiles-open-desktop`,
`-tip-desktop`, `-mistake-desktop`, `-mobile`, `-open-mobile`. axe (WCAG 2.x
A/AA plus `target-size`) found nothing in any of these states, light or dark.

Taken for #740 part B1, review round 1 of PR #750 (a mistake in a closed row
is named on its header) on 2026-12-24 from `vite build --mode demo` of the
branch, same set-up as the entry below (Playwright 1.66, Chromium,
`--disable-dev-shm-usage`, reduced motion, 2× pixels, clock 2026-12-19
12:02:30Z). New: `settings-hostfiles-mistake-desktop` (1280×800, light: the
*Talkgroup names* row closed by hand with a download address the hotspot
refuses, its header saying *1 unsaved change* and *1 mistake*, the review bar
*1 mistake to fix before applying*). The demo answers in the tab and checks
no download address, so for this shot the check was answered in the test
with a 422 naming `hostfiles.talkgroups.url`, as the hotspot does. Retaken:
`settings-hostfiles-mobile` and `settings-hostfiles-open-mobile` (390×844: a
row with nothing to open is no longer 44 px tall). axe (WCAG 2.x A/AA plus
`target-size`) found nothing with the marker showing (light, dark and at
390 px) or in the two phone views.

Taken for #740 part B1 (Settings → Host files as rows, fs-ux's UI criteria
section A) on 2026-12-24 from `vite build --mode demo` of the branch on `main`
@ `211857f5`, Playwright 1.66 (Chromium, the pinned image,
`--disable-dev-shm-usage`), reduced motion, signed in, Help text at its
default (Brief), 2× pixels, clock 2026-12-19 12:02:30Z. Retaken at 1280×800,
light: `settings-hostfiles-desktop` (every row closed) and
`settings-hostfiles-tip-desktop` (the *Talkgroup names* row open, its (i)
focused and open). New: `settings-hostfiles-dark-desktop` (closed, dark),
`settings-hostfiles-open-desktop` (*Talkgroup names* open),
`settings-hostfiles-mobile` (390×844, closed) and
`settings-hostfiles-open-mobile` (*DMR IDs* open). No row shows *2 of your
own* yet: that text comes with the box in the next part. axe (WCAG 2.x A/AA
plus `target-size`) found nothing with the rows closed or one open, light and
dark.

Added for #447 (the parrot call's BER verdict, fs-ux's UI criteria) on
2026-12-23 from `vite build --mode demo` of the branch on `main` @
`f303d74b`, Playwright 1.66 (Chromium, the pinned image,
`--disable-dev-shm-usage`), reduced motion, 2× pixels, clock 2026-12-19
12:02:30Z, the new `?demo-parrot=` switch: `networks-parrot-good-desktop-light`
(1280 px, stretched to the page's height like `networks-desktop`: *Good: 0.4 %*,
the echo back), `networks-parrot-poor-desktop-dark` (1280×800, signed in:
*Poor: 4.2 %* and *Check the radio's calibration*),
`networks-parrot-usable-mobile-light` (390×844 touch: *Usable: 1.8 %*,
*Waiting for the echo.*), `networks-parrot-poor-viewer-mobile-dark` (390×844,
`&demo-viewer`: no link), `activity-sheet-parrot-usable-mobile-dark` (390×844,
the parrot call's sheet: *1.8 %* and *Usable: aim for under 1 %*) and
`networks-parrot-poor-desktop-light-de` (1280×800, language German: *4,2 %*;
the catalogue has no German strings yet, so the words stay English). The
Networks page without a parrot call is byte for byte the same as `main`'s, so
`networks-*` aren't retaken. axe (WCAG 2.x A/AA plus `target-size`) found
nothing in the six shots; at 360 px with the parrot section centred it flags
the YSF *How this works* summary sitting under the sticky status bar, which
`main` flags the same way when scrolled there (axe's sticky-layer quirk).

Taken for #615 (Host files → Talkgroup names, fs-ux's UI criteria lines 13
and 14) on 2026-12-24 from `vite build --mode demo` of the branch on `main` @
`3930997f`, Playwright 1.66 (Chromium, the pinned image,
`--disable-dev-shm-usage`), reduced motion, signed in, Help text at its
default (Brief), light, 1280×800 at 2×, clock 2026-12-19 12:02:30Z, as the
shot had before. Retaken: `settings-hostfiles-desktop` (the new help line and
the (i) beside *Download talkgroup names*; it also picks up main's shorter
demo notice and sidebar). New: `settings-hostfiles-tip-desktop` (that (i)
focused, opened with Space after Enter and Esc, focus ring on it). axe (WCAG
2.x A/AA plus `target-size`) found nothing with the tip closed (light) or open
(light and dark).

Added for #36 (the simple view, `/simple`) on 2026-12-23 from `vite build
--mode demo` of the branch on `main` @ `5a428ccb`, Playwright 1.66 (Chromium,
the pinned image), reduced motion, 1× pixels (each at the screen's own CSS
size), touch, the demo notice dismissed, clock pinned in the demo's loop:
`simple-active-800x480-dark` and `simple-active-1280x720-light` (12:03:07Z,
N0CALL on RF), `simple-active-mobile-light` (390×844, the same call),
`simple-network-1920x1080-dark` (12:03:24Z, K0DEMO from the network) and
`simple-idle-800x480-light` (12:02:45Z, nobody on air). axe (WCAG 2.x A/AA
plus best practice) found nothing on any of them, nor at 480×800, 320×740,
1024×600 and 2560×1080.

Taken for #130 part 2 (the phone tab bar's marker and the pressed states,
fs-ux's UI criteria lines 32 to 38) on 2026-12-23 from `vite build --mode demo`
of the branch on `main` @ `f303d74b`, Playwright 1.66 (Chromium, the pinned
image), reduced motion, 2× pixels, 390×844, clock 2026-12-23 12:00:24Z (a call
on air), the demo notice dismissed. New: `activity-row-pressed-mobile-light`
(the second call row held down) and `forced-colors-dashboard-mobile` (forced
colours: the current tab in the selection colour, its bar in the selection's
text colour). Retaken: `activity-mobile` (dark) and `activity-mobile-light`,
which show the bar on the Activity tab. The other phone shots still show the
tab bar without the bar; the dashboard ones are retaken with the page nav
(criteria lines 21 to 31). axe (WCAG 2.x A/AA plus `target-size`, both themes)
found nothing on the phone Activity page.

Taken for #337 part 2 (leaving Settings with unsaved changes, fs-ux's UI
criteria lines 16 to 21) on 2026-12-24 from `vite build --mode demo` of the
branch on `main` @ `96394962`, Playwright 1.66 (Chromium, the pinned image),
reduced motion, 2× pixels, clock 2026-12-19 12:02:30Z (nobody on air), with
changes on two pages (callsign and location on Station, colour code on Modes).
New: `settings-leave-desktop` (1280×800, light, *Dashboard* clicked) and
`settings-leave-mobile` (360×740, light, touch, *Activity* clicked): the
*Unsaved changes* dialog, focus on *Stay and review*;
`settings-list-unsaved-mobile-dark` (360×740, the list, *2 unsaved changes* and
*1 unsaved change*) and `settings-list-unsaved-desktop-light` (1280×800, on
Modes). Every desktop shot with a draft was taken from `main`'s build and from
the branch's with the same scripts (#337 part 1's, #570's, #622 part 2's,
#348's), and only those that differ were kept, because the list now marks the
changed page: `settings-changed-desktop`, `settings-review-desktop`,
`settings-bar-no-modes-desktop`, `settings-radio-standard-desktop` and
`settings-radio-band-error-dark-desktop`. axe (WCAG 2.x A/AA plus
`target-size`) found nothing on the dialog and the marked list in either theme.

New for #337 part 1b (Discard with Undo, UI criteria lines 12 and 13) on
2026-12-23, same setup as part 1a below: `settings-discarded-mobile` (360×740,
light: callsign, description and web page changed, then *Discard changes*; the
bar reads *3 changes discarded.* with *Undo*). No other image changes. axe
found nothing in either theme. Retaken the same way on 2026-12-23 from the
branch merged with `main` after #669 merged (main's shorter demo banner).

Taken for #415 (a tile only for each mode that is on, the off ones as quiet
pills; fs-ux's UI criteria lines 15 to 19) on 2026-12-23 from `vite build
--mode demo` of the branch merged with `main` @ `e0902e7e` (#667's demo notice), Playwright 1.66 (Chromium,
the pinned image, `--disable-dev-shm-usage`), reduced motion, signed in unless
named, Help text at its default (Brief), clock 2026-12-19 12:02:30Z, as these
shots had before. With YSF off (`?demo-off=YSF`, new in this PR):
`networks-mobile` and `-mobile-dark` (390 wide, 2×, touch, full page) and
`networks-desktop` and `-desktop-dark` (1280 wide, 2×, full page): the DMR
tile only, `Off: YSF` under the heading; `dashboard-card-networks` (1280×900,
1×, light): *DMR BM*, then `Off: YSF` above *Open Networks*. New:
`networks-none-on-mobile` (`?demo-off=DMR,YSF`, 390 wide, 2×, full page): the
off row and *No mode with a network is on. Turn one on in Settings → Modes.*
Retaken in their earlier state, as DMR now comes before YSF (`MODE_ORDER`) and
the YSF tile says its link once (criteria 20: no *Linked to …* line under the
row, no *Over YSF*): `networks-help-open-mobile`, `networks-signed-out-desktop`,
`networks-signed-out-mobile` / `-mobile-dark` (`?demo-viewer`) and
`networks-linked-desktop` / `-mobile` (*us* typed, *Link to US-KCWide* pressed,
then the YSF tile scrolled to the top, since it is now second). Each was also
taken from `main`'s build with the same script and compared pixel by pixel;
all differ. Not retaken: `change-reflector-desktop` (the sheet keeps its
*Linked to* line; only the blurred card behind it loses *Over YSF*). axe (WCAG 2.x
A/AA plus `target-size`) found nothing in any of the 18 states, including
signed out with YSF off and every networked mode off at 320 px, where the row
stays inside the page and each linked pill is 24 px tall.

Retaken for #415 review round 1 on 2026-12-23, from `vite build --mode demo`
of the branch merged with `main` @ `29a51694`, same Playwright image, reduced
motion, signed in unless named. The Networks card no longer says *Over YSF*
(`dashboard/tiles.ts`), so every `dashboard*`, `viewer-dashboard*` and
`forced-colors-dashboard*` image was looked at, and the ones with that line
were retaken:
- **Retaken**, clock 12:00:20Z: `dashboard-card-radio-program-desktop-dark`
  and `-light` (1280×800, 2×, scrolled to the Radio card),
  `dashboard-health-gps-desktop` (dark, System health opened, scrolled to its
  GPS rows), `dashboard-mobile-page4` (390×844, 2×, dark, the pager's page
  with Modes and Networks), `dashboard-tablet` (820×1180, 2×, dark, page 1)
  and `dashboard-networks-auth-failed-{desktop,mobile}-{light,dark}` (1280×800
  at 2× and Pixel 7, scrolled to or paged to the Networks card; the demo's
  stream rewritten in the tab so BM's snapshot reports `failed` / `auth`,
  and later `link` events dropped, as in the #440 entry). These also bring in
  what `main` changed since they were taken: the demo notice, the status bar,
  the Now card's Links block and packet loss (#606, #343), *Settings → Network
  logins* in the BM help, and the status bar pill *DMR · Login failed* on the
  auth-failed desktop shots. `dashboard-mobile-page4` no longer has the old
  *Waiting for the call on DMR to end* bar, and `dashboard-tablet` now packs
  Now, Activity, Radio, Modes and Networks on page 1.
- **Retaken with the long name wrapping** (clock 12:02:30Z, `?demo-viewer`,
  390 wide, 2×, full page): `networks-signed-out-mobile` and `-mobile-dark`.
  The YSF pill now reads *Linked to DEMO-REFLECTOR* on two lines instead of
  cutting it.
- **Looked at, no YSF row with *Over YSF* in view:**
  `dashboard-activity-labels-{desktop,mobile}-{dark,light}`,
  `dashboard-card-radio-program-{mobile-dark,mobile-light,narrow-light}`,
  `dashboard-collapsed-{desktop,desktop-light,mobile,tablet}` (the card is
  folded: header pills only), `dashboard-desktop`, `dashboard-desktop-dark`,
  `dashboard-edit-desktop`, `dashboard-first-start-{desktop,mobile}-{dark,light}`,
  `dashboard-first-start-viewer-{desktop,mobile}-{dark,light}`,
  `dashboard-heartbeat-{desktop,mobile}-{dark,light}`,
  `dashboard-heartbeat-partial-{desktop,mobile}-{dark,light}`,
  `dashboard-m17-{desktop,mobile}-{dark,light}`,
  `dashboard-m17-networks-{desktop,mobile}-{dark,light}` (an M17 row only),
  `dashboard-mobile`, `dashboard-mobile-dark`, `dashboard-mobile-page2`,
  `-page3`, `-page5`, `dashboard-pager-tablet-{dark,light}`,
  `dashboard-problems-desktop` (YSF *No report*; the config's modes are
  unknown there, so there is no off row), `dashboard-satellites-desktop`,
  `dashboard-satellites-desktop-light`,
  `dashboard-satellites-scrolled-{mobile,tablet}-{dark,light}`,
  `dashboard-status-normal-{desktop,mobile}-{dark,light}`,
  `dashboard-tablet-page2`, `forced-colors-dashboard-desktop`,
  `viewer-dashboard-desktop` and `viewer-dashboard-mobile`.
- **Single cards that aren't the Networks card** (not retaken):
  `dashboard-card-activity`, `-activity-light`, `-modes`, `-radio`,
  `-now-dstar-not-repeater-desktop-dark`, `-now-dstar-wrong-rpt1-desktop-light`,
  `-now-dstar-wrong-rpt1-mobile-dark`, `-now-links-mixed-desktop-light`,
  `-now-links-unlinked-mobile`, `-now-network-desktop-light`,
  `-now-network-mobile-dark` and `dashboard-radio-sparklines-desktop-{dark,light}`.
  `dashboard-card-networks` is this PR's own shot with `Off: YSF`.

axe (WCAG 2.x A/AA plus `target-size`) found nothing in the 11 retaken states.

Retaken for #570 (PR #596, merge of `main`) on 2026-12-23 from `vite build
--mode demo` of the branch merged with `main`, same script and setup as the
#570 entry below: `settings-radio-standard-desktop`,
`settings-radio-standard-dark-mobile`, `settings-radio-override-on-dark-desktop`
and `settings-radio-override-on-mobile`, which both #570 and #337 part 1a had
retaken, so they show #337's review bar and #570's help lines together. axe
(WCAG 2.x A/AA plus `target-size`) found nothing in them.

Refreshed for #570 (Radio, Screen and GPS help on demand) on 2026-12-22 from
`vite build --mode demo` of this branch and of `main`, Playwright 1.66
(Chromium, the pinned image), reduced motion, signed in, clock 2026-12-19
12:02:30Z, 1280×800 and 390×844 touch at 2×, Pixel 7 (412×915 at 2.625×) for
the calibration phone shots. Every state was taken from both builds and only
the images that differ were kept (`settings-screen-none-desktop-light` and
`settings-screen-review-mobile-light` came out identical). UI criterion 8:
`settings-radio-calibration-{desktop,mobile}-{light,dark}` (*How to
calibrate* closed, the demo's offsets 0) and new
`settings-radio-calibration-open-{desktop,mobile}-{light,dark}` (opened),
`settings-screen-oled-desktop-light` and new `-dark`, `settings-gps-desktop`,
`settings-gps-mobile` (light, no connection test) and new `-dark` versions.
New: `settings-radio-bands-tip-desktop-light` and
`settings-radio-bands-tip-mobile-dark` (the band list behind *Band check*'s
(i)). Refreshed because their content changed: `settings-radio-desktop`,
`-mobile`, `settings-radio-standard-desktop`, `-standard-dark-mobile`,
`settings-radio-band-error-dark-desktop`, `-band-error-mobile`,
`settings-radio-override-dark-desktop`, `-override-mobile`,
`settings-radio-override-on-dark-desktop`, `-override-on-mobile`,
`settings-screen-oled-mobile-dark`, `settings-screen-nextion-desktop-dark` and
`settings-screen-nextion-port-mobile-light`. axe (WCAG 2.x A/AA plus
`target-size`) found nothing new except `target-size` on controls scrolled
under the sticky status bar or review bar (the *About ITU region* (i) under
the phone review bar in `-band-error-mobile`, the *Standard for this band*
radio under the status bar in `-bands-tip-mobile-dark`), the same kind main
already shows on the RX field of `-band-error-mobile`.

Added for #343 (the Now card lists only what was measured) on 2026-12-23 from
`vite build --mode demo` of the branch on `main` @ `9206f438`, Playwright 1.66
(Chromium, the pinned image), reduced motion, 2× pixels, clock 2026-12-19
12:00:20Z (the demo loop's second 20: K0DEMO's network call to TG 91 is on
air): `dashboard-card-now-network-desktop-light` (1280×800) and
`dashboard-card-now-network-mobile-dark` (390×844, touch), the Now card alone,
reading *On air* and *Packet loss 0.2 %*. The branch's first commit holds the
same two shots from `main`'s build (*RSSI —*), for the before/after. axe (WCAG
2.x A/AA plus `target-size`) found nothing on either page, in either build.

Taken for #337 part 1a (the apply flow, fs-ux's UI criteria lines 1 to 11) on
2026-12-23 from `vite build --mode demo` of the branch on `main` @ `7dc92480`,
Playwright 1.66 (Chromium, the pinned image), reduced motion, 2× pixels, clock
2026-12-19 12:02:30Z (nobody on air) or 12:01:20Z (a DMR call on air). Every
shot with a draft was taken from `main`'s build and from the branch's with the
same script, and only those that differ were kept. New: `settings-waiting-bar-mobile`
and `-dark-mobile` (360×740: callsign changed, *Apply when the call ends*, then
Esc: the sheet is closed, the bar waits with *Stop waiting* and *Apply now
instead*, focus on its line) and `settings-bar-no-modes-desktop` (1280×800:
Screen type set to an OLED, *7 changes · restarts MMDVM-Display*). Retaken with
changes on two pages (callsign and location on Station, colour code on Modes):
`settings-review-desktop` (1280×800) and `settings-review-mobile` (390×844),
which show the groups, the *Edit* links and the off-the-air line. Retaken in
their states because the bar's line or the sheet changed: `settings-changed-desktop`
(*2 changes · DMR and YSF go off the air*), `settings-radio-standard-desktop`,
`settings-radio-override-on-dark-desktop`, `settings-radio-standard-dark-mobile`,
`settings-radio-override-on-mobile`, `settings-review-bar-360-mobile`,
`-360-dark-mobile` and `-320-text200-mobile` (a phone's bar is the count alone),
`settings-review-bar-waiting-360-mobile`, `settings-busy-mobile`,
`settings-waiting-mobile` and `-dark-mobile` (the sheet's new wording, and
*You can close this.* while it waits), and, with #622 part 2's script,
`settings-networks-talkgroups-review-mobile`, `settings-networks-ysf-off-desktop`
and `-mobile`, and `settings-networks-login-help-{desktop,mobile}-{light,dark}`.
These also pick up page changes made on `main` since they were last taken. axe
(WCAG 2.x A/AA plus `target-size`, both themes) found nothing in the new and
retaken review, waiting and bar states.

Added for #622 part 2 (a DMR network's hotspot suffix, fs-ux's UI criteria
lines 25-31) on 2026-12-22 from the branch's demo build (Playwright 1.66,
Chromium, reduced motion, signed in, clock 2026-12-19 12:02:30Z; phone
390×844 at 2×, desktop 1280×800 at 2×), each scrolled to BM's *Hotspot suffix
(ESSID)*, the config set through the demo's config API first:
`settings-networks-essid-mobile` and `-mobile-dark` (`essid = 3`: *03*,
*Logs in as 123456703*, *Edit DMR ID*), `settings-networks-essid-tip-desktop`
(the same, its (i) opened with Enter, focus ring on it),
`settings-networks-custom-login-mobile` (`id = 765432101`: *Other login ID…*,
the Login ID field and the *doesn't start with your DMR ID* warning),
`settings-networks-repeater-mobile` (station ID 123456, no `id`) and
`settings-networks-no-dmrid-mobile` (no `id`, the DMR ID emptied on Station in
the draft: the select disabled, *No DMR ID yet.*, *Set DMR ID*). Retaken in
their states because the suffix or the DMR ID's line is in view: the other
`settings-networks-*` shots except `-ysf-off-*`, and the `settings-station-*`
shots except `-lookup-*` (the DMR ID's help line went behind its (i)).
Deleted: `settings-networks-id-missing-*` and `-id-other-*` (the free Network
ID field they showed no longer exists). axe (WCAG 2.x A/AA plus `target-size`)
found nothing in any of the 41 shots taken.

New for #572 (PR #599 review round 1) on 2026-12-23 from `vite build --mode
demo` of the branch merged with `main`, Playwright 1.66 (Chromium, the pinned
image, `--disable-dev-shm-usage`), reduced motion, 390×844 touch at 2×:
`display-settings-language-tip-mobile-{light,dark}`, the Display settings
sheet with the Language (i) tapped (tip 356 px wide). The other
`display-settings-*` shots are unchanged: no tip moved in them.

Retaken for #575 (PR #600 review round 1) on 2026-12-22 from the demo build
of the branch merged with `main`, same setup as below: the count line names
its span only for the *1 hour* history window, so every Activity shot that
shows it was retaken in the same state (`activity-desktop`, `-mobile` and
their `-light`, `activity-columns-*`, `activity-filtered-desktop`,
`activity-stations-desktop`, `activity-filters-mobile`, `activity-sheet-mobile`,
`activity-sheet-unknown-desktop`, `forced-colors-activity-desktop`);
`networks-linked-{desktop,mobile}` from the merged build (no line under the
`h1`, *us* typed, *Link to US-KCWide* pressed); and
`settings-networks-ysf-off-{desktop,mobile}` (dark, 1280×800 and 390×844 at
2×, YSF switched off on Modes in the draft, Network logins scrolled to its
foot), which showed the old rewrite-rules note. axe (WCAG 2.x A/AA plus
`target-size`) found nothing in any of them.

Refreshed for #575 (page leads, the System Logs card, roadmap filler) on
2026-12-22 from `npm run build:demo` with Playwright 1.66 (Chromium, the
pinned image, `--disable-dev-shm-usage`), reduced motion, signed in, times
in UTC, 1280×800 and 390×844 (touch) at 2×, clock 12:00:20Z (a call on air)
for Activity and Logs, 12:01:55Z for `activity-columns-*`, 12:02:30Z for
Networks and System; Networks and System stretched to the page's height.
UI criterion 8, both themes: `activity-desktop`, `activity-mobile` (dark, as
before) and new `-light` ones; `activity-columns-{desktop,mobile}-{light,dark}`;
`networks-desktop`, `networks-mobile` (light) and their `-dark`;
`system-desktop`, `system-mobile` (dark) and new `-light` ones; `logs-desktop`
(light), `logs-dark-desktop`, `logs-mobile` (dark, now 390×844) and new
`logs-mobile-light`. New: `logs-download-tip-desktop-*` (the (i) next to
*Download* open) and `system-resources-tip-desktop-*` (the Resources (i)
open). Also re-taken in their earlier state, as they show a page lead or the
second count line: `activity-filtered-desktop`, `activity-stations-desktop`,
`activity-filters-mobile`, `forced-colors-activity-desktop` (1×),
`networks-help-open-mobile`, `networks-signed-out-desktop`,
`networks-signed-out-mobile` / `-mobile-dark` (`?demo-viewer`),
`logs-filtered-desktop`, `activity-sheet-mobile` (K0DEMO's sheet),
`activity-sheet-unknown-desktop` (KC0DEMO-ANN's) and `networks-linked-*`
(*us* typed, *Link to US-KCWide* pressed). The Settings list on a release build,
`settings-list-release-{desktop,mobile}-{light,dark}`, comes from this PR's CI
image (`image-amd64`, simulator, signed in): Profiles and Advanced are gone
from it. The demo keeps them, so the demo-built settings shots don't change.
axe (WCAG 2.x A/AA plus `target-size`) found nothing in any of these.

Refreshed for #510 (per-slot talkgroups on a BrandMeister network) on
2026-12-22 from the branch's demo build, same setup as #569 below. The demo's
network is now a BrandMeister one (`demo.brandmeister.example`) with slot 1
on *Radio and web*. `settings-networks-desktop`, `-mobile` and
`-dark-desktop` are scrolled to the slot groups (UI criterion 10: slot 1
*Radio and web*, slot 2 *Radio only*); new: `settings-networks-custom-rule-mobile`
(slot 2 with a rule of its own, applied through the demo's config API first;
criterion 11) and `settings-networks-talkgroups-review-mobile` (slot 2 set to
*Radio and web*, the review sheet open; criterion 12). axe (WCAG 2.x A/AA plus
`target-size`) found nothing in any of them.

Retaken for #510 (PR #609 review round 1) on 2026-12-22 from the branch's
demo build (Playwright 1.66, Chromium, reduced motion, signed in, clock
2026-12-19 12:02:30Z): the *Radio and web* hint now reads *Also set them on
the Networks page. Your radio hears the chosen talkgroup on TG 9.* with an (i)
tip (fs-ux's #510 addendum), so the five shots above were retaken in the same
states. New: `settings-networks-tgweb-tip-mobile` (360×800 at 2×, slot 2's
tip open above its option). The other shots of the page, which still showed
`demo.master.example` and the form without the slot groups, were retaken in
their original states: `settings-networks-id-missing-*` and `-id-other-*`
(1280×800 at 2× and Pixel 7, light and dark; BM's ID set to 310000101 through
the demo's config API, and `station.radioid` added to the stream's snapshot,
as for #441), `settings-networks-login-help-*` (Server typed as
`master.brandmeister.example`, a password ending in a space, scrolled to its
warning) and `settings-networks-ysf-off-*` (dark, YSF switched off on Modes in
the draft, scrolled to the hint). axe (WCAG 2.x A/AA plus `target-size`) found
nothing in any of the twenty.

Refreshed for #569 part 2 (Station and Modes help on demand, no line under
the h1) on 2026-12-22, same setup as part 1 below (demo build, Playwright
1.66, reduced motion, signed in, clock from 2026-12-19 12:02:30Z, 1280×800
and 390×844 touch at 2×). Station and Modes in both themes:
`settings-station-desktop`, `settings-station-mobile`, `settings-modes-desktop`
(light, as before) and their new `-dark` versions, `settings-station-lookup-*`;
new for UI criterion 16: `settings-station-tip-keyboard-desktop-*` (Web page's
(i) opened with Enter, focus ring on it), `settings-station-tip-tap-mobile-*`
(Location's (i) tapped) and `settings-station-detailed-desktop-*` (Help text:
Detailed, no (i)). The top views of the other pages lose the line under the
h1: `settings-radio-desktop`, `-mobile`, `settings-networks-desktop`, `-mobile`,
`-dark-desktop`, `settings-mqtt-desktop`, `settings-hostfiles-desktop`,
`settings-security-*`. axe (WCAG 2.x A/AA plus `target-size`) found nothing in
any of them. The other settings shots, taken in states this run doesn't
rebuild, still show the line: #588 retakes them.

Refreshed for #349 (the review bar on a phone sits above the tab bar, with
its two buttons side by side or stacked) on 2026-12-21 from `npm run
build:demo` with Playwright 1.66 (Chromium, the pinned image), reduced
motion, touch, 2× pixels, clock pinned to 2026-12-19 12:02:30Z (nobody on
air) or 12:01:20Z (a DMR call on air). Every phone image with a draft was
taken from both `main`'s build and this branch's build, and only the ones
that differ were kept. Before this change the bar sat behind the tab bar.
Refreshed at 390×844: `settings-mistake-mobile` (callsign `n0 rc`, left),
`settings-review-mobile` and `settings-applied-mobile` (callsign N0RC),
`settings-busy-mobile` and `settings-waiting-mobile` / `-dark-mobile` (on
air), `settings-radio-standard-dark-mobile`, `settings-radio-band-error-mobile`,
`settings-radio-override-mobile` and `settings-radio-override-on-mobile`.
Also `settings-networks-ysf-off-mobile` (390×844, dark: YSF off on Modes,
then Network logins from the list, scrolled to the hint) and
`settings-networks-login-help-mobile-{light,dark}` (412×839 at 2.625×,
`/settings/networks?network=BM`, server `master.brandmeister.example`, a
password typed with a trailing space, scrolled to its warning).
New: `settings-review-bar-360-mobile` and `-360-dark-mobile` (360×740: callsign,
description and web page changed, so 3 changes),
`settings-review-bar-320-text200-mobile` (320×740, root text at 200 %: the
buttons stacked and the bar at the foot of the page, scrolled to it) and
`settings-review-bar-waiting-360-mobile` (360×740, waiting for the call to end).
The others are unchanged. After merging `main` (with #535) on 2026-12-22,
all of these were taken again from the merged build: each is byte for byte
the same as this branch's, so `settings-mistake-mobile` keeps this branch's
image (the one from #535 shows the bar behind the tab bar).

Refreshed as a follow-up to #535 (main's status bar and cards since
#521/#539) on 2026-12-22 at commit `9911376` from `npm run build:demo` with
Playwright 1.66 (Chromium, the pinned image `scripts/screenshots.sh` uses,
`--disable-dev-shm-usage`), reduced motion, signed in, Help text at its
default (Brief), in the viewport, scheme, scale and state each had before.
Each image was compared pixel by pixel with main's file it replaces (a pixel
counts when a channel moves by more than 32 of 255). `dashboard-desktop`
(1280×800, 2×, dark, clock from 2026-12-19 12:00:19.3Z; 181,734 px) and the
cards cut from that page, `dashboard-card-modes` (2,424 px),
`dashboard-card-activity` (dark; 137,895 px) and
`dashboard-card-activity-light` (177,316 px), show the new status bar, the
Activity table's column heads, two-line callers and source icons, and an hour
of heartbeat from the minute counters; `dashboard-card-networks` (1280×900,
1×, light; 5,301 px) and `dashboard-card-modes` show the outlined status chips.
`networks-linked-desktop` (1280×900, 1×; 19,614 px) and
`networks-linked-mobile` (390×844, 2×, touch, full page; 107,938 px), after
*Link to US-KCWide* at the same point of the demo loop as before (the clock
set so the same call is on air and the restart wait reads 21:32:22), show
the new status bar and chips, #413's statics and *How this works* closed (the
default). `networks-desktop`, `networks-desktop-dark`, `networks-mobile` and
`networks-mobile-dark` from #509 (below) already show today's status bar and
chips and are unchanged. `dashboard-desktop` was taken once more on 2026-12-22 after
#548 merged, from the same clock: the Radio card now has *Program your radio*
above *Hotspot RX* / *Hotspot TX* (14,294 px against the first take, all
inside the Radio card; 196,028 px against main's). The cards cut from the
page don't include the Radio card, so they stand.

Refreshed for #569 part 1 (the (i) toggletip) on 2026-12-22 from
`vite build --mode demo` with Playwright 1.66 (Chromium, the pinned image,
`--disable-dev-shm-usage`), reduced motion, signed in, clock from 2026-12-19
12:02:30Z: `display-settings-help-mobile` (390×844 touch, 2×) and
`display-settings-help-desktop` (1280×800, 1×), Help text on Brief with the
new hint. axe (WCAG 2.x A/AA plus `target-size`) found nothing in either.

Refreshed for #535 (the settings shots showed an older status bar) on
2026-12-22 from `npm run build:demo` with Playwright 1.66
(Chromium, the pinned image `scripts/screenshots.sh` uses,
`--disable-dev-shm-usage`), reduced motion, signed in, 1280×800 and 390×844
(touch) at 2×, clock from 2026-12-19 12:02:30Z, in the scheme and state each
had before. Every image was compared pixel by pixel with the one it replaces.
These differ only in the status bar: `settings-networks-desktop`,
`settings-networks-dark-desktop`, `settings-networks-mobile`,
`settings-station-desktop`, `settings-station-mobile`,
`settings-modes-desktop`, `settings-hostfiles-desktop`,
`settings-radio-desktop`, `settings-radio-mobile`,
`settings-radio-standard-desktop`, `settings-radio-band-error-dark-desktop`,
`settings-gps-desktop`, `settings-changed-desktop` and
`settings-review-desktop`. These also pick up page changes made since they
were taken, at the same scroll point and state: `settings-networks-ysf-off-desktop`,
`settings-ysf-picker-desktop`, `settings-ysf-picker-mobile`,
`settings-ysf-startup-desktop` and `settings-ysf-startup-mobile` (the
Network ID help's new wording; on a phone the demo banner now scrolls away),
`settings-radio-override-on-dark-desktop` (the Calibration section under
the band check) and `settings-mistake-mobile` (the Station page's spacing).
`settings-mqtt-desktop` was refreshed in #518 (below). Of the other settings shots,
the light desktop and phone ones already show today's status bar. The dark
phone shots and those with the bar dimmed behind a sheet weren't compared
(`settings-applied-mobile`, `settings-busy-mobile`, `settings-gps-mobile`,
`settings-review-mobile`, `settings-waiting-*mobile`,
`settings-radio-override-mobile`, `settings-radio-standard-dark-mobile` and the
`-mobile-dark` ones).

Added for #348 (Settings → Screen built) on 2026-12-21 from `npm run build:demo`
with Playwright 1.66 (Chromium, the pinned image, `--disable-dev-shm-usage`),
reduced motion, signed in, 1280×800 and 390×844 (touch) at 2×, clock from
2026-12-19 12:02:30Z: `settings-screen-none-desktop-light` (No screen),
`settings-screen-oled-desktop-light` and `settings-screen-oled-mobile-dark`
(Small OLED applied, 0.96″ SSD1306, the step 10 note),
`settings-screen-nextion-desktop-dark` (Nextion applied: the modem's header,
ON7LDS DIY), `settings-screen-nextion-port-mobile-light` (its own serial port,
`/dev/ttyUSB0`, Speed in view) and `settings-screen-review-mobile-light` (the
review sheet after 1.3″ SH1106). axe (WCAG 2.x A/AA plus `target-size`) found
nothing in any of the six states, in both themes. The demo prototype's
`prototype-settings-screen-*` are removed: the page is no longer a prototype.

Refreshed for #348 part A (PR #518, settings with no table in the config
show the schema's default choice) on 2026-12-21: `settings-mqtt-desktop`
only. The demo config has no `[mqtt]`, so *Message bus* now reads *Built in
(recommended)* instead of *Not set*. Same setup as the #445 refresh below
(`npm run build:demo`, Playwright 1.66, Chromium, the pinned image, reduced
motion, signed in, 1280×800 at 2×, clock from 2026-12-19 12:02:30Z, light).
The status bar in it is today's. The other settings shots differ only in
that status bar, which this PR doesn't change, so they are left as they are.
axe (WCAG 2.x A/AA plus `target-size`) found nothing.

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

Refreshed for #509 (*How this works* starts closed, Help text: Brief by
default, decision 99) on 2026-12-21 from a demo build (`vite build --mode
demo`) with Playwright 1.66 (Chromium, the pinned image), signed in, the
viewport stretched to the page's height: `networks-desktop` (1280 wide) and
`networks-mobile` (390 wide, 2×, touch) and their `-dark` versions, YSF and
DMR help closed (the default); `networks-help-open-mobile` with the DMR help
opened; `display-settings-help-mobile` and `display-settings-help-desktop`
with Help text on Brief and its new hint. `networks-brief-desktop` and
`networks-brief-mobile` are gone: Brief is now what `networks-*` show. axe
(WCAG 2.x A/AA plus `target-size`) found nothing in any of the seven states.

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

Added for #296 part B (card registry, Add card) on 2026-12-21: demo build,
interim per #461. `npm run build:demo` with Playwright 1.66 (Chromium),
reduced motion, signed in, desktop (1280×800, 2×) and Pixel 7, light and
dark: `dashboard-edit-add-card-*` (edit mode with a card hidden, the *Add
card* chip), `dashboard-edit-unavailable-desktop-*` (desktop only: the
*Unavailable on this hotspot* line, the demo's `sky_card` rewritten to off
in the tab) and `display-settings-no-satellites-desktop-*` (the Display
settings sheet's end, without the Satellites group). All were re-taken on
2026-12-23 after merging main (the pencil *Edit layout*, the new status
bar), the same way, with an axe pass (WCAG 2.2 AA tags plus `target-size`)
clean on each. Re-taken on 2026-12-24 for the PR #659 review round 1, the
same way but 390×844 touch at 2×: `display-settings-mobile-scrolled-{light,dark}`
(the sheet scrolled to its end, now without the Satellites group; axe clean).
They replace `display-settings-no-satellites-mobile-*`, which were deleted.

Added for #127 part B2 (first-run setup) on 2026-12-21: demo build,
interim per #461. `npm run build:demo` with Playwright 1.66 (Chromium),
reduced motion, signed in, desktop (1280×800, 2×) and Pixel 7, light and
dark: `station-setup-station-*`, `station-setup-modem-*` and
`station-setup-network-*` (the first three steps as they open),
`station-setup-review-*` (the review after the callsign was changed to
N0NEW) and `station-setup-mistake-*` (Station after *Fix on Station*, with
an invalid callsign). Not `setup-*`, which is the admin account page.
All of these were re-taken on 2026-12-23 after merging main (#337's
review grouped by page with *Edit*, #622's suffix and login), the same way
(demo build, local Playwright 1.66, Chromium, reduced motion, signed in,
starting from `/setup?again`). Re-taken again on 2026-12-23 from this
branch's own demo build (#693 review), the same way: the earlier ones had
the closed *What to have ready* line, which only #127's next part adds.

Added for #130 part A (status and hierarchy) on 2026-12-21: demo build,
interim per #461. `npm run build:demo` with Playwright 1.66 (Chromium),
reduced motion, signed in, clock 34 s into the demo's 3-minute loop (idle,
calls heard), desktop (1280×800, 2×) and Pixel 7, light and dark:
`dashboard-status-normal-*` (the quiet *All systems normal* chip on the
full bar or the quiet *Healthy* pill on a phone, the idle slot with the
last caller, no page title, *Edit layout* as a pencil icon button),
`statusbar-normal-expanded-*` (desktop: the chip hovered open over its
pills, the top 260 px; phone: the *Hotspot status* sheet) and
`statusbar-ysf-unlinked-*` (the demo's stream rewritten in the tab so YSF
is unlinked: *YSF · Unlinked* in amber beside *3 normal*; desktop the top
260 px). The older dashboard and page shots still show the green pills,
the page title and the *Edit layout* text button.

Added for #275 (M17 feed) on 2026-12-21, refreshed after #479's status
model and again on 2026-12-22 from the tree merged with main (#562, #575's
page without its lead line; the activity chart now counts only the M17
hotspot's calls): demo build, interim per #461. `npm run build:demo` with Playwright
1.66 (Chromium), reduced motion, signed in, `?demo-m17`, the clock pinned
34 s into the loop (idle): `dashboard-m17-*` (top of the dashboard: the
*All systems normal* chip, Now, Radio), `dashboard-m17-networks-*` (desktop:
Modes, Networks and Services; phone: the Networks page) and
`statusbar-m17-expanded-*` (desktop: the chip hovered open over *M17 ·
Linked · M17-DEMO C*, the top 260 px; phone: the *Hotspot status* sheet),
each `-desktop-` (1280×800, 2×) and `-mobile-` (Pixel 7) in `light` and
`dark`. The four `dashboard-m17-desktop-*` and `dashboard-m17-mobile-*`
shots were retaken on 2026-12-23 for #606 part B, the same way: the Now
card's Links block now has its *M17 · M17-DEMO C* row under the caller.

Added for #130 part B1 (labels and the activity log) on 2026-12-21: demo
build, interim per #461. `npm run build:demo` with Playwright 1.66
(Chromium), reduced motion, signed in, clock 115 s into the demo's 3-minute
loop (idle, a late and a lost call in the list), desktop (1280×800, 2×) and
Pixel 7, light and dark: `dashboard-activity-labels-*` (the dashboard; on a
phone its Activity page: column heads, 44 px two-line rows with *ID 2345678*
under the callsign, *Late* and *Lost* in their own column, the source as an
antenna or globe icon, monospace times and durations; Now's *11 s ago ·
lasted 5.0 s*, *RF* with its icon and *DMR TS2* in *Before that*) and
`activity-columns-*` (the Activity page: the same columns and badges; on a
phone the two-line cards with the badge as an icon). The older dashboard
and Activity shots still show the *Net* chips and the ID as a bare number.

Added for #130 part B2 (sparklines and the heartbeat) on 2026-12-21: demo
build, interim per #461, same setup as B1 (Playwright 1.66, Chromium,
reduced motion, signed in, desktop 1280×800 at 2× and Pixel 7, light and
dark): `dashboard-heartbeat-*` (the Activity card's heartbeat bar from the
per-minute counters, stacked by mode on a faint baseline, with its DMR/YSF
key) and `dashboard-radio-sparklines-*` (the Radio card's RSSI and BER
sparklines with the current value and unit, the time range, and BER's 1 %
threshold line; over it the value is amber with "!" and *High: 1.0 % or
more*). The older dashboard shots still show the bar without stacking.

Added for #439 part A (Program your radio) on 2026-12-21: demo build,
interim per #461. `npm run build:demo` with Playwright 1.66 (Chromium, the
pinned `mcr.microsoft.com/playwright` image), reduced motion, signed in,
clock pinned to 12:00:20Z, desktop (1280×800, 2×) and Pixel 7, light and
dark: `dashboard-card-radio-program-*` (the Radio card with its *Program
your radio* button, its frequencies labelled *Hotspot RX* and *Hotspot TX*
and, on desktop, the split in words, *TX 5.000 MHz below RX*) and
`program-radio-sheet-*` (the open sheet: *Your radio receives* 433.800 MHz,
*Your radio transmits* 438.800 MHz in mono figures, *Offset* +5.000 MHz with
*Transmit is 5.000 MHz above receive.*, the note with the hotspot's own
numbers, then DMR with the talkgroups heard). Re-taken for the new labels,
same setup: `dashboard-card-radio` (the Radio card alone, dark, desktop, a
network call on air as before, now from the demo instead of the image) and
`dashboard-radio-sparklines-desktop-*` (the #130 B2 shot, same clock, 115 s
into the demo's loop). The full-page dashboard shots taken earlier still
show *RX*, *TX* and *TX −5.000 MHz* on the Radio card. All of these were
re-taken on 2026-12-22, same setup, after the *Program your radio* button
moved up to sit below the Modem/TRX/Mode rows and above *Hotspot RX* and
*Hotspot TX* (#548 review); the card-only shots (`dashboard-card-radio` and
`dashboard-radio-sparklines-desktop-*`) now use a 1280×900 window, as the
taller card no longer fits the dashboard's scroll area at 800. Added then:
`dashboard-card-radio-program-narrow-light` (360×740 at 2×, touch, light:
the Radio card's page as a phone first shows it after picking its tab, with
the button in view without scrolling the card).

Added for #439 part A (UI criteria lines 21 and 35) on 2026-12-22, from the same demo build and pinned Playwright image as the other `program-radio-sheet-*` shots, light scheme: `program-radio-sheet-duplex-narrow-light` and `program-radio-sheet-simplex-narrow-light` (360×740 CSS px; nothing scrolls sideways, both frequencies show in full), and `program-radio-sheet-simplex-desktop-light` (1280×800). The simplex shots come from a temporary fixture build with the demo radio set to 438.800 MHz simplex on TS2; that edit isn't committed. All three were re-taken on 2026-12-22 after the button moved above the frequencies (#548 review), from a fresh simplex fixture build made the same way; the 360 px sheets cover the card, so they came out unchanged.

Added for #109 (first-start next step) on 2026-12-21: demo build, interim
per #461. `npm run build:demo` with Playwright 1.66 (Chromium), reduced
motion, desktop (1280×800, 2×) and Pixel 7, light and dark:
`dashboard-first-start-*` (signed in, `?demo-fresh`: the *Station setup*
card) and `dashboard-first-start-viewer-*` (`?demo-fresh&demo-viewer`).
Refreshed the same day after merging main's #130 parts A to B2, so the
dashboard around the card shows the status chip, the pencil and the
stacked heartbeat bar.

Refreshed for #439 part B (Program your radio: providers, YSF, Copy as
text), re-taken on 2026-12-22 on main after part A (#548), same setup as
part A: `program-radio-sheet-{desktop,mobile}-{light,dark}` (the open
sheet, now with BrandMeister's statics and the parrot per slot, the YSF
room and parrot room; behind the desktop sheet the dimmed Radio card has
*Program your radio* above *Hotspot RX* and *Hotspot TX*), and, new,
`program-radio-sheet-end-mobile-{light,dark}` (Pixel 7, the sheet scrolled
to its end after pressing *Copy as text*: the button and *Copied.* beside
it). Re-taken with them: `program-radio-sheet-duplex-narrow-light`,
`program-radio-sheet-simplex-narrow-light` (360×740) and
`program-radio-sheet-simplex-desktop-light` (1280×800). The simplex shots
again come from a temporary fixture build with the demo radio set to
438.800 MHz simplex on TS2; that edit isn't committed. The Pixel 7 sheets
cover the card, so those four came out unchanged.

Refreshed for the #439 follow-ups after #589 on 2026-12-22, same setup as
part B (demo build, pinned Playwright image, clock 12:00:20Z, reduced
motion, signed in): `program-radio-sheet-{desktop,mobile}-{light,dark}`,
`program-radio-sheet-end-mobile-{light,dark}`,
`program-radio-sheet-duplex-narrow-light`,
`program-radio-sheet-simplex-narrow-light` and
`program-radio-sheet-simplex-desktop-light`. The demo's DMR slot 2 now
carries the *Radio and web* rule (keyed on TG 9, #510), so its row starts
*Radio and web: TG 9* and the line *TS2 uses Radio and web: put TG 9 in
that channel's RX group list.* sits under the DMR facts; in the end shots
*Copied.* is level with the middle of *Copy as text*. The simplex shots
again come from a temporary fixture build (438.800 MHz simplex on TS2),
not committed. New: `program-radio-sheet-ysf-links-failed-mobile-light`
(Pixel 7, light): a YSF-only hotspot whose links call failed, from a
temporary fixture build (DMR off, `GET /api/v1/links` answering 500, not
committed); the YSF section shows the room, then *The parrot couldn't be
loaded.* with the warning icon.

Re-taken for #127 part B2a (#695 review) on 2026-12-23, as for #575: demo
build of this branch, Playwright 1.66 (Chromium, the pinned image,
`--disable-dev-shm-usage`), reduced motion, signed in, times in UTC, clock
12:02:30Z, 1280×800 and 390×844 (touch) at 2×, stretched to the page's
height: `system-desktop`, `system-mobile` (dark) and their `-light`. System
now ends with the *Station setup* card (*Run setup again*); the demo banner
is main's shorter one.

Re-taken for #738 part A on 2026-12-24: demo build of this branch,
Playwright 1.66 (Chromium, the pinned image, `--disable-dev-shm-usage`),
reduced motion, signed in, clock 12:02:30Z. The modem type reads *MMDVM
modem (GPIO hat or USB)* and the port's help *Usually /dev/ttyAMA0 for a
GPIO hat, or /dev/serial/by-id/… for USB.*, with an (i) on *Port*:
`station-setup-modem-desktop-{light,dark}` (1280×800 at 2×, from
`/setup?again`, then *Next*), `station-setup-modem-mobile-{light,dark}`
(Pixel 7, scrolled to the modem type), `settings-radio-desktop`,
`settings-radio-mobile` (390×844 touch at 2×). New:
`settings-radio-port-tip-mobile-light` (390×844), the port's (i) tapped open.

Added for #704 part B (the M17 panel of the link control) on 2026-12-24:
demo build of this branch, Playwright 1.66 (Chromium, the pinned image,
`--disable-dev-shm-usage`), reduced motion, `/networks?demo-m17`, signed in
unless said, times in UTC; `-mobile-` is the Pixel 7, `-desktop-` 1280×800
at 2×. Clock 12:00:34Z (34 s into the M17 loop, idle):
`networks-m17-signed-in-mobile-light` and `-desktop-dark` (linked to
M17-DEMO C, empty search, module *C*, the restart line, *Link* and
*Unlink*), `networks-m17-match-mobile-light` (*m17* typed, M17-XOR chosen,
module *A*, *Link to M17-XOR A*), `networks-m17-invalid-mobile-light`
(module *7*, Enter), `networks-m17-failed-desktop-light`
(`?demo-m17=failed`), `networks-m17-no-list-mobile-light`
(`?demo-m17=no-list`), `networks-m17-signed-out-mobile-light`
(`?demo-m17&demo-viewer`). Clock 12:01:50Z (idle, nothing held):
`networks-m17-linking-mobile-dark` (right after *Link to M17-XOR A*) and
`networks-m17-linked-mobile-light` (4 s later). Clock 12:00:50Z (a network
call on air): `networks-m17-waiting-call-mobile-light`.
`networks-m17-320-200pct` is 320×740 at 2× with the root text at 200 %, the
whole page: the panel's fields and buttons stack and nothing in it runs
past the edge; the status bar and the tab bar do at that size, and the
row's pill above the panel is squeezed, both as on `main` (#523, #755).
`dashboard-m17-networks-mobile-{light,dark}`
were retaken the same way at 12:00:34Z: the M17 section now has the panel
under its row. Screenshots 10 and 11 of the issue's list (the status bar
sheet and the dashboard's *Change reflector*) come with part C.

`settings-modes-*` (#724 part A, Modes follows the radio) come from the
demo build of that branch, light unless named dark, desktop 1280 px wide
and phone 390×844, both at 2×, clock 12:02:30Z. `settings-modes-desktop`
and its dark twin are the whole page of the default demo hotspot (an MMDVM
modem): DMR, YSF, then *Not on this radio* with the M17 line.
`settings-modes-sx1255-{desktop,mobile}` are the M17 hotspot (`?demo-m17`):
no DMR or YSF section, one line saying why. Its M17 section comes with part
B. `settings-modes-cant-run-desktop{,-dark}` are the same hotspot with DMR
left on from an older config (`?demo-m17=old-config`): the switch stays,
with the warning.
