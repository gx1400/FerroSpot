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
| Settings › Radio: modem variant, frequencies in MHz, ITU region | ![radio settings, desktop](settings-radio-desktop.png) | ![radio settings, phone](settings-radio-mobile.png) |
| Settings › Modes and › MQTT, › Host files | ![modes settings, desktop](settings-modes-desktop.png) ![MQTT settings, desktop](settings-mqtt-desktop.png) ![host files settings, desktop](settings-hostfiles-desktop.png) | |
| Settings › Networks: DMR networks list, write-only password (*Saved (hidden)*, *Change*), light and dark | ![networks settings, desktop](settings-networks-desktop.png) ![networks settings, dark, desktop](settings-networks-dark-desktop.png) | ![networks settings, phone](settings-networks-mobile.png) |
| A mistake at its field, and the review bar (*2 changes · restarts …*) | ![changed, review bar, desktop](settings-changed-desktop.png) | ![mistake at the field, phone](settings-mistake-mobile.png) |
| Review sheet: what changes, what restarts, then applied | ![review sheet, desktop](settings-review-desktop.png) | ![review sheet, phone](settings-review-mobile.png) ![applied, phone](settings-applied-mobile.png) |
| A call on air (#179): *Apply when the call ends*, then *Waiting for the call on DMR to end* (light and dark) | | ![call on air, phone](settings-busy-mobile.png) ![waiting, phone](settings-waiting-mobile.png) ![waiting, dark, phone](settings-waiting-dark-mobile.png) |
| Find a setting: `port` across the pages, the results in place of the page list (#337) | ![find a setting, desktop](settings-find-desktop.png) | ![find a setting, phone](settings-find-mobile.png) |
| Leaving Settings with unsaved changes asks (*Stay and review*, *Leave, keep the changes*, *Discard and leave*); the review sheet closed while it waits: the bar keeps waiting (#337) | ![leave dialog, desktop](settings-leave-desktop.png) | ![leave dialog, phone](settings-leave-mobile.png) ![waiting in the bar, phone](settings-waiting-bar-mobile.png) |
| Settings › Security: show the dashboard without signing in (#228) | ![security settings, desktop](settings-security-desktop.png) | ![security settings, phone](settings-security-mobile.png) |
| Create the admin account (first start, setup code from the log) | ![first-run admin, desktop](setup-desktop.png) | ![first-run admin, phone](setup-mobile.png) |
| Sign in, dark theme (the large mark follows the theme, #259) | ![sign in, dark, desktop](login-dark-desktop.png) | ![sign in, dark, phone](login-dark-mobile.png) |
| About (`/about`, #259): lockup, version, update check, links | ![about, desktop (full page)](about-desktop.png) | ![about, phone](about-mobile.png) |
| About, dark theme | ![about, dark, desktop (full page)](about-dark-desktop.png) | ![about, dark, phone](about-dark-mobile.png) |
| Attributions (`/about/attributions`) | ![attributions, desktop](attributions-desktop.png) | |
| Activity (`/activity`) | ![activity, desktop](activity-desktop.png) | ![activity, phone (cards)](activity-mobile.png) |
| Activity, filtered (Network, callsign K0) and the detail sheet of a named late entry (name and location from the DMR ID database) | ![activity filtered, desktop](activity-filtered-desktop.png) | ![call detail sheet, phone](activity-sheet-mobile.png) |
| Detail sheet of a DMR ID the database doesn't know | ![unknown caller, desktop](activity-sheet-unknown-desktop.png) | |
| Activity, latest per station | ![activity per station, desktop](activity-stations-desktop.png) | |
| Forced colours (Windows high contrast, #311): dashboard (dark) and Activity with a call on air (light) | ![forced colours, dashboard, desktop](forced-colors-dashboard-desktop.png) ![forced colours, activity, desktop](forced-colors-activity-desktop.png) | |
| Display settings (sidebar; the status sheet on phones), scrolled to *Screen readers: Announce new calls* (#313) | ![display settings, desktop](display-settings-desktop.png) | ![display settings, phone](display-settings-mobile.png) |
| Dashboard, phone pages 2 to 4 | | ![Activity page](dashboard-mobile-page2.png) ![Radio page](dashboard-mobile-page3.png) ![Modes & Networks page](dashboard-mobile-page4.png) |
| Activity card, light and dark (#312): the heartbeat bar's key of the modes heard; YSF, P25 and M17 marks striped | ![Activity card, light](dashboard-card-activity-light.png) ![Activity card, dark](dashboard-card-activity.png) | |
| Dashboard cards (#38): Radio, Modes, Networks | ![Radio card](dashboard-card-radio.png) ![Modes card](dashboard-card-modes.png) ![Networks card](dashboard-card-networks.png) | |
| Dashboard, tablet (820×1180) | ![dashboard, tablet](dashboard-tablet.png) | |
| Dashboard, tablet pages 2 and 3: Radio & Modes, Networks & Services | ![radio and modes, tablet](dashboard-tablet-page2.png) ![networks and services, tablet](dashboard-tablet-page3.png) | |
| Lost contact with the hotspot (banner under the status bar) | | ![lost-contact banner, phone](lost-contact-mobile.png) |
| Dashboard, Edit layout | ![edit layout](dashboard-edit-desktop.png) | |
| Dashboard with folded cards (#260): Radio, Modes, Networks, Services and System health folded to their header with summary pills; dark and light | ![folded cards, desktop, dark](dashboard-collapsed-desktop.png) ![folded cards, desktop, light](dashboard-collapsed-desktop-light.png) | ![Modes and Networks folded, phone](dashboard-collapsed-mobile.png) |
| Dashboard with folded cards, tablet: Modes folded beside Radio | ![folded Modes, tablet](dashboard-collapsed-tablet.png) | |
| Command palette (Ctrl+K) | ![palette](palette-desktop.png) | |
| System (demo prototype) | ![system prototype](prototype-system-desktop.png) | |
| Settings › Screen (demo prototype, #217) | ![screen settings prototype](prototype-settings-screen-desktop.png) | ![screen settings prototype on a phone](prototype-settings-screen-mobile.png) |
| First-run setup (demo prototype) | | ![setup prototype](prototype-setup-mobile.png) |

Captured in simulator mode with `examples/simulator.toml` or from the demo build, both with made-up data, so no personal data appears.
Comment on a screenshot in the PR that changed it, or open an issue that links it.
