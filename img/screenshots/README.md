# UI screenshots

Current screenshots of every web UI page, for review and feedback without
running FerroSpot. Refreshed in every PR that changes the UI with
`scripts/screenshots.sh <image>` (see [methodology](../../docs/methodology.md)).
When and from what they were captured: [`CAPTURED.md`](CAPTURED.md).

| Page | Desktop (1280×800) | Phone (390×844) |
|---|---|---|
| Dashboard (`/`) | ![dashboard, desktop](dashboard-desktop.png) | ![dashboard, phone, page 1](dashboard-mobile.png) |
| Dashboard without signing in (anonymous read-only view, #228): *Sign in* in the header | ![read-only dashboard, desktop](viewer-dashboard-desktop.png) | ![read-only dashboard, phone](viewer-dashboard-mobile.png) |
| Sign in (`/login?next=…` from a page behind sign-in, #10, #228) | ![sign in, desktop](login-desktop.png) | ![sign in, phone](login-mobile.png) |
| Settings › Station (#40, #337): *Identity* and *Position*, help under each field | ![station settings, desktop](settings-station-desktop.png) | ![station settings, phone](settings-station-mobile.png) |
| Settings › Radio: modem variant, then Frequencies (#172): duplex switch, TX and RX in MHz, *Offset* (standard or custom), ITU region, band check; as saved, nothing to review | ![radio settings, desktop](settings-radio-desktop.png) | ![radio settings, phone](settings-radio-mobile.png) |
| Settings › Radio › Frequencies (#172): *Standard for this band* chosen, RX filled and read-only (TX 442.100 → RX 447.100, +5 MHz); desktop light, phone dark | ![standard offset, desktop](settings-radio-standard-desktop.png) | ![standard offset, phone dark](settings-radio-standard-dark-mobile.png) |
| Settings › Radio › Frequencies (#172): TX 470 MHz refused at the field, naming Region 2's band edges, *Review and apply* disabled; desktop dark, phone light | ![band error, desktop dark](settings-radio-band-error-dark-desktop.png) | ![band error, phone](settings-radio-band-error-mobile.png) |
| Settings › Radio › Frequencies (#172): *Transmit outside the band plan?* sheet (licensee's responsibility, confirmation tick, *Turn the band check off* disabled until ticked), then *Band check off.* with *Turn the band check back on*; desktop dark, phone light | ![override sheet, desktop dark](settings-radio-override-dark-desktop.png) ![override on, desktop dark](settings-radio-override-on-dark-desktop.png) | ![override sheet, phone](settings-radio-override-mobile.png) ![override on, phone](settings-radio-override-on-mobile.png) |
| Settings › Modes and › MQTT, › Host files | ![modes settings, desktop](settings-modes-desktop.png) ![MQTT settings, desktop](settings-mqtt-desktop.png) ![host files settings, desktop](settings-hostfiles-desktop.png) | |
| Settings › Network logins (#445): DMR networks list, write-only password (*Saved (hidden)*, *Change*), light and dark | ![network logins settings, desktop](settings-networks-desktop.png) ![network logins settings, dark, desktop](settings-networks-dark-desktop.png) | ![network logins settings, phone](settings-networks-mobile.png) |
| Settings › Network logins with YSF switched off in the draft (#355): the YSF section is gone, a muted line points to Modes | ![YSF off, network logins settings, dark, desktop](settings-networks-ysf-off-desktop.png) | ![YSF off, network logins settings, dark, phone](settings-networks-ysf-off-mobile.png) |
| Settings › Network logins › YSF startup reflector (#353): the picker closed (stored reflector, its ID and description, the list's age), and open after typing `us` (typed text, *YSF reflectors* then *FCS rooms*, one active, *4 matches*); desktop dark, phone light | ![YSF startup, desktop](settings-ysf-startup-desktop.png) ![YSF picker open, desktop](settings-ysf-picker-desktop.png) | ![YSF startup, phone](settings-ysf-startup-mobile.png) ![YSF picker open, phone](settings-ysf-picker-mobile.png) |
| A mistake at its field, and the review bar (*2 changes · restarts …*) | ![changed, review bar, desktop](settings-changed-desktop.png) | ![mistake at the field, phone](settings-mistake-mobile.png) |
| Review sheet: what changes, what restarts, then applied | ![review sheet, desktop](settings-review-desktop.png) | ![review sheet, phone](settings-review-mobile.png) ![applied, phone](settings-applied-mobile.png) |
| A call on air (#179): *Apply when the call ends*, then *Waiting for the call on DMR to end* (light and dark) | | ![call on air, phone](settings-busy-mobile.png) ![waiting, phone](settings-waiting-mobile.png) ![waiting, dark, phone](settings-waiting-dark-mobile.png) |
| Settings › Security: show the dashboard without signing in (#228) | ![security settings, desktop](settings-security-desktop.png) | ![security settings, phone](settings-security-mobile.png) |
| Settings › GPS: gpsd host, connection test, position precision for visitors, the Satellites card (#284) | ![GPS settings after a connection test, desktop](settings-gps-desktop.png) | ![GPS settings, phone](settings-gps-mobile.png) |
| Dashboard, the optional Satellites card (#284): sky plot, fix, DOPs, position, locator, clock offset | ![Satellites card, dark, desktop](dashboard-satellites-desktop.png) | |
| Satellites card, light theme | ![Satellites card, light, desktop](dashboard-satellites-desktop-light.png) | |
| System health with the GPS, GPS fix and Clock rows (#284) | ![System health with GPS rows, desktop](dashboard-health-gps-desktop.png) | |
| Create the admin account (first start, setup code from the log) | ![first-run admin, desktop](setup-desktop.png) | ![first-run admin, phone](setup-mobile.png) |
| Sign in, dark theme (the large mark follows the theme, #259) | ![sign in, dark, desktop](login-dark-desktop.png) | ![sign in, dark, phone](login-dark-mobile.png) |
| About (`/about`, #259): lockup, version, update check, links | ![about, desktop (full page)](about-desktop.png) | ![about, phone](about-mobile.png) |
| About, dark theme | ![about, dark, desktop (full page)](about-dark-desktop.png) | ![about, dark, phone](about-dark-mobile.png) |
| Attributions (`/about/attributions`) | ![attributions, desktop](attributions-desktop.png) | |
| Activity (`/activity`); on a phone only the callsign search shows, the other filters fold behind *Filters* (decision 71) | ![activity, desktop](activity-desktop.png) | ![activity, phone (cards)](activity-mobile.png) ![Filters opened, phone](activity-filters-mobile.png) |
| Activity, filtered (Network, callsign K0) and the detail sheet of a named late entry (name and location from the DMR ID database) | ![activity filtered, desktop](activity-filtered-desktop.png) | ![call detail sheet, phone](activity-sheet-mobile.png) |
| Detail sheet of a DMR ID the database doesn't know | ![unknown caller, desktop](activity-sheet-unknown-desktop.png) | |
| Activity, latest per station | ![activity per station, desktop](activity-stations-desktop.png) | |
| Forced colours (Windows high contrast, #311): dashboard (dark) and Activity with a call on air (light) | ![forced colours, dashboard, desktop](forced-colors-dashboard-desktop.png) ![forced colours, activity, desktop](forced-colors-activity-desktop.png) | |
| Display settings (sidebar; the status sheet on phones), scrolled to *Screen readers: Announce new calls* (#313) | ![display settings, desktop](display-settings-desktop.png) | ![display settings, phone](display-settings-mobile.png) |
| Dashboard, phone pages 2 to 5, packed by height (decision 81): Activity, Radio & Networks, Modes, Satellites | | ![Activity page](dashboard-mobile-page2.png) ![Radio and Networks page](dashboard-mobile-page3.png) ![Modes page](dashboard-mobile-page4.png) ![Satellites page](dashboard-mobile-page5.png) |
| Activity card, light and dark (#312): the heartbeat bar's key of the modes heard; YSF, P25 and M17 marks striped | ![Activity card, light](dashboard-card-activity-light.png) ![Activity card, dark](dashboard-card-activity.png) | |
| Dashboard cards (#38): Radio, Modes, Networks | ![Radio card](dashboard-card-radio.png) ![Modes card](dashboard-card-modes.png) ![Networks card](dashboard-card-networks.png) | |
| Dashboard, tablet (820×1180) | ![dashboard, tablet](dashboard-tablet.png) | |
| Dashboard, tablet page 2, packed by height (decision 81): Services and System health, then Satellites | ![services, system health and satellites, tablet](dashboard-tablet-page2.png) | |
| Lost contact with the hotspot (banner under the status bar) | | ![lost-contact banner, phone](lost-contact-mobile.png) |
| A restart held for a call (#179): notice under the status bar, from the demo build at 90 s of its loop | ![restart notice, desktop](restart-notice-desktop.png) | ![restart notice, phone](restart-notice-mobile.png) |
| Dashboard, Edit layout | ![edit layout](dashboard-edit-desktop.png) | |
| Dashboard with folded cards (#260): Radio, Modes, Networks, Services and System health folded to their header with summary pills; dark and light | ![folded cards, desktop, dark](dashboard-collapsed-desktop.png) ![folded cards, desktop, light](dashboard-collapsed-desktop-light.png) | ![Modes and Networks folded, phone](dashboard-collapsed-mobile.png) |
| Dashboard with folded cards, tablet: Modes folded beside Radio | ![folded Modes, tablet](dashboard-collapsed-tablet.png) | |
| Command palette (Ctrl+K) | ![palette](palette-desktop.png) | |
| System (#126): services, logs, versions, host files, resources, modem | ![system page](system-desktop.png) | ![system page on a phone](system-mobile.png) |
| Settings › Screen (demo prototype, #217) | ![screen settings prototype](prototype-settings-screen-desktop.png) | ![screen settings prototype on a phone](prototype-settings-screen-mobile.png) |
| First-run setup (demo prototype) | | ![setup prototype](prototype-setup-mobile.png) |

Captured in simulator mode with `examples/simulator.toml` or from the demo build, both with made-up data, so no personal data appears.
Comment on a screenshot in the PR that changed it, or open an issue that links it.
