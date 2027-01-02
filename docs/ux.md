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
| **Networks** | `/networks` | Each mode's links now (DMR network logins, the YSF reflector, each DMR slot's talkgroups, also signed out) and, signed in, the [link control](#link-control): link and unlink a YSF reflector or FCS room, switch a DMR talkgroup per slot, link and unlink an M17 reflector module (#704), the parrot test. Later P25/NXDN/D-Star providers and a station map. | #241 |
| **System** | `/system` | Services, logs, versions, host files, resources, modem. Signed in only (logs, restarts; decision 53). | #126, #28 |
| **Settings** | `/settings/<page>` | Station, Radio, Modes, Network logins (credentials; `/settings/networks`, named apart from the **Networks** section, #445), MQTT, Host files, Screen, Profiles, Advanced (TOML), Security, GPS, Account. Signed in only (decision 53). | #40, #125, #43, #217, #228 |
| Kiosk | `/simple` | Full screen, no navigation: the live caller, big, and the recent calls. For a 7" display ([Simple view](#simple-view)). | #36 |
| First-run setup | `/setup` | Four guided steps from the settings pages' own fields ([below](#first-run-setup)). Signed in only; the dashboard sends a signed-in user there once per tab when there is no config or one that parses but has mistakes (not one that doesn't parse: setup can't open it). Not in the navigation: reached that way and from System (*Run setup again*). | #127 |
| Sign-in | `/login?next=<page>` for an anonymous viewer (decision 53); any path while signed out with the anonymous view off | The sign-in page, or on first run the page that creates the admin account ([below](#signing-in)). After signing in, back to `next`. | #10, #228 |
| About | `/about`, `/about/attributions` | The large lockup, version and build facts with *Copy*, the update check, the project's links, and the third-party notices ([below](#about-page)). Not a section: reached from the sidebar tools, the phone status sheet and the palette. | #259 |

`/links` redirects to `/networks`, `/config` to `/settings`, and `/profiles`
to `/settings/profiles`. Profiles are configuration, so they live under
Settings instead of taking a top-level slot.

Release builds list and route only the built settings pages (#575): until
they are built, Profiles and Advanced (and the `/profiles` redirect) are in
the public demo only, as prototypes with the Prototype marker, and show
*Page not found* in a release. No page has a
line under its `h1` that lists what it shows (Activity, Networks, System;
the Logs page keeps one line, a privacy fact).

Every page sits in the same frame (#556): `main > *` sets the content width
and the side margins, and a page doesn't narrow or centre itself, so its `h1`
starts where every other page's does. The space under the `h1` is the
heading's own margin. A page that wants a readable line length caps its cards
(the Networks page's mode cards are at most 48rem, aligned to the start), not
the page. `e2e/page-frame.e2e.ts` holds Networks to System's frame on a
desktop and a phone.

### Settings sub-pages

Task-oriented, from #125. Each page shows only its own fields, validates as you type and shows what an apply will restart before you save.

| Sub-page | Fields | Restarts |
| --- | --- | --- |
| Station | *Identity* (callsign, DMR ID, description, web page), then *Position* (location, latitude and longitude in degrees, antenna height in metres), *Station identification* (CW ID), and *Callsign lookup links*: the station's *Default lookup site* (`[web] lookup`, #304; QRZ.com, HamQTH, RadioID.net, Off (no links)) for visitors and browsers that haven't picked their own. The DMR ID is typed only here (#622); its background is behind its (i). Under it (and under a network's own *Login ID* on Network logins), a warning while RadioID's database disagrees with the applied ID and callsign (#441): "RadioID lists 3100000 for N0CALL, not N0CLL. Check the callsign or ID; networks refuse a login that doesn't match." or "RadioID doesn't list 3100000. …"; it goes once the field or the callsign is edited, until the new config is applied and checked | Everything that announces the station; the lookup default restarts nothing |
| Radio | Modem port and type, RX/TX frequency, offsets, power, duplex | MMDVM-Host |
| Modes | One switch per mode the radio can run, with that mode's options beside it (DMR colour code, slots; YSF options); the rest named once under *Not on this radio* (#724) | The mode's services |
| Network logins | DMR networks (BrandMeister, TGIF, others) with masked, write-only passwords; DMR rewrite rules in a readable editor; YSF startup reflector picked from the host files | DMRGateway, YSFGateway |
| MQTT | Embedded or external broker, TLS | Every service |
| Host files | Sources, refresh interval, last refresh and freshness; a *Where the reflector lists come from* note that credits DVRef (CC BY 4.0, modified by FerroSpot) with links to DVRef and its [AUP](https://dvref.com/aup/), and links [dvHostFileGeneration](https://github.com/gx1400/dvHostFileGeneration) for running your own host-file source (#429, decisions 12–14; the runtime default source is unchanged) | None |
| Screen | The hotspot's own screen (`[display]`, decision 28/43), in plain words: *Screen type* (none, small OLED, Nextion touch screen), *OLED model* by size and chip (0.96″ SSD1306, 1.3″ SH1106; never MMDVM-Display's type numbers), *Brightness* (*0 keeps the screen's own.*), *Dark text on white*, *Upside down*, *Scroll the mode banner*, *Logo while idle* (its burn-in note behind the (i), #570); Nextion's port, speed, layout and backlight when that type is picked. Points to host preparation step 10 for an OLED (I2C bus, `i2c` group, `/dev/i2c-1`). Named *Screen* because *Display settings* is the browser's own sheet. Built on the settings editor (#348): *No screen* says MMDVM-Display stays off; a Nextion picks *Connected to* the modem's Nextion header or its own serial port (only then *Serial device* and *Speed*), *Screen layout* in words (G4KLX, ON7LDS, ON7LDS DIY; which one the WPSD screens need is behind the (i)), backlights in % with no range line (the hotspot refuses over 100 % at the field), and *Sleep when idle* (*0 never sleeps.*) for ON7LDS DIY only. Switching type never carries *Brightness* across (OLED contrast is not Nextion backlight %). The page shows no live screen status (System does). Screenshots: `settings-screen-none-desktop-light`, `settings-screen-oled-*`, `settings-screen-nextion-*`, `settings-screen-review-mobile-light`. Untested on hardware until tried on the rig-zero OLED | MMDVM-Display |
| Display | Not a settings page: how a browser shows things is not hotspot configuration (the hotspot's own screen is *Screen*, above). It is the [Display settings](#display-settings) sheet in the sidebar's foot, stored in that browser only (#178). UTC instead of local time is still open | None |
| Profiles | Later (#43) | Depends |
| Advanced | The raw TOML editor, with the same validation and preview | Depends |
| Security | *Show the dashboard without signing in* (`[auth] anonymous_view`, decision 53); where HTTPS is at, read-only (#100); later users, API keys and sign-in (#183, #204) | None |
| Account | The operator's own account (#701), listed last: *Change password* (current password, new password, new password again). Its own button, outside the draft; later the recovery code (#204) and users (#183) | None |

![Settings → Screen with an OLED](../img/screenshots/settings-screen-oled-desktop-light.png)
![Settings → Screen with a Nextion on the modem's header](../img/screenshots/settings-screen-nextion-desktop-dark.png)

### The settings editor (#40, decision 62)

Station, Radio, Modes, Network logins, MQTT, Host files and Screen are built (`web/src/settings/`). **Every settings page opens in the shell** (#429): on desktop the list stays at the side and the page fills the tile beside it, on a phone or tablet the list drills down to one page with a *Settings* back link, and focus moves to the page's heading on navigation. Security draws its own form (`web/src/pages/Security.tsx`, decision 53) in the tile; it saves on its own, so the draft's review bar doesn't show with it. Account (#701) does the same. Profiles and Advanced aren't built (Profiles #43; Advanced has no issue yet): a release build neither lists nor routes them, and the public demo keeps their clickable prototypes with the Prototype marker (decision 21, #575), drawn in the same tile. Every page then works the same way:

- **Generated from the schema.** `GET /api/v1/config/schema` (the Rust model's JSON Schema) says what each setting is: its type, range, choices, default, whether it is a secret, and which variant a table is (a serial or a `null` modem, the embedded or an external broker). `settings/pages.ts` only groups the settings by task and names them through the catalogue (`settings.*` in `en.json`), so a new setting or a changed range in `model.rs` reaches the form without a change in the web code. A setting the current variant doesn't have is left out by itself: no port for a `null` modem, no server fields for the embedded broker. Some fields show only while they apply, e.g. beacon timing for timed beacons. Choosing a variant keeps the settings both variants share, and going back to the saved variant brings its saved settings back.
- **No line under the page heading** (#569, decision 104). A page's summary shows only under its name in the Settings list and in the search (the command palette).
- **Help on demand** (#569, decision 104). A field or section in `pages.ts` has at most one static line (`help`, 100 characters) and may have background behind an (i) toggletip on its label line (`tip`, 240 characters); see [Help text and Toggletip](#component-conventions). With Display settings → *Help text: Detailed* the tip's text shows under the field instead, and there is no (i). `helpText.test.ts` checks the lengths on every page, with no allow-list: Station, Modes, Radio, Screen and GPS were converted in #570, Network logins, MQTT, Host files and Security in #571. A secret field has its (i) beside its label too (a DMR network's password: one line naming the network's own secret, the rest behind the (i)). A box whose empty value means the default (a host file's source, the MQTT topic prefix) says that default as its *Default:* line while empty, with nothing to reset. A DMR network's *rewrite rules are kept as they are* note shows only on a network that has some. On Host files, DVRef's credit stays in view word for word (decision 87); its terms and the generator link are behind the *Where the reflector lists come from* (i). Removing a range from the help never removes its check: a colour code over 15 gets the browser's message under the field at once ("Enter a number from 0 to 15.", from the schema's range). Screenshots: `settings-station-tip-keyboard-desktop-*` (opened from the keyboard), `settings-station-tip-tap-mobile-*` (tapped on a phone), `settings-station-detailed-desktop-*` (Help text: Detailed); for #570 `settings-radio-calibration-*` and `settings-radio-calibration-open-*` (*How to calibrate* closed and open), `settings-radio-bands-tip-*` (the band list behind *Band check*'s (i)), `settings-radio-port-tip-mobile-light` (the modem port's (i): `/dev/serial0` and moving Bluetooth off the UART, #738; the modem type reads *MMDVM modem (GPIO hat or USB)* in Setup and Settings → Radio alike), `settings-screen-oled-desktop-*`, `settings-gps-*`. Host files' *Download talkgroup names* has its (i) too (#615): what the names are for and when they download stay on the line, where a name shows and what happens when off go behind the (i); `settings-hostfiles-tip-desktop` (opened from the keyboard).
- **Fields.** Each field follows the form rules above, with these controls:
  - switches for on/off;
  - drop-downs whose choices are in words, with *Not set* for an optional one; a number the config stores as a code (the OLED model, the Nextion layout) is picked in words too, also in *Changed, was …*, *Default: …* and the review sheet, and a code the page has no words for shows *Not set*;
  - number fields that read what you type and say what is wrong (*Enter a number from 0 to 15.*); frequencies are typed in MHz and stored in Hz;
  - two boxes for DMR slots.

  Callsigns, IDs, hosts and paths are monospace and `translate="no"`.
- **What changed, and the default** (#337). Under its help, a changed field says *Changed, was N0CALL* with *Undo*. *Undo* on the modem type brings the saved modem table back too. A field whose value differs from the schema's default says *Default: 10 min* with *Reset to default*, which sets the default as one more change in the draft. Neither shows for secrets, nor for a network that isn't saved yet. Switches get no default line, because the switch is the reset. Settings whose default means "not given" (latitude, longitude and height at 0) opt out with `noDefault` in `pages.ts`. The two lines are in the field's description (`aria-describedby`). Each button's name carries the setting (*Undo Colour code*), and the buttons are 24 px tall, 44 px under a coarse pointer.
- **One draft for all pages.** Edits on Station and on Network logins are reviewed and applied together. Moving between settings pages keeps them and never asks, Security, GPS and the demo prototypes included (#337, decision 120). In the Settings list a page with edits shows **2 unsaved changes**, plain text with the changed-field edge: in place of its summary on a phone, as a second line under the name on desktop; the link is named *Modes, 2 unsaved changes*. An in-app move out of `/settings` with unsaved changes (sidebar, tab bar, palette, status bar links, *Sign out*) opens a small modal, **Unsaved changes**, whose only line is *2 changes on Station and Modes are not applied yet.* (*1 change on Station is not applied yet.*), with **Stay and review**, **Leave, keep the changes** and **Discard and leave**, in that order. Focus opens on *Stay and review* and stays in the dialog; *Stay and review*, Esc and the backdrop close it and change nothing, focus returning to where it was. *Leave, keep the changes* goes on with the draft intact (coming back to Settings shows it), *Discard and leave* drops it first. It doesn't ask while an apply runs or waits, nor when the draft has no changes. Reload and closing the tab ask through `beforeunload`. Back and Forward are #349's.
- **Checked as you type.** About 400 ms after the last change, the draft goes to `POST /config/validate`. Each diagnostic shows at the field its `path` names, in the hotspot's words plus its hint (#108). It shows once the field has been left, and at once for a mistake that was already in the saved config. A mistake on another page is listed under *Mistakes on other pages*, with a link to that page. A valid draft that differs from the saved config then goes to `POST /config/preview`.
- **Review bar.** A sticky bar at the foot of the page sums the draft up in a polite status line (#337, decision 114). When a restart takes a mode off the air it names the modes, not the programs: *3 changes · DMR and YSF go off the air*. A restart that cuts no mode reads *3 changes · restarts the message bus*, and without a restart *3 changes · nothing restarts*. Mistakes come first: *2 mistakes to fix before applying*. Below 600 px the line is the count alone (*3 changes*), because the sheet says the rest. It has *Discard changes* and *Review and apply*, which stays disabled until the draft is valid and changes something. On a phone (#349) the bar sits above the tab bar. Its two buttons share one row at half the width each when both labels fit (360 px and up at normal text size). Otherwise (320 px, larger text) they stack full width, *Discard changes* on top, in the same order as Tab. A label that is still too long wraps inside its button. The page keeps the bar's measured height free below the last field, and a field that takes focus scrolls clear of the bar (WCAG 2.4.11). A bar that would cover more than 40 % of the screen (very large text) stops sticking and waits at the foot of the page, so the field being edited stays in view. From 600 px up the buttons keep their own width beside the summary.
- **Discard with Undo** (#337). *Discard changes* is one click with no dialog. The bar then reads *3 changes discarded.* with one button, *Undo*, which takes focus and brings the whole draft back (focus returns to *Discard changes*). That bar has no timer: it stays until the next edit or until the operator leaves Settings. The count is the hotspot's once it has checked this draft, and the browser's own while a check runs or when the draft has mistakes. Text that isn't a value yet (*12a* in a number field) is not part of the draft, so *Undo* doesn't bring it back.
- **Waiting in the bar** (#337). Closing the review sheet (Esc, the backdrop, ×) while it waits for a call to end doesn't stop the wait. The bar's status line carries the waiting line, with *Stop waiting* and *Apply now instead* (neither one primary); focus lands on that line, not on a button. When the wait ends the same line gives the result: applied, the call still going after 10 minutes, or the mistakes the hotspot found. An edit made during the wait is not part of that apply, nor of *Apply now instead*: once the apply has landed the bar shows its result and counts the edit as a new change.
- **Review sheet.** It shows what changes, grouped by settings page in the Settings list's order: the page name as a heading with an *Edit* link (named *Edit Station*) that closes the sheet and opens that page at its heading, then plain rows (each setting by its page's name, `old → new`, a secret only as *Changed (hidden)*). *What restarts* puts the effect first (#337): *DMR and YSF go off the air for a few seconds while MMDVM-Host, DMRGateway and YSFGateway restart.*, or *The message bus restarts. Nothing goes off the air.* The modes are those that are on in the running config and carried by a program that restarts: MMDVM-Host carries every mode, a gateway its own, the screen and the broker none (`offAir` in `settings/words.ts`). While it waits for a call the sheet adds *You can close this. The wait continues in the bar.* When a call is on air on a mode those restarts would cut off (the preview's `busy`, #179), it warns *A call is on air on DMR. Applying now cuts it off.* and offers *Apply when the call ends* (primary) and *Apply now (interrupts the call)*. The first sends `PUT /api/v1/config?when=idle` and the sheet's status line says *Waiting for the call on DMR to end. Nothing is changed until then.*, with *Apply now instead* and *Stop waiting* (which aborts the request, so nothing is applied). The answer is announced in the same line: *Applied. Restarted DMRGateway.*, a service that didn't restart, the call still going after the server's 10 minutes, or the mistakes the hotspot found (shown at their fields).
- **Secrets are write-only.** A stored password shows *Saved (hidden)* and *Change*. *Change* opens an empty password field with *Show password* and *Keep the saved one*. Beside the label, a password field says where it stands: *Not set* (nothing stored), *Type the new one* (after *Change*), or *New, saved when you apply*. The same words are in the field's description. The placeholder the API sends (`********`, decision 36) goes back unchanged unless something is typed, so the hotspot keeps the stored value. A secret whose page names a *Remove* action (`secret.remove` in `pages.ts`: the BrandMeister API key, #508) also offers it beside *Change*, as the quieter button: it leaves the setting out of the draft, which clears it on apply; the label line then says *Removed when you apply* and *Keep the saved one* brings the placeholder back. Focus moves to the button that replaces the one pressed. Such a secret can also keep its help line for when there is a box to fill (`secret.boxHelp`): under a saved one the everyday view is the label, *Saved (hidden)* and the buttons. The review names a removed secret *Removed*, any other change *Changed (hidden)*. A typed secret is set on the box, never as its `value` attribute, so it is never in the page's markup; once applied, every secret in the page's copy of the config becomes the placeholder at once, before the hotspot's own copy is read back.
- **Comments survive.** Saving keeps the comments and layout of a hand-edited `ferrospot.toml` (#320).
- **Radio-scoped** (decision 32): the pages ask `configBase(useCurrentRadio())` for the API, so a hub changes that one function.
- **Extension point.** A section in `pages.ts` can name its own component (`render`), which gets the same props as the generic one: the Radio page's *Frequencies* (#172) and Network logins' *YSF reflector* (#353).
- **Radio → Frequencies (#172, decisions 40 and 79).** Its own component (`settings/radio/`), in the order an operator sets a hotspot up:
  - **Duplex** switch, with one line: *Separate receive and transmit frequencies. Needs a duplex board.* when on, *One frequency for receive and transmit.* when off. Off (simplex): one *Frequency* field, and the receive frequency follows it (the server's simplex rule). On: *Transmit frequency (TX)*, the *Offset* choice and *Receive frequency (RX)*. Switching duplex back on brings the saved receive frequency back when the transmit one is unchanged; otherwise nothing is made up.
  - Frequencies are typed in MHz (`438.65` or `438,65`) and shown with three decimals, more only when needed (`438.650`, `438.8125`; #344's rule). Help under each says which side a radio uses (*set your radio to receive on it*), and a line under the fields spells it out: *Your radio: receive on 433.650 MHz and transmit on 438.650 MHz (offset +5 MHz).*
  - **Offset**: *Standard for this band* or *Custom* (radio buttons). Standard shows what it would do (*+5 MHz on 70 cm: the hotspot listens on 438.650 MHz.*); choosing it fills the receive frequency, which then follows the transmit one and shows read-only. Where the plan has no single offset (all of Region 3, some segments), no region is set, or the pair would leave the band, Standard is disabled and the line says why in words. Custom keeps whatever receive frequency is typed. Choosing Custom on a file without `offset` leaves the key out, so it reviews as no change.
  - **ITU region**: *Region 1: Europe, Africa, the Middle East, northern Asia*, *Region 2: the Americas*, *Region 3: the rest of Asia and the Pacific*, or *Not set (no band check)* while a file has none. What the region decides is behind its (i), no line under it (#570).
  - **Band check**: one line says what it checks (*Both frequencies must be in an amateur band of ITU Region 2.*); the region's bands with their edges are behind the (i) on *Band check* (*The amateur bands of ITU Region 2: 2 m (144.000–148.000 MHz), …*), once the band plan has loaded (#570). A frequency outside the bands gets an error at its field that names the band edges, and a receive frequency in another band than transmit says so; the hotspot's `/validate` refuses the same, so *Review and apply* stays disabled. *Transmit outside the band plan…* opens a modal sheet: what the override does, a warning (icon and words) that the licensee alone is responsible and that out-of-band transmission may be illegal and interfere, and a checkbox *I hold a licence that allows these frequencies, …* that enables *Turn the band check off*. While `band_check = "override"` is in the draft or the file, a warn-tone *Band check off.* line stays on the page with *Turn the band check back on* (one click). Nothing changes on the hotspot until the review is applied; the review lists the change and the MMDVM-Host restart, and waits for a call like any apply.
  - **Nothing changes by itself.** The page writes to the draft only when the operator edits something, so an untouched page shows no review bar. The defaults stay `offset = "custom"` and `band_check = "enforce"`, so existing configs keep their frequencies.
  - The band plan comes from the hotspot (`GET /api/v1/config/band-plan`, built from `band_plan.rs`), loaded once per page; if it fails, the fields still work, a warn line says the page can't word the band check (the hotspot still checks), with *Try again*. There is no power or TX level setting in the schema, so the page has none.
- **Radio → Calibration (#438).** A generic section right under *Frequencies* (`pages.ts`), for the crystal's error, which shows as a high BER or no receive. Its intro is one line (*Corrects the radio's crystal. Most hotspots need 0.*); the procedure is said once, behind a *How to calibrate* disclosure (`HelpDetails`, closed with Help text: Brief, open with Detailed; #570): these aren't the duplex offset, change one value at a time, apply and make a test call (below 1 % BER is good), *try -100 first; if it gets worse, try +100*, then 25 to 50 Hz steps, what each field moves (a hotspot transmitting high needs a negative value; the two offsets are usually close), and that MMDVMCal or a frequency counter gives an exact figure. A serial modem gets *Receive offset (RX)* and *Transmit offset (TX)* (`modem.rx_offset_hz`, `modem.tx_offset_hz`, in Hz), with no line under them. The SX1255 shows its single *Frequency correction* (`modem.frequency_correction_hz`, both frequencies) instead, from its own variant; a null modem has nothing to calibrate, so the section is left out (`when` on the section). The browser checks the range (-10000 to 10000 Hz) from the schema; a number field that can be negative gets the full keyboard (`inputmode="text"`), because phone number pads have no minus key. A change reviews as an MMDVM-Host restart (m17-gateway on the SX1255) and waits for a call like any apply.
- **Mode sections follow the modes (#355).** A section that belongs to one mode says so in `pages.ts` (`mode: 'dmr'` on the DMR networks, `mode: 'ysf'` on the YSF reflector; D-Star, M17, P25 and NXDN sections do the same when they come) and shows only while that mode is on **in the draft**: switching YSF off in Modes takes the YSF section off Network logins at once, switching it on brings it back. Hiding never touches a value: the TOML keeps it, the section comes back as it was, and the review lists only the `enabled` change. Where a section is hidden, one muted line says *YSF settings appear when YSF is on in Modes.* with an *Open Modes* link. A page made only of mode sections (Network logins) leaves the settings list while none of its modes is on, except while it is open; opened from a bookmark, it shows the lines. A mistake in a hidden section isn't shown at a field; when the hotspot still refuses one (with a mode off it still checks what guards the file, such as control characters, #356), every page lists it under *Mistakes in modes that are off*, naming the mode (*YSF is off, but Startup reflector has a mistake the hotspot still refuses: …*) with *Open Modes*. The command palette lists pages, not sections, so it is unchanged.
- **Modes follows the radio (#724, #419).** Settings → Modes reads the snapshot's `capabilities` (`settings/modeSupport.ts`). A mode the radio can't run, and that is off, has **no section and no switch**: a switch that can never be turned on is noise, and a disabled control is skipped by Tab, so its reason is easy to miss. Each such mode is named once in **Not on this radio**, the last block on the page, one muted line per reason, starting with the modes it covers as a locale list: *DMR, YSF and D-Star: the SX1255 shield runs M17 only.*, *M17: only on the SX1255 shield for now.*, *YSF: not supported by this modem's firmware (MMDVM_HS_Hat-v1.4.17).* (the firmware's description as reported, `translate="no"`; without the parentheses when it isn't known). The block has no link or button, since nothing on the page changes it, and is absent when every mode can run. P25, NXDN and POCSAG are never mentioned. **On, but the radio can't run it** (an older config, or the radio was changed): the section and its switch stay, so it can be turned off, the mode's options are hidden, and under the switch a warning with the icon, tied to it with `aria-describedby`: *DMR is on, but this radio can't run it. Turn it off.* Turned off in the draft, the section stays until the change is applied or discarded. **Not known yet** (no snapshot, the modem hasn't reported, or a reason this build has no words for): the section shows with a working switch and the mode isn't in the block; the hotspot's own check refuses the switch if it must. When the answer arrives while the page is open, a section leaves only if its mode is off in the config and the draft, and never while one of its controls has focus.
- **YSF startup reflector (#353).** Network logins' *YSF reflector* section is its own component (`render`, `settings/ysf/`), loaded on a chunk of its own: a combobox (ARIA 1.2, `role="combobox"` with `aria-autocomplete="list"`, a `listbox` with `group`s) filled from the host files the hotspot parses (`GET /api/v1/hostfiles/ysf-reflectors`). The list opens on typing, ArrowDown/ArrowUp (Alt+ArrowDown opens without moving) or the chevron button (`tabindex=-1`, *Show reflectors*); arrows move the active option (`aria-activedescendant`, shown with the accent fill and a bar at its start, not colour alone), Enter picks it, Escape closes, and a second Escape puts the stored value back. Options: *None (stay unlinked)* while nothing is typed, *Use “…” as typed* when what is typed isn't listed, then *YSF reflectors* and *FCS rooms*, each with the name in monospace and its ID (the room's server) and description beside it. Typing filters by name, ID and description, with names and IDs that start with it first. At most 40 options per group are drawn, so ~4,000 entries stay quick on a phone; a polite status line says *12 matches* or *Showing 80 of 3,901 matches. Type more to narrow them.* It stores exactly what YSFGateway matches: `<country>-<name>` for a reflector, `FCS00290` for a room, nothing for *None*. Free text stays: what is typed is kept on Enter or when the field is left. Under the field: the chosen entry (*YSF reflector 32453 · Kansas City Wide*), or *Not in the host file. It is kept as typed …* (warn tone and icon) for a value the list doesn't have; the help; the hotspot's verdict; and the host file's state: *1,532 YSF reflectors and 3,001 FCS rooms, list updated 2 d ago.*, or, with *Open Host files*, *The reflector list is 45 days old …* (older than 30 days) or *The YSF reflector list (YSFHosts.json) isn't on the hotspot yet, so only FCS rooms are listed.* When the list doesn't load, typing still works and *Try again* asks again.
- **Network logins (#440).** The password help names the secret of the network the *Server* field points at, as typed in the draft (a heuristic: BrandMeister by `brandmeister` anywhere in the address, as the server's `is_brandmeister`; TGIF by `tgif` anywhere in it): BrandMeister asks for the *Hotspot Security* password from SelfCare (one per DMR ID), not the SelfCare login, and says that without Hotspot Security BrandMeister accepts its public default password, which anyone can use with the ID, so set one in SelfCare and enter it here (it doesn't say an empty field sends that default: the hotspot then writes no `Password=` line); TGIF asks for the *Hotspot Security Key*, not the account password or the Static TG API token; any other network keeps *The hotspot password from your network's self-care page.* Under the password, in the warn tone (a warning: the value is still taken and applied), for what is typed, never quoting it: a space at either end (any network); on BrandMeister, more than 20 characters, or characters other than letters and digits (BrandMeister's limit and advice). An enabled network with no password gets no warning here: the server refuses it (#457), and its error (*BM: enter your Hotspot Security password from BrandMeister SelfCare. DMRGateway can't start a network without one.*) shows under the same field as any other. A saved password can't be read back, so nothing is said about it until a new one is typed. These checks run in the field (`settings/networkLogin.ts`), not in the server's `warnings()`, because the Settings pages and the review don't show the hotspot's warnings yet and the help must follow the address while it is typed. Opened with `?network=<name>` (the Networks card's *Auth failed* link), the page scrolls that network's password into view and focuses it (its *Change* button, or the box), once per link.
- **BrandMeister API key (#508, decision 116; fs-ux's UI criteria on #508).** Directly under a BrandMeister network's password (`isBrandMeister(address)`, as the talkgroup choice), labelled *BrandMeister API key*, write-only like the password, with its (i) on the label line in every state: *FerroSpot sends the key only to BrandMeister's API, over HTTPS, and never shows it again. To stop a key working, revoke it in SelfCare.* **Not set:** *Not set*, an empty box (`type="password"` until *Show key*, monospace, `autocomplete="off"`, no spell check, `translate="no"`) and the help line, which carries the one thing to know before pasting: *Optional. From SelfCare → Profile Settings → API Keys. It opens your whole BrandMeister account.* (BrandMeister's own menu names, from its 2018 article, updated 2022; not translated). **Saved:** *Saved (hidden)*, **Change** and the quieter **Remove key**, no help line; on a phone the two buttons sit together under *Saved (hidden)*. **Change** opens the box with the help line and *Keep the saved one*; **Remove key** asks nothing, says *Removed when you apply* and leaves only *Keep the saved one*. Spaces and line breaks around a pasted key are dropped. The review says *BM: BrandMeister API key* · *Changed (hidden)* or *Removed*. A network that holds a key but whose *Server* is no longer BrandMeister keeps the field, as *Saved (hidden)* and **Remove key** only, until the removal is applied, so the server's *only a BrandMeister network takes an API key* error can be fixed. **The check line** is the only line under a saved, unchanged key, from `GET /api/v1/links` (`targets.api_key`), icon and words: `valid` *Accepted by BrandMeister.*, quiet (the help text's colour, not green); `refused` *BrandMeister refused this key. Change it, or make a new one in SelfCare.* and `unreachable` *BrandMeister's API can't be reached, so the key can't be checked right now.*, both in the warning style (not the error style: the hotspot is still on the air and nothing on the page is invalid); no report yet for this network, or `not_set` while a key is saved: *Not checked yet.* A saved key on a later BrandMeister network that is on, which the hotspot never uses: *Not used. FerroSpot uses the key of BM.* (the first one's name), shown without waiting for the links list. No line when no key is saved, while it is being changed or removed, when the draft has removed or renamed a network above or at it (until the apply), with DMR or the network off, or before the links list has answered once (a failed request isn't an answer). The line is in the description of the box and of both buttons. It adds no request to the page's first load: the page asks once it has settled, once after an apply (the line says *Not checked yet.* until that answer is in), and every 15 s only while it says *Not checked yet.*, for at most 2 minutes; an answer the page waited for is announced once (a polite status), what the page opens with is not. A link reaches the field with `?network=<name>&field=api_key` (`apiKeyPath`, by name as `?network=<name>&slot=<n>`; for #352's Networks card), which brings it to the middle of the view and focuses the box, or *Change* when a key is saved, once per link; `?focus=dmr.networks[<i>].api_key` works too but nothing links with it. Screenshots: `settings-networks-bm-key-*`, `settings-review-bm-key-mobile`.
- **Login ID per network (#622, decision 112).** The DMR ID is typed once, on Station; a DMR network takes only its **Hotspot suffix (ESSID)**, a native select after *Password*: *None*, *01* to *99* (no 00), then *Other login ID…*, with an (i) (*Two digits added to your DMR ID, so each hotspot and phone app logs in with an ID of its own. …*) and no static help. Under it, an `<output>` (polite) shows the login whole: *Logs in as 123456703* (*Logs in as 1234567* with *None*), following the draft's DMR ID and suffix without a Save, then an **Edit DMR ID** link (named *Edit DMR ID in Station settings*) to `/settings/station?focus=station.dmr_id`, which focuses the DMR ID and keeps the draft. A suffix writes `essid`; a stored `id` of the DMR ID plus 01–99 opens as that suffix and is replaced only when the suffix changes. *Other login ID…* shows a **Login ID** field (mono, numeric keyboard, its own (i)), starting from the login shown; any other stored `id` opens there unchanged, with at most one warning: *This login doesn't start with your DMR ID 1234567. Pick a suffix to use your DMR ID.*, or on BrandMeister *BrandMeister refuses suffix 00. …*; RadioID's warning (#441) shows only without one of these. Picking a suffix again hides the field, and *Other login ID…* before saving brings the stored value back. The review names one row, *BM: Login ID* · *765432101 → 123456703*. A 6-digit repeater ID offers only *None* and *Other login ID…*, with *A 6-digit repeater ID takes no suffix.* under the select; with no valid DMR ID in the draft the select is disabled on *None*, with *No DMR ID yet.* and **Set DMR ID**. Screenshots: `settings-networks-essid-mobile*`, `settings-networks-essid-tip-desktop`, `settings-networks-custom-login-mobile`, `settings-networks-repeater-mobile`, `settings-networks-no-dmrid-mobile`.
- **A 9-digit DMR ID (#490, decision 97, fs-ux's UI criteria on #490).** When the hotspot refuses a draft whose DMR ID is a BrandMeister login (`123456701`) and proposes a fix, a warn-framed `fieldset` sits under the DMR ID's error on Station: the legend *The DMR ID you entered is 123456701: 9 digits.*, the on-air line (*Choosing a fix changes the DMR ID your hotspot sends on air and the ID it logs in to BM with.*, warn icon), a *Suggested split* table (*Setting* · *You entered* · *Suggested*; rows *DMR ID (Station, sent on air)* and *Login ID (BM)*, IDs mono and untranslated), *1234567 is your DMR ID; 01 is this hotspot's suffix (ESSID).*, then one radio group: **Keep my current IDs** (checked first; *Nothing is saved with 123456701. Enter a 6- or 7-digit DMR ID to apply your changes.*) and **Use the suggested IDs** (*DMR ID 1234567, login ID 123456701.*). Nothing is sent with the fix until *Use* is chosen: the draft is then checked and previewed with `?fix=dmr_id`, the field's error goes, the review lists the network's login, and *Apply* sends `?fix=dmr_id`; the result line starts *DMR ID set to 1234567; BM login ID set to 123456701.* Choosing *Keep*, or an edit that changes the proposed fix, sends nothing with it and the mistake stays. Below 480 px each table row stacks, every value with its visible column name. The block takes a `backup` wording (*The backup's DMR ID ([General] Id) is …*, *In the backup*, and *DMR ID {current} and login ID {currentLogin} stay as they are. The backup's … isn't imported.*) for the import preview (#501). Screenshots: `settings-station-dmrfix-*`, `settings-review-dmrfix-desktop`, `settings-dmrfix-applied-mobile`.
- **Talkgroups per slot (#510, decision 107).** A BrandMeister network (by its address, as above) has one radio group per slot the hotspot carries (duplex: slot 1, then slot 2; simplex: slot 2), legend *Slot {n} talkgroups*: **Radio only** (*Pick talkgroups by keying up on your radio.*) or **Radio and web** (*Also set them on the Networks page. Your radio hears the chosen talkgroup on TG 9.*), each hint tied to its radio with `aria-describedby`. *Radio and web* has an (i) toggletip after its label, outside it (inline with Help text *Detailed*), for the downlink (decision 107): *Key TG 9 to talk on the talkgroup chosen on the Networks page. Keying any other talkgroup on your radio makes it the chosen one too. Either way, its calls come back on TG 9, not under their own number: put TG 9 in this slot's RX group list, or a channel that only receives that talkgroup stays silent. Other talkgroups, such as statics, keep their own number.* With a second DMR network, the preset takes that slot's calls from the other network's rules and pass-all (decision 107); FerroSpot doesn't warn about it yet (#607). *Radio and web* writes the preset `TGDynRewrite` rule and keeps the slot in *Send all talkgroup calls from*; *Radio only* removes only the preset rule. A slot with any other rule shows a third radio, **Custom rule**, checked and focusable but changing nothing (*This slot has its own talkgroup rule. FerroSpot keeps it as it is; change it in the raw config.*); the other two are disabled and described by that hint too. Once under the groups: *Saving restarts the DMR gateway when no call is on air. Radio and web changes what this slot carries over the air.* The review names the change per slot (*BM: Slot 2 talkgroups* · *Radio only → Radio and web*). Opened with `?network=<name>&slot=<n>` (the Networks card's *Change in Settings*, #509), the page focuses that slot's checked radio.
- **Host files as rows (#740 part B1).** The page is one row per host file the image uses, in a fixed order whether its mode is on or off (`settings/hostfiles/rows.ts`): *DMR IDs*, *Talkgroup names*, *YSF reflectors*, *FCS rooms*, *D-Star DExtra*, *DCS*, *DPlus*, *XLX*, *M17 reflectors*, *P25 reflectors*, *NXDN reflectors*. Every row starts closed: its name, then quiet text about the list from the System report, plain words with ` · ` between them and each part only when known (*312,407 entries · checked 3 h ago*; *dated* for a list that came with FerroSpot); no chips and no colour for a healthy list. The header is a heading (`h2`) holding one button (`aria-expanded`, `aria-controls`, a decorative chevron), the whole line the target: 44 px tall on touch screens and below 600 px, 32 px with a mouse, so the closed page is shorter than the two sections it replaces on a desktop. Its accessible name is the line as shown (*DMR IDs, 312,407 entries · checked 3 h ago*). A row opens and closes at once, with no animation, and holds what can be set for that list: the download switch with its help and (i), then where it downloads from, as before. A row with unapplied changes says so on its header with the settings list's marker (*1 unsaved change*). A row whose list has nothing to set yet has no button, no disabled control and no "coming soon": only the heading, which isn't a target and so keeps its own height on a phone (32 px for a name alone). A mistake in a row's fields is never hidden: the row opens by itself when one newly appears (the hotspot's finding, or the browser's own for text that isn't a value yet), even after it was closed by hand, and a row closed while it still has one says so on its header with the error icon and words (*1 mistake*), which are part of the button's name (*Talkgroup names, 1 unsaved change, 1 mistake*). A row closes only by hand, so it doesn't shut under someone who has just fixed its field; once opened, its fields stay on the page (`hidden` while closed), so a field that was left still shows its mistake when the row opens again. The row's count of unapplied changes comes from the same source as the settings list's (`unsavedPaths`). A row also opens when a link newly names it, again even after a close by hand: `/settings/hostfiles#<list>` (`#dmr-ids`, `#talkgroups`, `#ysf`, `#fcs`, `#dextra`, `#dcs`, `#dplus`, `#xlx`, `#m17`, `#p25`, `#nxdn`) scrolls the row clear of the status bar and focuses its header (the heading of a row with nothing to open). Which rows are open isn't remembered. On a phone the name has the first line and the text the second. *Where the reflector lists come from* stays last. Sources are #741. Screenshots: `settings-hostfiles-desktop`, `-dark-desktop`, `-open-desktop`, `-tip-desktop`, `-mistake-desktop`, `-mobile`, `-open-mobile`.
- **Your own entries (#740 part B2).** A row whose list takes entries of your own (`own` in `rows.ts`; M17 reflectors first) ends with one text box, *Your own entries*: the lines of `[hostfiles.own]`, in the host file's own format, part of the settings draft like any field (no Save in the row). Its accessible name includes the list (*Your own entries M17 reflectors*). It is monospace with `wrap="off"`, so a long line scrolls inside the box and never the page; no spell check, capitals or autocorrect; left to right in every language; 16 px text; 3 lines tall when empty, growing with its text to 12 (4 on a short screen, below 1024 px wide and at most 500 px tall), then scrolling inside. There is no placeholder and no empty-state text. Under it is the one help line with the format and an example in `<code>` (*One per line: name, address, port. E.g. `M17-ABC m17.example.org 17000`*); the rest is behind the label's (i). The row's header counts the entries in the draft, notes and empty lines left out (*2 of your own*). **Errors by line:** the hotspot checks the draft a moment after the last keystroke and answers with the line and the kind of each mistake (`list_line`), which the page words itself (`hostfiles/own.ts`), never showing the hotspot's English, a pattern or a parser message. **The browser checks first (#740 part B2b):** `checkLines` applies the hotspot's rules for a line (`own_hosts.rs`: the fields, the name, the address, the port, a repeated name, the length) to the text as it is now, so a mistake shows without the round trip, and also when the hotspot can't be asked. The line being typed in is left alone until the typing pauses for half a second or the box is left; every other line is checked at once, so a line added above a mistake moves its *Line n* with it, and no error button selects a line that has since moved. Once the hotspot has answered about this text its findings replace the browser's (its answer is the truth, also where the two differ). A mistake only the browser has found so far still holds *Review and apply* back, while the page is open. A line with a hidden control character (pasted text) says so (*Line n: has a hidden character that can't be used. Delete the line and type it again.*), not *too long*, though the hotspot reports both as one kind. They are a list under the help line in line order, each with the error icon and starting *Line n:*, at most 5, then *and n more lines*. Each is a button that puts the focus in the box with that line selected and in view, in place of a line-number gutter. While a line is wrong the box has `aria-invalid` and is described by the help line and the list; the header says *n lines need fixing* with the warning icon, open or closed, and the row opens by itself as for any mistake; *Review and apply* is disabled as for any invalid field. A polite live region says the count once per check (*2 lines need fixing*, *No problems*), never per keystroke; when the hotspot's check fails it says only the browser's count of mistakes, never *No problems*. Tab order in the row: the (i), the box (Tab leaves it), the error buttons. **In *Review changes* (#740 part B3):** the box is one row under *Host files*, named by its list (*M17 reflectors: Your own entries*), with the lines the apply adds and then the lines it takes away, one under the other and each said in words (*Added: `M17-NEW 192.0.2.9 17000`*, *Removed: …*), the line itself in `<code>`, left to right and never translated; a note is a line too, and a changed line is one removed and one added. Empty lines and the spaces at a line's ends don't count; at most 10 lines are listed, then *and n more lines*; a box whose lines are only reordered or respaced says *The same lines, in another order or with other spacing.* The lines come from the saved config and the draft (`ownLines` in `settings/words.ts`), because the preview cuts a long value short. *What restarts* is the hotspot's own answer, in the existing words: on a hotspot that runs M17 (M17 on, on an SX1255), *M17 goes off the air for a few seconds while m17-gateway restarts.*, and the apply waits for a call on M17 like any other; where M17 doesn't run, the hotspot writes no list for m17-gateway, so *Nothing restarts; the change takes effect at once.*, as it also says when only notes changed. Leaving Settings with the box changed asks like any unsaved change (*1 change on Host files is not applied yet.*). Not built yet: where focus goes after the hotspot refuses an Apply (criterion 19, asked on #740), and the boxes of the other lists. Screenshots: `settings-hostfiles-own-desktop`, `-own-dark-desktop`, `-own-errors-desktop`, `-own-errors-mobile`, `-own-short-844x390`, `-own-tip-desktop`, `settings-review-hostfiles-desktop`.
- **HTTPS (#100, fs-ux's UI criteria).** Security's second section reads `GET /api/v1/https` and starts with one state line, an icon and words (never colour alone, no pill or padlock): **Off.** *The dashboard is served over plain HTTP.*; **Starting…** (the icon pulses only without reduced motion); **On, port 8443.** with *Own certificate files.* or *Self-signed certificate.*; **On, with a problem.** *Still serving the certificate it had.* in the warn tone; **Not serving.** in the error tone. The degraded rule: serving *with* a `last_error` is never shown as plain On, because #227 keeps the old pair when renewed files are bad. Under a degraded or not-serving state come the problem, its next step (each on its own line, from `settings.https.problem.<code>`, falling back to the server's English for an unknown code) and *Since 14:02*. While On over plain HTTP, *Open over HTTPS* goes to the same path on the HTTPS port, at the page's host when the certificate names it, else its first DNS name, and isn't shown when no name fits. Off shows only the state line. The certificate details and editing come in later parts.
- **Not built:** Profiles and Advanced have no real form. Release builds neither list nor route them (their paths show *Page not found*); the demo lists them and opens each in the shell's tile as a prototype with the Prototype marker (#429, #575). Also not built: a readable editor for the DMR rewrite rules (they are kept as they are, and the page says so), host-file freshness (System, #126), and the Advanced raw TOML editor.
- **Demo:** `demo/config.ts` answers the config API in the tab, as the server words it. It runs a few of the server's checks, a preview against the applied config with the server's restart rules, and `?when=idle` that waits for the scenario's call to end.

### First-run setup

`/setup` (#127 part B), signed in only. **Station setup**: four steps, each
built from the [settings pages'](#settings-sub-pages) own sections and fields
(no field of its own), on the same editor, checks and apply as Settings:

1. **Station**: *Identity* and *Position* from Station.
2. **Modem**: Radio's modem and frequency sections. Probing the modem and the
   offsets come in part C.
3. **Modes and networks**: DMR and System Fusion from Modes, then the DMR and
   YSF network logins. A note says passwords stay on this page only.
4. **Review and apply**: the Settings review (what changes, what restarts,
   *Apply* or *Apply when idle*), applied all at once through validate then
   apply; nothing is half-applied. A page's *Edit* opens its settings
   page. With mistakes, no *Apply*: a list, each with *Fix on <step>* (or
   *Fix in Settings* for a setting no step shows), also after a refused
   apply. Once the apply succeeds, the end of setup: the result, then
   [*Program your radio*](#program-your-radio) (the Radio card's button and
   sheet, once the hotspot has reported its frequencies; #439) and *Done*,
   which opens the dashboard.

- **Stepper:** a numbered list of the four steps as buttons, any of them
  reachable at any time; the current one is bold with a filled number and
  `aria-current="step"`, so colour never carries it. A step with mistakes
  says *1 mistake* in words. Under it *Step 2 of 4*, the step's `h2` and a
  line on what it is for. *Back* and *Next: Modem* at the bottom (no *Next*
  on the review). On each move the focus goes to the step's heading.
- **Mistakes go back to their step:** a refused apply, or *Fix on Station*,
  opens the step with a box (`role="alert"`) listing its mistakes; each
  field also names its own (`aria-describedby`), as in Settings.
- **Progress is kept** on the hotspot (`/api/v1/setup/draft`, decision 96)
  a second after each change and on each move (one write per move), so a
  reload or another device carries on at the same step with what was typed.
  Passwords are not kept: the page sends the progress without them (a saved
  one's placeholder aside) and the hotspot drops any it gets; after a reload
  the network step says so and shows a typed one as *Not set*, to type again
  (a saved one stays *Saved (hidden)*). A failed save
  says so under the step; the setup goes on. Saves go one at a time and
  only the newest waiting is sent, so an older one never lands last. The
  progress is dropped when the apply succeeds, after any save still on its
  way, and by *Run setup again*. The hotspot also drops it after any
  successful apply, from Settings or any other client (decision 96), so an
  old one can't come back when setup opens by itself.
- **The way in:** with no config, or one that parses but has mistakes (setup
  opens it and lists them), a signed-in user opening
  the dashboard is sent to `/setup`, once per browser tab
  (`sessionStorage`), so *Dashboard* in the navigation still works; back
  there, the [first-start card](#first-start)'s *Set up your station* opens
  `/setup`. A file that doesn't parse (a TOML mistake such as a `[table`
  without its `]`, an unknown key or a value of the wrong type) isn't sent:
  setup can't open it, and the dashboard's Configuration row says the line
  and column. A viewer is never sent, and sees the first-start card's viewer
  text instead. System's *Station setup* card has *Run setup again*.
- **Not yet** (#127 parts C to E): probing the modem, network checks and help,
  the parrot test and the verdict.
- Screenshots: `station-setup-<step>-<desktop|mobile>-<light|dark>.png`,
  `station-setup-mistake-*` (a mistake sent back to Station) and
  `station-setup-applied-*` (the end, after the apply).

### System sections

`/system` (#126), signed in only (decision 53), with no line under the `h1` (#575). Built: one card per section, in this order, two columns where there is room and one on a phone (no tabs: the cards are short, and one scroll shows the whole box). Each card has its own loading and error state (the plain-language request errors, with *System → Logs* as a link, then *Try again*, which asks the hotspot again at once; #552). A request that gets no answer fails with the request timeout, so a card never stays on *Loading…*. Data: `GET /api/v1/system` (every 5 s while the page is visible), `/api/v1/about` (shared with the About page) and the live feed. Screenshots: `system-desktop`, `system-mobile`.

1. **Services**: each managed service's run state (the same chips and words as the dashboard's Services card, #115/#122), uptime, how its last process ended (*Last ended: stopped by SIGTERM*, *exited with code 1*; nothing for a clean exit), *Restarted N times since FerroSpot started* (counted by the server's 5 s look at the status files), and a *<program> log* link that opens System → Logs filtered to it. A program that keeps stopping (the shared back-off has reached 30 s, #742) reads *Keeps stopping* with *Next try at {time}* first in the facts; a shorter back-off, as after one crash, still reads *Restarting*. m17-gateway waiting for a reflector its list doesn't have reads *Waiting for a reflector* and names it. *Restart* through the restart-when-idle gate (#323) follows in its own PR. The card's foot is one more row, *Open the logs*, to the [Logs page](#logs-page) (#28); there is no Logs card of its own (#575).
2. **Versions**: FerroSpot's version and short commit (*0.1.0-dev.42 (fbe8c29)*, as on the About page), the image tag and platform, when it was built, and each G4KLX program's pinned commit (*Not recorded* when the build didn't say), with a link to the [About page](#about-page) for the update check and *Copy*.
3. **Host files**: DMR IDs and talkgroup names (downloaded: *From radioid.net*, entries, *checked 3 h ago*) and the YSF reflectors and FCS rooms (*Comes with FerroSpot*, entries, *dated 4 d ago*). State chip in words: *Current*, *Included*, *Out of date* (DMR IDs not confirmed for 3 days, talkgroups for 14), *Download failed*, *Not downloaded yet*, *Missing*. *Update now* within the updaters' backoff (decision 12) follows in its own PR.
4. **Resources**: FerroSpot's memory as a meter against the 40 MiB budget, its CPU in % of one core (between two reads; since the start on the first) against the Zero 2 W idle budget of 5 %, free space on `/data` as a meter, open files and uptime. That the budgets are for a Pi Zero 2 W with the whole container under 128 MiB (decision 22) is behind the (i) on the card's heading, a line under it with Help text: Detailed (#575). Each meter has the figures beside it in words, so nothing depends on the bar.
5. **Modem**: the modem chip (*Open*, *Closed*, with the problem and *System → Logs*), then what MMDVM-Host reported: firmware, TCXO (read from the firmware description), protocol version, processor, port and speed, supported modes, overflow counts. Read-only; calibration and flashing are #14.
6. **Station setup**: *Run setup again* opens the [first-run setup](#first-run-setup) from the settings in use (`/setup?again`), read again, dropping any saved progress and any change not applied.
7. Later, as placeholders: Backup and restore (#12), Sign-in (#10), Updates.

### Logs page

`/system/logs` (#28, decision 69), signed in only (decision 53): every
service's log, live, from the typed stream's `log` topic. The hotspot keeps
the last 300 lines of MMDVM-Host, DMRGateway, YSFGateway, MMDVM-Display,
Mosquitto and FerroSpot each, in memory, and masks anything credential-like
before it keeps a line (decision 64). So the page, a copy and a download
can't show one. That privacy fact is the only line under the `h1`; what
the hotspot keeps and what a copy holds is behind the (i) next to
*Download* (a line under the log with Help text: Detailed, #575).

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
  - On a phone a row is compact (#557): the time, service and level start
    it and the message follows on the same line. The row wraps to two lines
    and is cut with an ellipsis after that, about 48 px a row, so twice as
    many lines fit as before. A screen reader, Copy and Download get the whole
    line.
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
| ≥ 1024 px | **Left sidebar**, 220 px, icon and label for each section. Collapses to a 64 px icon rail (choice saved per device). Settings sits at the bottom, apart from the operating sections. Under it the foot has three word rows, *Display settings* (sliders icon), *About* (info icon) and *Sign out*, then one row of two icon buttons: *Appearance* at the inline start, *Collapse sidebar* at the inline end (#130; six equal rows gave two rarely used toggles the weight of navigation). The brand row at the top is as tall as the status bar and has its bottom edge, so one line runs the full window width under the bar. |
| 600–1023 px | **Icon rail** (64 px), labels as tooltips. The Appearance button sits under *Sign out*; the rail has no Collapse button. The collapsed sidebar stacks the two, one per row. When its items are taller than the screen (a phone held sideways), the rail scrolls by itself, still 64 px wide and without a scroll bar, so *Settings*, *Display settings*, *About*, *Sign out* and *Appearance* stay in reach; only then, as a rail that scrolls clips the tooltips beside it (#713). |
| < 600 px | **Bottom tab bar** with the five sections, icon above a short label, 48 px or more per target. The current tab has the accent colour and a 2 px accent bar, 24 px wide, on its top edge, so the place doesn't rest on colour alone (#130); the bar is a border, which forced colours keep, and it never animates. The sidebar is not shown. |

Bottom tabs switch sections; on the dashboard, a horizontal swipe switches
dashboard pages only (see [Small screens](#small-screens-curate-then-page)).

- **Command palette** (Ctrl/Cmd+K, plus a search button in the status bar):
  jump to any section or settings page and find a callsign in the activity.
  The button's name is *Search, Ctrl K*, the words it shows, so a
  speech-input user can say what they see (WCAG 2.5.3, #155); the shortcut
  is announced through `aria-keyshortcuts`.
  Actions that aren't built (link a reflector, restart a service) are only
  in the demo, listed as *Coming soon* and disabled; a release build offers
  no entry for an action or page it doesn't have (#575). *Sign out* is an action there too, so
  phones (no sidebar tools) can sign out. *About FerroSpot* is a *Go to*
  entry (it also matches version, update, licence, attributions, credits).
  *Network logins* still matches its old name, *networks*, listed after
  the *Networks* section (#445).
- **The foot's icon buttons** (#130): 36 px with a mouse, 44 px on touch,
  in the Tab order after *Sign out* (Appearance, then Collapse). Each one's
  accessible name is also its tooltip, shown on hover and on keyboard focus,
  with no gap to cross between the button and the tip. Escape, while the
  button is focused or hovered, hides the tooltip until the pointer or the
  focus leaves (WCAG 1.4.13). The Appearance button cycles Auto → Light →
  Dark and is named by the current value, *Appearance: Auto* (monitor, sun
  or moon icon). The
  setting is *Appearance* and its first choice *Auto* on every screen, never
  *Theme* or *System*: *Theme: System* read as part of the System section.
  *Collapse sidebar* is a toggle (`aria-pressed`).
- **Phone status sheet** (the health pill): the Appearance button (a word
  button there, *Appearance: Auto*), *Display settings* and *About* sit at
  its foot, as the sidebar tools do on wider screens.
- Settings has its own second-level list (a left column on desktop, a list
  page on phones), the same split Home Assistant uses.
- On phones, pages with several sections use **segmented tabs** between them
  (System: Services | Logs | Versions | Host files | Resources | Modem)
  instead of one long scroll. Settings stays a list that drills down.
- Keyboard: every target is reachable by Tab; `aria-current` marks the
  section; after navigation, focus moves to the page heading (as now).

### Scrolling (decision 76, #375)

Who scrolls the page depends on the device class (`deviceClass.ts`), so a
phone's own **pull-to-refresh** works: Chrome on Android and Safari on iOS
start it only from an overscroll of the document at its top.

| Width | Scroller | Bars |
|---|---|---|
| < 1024 px (phone, tablet) | **The document.** `body` has its natural height (at least the viewport), no `overflow: hidden`. | Status bar `position: sticky` at the top (safe-area inset kept); the phone tab bar `position: fixed` at the bottom (safe-area inset), with its room kept free at the end of the app, so the page's last line is never under it; the tablet rail sticky beside the page, one viewport tall. The connection banner sticks under the status bar. |
| ≥ 1024 px (desktop) | `<main>`, as before: the app fills the viewport and the bars never move. There is no pull-to-refresh on a desktop. | In the layout. |

- **Dashboard** on phones and tablets: one viewport tall (`body` is
  `100dvh` while it is shown, and the dashboard is never taller than
  `100dvh` less the status bar, main's padding and, on a phone, the tab bar
  `--tabbar-h`, safe-area insets included: decision 81), so the pager's
  pages fit between the status bar and the tab bar or the screen's bottom
  edge, the document has nothing to scroll, and a downward pull at its top
  reaches the browser. Sideways
  swipes still turn the pages (`overscroll-behavior-x: contain` on the
  track only), with the margins kept for the browser's back-swipe. Not in
  the short class (#713, see [Small screens](#small-screens-curate-then-page)):
  there the document scrolls the page shown, and the pull reaches the
  browser from the document's top.
- **Tiles scroll within the tile (decision 90, #459):** on the pager every
  card is bounded (its packed height plus the room free at the foot of its
  column, at most the page), and content that outgrows it (the Satellite
  list, System health's rows, a card opened from its fold) scrolls in the
  tile's body under its fixed header, never sideways, so a swipe on a card
  still turns the page. A table that scrolls sideways in its own region
  (the Satellite list) scrolls down there too, at most the room the body
  shows, with its column headings sticky. A body that scrolls is a region
  named "*Card*, more to scroll" with `tabindex=0` (arrow keys, Page Down,
  End), only while it overflows; it contains its vertical overscroll only
  then, so a pull at the top of a list never refreshes by accident while a
  pull anywhere else still does; and a fade at its foot says there is more
  (a plain line with `prefers-reduced-motion` and in forced colours). Once
  the pager has been touched, growth never repacks: no card changes page
  while it is looked at (`tile-scroll.e2e.ts`).
- **Nothing between the page and the document** sets
  `overscroll-behavior-y` or a `touch-action` that stops a vertical pan;
  `touch-action: none` is set only on the desktop grid's move and resize
  handles in edit mode (#426), so a finger on a handle drags the card and
  anywhere else scrolls the page. The
  exceptions keep a nested scroll that is essential and contain it, so a
  pull inside them never refreshes: sheets and the palette (the backdrop,
  the sheet body and the palette list), the Logs viewer (it follows the
  newest line), the YSF reflector picker and, while it scrolls, a
  dashboard tile's body on the pager (decision 90).
- **Sheets and the palette** hold the page still while open
  (`html:has(.overlay) { overflow: hidden }`): the document keeps its
  position underneath and comes back as it was.
- **Activity's windowed list** follows the document on phones and tablets
  (`pageScroller`), so the list scrolls with the page and a pull at its top
  refreshes; on a desktop it follows `<main>`.
- **Navigation** starts the new page at its top (the document, and `<main>`
  on a desktop); Back restores the browser's own position. Focus and in-page
  jumps stop clear of the sticky bars (`scroll-margin` on the page's
  controls, WCAG 2.4.11; not the document's `scroll-padding`, which moved
  the page whenever a control in a sticky bar took focus). The skip link
  and `main:focus` are unchanged.
- The duck reads `<main>`'s visible rect and its hit test rejects spots under
  the sticky bars; it leaves when the page scrolls. The status bar's fold
  (#324) measures the bar's width only, which the scroll model doesn't change.
- The tab bar is fixed rather than sticky so the page scrolls on its own
  layer under it: a link passing under the bar is never counted as a
  cramped target beside the tabs (axe `target-size`). A small link half
  under the sticky status bar while scrolled can still be; at rest nothing
  is under either bar.
- **Never wider than the screen (#787).** On a phone, anything past the
  right edge, even for one frame, makes the browser widen the layout
  viewport, and with it its height: the fixed tab bar then sits below the
  screen and the page has to be scrolled to reach it. So `html` and `body`
  clip sideways overflow (`overflow-x: clip`, both: on `body` alone the value
  goes to the viewport, which Chrome widens anyway), the tabs share the
  screen's width (at large text a label ends in an ellipsis and stays the
  link's name), and status bar controls the fold can't fit (large text,
  #523) scroll inside the bar, its focus ring drawn inside. That scroll is
  only below the full bar (1280 px): a box that scrolls sideways also clips
  vertically, which would cut off the healthy chip's list. Because the page
  clips, everything in it must fit instead: the pager's dots narrow to
  24 px and then scroll inside their row (the shown page's dot kept in
  view), so Previous and Next stay on screen, and the Networks page's label
  column gives way to its pill and search field. Checked at 390 × 844 and
  360 × 800 with 100, 150 and 200 % text, signed in and out, on every tab,
  including that no control in the page lies past an edge
  (`tabbar.e2e.ts`), and the chip's list at 1440 × 900 (`statusbar.e2e.ts`).
- The pull gesture itself is browser chrome: the e2e suite (`scroll.e2e.ts`)
  checks the scroller, the sticky bars, the pager swipe and that a touch drag
  at the top is not cancelled, but a real phone confirms the refresh.

### Add to Home Screen (#713)

`web/public/manifest.webmanifest` makes a home-screen FerroSpot open
`standalone`, without the browser bar (about 80 px back on a landscape
phone). Not `fullscreen`: a dashboard keeps the phone's status bar and its
clock.

- **No service worker, no offline page and no install button or banner,**
  so nothing is cached beyond the usual HTTP rules: the manifest and its
  icons are unhashed `web/public` files, served `no-cache` like the favicon.
  Like every file outside `/api` they load without a session, also with the
  anonymous view off (a browser fetches the manifest without the cookie). A
  hotspot that can't be reached shows the browser's own error, not stale
  data. No `orientation`: both work (WCAG 1.3.4).
- **It works under a base path:** `start_url`, `scope` and the icon paths
  are relative, so they resolve against the manifest's own URL, and the
  server rebases its `<link rel="manifest">` like every root path in
  `index.html`.
- **Colours come from the tokens** (decision 103): `theme_color` and
  `background_color` are the dark `--page`, never the brand rust.
  `index.html` has a `theme-color` meta for each `prefers-color-scheme`, the
  light and the dark `--page`; it follows the system setting, not the theme
  chosen in the app. A manifest can't read CSS, so `manifest.test.ts` holds
  the literals to `tokens.css`. The icons are
  the rust app icon from `img/brand/png/` (`icon-192`, `icon-512` and the
  maskable `icon-maskable-512`, its mark inside the 80 % safe zone).
- **Android needs a secure context:** Chrome installs a `standalone` app
  only from HTTPS (or localhost). A hotspot on plain `http://<address>` gets
  a shortcut that opens with the browser bar; the optional HTTPS listener
  (decision 24) fixes that. iOS Safari honours `standalone` over plain HTTP.
- The name is "FerroSpot" in every language, and the one-line description
  is English: the manifest is a static file, not translated.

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
  prototype): two sections, **Sign-in** and **HTTPS** (#100), each under
  its own heading and loading on its own (a failed read shows its error
  with *Try again* only in its section). Sign-in has one checkbox, *Show the dashboard without signing in*, with what
  on and off mean and the TOML setting it writes, and *Save* (enabled once
  changed). The result shows below in plain words (*Saved. Every page now
  needs a sign-in.*); errors from the server (no config yet, a config that
  isn't TOML) are shown as sent. HTTPS is read-only for now (see the
  settings editor's *HTTPS* entry).
- **Settings → Account** (`/settings/account`, #701, `web/src/pages/Account.tsx`):
  the `h2` *Change password*, *Signed in as admin.* (the name in mono),
  then *Current password*, *New password* and *New password again*, one
  column of at most 28rem, with `autocomplete` `current-password` /
  `new-password` and a hidden, read-only `username` input for password
  managers; paste works and there is no `maxlength`. The rules (*At least
  12 characters. Up to 256 bytes, which is fewer characters in some
  scripts. No tabs or line breaks. A password manager's long random
  password is best.*) are behind New password's (i), or under it with
  *Help text: Detailed*. A field is checked when it is left, then live:
  too short (*The password must be at least 12 characters long.*), over
  256 bytes (*This password is too long for the hotspot. Use one of up to
  64 characters.*), a control character (*Remove tabs, line breaks and
  other control characters.*), the repeat (*The two passwords are not the
  same.*); sent with a mistake, nothing goes to the hotspot and focus
  moves to the first one. A wrong current password (the server's `403`
  with `wrong_password`, not a `401`, so the page stays signed in) empties
  that field and focuses it: *That isn't your current password. Check it,
  then try again.* A refused rule shows the server's words at New
  password and focuses it. Form-level alerts: *Too many wrong passwords.
  Try again at 14:05:00.* (`Retry-After` as a clock time; the button stays
  disabled until then), *The hotspot is busy. Try again in a few
  seconds.*, and for anything else one message: *Can't reach the hotspot.*
  then the server's words, with *System → Logs* as a link (*Can't reach
  the hotspot* alone when nothing answered). The button keeps the focus
  while it runs (#872) and reads *Changing…*; on success, in the ok tone:
  *Password changed. Every other browser and device was signed out; this
  one stays signed in.*, the fields are emptied, focus stays on the
  button, and the new session's CSRF token is read at once, so a second
  change works without a reload (if that read gets no answer, the next
  change reads it first). Another tab of the same browser takes the new
  token when its live stream closes and it checks the session again. A real `401` gives way to the sign-in
  card. The demo checks the new password's rules and takes it, changing
  nothing. Screenshots: `settings-account-*`.
- **Settings → GPS** (`/settings/gps`, a page of the settings editor,
  #284): one intro line (*Position and time from a gpsd server. The
  hotspot's clock is checked, never set.*), *Use GPS from gpsd*, then
  (while on) the gpsd host and port (2947) with no line under them, and an
  optional device (*Only when gpsd serves several receivers. Empty uses
  any.*); *Test connection* tries the draft's host, port and device without saving
  (*gpsd 3.25 answers with 1 receiver. Fix: 3D fix.*, that no receiver is
  attached, or the problem, in a polite status line). *Position and
  dashboard*: *Use the GPS position as the station position*, *Minimum
  fix* (3D or 2D), *Position shown to visitors* (grid square, large grid
  square, exact, hidden; signed-in users always see it exactly) and *Offer
  the Satellites card* (what the card shows behind its (i), #570). Changes go through the review bar like every other
  page; `[gps]` restarts nothing.
- **Can't reach the hotspot**: if the session check gets no answer, a card
  says so with *Try again*.

The demo (decision 21) starts signed in; `?demo-viewer` opens as an anonymous
viewer (the status without device paths and master addresses, as the server
sends it), `?demo-login` on the sign-in page with the anonymous view off and
`?demo-setup` on the first-run page, where anything is accepted. Settings →
Security works in the demo and keeps its setting in the tab; its HTTPS
section is on with own files, and `?demo-https=off|starting|selfsigned|degraded|error`
shows the other states. `?demo-m17`
shows an M17 hotspot instead (#275, decision 51): m17-gateway on an SX1255
radio over SPI, linked to a reflector module that drops and relinks once a
loop, with RF and network M17 calls (a late entry, a lost call) and no RSSI.
It covers the dashboard, the status bar, Activity and Networks, and Settings
loads an SX1255 config with M17 only (#724), so Settings → Modes shows what
that radio can't run; `?demo-m17=old-config` leaves DMR on from before the
radio was changed. System → Logs still shows the default MMDVM hotspot, and
the other Settings pages are generic (no SX1255 fields yet). Its link requests
are answered as a hotspot answers them (#704): a small reflector list, a
change that is saved at once and reported linked after a 3-second
m17-gateway restart, and a request held while an M17 call is on air.
`?demo-m17=failed` opens with a relink to M17-DEMO B refused by the
reflector, with M17-DEMO C to go back to (#847), and
`?demo-m17=no-list` before the reflector list has downloaded. On
`?demo-m17=live`, M17-DEMO B is refused too, leaving the hotspot not linked.
The default hotspot also answers D-Star link control (#723), ahead of the
panel that will use it: a list of four reflectors (one with named modules,
one with none), a link that reads *linking* for about 2 seconds and then
linked, an unlink, a typed name the gateway doesn't know (accepted, the
current link dropped, and nothing links), the target already linked
(accepted, nothing changes), `DCS999`, which never answers, and REF refused because the
demo has DPlus off. `?demo-dstar=on-air` asks first as if a D-Star call
were on air, and `?demo-dstar=no-list` has no reflector list yet. D-Star
stays off in the demo's modes until the panel lands.
Screenshots: `img/screenshots/login-*.png`, `setup-*.png`.

## About page

`/about` (#259, decision 49), linked from the sidebar tools, the phone status
sheet and the command palette. It loads as a lazy chunk with
`/about/attributions`, so the dashboard's bundle hardly grows. While the
build facts load, the Version section shows its heading and ten grey rows in
the list's shape, so nothing moves when they arrive; a failed load (here or
for a notices list on Attributions) says why in plain words with *Try again*
(#339). Signed-in users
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
2. **Version**: FerroSpot's version with the short commit after it,
   *0.1.0-dev.42 (fbe8c29)* (decision 86: the version first, without its
   `+g…` build part, so a hash is never the only name), then the commit (a
   link to it on GitHub) and branch or tag, build time, image (`ghcr.io/gx1400/ferrospot:<tag>`), the
   image's architecture, the commit of each pinned upstream (MMDVM-Host,
   DMRGateway, YSFGateway, MMDVM-Display) and the modem firmware MMDVM-Host
   reports. The image digest can't be seen from inside the container, so it
   isn't there. **Copy** puts all of it on the clipboard as plain text
   (`navigator.clipboard` over HTTPS or localhost, the older copy command over
   plain HTTP on the LAN); *Show as text* is there for when both are refused.
   The text starts with *FerroSpot 0.1.0-dev.42 (fbe8c29)*.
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
| Live | First in the bar on every screen size (#187): whether this page is in contact with its hotspot right now, from the stream's `heartbeat` event (every 5 s). **Live** (green dot that pulses once, ~300 ms, on each heartbeat; nothing moves in between or with `prefers-reduced-motion`), **Stale** (amber, no event for two intervals: values may be out of date, the live cards get the *Not live* styling), **Offline** (red, contact lost after the grace period, or no event for 30 s: the page reopens the stream with backoff), **Reconnecting** (within the grace period) and **Connecting**. Always icon + words. Accessible name *Live connection, last update 2 seconds ago*; a polite live region announces only going stale and coming back. Tapping it opens a sheet: last heartbeat, connected since, reconnects, the hotspot's clock against this device's, hotspot version (*FerroSpot 0.1.0-dev.42 (fbe8c29)*: the version first, the short commit after, as on the About page and the System health card's Backend row), the interval, and *Retry now* when not live. |
| Station | Callsign (and hotspot name if set). Not shown yet: the API doesn't provide the callsign (see [Requirements found](#requirements-found), item 2). |
| Now | *Idle · last heard N0CALL 2 min ago* with a radio icon (the last call in the feed and the shared relative time; just *Idle* until something has been heard, #130), or the active call: **RX** (green) or **TX** (red, the ham convention), mode, caller, target and a running timer. A subtle pulse while active; nothing moves when idle. Now shows what its own width allows (a container query, so the pills beside it never squeeze the caller away): the direction, caller and timer always, the mode from 15rem and the target from 18rem; the target gives way first, and a callsign that still doesn't fit ends in an ellipsis, never cut mid-letter (#269). The mode is in the Now card and the mode pills too. |
| Host | Which hotspot this is (#186): the snapshot's `host` (the host name; with host networking the Pi's own), later the radio's display name from the current-radio context (decision 32, #181). Neutral styling, accessible name *Hotspot ferro-pi5*; it also leads the page title (`ferro-pi5 · FerroSpot`) so browser tabs and windows of two hotspots differ. Its sheet explains where the name comes from. |
| Frequency | Simplex `438.750 MHz`; split or duplex `TX 433.650 · RX 438.650 MHz`, the hotspot's side as in the config, tabular figures, neutral. Below 1280 px, and on the full bar below 1440 px while a call is on air, the short form `433.650 ↔ 438.650`; hidden on phones (folded, below). Accessible name *Frequency TX 433.650 · RX 438.650 MHz*, its visible text after a hidden word. Its sheet adds what to program in a radio in the [Program your radio](#program-your-radio) sheet's order and words: *Your radio receives* (the hotspot's TX), *Your radio transmits* (its RX) and *Radio offset* with its direction (*+5.000 MHz (Transmit is 5.000 MHz above receive.)*, or *None*), and *Program your radio*, which opens that sheet in its place (#439). |
| Modem | `Modem · Open`, `· Closed` or a problem. |
| Mode pills | One per enabled mode (#186; the link pills grew into them), toned by the link state, then the values an operator checks first. **DMR**: *Logged in* and the networks' names (*BM*), *Login failed* (red) or *Not logged in* (amber, e.g. while DMRGateway restarts) with the reason and a next step; *Gateway up* or *No report* before DMRGateway names a network (#193); then the colour code and the talkgroups heard per slot, newest first: `DMR · Logged in · BM · CC1 · TS2 313136 +1`. The hotspot doesn't learn BrandMeister's static talkgroups, so the sheet lists the talkgroups heard per slot and says statics show once traffic arrives on them. **YSF**: *Linked* and the room, *Linking* (grey) or *Unlinked* (amber: YSF is on but its calls go nowhere, so it counts as a problem), the protocol in the sheet. **M17** (#275, on an M17 hotspot only, while the config turns M17 on; m17-gateway's reports count only from an older server that sends no `modes`): *Linked* and the reflector and module (*M17-M17 C*), *Linking* (grey) or *Unlinked* (amber, as for YSF), or the link's trouble in words (*Link failed*, *Relinking to …*); the sheet names the reflector. **D-Star** (#634, while the config turns D-Star on): the Networks card's D-Star row in tone and words (*Linked to REF030 C*, *Link refused*, *Unreachable*, *Not linked*), or, while that row isn't degraded, its REF row's (*No host list*, then *Read-only*); the sheet lists those rows. *Not linked* counts as normal. |
| Feed problem | Replaced by the Live pill for the connection itself (#187). Behind the healthy chip (below) it reads `Feed · Live`. A *Feed* pill shows in the bar only for a problem behind a live stream: *Radio not reporting* (the radio programs stopped sending reports; was *Broker unreachable*, #108) or *Unreadable update*. The lost-contact banner stays the message when contact is lost. |
| Applying | The service-activity slot that already exists (#33), around the editor's own apply. |

**One wording, one home for each fact** (#130). Every status pill reads
*label · state*, then its values: `Modem · Open`, `DMR · Logged in · BM`,
`YSF · Linked · US-KCWide`, `Feed · Live` (the `·` isn't read out; the
words go through `t()`). On the full bar the pills that need a look (any
tone but healthy: a problem, a warning, or still waiting) show in the bar
in their tone's colour; the healthy ones wait behind one quiet chip,
*All systems normal*, or *3 normal* beside the pills that need a look.
Beside a problem the chip's tick is muted; the ok-green tick shows only on
*All systems normal*, because a success colour next to a warning reads as
"fine" (#130).
The chip is a disclosure button (`aria-expanded`, `aria-controls`): a
mouse hovering over it shows its pills in a small raised panel under it,
and a tap, a click (also one while the hover has it open), Enter or Space
keeps them open until it is pressed again or Escape (#515). Escape closes
the open panel wherever focus is (WCAG 1.4.13), and returns focus to the
chip only if it was inside; a sheet or the palette open over it takes the
first Escape. The chip never says *All systems normal* while the health
pill isn't *Normal* (#514): the page isn't live, the heartbeat is
*Stale* (Feed then reads `Feed · Stale` and leaves the chip), or a pill
turned off has a problem. A turned-off pill stays out of the bar even then;
the health pill counts its problem, the chip says how many of the shown
pills are normal (*3 normal*), and the status sheet lists the turned-off
pill while it has the problem. Only the
pills in the bar fold into `+N` (below), never those behind the chip.
Healthy is quiet everywhere, in the bar and on the cards (`.pill`,
`.badge`): an outline and muted words, with the tick in the ok colour;
strong colour is kept for warnings and errors. Below the full bar the
health pill keeps its short *Normal* (the words wouldn't leave a phone
room for the caller): one word for the healthy state everywhere, *normal*
(#130; it was *Healthy* on the phone and the Now card until then). Each fact has one primary home: *Idle* is the Now
slot's (the Now card no longer repeats it), the modem's state is the Radio
card's (the bar shows it only when it needs a look), and health is the
bar's. The phone's Now page keeps its health line, worded like the pills,
because a phone's bar folds the pills away; the modes' links are the Now
card's Links block's (#606), so the line names the health and the modem.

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
*Status: Normal, 3 more*; a problem keeps its words), so Now keeps the room
for the direction, a whole callsign and the timer; tapping it opens a sheet with the host, frequency, Now, the modem,
the mode pills, the live feed, the Appearance button, *Display settings* (which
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
1440 px the *Search* button shows only its icon (same name and shortcut),
with no fill or border at rest, like the gear beside it. From 1440 px it is
a field (*Search* and *Ctrl K* shown) whose visible box is as tall as a
pill, inside a 36 px pointer target (#130). Now keeps a minimum width (11rem while a call is on air, where the
host pill gives way first with an ellipsis), so the full bar fits from
1280 px.

**The bar never ends past its edge** (#324, decision 65). The pills' widths
come from live data (two DMR networks with talkgroups on both slots, a long
YSF room, a split frequency), so on the tablet bar and the full bar a pill
folds into the health pill's `+N` whenever the bar's contents are wider
than the bar: the last first (M17 on an M17 hotspot, YSF, DMR, modem, then
the frequency; Live and the host pill stay, the host shrinks with an
ellipsis instead). On the full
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

**Coming back to a page isn't lost contact** (#917). While the tab is hidden,
no banner starts and nothing is announced. When the page comes back (the tab
is shown again, a page returns from the back/forward cache, or a watchdog
timer fires long after it was due because the device slept), it reopens the
stream at once and gives that wake-up a **resume grace of 10 s**: no banner,
no *Stale*, and the reopen doesn't count in *Reconnects*. The first event
ends it. If none arrives within the 10 s, the banner shows as usual. A tab
that was hidden only briefly, with events still arriving, reopens nothing.
An outage while the page is in view keeps the 2 s grace.

**Alerts, in order of precedence.** Only one thing shouts at a time:

1. Lost contact with the hotspot: the banner. Data on screen is marked *Not live*.
2. Setup incomplete or config invalid: with no config, or one that parses but has mistakes, a signed-in user is sent to the [setup](#first-run-setup) once per tab; a config that doesn't parse isn't sent, since setup can't open it, and the Configuration row gives its line and column. After that, and for a viewer, the dashboard says so (a viewer gets the [first-start card](#first-start) at the top, its chip *Not set up*, from the live status having no station).
3. Something unhealthy: the System nav dot *(planned)* and the dashboard System health card.
4. The result of something the user did (apply, restart, refresh): inline next to the button that started it, and announced through the status region.

**No toasts.** Messages that vanish by themselves are missed on a phone and hard for screen readers; results stay where the user acted until they act again or leave the page.

## Dashboard

A grid of **cards** the user can rearrange, hide and restore. The page has
no visible title (the sidebar already says where you are) but keeps its
`h1` for screen readers, visually hidden (#130, decision 54). "Edit layout"
is an icon button (a pencil, not the Dashboard tab's grid; its name and
tooltip are *Edit layout*, and it reads *Done* while editing, with no
pressed state: a toggle keeps one name, and with both a screen reader says
"Done, selected") that
toggles the edit bars (on the desktop grid a card's move handle, *Fit to
content*, *Position and size* and Hide, with a resize handle in its corner:
see [the desktop grid](#the-desktop-grid); on the pager Move up/down and
Hide), and
"Reset layout" (shown while editing) restores the
default. While editing, **Add card** lists the hidden cards to show again
("Show Radio"; a screen reader hears "Radio added to the dashboard"). *Show X*
hands its keyboard focus on to the next chip, else the previous one, else
X's *Hide* button, else *Done*. *Hide X* hands it on: on the desktop grid to
the card's new *Show X* chip, where Enter undoes the hide (#426); on the
pager (#480) to the next card's *Hide* button, else the previous card's,
else the new *Show X* chip, else *Done*. Neither goes to a phone page that isn't shown (inert), and a
polite status line says what happened (*X hidden. Show it again from Add
card*), cleared when editing ends. In edit mode,
*Unavailable on this hotspot* names each optional card the hotspot can't show
now with what to turn on for it ("Satellites: turn on the Satellites card in
Settings → GPS"); on the desktop grid that is the hidden ones, since a card
that keeps its slot is named by the quieter *Not shown while their mode is
off: Satellites* instead (#426), and comes back by itself. **Optional cards** (#296 part B, `web/src/dashboard/layout.ts`)
declare what they need (today a hotspot feature; later a mode or radio kind).
While it is missing, the card isn't drawn or loaded and moves step over
it, but it **keeps its place** in the layout: when the hotspot offers it again,
it comes back where it was. A layout saved before an optional card existed gets
it last. The layout is kept separately per device class (the phone pages and
the desktop grid never overwrite each other), with which cards are folded.
**Signed in, it follows the account** (#296): it is saved on the hotspot
(`/api/v1/me/layout`, about a second after the last change) and shows in any
browser the user signs in on. The page still draws from this browser's copy in
`localStorage` first, so it never waits for the network; when the hotspot's
layout differs, the cards move to it once it arrives. Offline, the browser's
copy stays, and a change made then is sent at the next load. The first time
an account signs in with nothing saved on the hotspot, the layout this browser
had becomes the account's, so nothing is lost; with nothing to migrate, the
account shows the station default and saves nothing until the user edits.
**Anonymous viewers** keep their layout in their own browser. Until they edit
it (moving, hiding or folding a card), they follow the station default
(`/api/v1/layout/default`, set by an admin), else the built-in one, on every
load: when the admin changes the default for a kiosk or a shared tablet,
every viewer that hasn't made a layout of their own sees the new one. A
layout only taken from the default is never carried into an account. After
a sign-out, a browser holding the last account's layout goes back to the
station default (a shared tablet doesn't keep showing it), unless that account
left a change the hotspot never got. Cards this version doesn't know (a card only some stations have,
or one a later version adds) keep their place in a saved layout; the dashboard
leaves them out when it draws. Phones and tablets
get curated pages instead of the grid squeezed into one column (below).

**Export and import** (#426 part B6, `web/src/dashboard/LayoutOptions.tsx`,
`layoutFile.ts`). In edit mode, *Layout options* sits between *Reset layout*
and *Done*. On the desktop it opens a popover under the button, which Escape
or a click outside closes, with focus going back to the button. On phones and
tablets it opens the bottom sheet. Its **Your layout** group has two plain
buttons, with no helper text:

- *Export layout* downloads `ferrospot-layout-YYYY-MM-DD.json` (the local
  date) at once, and the status line says *Layout exported as {file}*. The
  file is pretty-printed JSON: `{"kind": "ferrospot-layout", "exported",
  "ferrospot": <version>, "layout": {…}}`, where `layout` is exactly the body
  `PUT /api/v1/me/layout` takes, with every device class written (`null` for
  the built-in one). Signed in, it holds the account's layout with any change
  not yet sent; signed out, this browser's. Nothing personal goes in it: no
  user, hotspot or callsign.
- *Import layout…* opens the file picker, and the chosen file applies at
  once. The file is checked first, and the layout stays as it was if a check
  fails:
  - over 64 KiB, not JSON, or neither the wrapper nor a bare layout document:
    *This file isn't a FerroSpot layout. Choose a file made with Export
    layout.*;
  - a newer layout version: *This layout is from a newer FerroSpot. Update
    this hotspot, then import it again.*;
  - anything the server's checks refuse, unknown fields included: *This
    layout file is damaged, so nothing was imported.*

  The error goes in an alert line, and no text from the file is ever shown. A
  version 1 file is laid out like a stored one. Only the parts the file has
  are replaced: a missing device class stays, and one that is `null` goes back
  to built-in.
- After an import, *Layout imported* shows with **Undo import**, which takes
  the focus. Undo puts back the whole layout from before (every class and the
  folds), says *Import undone* and returns focus to *Layout options*. It's
  offered until the next layout change or *Done*.
- An import counts as an edit: it syncs to the account like any change, and a
  browser stops following the station default.

**This hotspot's default** (#426 part B6, `DefaultOptions.tsx`,
`layoutDefault.ts`) is a second group in the same popover or sheet. It's
rendered only for a signed-in session with the `admin` role, never shown
disabled. It reads the default when it opens, so viewers pay nothing. It
holds:

- a quiet source line, *Current default: Set here* (an admin set it), *From
  the config file* followed by the path in the code font (#426 part B6b,
  below), or *Built-in* (neither). When the config names a file that can't
  be used and nothing is set here, it says *Current default: Built-in. The
  config file isn't used: see System health.*, where *System health* closes
  the popover and scrolls to that card;
- *Export the default*, which downloads the station default as it stands
  (the built-in one as all `null`) in the export format, named
  `ferrospot-default-layout-YYYY-MM-DD.json`;
- *Use as the default…*, which sends this account's whole layout (every
  device class and the folds) to `PUT /api/v1/layout/default`;
- *Reset the default…*, shown only while the source is *Set here*, which
  sends `DELETE /api/v1/layout/default`, so the config file's layout, or
  else the built-in one, is the default again.

Both changes ask first in an alert dialog, with the focus on *Cancel*:
*Use this layout as the hotspot's default?* (everyone who hasn't made their
own layout sees it at their next load, and layouts people have made stay),
and *Reset the hotspot's default?* (back to the one in the hotspot's config
file when that file is usable, else to the built-in layout). Cancel, Escape
and the action all return the focus to *Layout options*. The status line
then says *This layout is now the hotspot's default.* or *The default is
back to the config file.* / *…the built-in layout.*, and a refusal goes in
the alert line: *Only
an admin can set the default layout.* (403), *Sign in again to change the
default.* (401), or *The hotspot didn't save the default. Try again.*
Neither change touches the admin's own layout or leaves edit mode. Browsers
that follow the default pick it up at their next load, never mid-session.

The kiosk view has none of this.

**The default from the config file** (#426 part B6b, `layout/file.rs`):
`[dashboard] default_layout = "/config/layout.json"` names a file made with
*Export layout* or *Export the default* (a bare layout document works too),
so a clean deployment starts with a chosen layout. The precedence is: a
default set here, then the file, then the built-in layout. Users' own
layouts are never changed by it. The file is read at startup and after each
apply, with the import's checks (64 KiB at most, a layout of a version this
build reads, the server's shape check). A file that is missing, can't be
read, isn't a layout, is from a newer FerroSpot or is damaged never stops the
hotspot: it logs the path and the reason, uses the next source down, and
System health shows a warning row, *Default layout · Not used*, whose detail
is *{path}: {reason}.* signed in, or *The configured default layout:
{reason}.* for a viewer. A usable file, or no key, shows no row.

**Enforced layout** (#426 part B6c, `[dashboard] disable_user_layouts =
true`, off when not set): everyone, signed in or not, sees the station
default (the precedence above) on every device class, folds and card sizes
included, read from `GET /api/v1/layout/policy` at each load. People's own
layouts aren't deleted, just not used: the server refuses
`PUT /api/v1/me/layout` with `403 user_layouts_disabled`, and a viewer's
own layout is kept aside in the browser. Both come back unchanged when the
key goes off. Anyone but an admin gets no *Edit layout*: in its place a
quiet line with a lock, *This hotspot's layout is set by its owner.*, and
*Export* (named *Export layout*), which downloads the station default.
Folding a card still works, but isn't kept past the load. An admin keeps
*Edit layout*, and the toolbar says *You're editing the hotspot's layout.
Everyone sees your changes.* (*…for narrow windows…* on the narrow grid, in
place of the narrow-window note). Each edit is saved to the default after
the same ~1 s pause, never to the admin's own layout, and a failed save
shows the default's failure line. *Reset layout* and the *Your layout*
group go; the default's group has *Export the default*, *Import into the
default…* (*Layout imported. Everyone sees it.*, with *Undo import*) and,
while it's set here, *Reset the default…*, which then shows the default it
went back to. A page that loaded before the key went on stops saving at the
first refusal, without a message, and shows the enforced state at its next
load.

#### The desktop grid

On desktop the dashboard is a **grid of placed cards** (#426, decision 132,
`web/src/dashboard/grid/`): every card has a cell `{ x, y, w, h }` in the
layout, and the page draws it there with CSS `grid-column` and `grid-row`.
Nothing is measured or repacked to draw the page, so the first frame is the
final one, and no card moves when a call starts, data arrives or another
card's content grows. The page doesn't scroll by itself either: the
browser's scroll anchoring holds a card's slot still, never a row of its
live content, so a new Activity row doesn't shift the whole page by a row
under the pointer (`overflow-anchor: none` on the cards; #888, #941).

- **Columns and rows.** 12 fluid columns from 1200 px wide, 8 on a narrow
  desktop (1024 to 1199 px, and the tall, wide tablet viewport). Rows are
  `--grid-row` (1.5rem) with the card gap between them. The arrangement is the
  same at every width. The narrow grid is the wide layout scaled to 8
  columns (a 6-wide card takes 4, a 3-wide one 2), and a card whose content
  wraps onto more rows there is taller by that much (*Tall, narrow* below),
  so the cards under it start lower.
- **A card lays out by its own width,** not the window's (a container
  query on its cell): under 20rem (a quarter of the grid up to about
  1500 px wide) a status row puts the status under its label. In the
  Networks card the status pill, the only place the card names the
  reflector, wraps instead of ending in an ellipsis, so the whole name
  shows at every width.
- **Now first** (the maintainer's, #898): in every default layout the
  hotspot ships, Now is the first card and the top-left one: the built-in
  layout below on the wide and the narrow grid, and so the first page on a
  tablet or phone, whose pages follow the wide grid's reading order while
  they have none of their own. A layout someone made is kept as it is: the
  user's own, and a station default an admin set from theirs or a
  `[dashboard] default_layout` file. *Reset layout* goes back to the
  station default, so with none set, to this one. A unit test
  (`grid/store.test.ts`) fails if a default puts another card first.
- **Width rule** (the maintainer's): cards stacked in the same columns have
  the same width, and two cards side by side under a wide card fill its
  width exactly. The station default keeps it:

  | Card | Column | Row | Wide | Tall | Tall, narrow |
  |---|---|---|---|---|---|
  | Now | 1 | 1 | 6 | 13 | 13 |
  | Activity | 7 | 1 | 6 | 17 | 19 |
  | Radio | 1 | 14 | 6 | 18 | 19 |
  | Networks | 7 | 18 | 3 | 8 | 9 |
  | Modes | 10 | 18 | 3 | 8 | 9 |
  | Services | 7 | 26 | 6 | 13 | 13 |
  | System health | 1 | 32 | 6 | 9 | 9 |
  | Satellites (optional) | 7 | 39 | 6 | 19 | 24 |

  The heights are what each card's content takes on the demo hotspot at its
  default width (Now with a call on air; Services with room for six
  services, as the M17 demo hotspot runs): *Tall* from 1200 px, *Tall,
  narrow* on the 8-column grid at 1024 px, its narrowest, so on a fresh
  install no card scrolls inside at any desktop width. Modes has Networks'
  height, so the pair ends on one line. A card the user later sizes grows by
  the same share on the narrow grid. System health is last in its half, so
  when it opens for a problem nothing under it has to move; it keeps its
  warning border and stays in its cell (it used to go to the first place,
  a card that moved when data arrived).
- **Reading order.** The cards are in the DOM top to bottom, then from the
  inline start, so Tab and screen readers follow the grid (WCAG 1.3.2,
  2.4.3). Columns count from the inline start, so RTL mirrors it.
- **A card taller than its cell** scrolls inside the card, as on the pager
  (decision 90): the header and its pills stay, the body is a named,
  focusable region (*Radio, more to scroll*) only while it overflows,
  `overscroll-behavior: contain`, with the fade at its foot.
- **A folded card** keeps its columns and width and takes the rows its
  header needs (two; more where the pills wrap in a narrow card). Only the
  cards under it, in its columns, move up; unfolding puts them back, and the
  card has its old height again. The Activity list shows the target and
  source columns by the card's own width (38rem of list), not the window's.
- **What is stored.** The layout is version 2: `{ version: 2, items: [{ id,
  x, y, w, h }], hidden }`, kept in this browser and, for an account, on the
  hotspot (layout document version 2, [architecture](architecture.md)), so
  **the cells follow the account** to every browser, like the rest of the
  layout. An older `{ order, hidden }` layout, in this browser or on the
  hotspot, is laid out in that order, each card at its default size in the
  first free spot, with no step for the user (NFR-12); it goes back as
  version 2 at the next change. Nothing stored is the station default above.
- **Editing without dragging** (either grid; `dashboard/GridEdit.tsx`,
  `dashboard/grid/edit.ts`). Each card's edit bar holds, in Tab order, a
  **move handle** (*Move Activity*), *Fit Activity to content*, *Position
  and size: Activity* and *Hide Activity*; a **resize handle** (*Resize
  Activity*) is last in the card, at its end corner (the left one in RTL).
  The handles are 44 and 24 px, and the only parts with `touch-action:
  none`. Every control is an icon button whose name is its tooltip, except
  the two handles, whose tooltips say what dragging does (*Drag to move*,
  *Drag to resize*).
  - **Keys.** On the move handle the arrow keys move the card one cell and
    Shift with an arrow key resizes it by one; on the resize handle the
    arrow keys resize. Left and Right are as seen, also in RTL. Both handles
    are described by *Arrow keys move one cell. Shift and arrow keys change
    the size.* Up puts a card one row higher, so the card above goes under
    it; Down puts it under the next card below (cards float up, so one row
    lower would change nothing). Cards in the way move down and free space
    closes up, never sideways. A size stops at the card's `minW`, `minH` and
    `maxW`, at the grid's edge and at 60 rows.
  - **Position and size** opens a small box under the bar: *Column*, *Row*,
    *Width* and *Height*, each with its value and a − and a + (*Width,
    smaller*, *Width, larger*) that take the same step as the keys, so the
    whole layout can be set by single clicks (WCAG 2.5.7). A button at its
    limit is marked disabled (`aria-disabled`), keeps the focus, and says
    the limit when used. Escape or *Done* closes the box and puts the focus
    back on its button; one box is open at a time.
  - **Fit to content** makes the card as tall as what it shows now, in
    whole rows within its limits, once: it doesn't follow later changes. It
    stays enabled when the card already fits, and is disabled for a folded
    card, which shows nothing to fit to.
  - **Said.** The toolbar's polite status line says every step: *Activity:
    column 1, row 1, 6 wide, 10 tall*, with *; 2 cards moved down* when it
    pushed others; *Activity is at its smallest size*, *at its largest size*
    or *at the edge* at a limit; *Activity: 10 tall, fits its content*.
    Columns and rows count from 1, from the inline start, and are the
    card's stored cell: a card folded above it changes what is drawn, not
    the numbers. The focus stays on the control that was used.
  - While the edit bar shows it takes room from the card's cell, so a card
    that fits while viewing can scroll inside while editing.
  - A card shown again from *Add card* goes to the first free spot at its
    default size.
- **Dragging** (either grid; `dashboard/useGridDrag.ts`,
  `dashboard/grid/drag.ts`). While a grid is edited, faint guides
  show its columns (`--grid-guide`, no meaning of their own). Either
  handle can be dragged with a mouse, a pen or a finger (pointer events;
  the handle captures the pointer).
  - The **move handle** carries the card with the pointer; the **resize
    handle** sizes it from its end corner, and the card stops at its
    `minW`, `minH` and `maxW` and the grid's edge instead of shrinking past
    them and springing back.
  - A **placeholder** shows the cells where the card will land: a dashed
    accent outline on the accent tint, never a fault or warning tone. It
    snaps to the nearest cell (half a cell decides). The cards in its way
    move down and free space closes up while the pointer moves, never
    sideways, by the same rules as the keys.
  - Each pointer move starts again from the layout the drag began on, so a
    card pushed out of the way comes back when the dragged card moves on.
    Nothing is stored until the drop. The page order stays as it was until
    then, and becomes reading order again on the drop.
  - The drop stores the layout and says it in the status line as a key step
    does (*Now: column 1, row 1, 6 wide, 13 tall; 1 card moved down*). A
    drop where it began changes and says nothing.
  - **Escape** during a drag puts the card and every pushed card back and
    says *Now: move cancelled, back at column 7, row 1*. Changes made
    before stay, and editing goes on. A lost pointer (`pointercancel`), a
    window crossing the narrow breakpoint and a layout from the hotspot end
    a drag the same way.
- **The narrow grid's own layout.** Below 1200 px the grid is the wide
  layout scaled until it is edited there. Editing it works as on the wide
  grid (the same edit bar, handles, guides, keys and dragging, on its 8
  columns, with the limits scaled to them), and the toolbar says *You're
  editing the layout for narrow windows. Wider windows keep their own.*
  From the first change it is kept apart
  (`ferrospot.dashboard.layout.desktopNarrow`, and `desktop_narrow` in the
  account's layout on the hotspot, so it follows the account too): editing
  either grid never changes the other, Hide and Show there hide and show
  only there, and *Reset layout* there goes back to the wide layout scaled,
  leaving the wide one as it is. A layout that arrives from the hotspot
  brings its own narrow layout, or none (another account, or the default
  after a sign-out).
- **Every card hidden:** the page says *All cards are hidden. Choose Edit
  layout to show them again.* above *Edit layout*. In edit mode the guides
  show on an empty grid, with the *Show* chips; a card shown goes to the
  first free spot.

The cards, in the registry's order (`CARD_IDS` in `dashboard/layout.ts`).
The grid's default places are the table above. The phone and tablet pager
takes the desktop grid's order as it reads (top to bottom, then from the
inline start), until that device class has an order of its own (#426).

1. **Now:** the live caller, large (callsign, then the name and location
   from the DMR ID database when it knows them, mode, target, and live only
   what was measured, as in the detail sheet: RSSI and BER for an RF call,
   packet loss for a network call when the feed has it, otherwise no signal
   slot, never *RSSI —* (#343)), or the last caller and how long ago.

   ![Now card with a network call on air: On air and Packet loss](../img/screenshots/dashboard-card-now-network-desktop-light.png)

   Under it, also under *Nobody heard yet*, a **Links** block answers "what
   traffic will I hear?" (#606): one line per enabled mode with a link
   target, its mode tag then the target. DMR has one line per slot
   (`DMR TS1`): FerroSpot's set talkgroup, then
   the statics, at most two and `+n`, the name after the number when the
   talkgroup list has it. YSF shows its reflector or room; M17 its reflector
   and module (`M17-M17 C`, worded by the one `m17Target`); D-Star the
   reflector and module `DStarGateway` reports (`XRF757 C`; if it holds more
   than one link, each linked one, and *Linking to …* only while none is
   linked; no answer from the gateway is *Not reported*). Not linked is
   *Not linked*; what isn't known (BrandMeister not read, `/api/v1/links`
   failed) is *Not reported*, never *Not linked* (decision 105), and DMR
   reads *Checking…* until the links API first answers. A failed login or
   link is a chip in the Networks words; one network of several failing gets
   its own `DMR <network>` line. On a narrow phone or with larger text a
   value moves under its tag and a chip wraps; only a talkgroup name is ever
   cut. The block's one control is *Open Networks*,
   which keeps the detail. It reads the stream and the shared links store,
   with no polling of its own, and a polite live region says a change of
   target or link state (combined over 2 s; silent at load, on replays and
   on *Linking*). The phone's *Before that* gives up a row for each link
   line past the first, down to two.

   **D-Star notice (#633):** when MMDVM-Host ignores an RF D-Star header (a
   wrong RPT1, or a plain DV call instead of DR), one warn-toned block sits
   under the card's header, above the call: *D-Star call from NZ0P ignored ·
   13:29* and why, then what the radio sent and what the hotspot needs, as
   8-cell call fields with each space a dot and the count spelled out under
   it (*NZ0P + 3 spaces + B*; screen readers read that line, a copy gets real
   spaces). The hotspot's RPT1 has **Copy RPT1**; a plain DV call also gets
   the Duplex the radio's repeater entry needs. One notice at a time: a newer
   header replaces it, a repeat only moves the time. A polite live region
   says its first two lines when it appears or changes, never for a time
   update; it empties when the notice goes, so the same notice coming back
   is said again. It opens a folded Now card (one click folds it again) and
   doesn't touch the status bar's summary. At 320 px with 200 % text the
   icon and × take the first row, so nothing scrolls sideways. **Dismiss**
   (×) hides it in that browser, across reloads, until the next header; it
   also goes by itself 30 minutes after the newest header, when a D-Star
   call from that callsign gets through, or when D-Star is turned off.
   Viewers see it too: the callsign and RPT1 are on air anyway. The link to
   *Program your radio*'s D-Star part comes once that section exists (#637).

   ![Now card with the D-Star wrong-RPT1 notice](../img/screenshots/dashboard-card-now-dstar-wrong-rpt1-desktop-light.png)
2. **Activity:** the last 8 calls (6 on phone and tablet pages; another
   number in [Display settings](#display-settings)), with
   All/RF/Network filters on desktop, plus a **heartbeat bar**: the last 60
   minutes as thin slots over a faint baseline (the Uptime Kuma idea), each
   as tall as its calls (at least 40 %, the busiest minute full height) and
   **stacked by mode**, the most heard at the bottom (YSF, P25 and M17 parts
   also striped), nothing over the baseline when quiet, with a key of the
   modes heard under it (#130). The minutes are real one-minute buckets:
   the calls the page has, and for the minutes before them the server's
   per-minute counters (`history.minutes` in the stream's snapshot, #146),
   taking per mode the larger of the two so nothing counts twice. With the
   counters the bar knows the whole hour from the first frame. Without them
   (an older server) it knows only the calls the page has: on a busy
   reflector the hotspot's latest 50 may not reach back the hour, so the
   minutes before the oldest of them are drawn as *not known* (an empty,
   dashed box, not a quiet minute) and the summary above the bar counts only
   the minutes it knows: *50 calls in the last 19 minutes, 50 DMR; earlier
   minutes not known* (#383). The bar reads as a whole hour again once the
   page has seen one: when the not-known minutes have scrolled out while it
   stayed open, or at once when the whole hour arrives (the Activity page
   asks the hotspot for it). The rows sit under column heads (*Time,
   Callsign, Mode, Target, Source, Duration*; the narrow card drops Target
   and Source) that are the list's `aria-describedby`, so screen readers
   hear them once before the rows. Rows are 44 px: the callsign on the
   first line, the name and *ID 2345678* under it; end states (*Lost*) and
   *Late* in a column of their own after the callsign, in words when there
   is one and the card is wide, otherwise as icons with the words in the
   tooltip and the row's name; the source as an icon (see
   [Terms](#terms)). Tapping a call opens its detail
   sheet. "Show all" goes to Activity. Kerchunks are always left out here,
   with a link under the list (*3 short key-ups (under 1.5 s) hidden*) to
   Activity showing them; the call on air is the top row (see
   [Noise reduction](#noise-reduction)).
3. **Radio** (#38): Modem, **TRX** (*Listening*; *RX* green or *TX* red,
   the ham convention, while a call is on; *Off air* without a modem or in
   MMDVM-Host's error state; *Lockout*) and Mode rows, then the facts:
   *Hotspot RX* and *Hotspot TX* frequency (labelled as the hotspot's own, so
   they aren't taken for a radio's, #439), operation (duplex with the split in
   words, *TX 5.000 MHz below RX*: no sign, as the only signed offset in the
   UI is the radio's), the modem
   type (its board) and port (UART, baud), firmware, TCXO and, while DMR is on, the DMR ID
   (with each network's ESSID), colour code, timeslots (*TS1 + TS2* duplex,
   *TS2* simplex) and the masters. The modem board and the TCXO come from the
   firmware description; what it doesn't say reads *Not reported*. An SPI
   radio that m17-gateway drives (an SX1255 board, #275) shows its own
   description as the modem type, its SPI device as the port and *None* as
   firmware, and no TCXO row. RSSI and
   BER sparklines and the facts' details (CPU, protocol, baud rate, the TX
   split) on desktop only; the full firmware text shows on hover. Each
   sparkline (#130) has its latest reading with the unit above it
   (*−63 dBm*, *0.4 %*, monospace) and its range under it (*Last 12 RF
   calls, from 8 min ago*). Only BER has a level that means something: the
   Calibration help's *below 1 % BER is good*, so from 1 % up the reading
   turns to the warning tone with its icon and *High: 1.0 % or more*, and a
   dashed line (`--border-control`) marks 1 % across the chart, whose range
   always includes it. The line itself stays in the neutral accent. RSSI has
   no such level (what is good depends on the radio and the antenna), so it
   gets none. M17 calls carry no RSSI (m17-gateway doesn't measure it), so on an M17
   hotspot the RSSI line reads *Not reported: M17 calls carry no RSSI*, and
   an active M17 call's RSSI in Now reads *Not reported*. Once the
   frequencies are known, *Program your radio* opens
   [its sheet](#program-your-radio) (#439), on every device class. The
   button sits above the frequencies, so it's on the card's first screen
   even on a 360 × 740 phone, where the card's body scrolls.
4. **Modes** (#38): one chip per mode with its hue and label: *Enabled*
   (*In use* while MMDVM-Host is in it, desktop), *Disabled*, *Paused*
   (runtime pause, #41) or *Fault*, with the reason and what to do on its
   own line. A header chip counts the faults.
5. **Networks** (#38): one row per DMR network (*DMR BM*), the configured
   ones in routing order (then any other DMRGateway reports): *Logged in*, *Linked*
   (an XLX module), *Auth failed* (wrong password) or *Login failed* with
   the reason and what to do (a BrandMeister master that refused the ID adds
   that BrandMeister's volunteers approve new accounts by hand, which usually
   takes about a day and sometimes more than two, #441; sources: BrandMeister's
   [account recovery](https://help.brandmeister.network/dashboard/recover-account/)
   help, "approximately 24 hours", and its
   [registration](https://help.brandmeister.network/dashboard/register-for-an-account)
   help, "may take longer than 48 hours"), *Not logged in*, *Logging in* while
   DMRGateway restarts, *Off* for a network turned off, *Waiting* until it
   reports (#193); and the YSF reflector (*YSF*): *Linked to* the reflector once it
   answers, *Linking to* it until then (upstream's `linking` means asked
   for), *Relinking*, *Idle* when unlinked (with why), *Link failed*; and on
   an M17 hotspot the M17 reflector (*M17*, #275) with the same states, named
   with its module (*Linked to M17-M17 C*). The M17 row shows while the
   config turns M17 on; only a snapshot with no modes at all (an older
   server) falls back to m17-gateway's reports. A failed link that names no
   reflector says *Could not link* without one. The Networks page shows the
   same row in an M17 section, with the M17 [link control](#link-control)
   under it (#704). An M17 radio (an SX1255, the one
   board whose `modes` lists M17) runs nothing else, so its Networks page has
   only the M17 section while M17 is on, and no DMR or YSF section. A mode
   that is off has no rows, and on the Networks page no section (#415): the
   networked modes that are off are one quiet line instead, `Off: YSF ·
   D-Star` (`dashboard/OffModes.tsx`), the last line of the card's body above
   *Open Networks*, and on the page right under the `h1`. Its pills are the
   neutral `.pill-sm` at muted contrast with no icon (off is a choice, not a
   problem, so the line never looks like a warning; a mode that is on but
   failing keeps its row or section), in the status bar's order, protocol
   names (`translate="no"`), POCSAG left out. The line is a list named by its
   *Off:* label. Signed in, each pill links to Settings → Modes, named *YSF,
   off. Open Settings → Modes* (also its hover text); signed out the pills are
   plain text with no sign-in line of their own. An M17 radio lists only M17,
   since it can't run DMR or YSF. Until the config's modes are known, both
   DMR and YSF show *Waiting* and there's no off line. With every networked
   mode off, under the off line: *No mode with a network is on.*, and signed
   in *Turn one on in Settings → Modes.* (the folded card's header keeps
   *None on*). A section that leaves while focus is in it (the mode turned off
   in another tab) moves focus to the page's `h1`; nothing is announced. The
   YSF row says *Over FCS* for an FCS room, and nothing for plain YSF. On
   the page the row's pill is the only place a section names its reflector,
   so a long name wraps onto a second line instead of ending in an ellipsis.
   Screenshots: `img/screenshots/networks-mobile.png` (YSF off),
   `networks-none-on-mobile.png`, `dashboard-card-networks.png`. **D-Star**
   (#634, `dstarStatus.ts`): with D-Star on, its row comes first
   (`MODE_ORDER`). The first matching state wins: *Linked to REF030 C* with
   *Over DPlus* / *DExtra* / *DCS*; *Linking to* it; *Link refused* (error)
   or *Unreachable* (warn) for the last link attempt, with *REF030 C refused
   the link at* / *didn't answer at* and its time in the display clock,
   until the next attempt starts or a link comes up; *Not linked* (pending
   tone, but settled: no `aria-busy`, not a problem, because D-Star
   operators link from the radio per contact); *No report* before
   DStarGateway answers. The reflector is `translate="no"`. While REF
   (`dplus`) is on, up to two rows follow, only while they are a problem:
   **D-Star REF hosts** · *No host list* (the gateway has no REF address)
   with *Host file help*, then **D-Star REF login** · *Read-only* (a REF
   reflector answered `OKRO`) with *Registration help*, both links to
   [dstar.md](dstar.md) in a new tab. `OKRW`, other replies and a reply not
   seen yet show nothing. A refused link with a read-only login keeps both
   lines apart. The folded card and the status bar have one D-Star pill:
   the row's state, or, while that isn't degraded, the first REF row's.
   The Networks page has no D-Star section yet. Screenshots:
   `dashboard-card-networks-dstar-{linked-desktop-light,refused-desktop-dark,refused-mobile-light,unreachable-mobile-dark,no-ref-hosts-desktop-light}.png`,
   `statusbar-dstar-refused-mobile-light.png` and
   `dashboard-health-config-dplus-desktop-light.png` (the `dstar.dplus`
   warning on System health's Config row).

   ![Networks card: D-Star linked to REF030 C over DPlus](../img/screenshots/dashboard-card-networks-dstar-linked-desktop-light.png)

   **No reply** (#446, warn): an RF
   private call to
   the network's parrot, at least 1 s long (a shorter key-up may carry no
   voice to play back, so it never counts), ended while it was logged in,
   and nothing at all came from the network in the 15 s after the call (the
   parrot plays the call back a second or two after the unkey; the rest is
   margin). The row says *Logged in, but nothing came back from your parrot
   call. A router or firewall may be blocking the return traffic.* with
   *Router and firewall advice*, a link to
   [quick start §7](quick-start.md#7-troubleshooting) in a new tab. One line
   however many calls go unanswered, for viewers too (it holds no secret). It
   clears the moment any DMR traffic arrives from the network, or when the
   network logs out or in again. Only the parrot call counts: an RF group call
   expects no answer, as a quiet talkgroup is normal. The server names the
   network a parrot call reaches per slot (`station.dmr.parrot`); with a
   rewrite on that slot, or when it reaches a network other than BrandMeister,
   there is no check. Network calls don't say which network they came from, so
   traffic from any DMR network counts as an answer: it can miss a fault, never
   raise a false one. Signed in, with YSF on, *Change reflector* opens
   the YSF [link control](#link-control) in a sheet (#241); a viewer sees no
   button. M17 links through its own provider by a short restart (*applies
   after a short restart*; see docs/architecture.md → *Link control*,
   decisions 77 and 78). The dashboard has no M17 control yet, and a viewer
   sees no button either way. Signed in, a configured DMR network that says
   *Auth failed* adds
   *Check the password for BM*, a link to `/settings/networks?network=BM`
   that brings that network's password into view and focuses it (#440); a
   viewer, who has no Settings, sees no link.
6. **Services:** a compact list with status pills; drill down to System.
7. **System health:** folded to its header (an *OK* pill) when healthy,
   opened when degraded, where it is (no card moves for it,
   [the desktop grid](#the-desktop-grid)); it folds again by itself once
   healthy (*Open on problems*, below). Signed in, a *DMR ID* row appears
   only while RadioID's database disagrees with the station's IDs (#441):
   *Not in RadioID* or *Other callsign*, a warning, with the plain sentence
   that Settings shows too. With `[gps]` on (#284) it has three
   more rows: *GPS* (*Connected*, *Connecting*, *No GPS receiver* when gpsd
   answers but has none attached, *Device not found*, *No data*, or the
   connection problem in words), *GPS fix* (*3D fix* / *2D fix* / *No fix*,
   with satellites used of visible and ±metres; a warning while the fix is
   below *Minimum fix*), and *Clock* (*In step*, or *Off by 2.4 s* as a
   warning above 1 s: FerroSpot only checks the host clock, chrony sets it;
   measured against gpsd's `TOFF`, so a slow NMEA receiver's 1 s delay in
   sending the fix doesn't count, #7).
   On a Raspberry Pi whose supply dipped below what it needs (#443) it has
   a *Power* row, a warning: *Under-voltage seen*, with what to do: use the
   official 5 V supply (2.5 A for a Zero 2 W or 3B+) with a short, thick
   cable, and power the modem hat from the Pi. It stays until FerroSpot
   restarts, since a weak supply comes back under load. Elsewhere, and
   while the supply has been fine, the row is absent.
   While the host's clock isn't synchronised (#442; typically after a
   power cut, until the host reaches a time server) it has a *Clock* row,
   a warning: *Not synchronised yet*, with why it matters (networks may
   refuse the hotspot) and what to do if it stays (check the internet
   connection). It needs no GPS and goes by itself once the host has the
   time. Synchronised, or where the hotspot can't tell, the row is absent.
8. **Satellites** *(optional, #284)*: only while the hotspot offers it
   (Settings → GPS, *Offer the Satellites card*, off by default). An
   optional layout card on every device class (last on a phone's or
   tablet's pages by default): moved, hidden, restored and folded like the
   others. The fix, satellites used and
   visible, HDOP/PDOP, the position (exact when signed in; the grid
   square's centre, or nothing, for visitors, per *Position shown to
   visitors*), the locator and the clock offset, beside a small sky plot
   (SVG drawn in the browser, no chart library: north up, rings at 0°,
   30° and 60°; a filled dot is used in the fix, a ring is not, larger is
   stronger; its text alternative gives the counts) and a *Satellite list*
   table behind a disclosure. No history graphs, SNR series or trails.
   The display setting it had before (Open, Folded, Hidden) became its
   place in the layout once: Hidden hides it, Folded folds it (signed in,
   the account's saved layout wins).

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

**Sizes on the pager (#811, decision 136).** On the phone and tablet pages
each card can also be **Compact**, **Normal** or **Tall**, chosen in edit
mode (see [Small screens](#small-screens-curate-then-page)). A size is not a
variant: the variant follows the device class, the size is the user's choice
per card. Normal is the card as above. The registry (`sizes` in `CARDS`,
`dashboard/layout.ts`) lists what each card offers; a card that offers only
Normal has no size control. Compact never hides trouble: a warning or error
the Normal card shows stays, in the same words. The empty and waiting texts
and the *Not live* chip are the same at every size, and nothing in view mode
says which size a card is. The desktop grid, `/simple` and the kiosk routes
ignore sizes.

| Card | Compact | Tall |
|---|---|---|
| Activity | the last 3 calls (a live call first), *Show all*; no heartbeat bar, column headings or short key-up note, whatever the *Rows* setting | the heartbeat bar and twice the Normal rows, at most 20, scrolling in the tile past its bound (decision 90) |
| Satellites | *Fix*, *Satellites* and *Locator*, plus *Clock offset* while it isn't *In step*; no sky plot, DOP, position or list | Normal with the *Satellite list* open (still a disclosure) |
| Now | the pill, then the callsign one type step smaller with its ID, the mode line (mode, → destination, source) and, idle, the *Last heard* eyebrow; *Was on air* while not live; no name or location, *On air*/RSSI/BER, *Links*, *Before that*, or the phone's health line while it says OK | Normal with *Before that* at 8 calls |
| Radio | the frequency line (`438.800/433.800 · duplex`), then *Modem* and *TRX*, plus *Mode* while it is at fault; no *Program your radio* or facts grid | Normal plus what the desktop card adds: the RSSI and BER sparklines and the fact details |
| Networks | each network on one line, its name and state chip, wrapping; D-Star's REF rows fold into the D-Star item; a problem keeps its words and its fix link (*Check the password for BM*); no *Open Networks* | not offered |
| Services (tablet) | a chip per service by its short name (`host dmrgw ysfgw mqtt`), wrapping; a problem adds its state in words (`host Stopped`); no details or *Open System* | not offered |
| Modes, System health | not offered | not offered |

Screenshots: `img/screenshots/dashboard-sizes-*.png` (a phone mix in 2
pages, a tablet mix in 1), `dashboard-size-now-problem-390x844-dark.png`
and `dashboard-size-networks-auth-390x844-dark.png` (trouble in Compact).

### First start

#109. While the hotspot has no config file, a **Station setup** card sits
between the toolbar (*Dashboard*, *Edit layout*) and the cards, on every
device class, so it is above the fold on a 360×640 phone. It is built from the
tile kit (a titled region with an `h2`, a warn *Not set up* chip) and goes
away by itself once a config exists. Its texts are whole sentences in the
message catalogue, under the `dashboard.firstStart.*` keys of
`web/src/i18n/en.json`; its link's target is in
`web/src/dashboard/firstStartText.ts`.

- **Signed in** (the config status says `present: false`): *This hotspot has
  no settings yet, so it is not on the air. Set up your station: your
  callsign, DMR ID, radio and networks.*, a *Set up your station* link styled
  as a secondary button to the [first-run setup](#first-run-setup) (`/setup`,
  #127), its only link; applying there writes the first config (decision 62).
  The dashboard sends a signed-in tab to the setup once by itself, so the
  card is what such a tab sees after coming back. A config with a mistake
  shows no card: the System health card's *Configuration* row says what is
  wrong.
- **Anonymous viewer** (decision 53): the config status is for signed-in
  users, so the card goes by the live status instead: a snapshot without the
  config's station facts means no valid config is applied. It says *This
  hotspot isn't on the air yet: it has no working station settings. Its owner
  can sign in to set it up.*, with no link (the header's *Sign in* is the way
  in). For a viewer, a config with a mistake looks the same. The server reads
  the station facts from the config on disk before it starts listening, so a
  viewer of a configured hotspot never sees the card, not even right after a
  restart (`app.rs`, tested).
- **Fresh install without an admin account:** the app shows *Create the admin
  account* first ([Signing in](#signing-in)); the card appears once that is
  done.

It is not shown on the kiosk view (`/simple`): that view is for an
unattended screen, where there is nobody to set anything up. Don't add it there.

The demo shows it with `?demo-fresh` (add `&demo-viewer` for the viewer's
card).

### Card anatomy

The tile kit (#34, `web/src/tiles/Tile.tsx`):

- **Header row:** the title; where the card has one, a status pill
  (*2/3 running*, *1 fault*, *Not live*); and a **chevron** that folds the
  card (#260). The chevron is a button with `aria-expanded` and
  `aria-controls` (the body), named "*Card* details", keyboard operable
  (Enter, Space) with the focus ring, 44 px on touch screens (36 px with a
  mouse, like every icon button). When the row is too narrow for the title
  and the pill or RX/TX tag (a phone at 200 % text), those go under the
  title, and the chevron stays at the first row's right end (#650).
- **Body**, then a drill-down link in the footer of Activity, Networks and
  Services (hiding is in "Edit layout", so cards carry no menu).
- **Nothing pokes past the card:** in the narrowest desktop column (about
  305 px) and on a phone, content shrinks to the card's width and long
  values wrap. A table that is still too wide (the Satellites card's
  *Satellite list*, #428) scrolls sideways in its own region, which is
  named after its disclosure and is reachable with Tab so the arrow keys
  can scroll it. Its cells don't wrap, so a value keeps its unit
  (*23 dB-Hz*).
- **Folded** (collapsed): the header row only, about one line high (in a
  narrow column the pills may wrap to a second row, and go under the title
  when less than 6rem is left beside it), with **summary pills**
  in place of the status pill. They are drawn from the same values as the
  open card, so they follow the live stream while folded:

  | Card | Folded header |
  |---|---|
  | Now, Activity | the live or last caller and when: *W0RLM · 2 min ago*; on air the RX/TX tag and the running time |
  | Radio | `438.650/433.650 · duplex` (RX/TX; `438.800 · simplex`), the TRX state (*Listening*, or the RX/TX tag), and the modem when it is not open |
  | Modes | one pill per mode that is on: *DMR*, *YSF*, *M17*, in the state's tone (fault, paused) |
  | Networks | one pill per network: *BM*, *YSF US-KCWide*, *M17 M17-M17 C* once linked, the state in words when it needs a look (*BM Auth failed*) |
  | Services | one tiny pill per service with a short name: *mqtt host dmrgw ysfgw* (`display` once it is listed and not *Off*: a hotspot without a screen keeps four pills, so the folded card stays two lines in a desktop column; `m17gw` once m17-gateway reports, #275) |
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
- **Layout:** on desktop the cards under a folded card, in its columns,
  move up ([the desktop grid](#the-desktop-grid)); on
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
  replaces the history entry instead of adding one. **Below 600 px** only the
  callsign search shows, with a *Filters* button under it (sliders icon,
  *Filters (2)* while two of the others are on, `aria-expanded`) that opens
  the rest in place, so the first calls show on a 360 px phone without
  scrolling (decision 71). A link that brings filters other than the
  callsign (`?source=rf`, `?view=stations`) opens them, so the reason the
  list is narrowed is in sight. The source chips are at least 3.5 rem wide,
  so *All* and *RF* are pills like *Network*, not circles.
- **Above the list:** a heartbeat bar of the matching calls (the last 60
  minutes, as on the dashboard, with the minutes it doesn't know marked
  *not known*) and one count line, a polite status line: "Showing 41 of 50
  calls in the last hour · 9 short key-ups hidden". The span is named only
  for the display settings' *1 hour* history window: the hotspot keeps one
  hour of calls, so with a longer window the page holds that hour plus what
  this tab heard since it opened, and the line names no span. The bar's own count is its text for
  screen readers only, so the page shows one count, not two (#575). No line
  under the `h1`.
- **The list** is windowed: only the rows in view, plus a few either side,
  are in the DOM, inside the page's own scroll (no nested scroll box; the
  document on phones and tablets, decision 76). Rows
  have one fixed height, 44 px on desktop. On desktop it reads as a table
  (time, callsign over the name and DMR ID, the badges' column, mode,
  target, source, duration) under column heads that screen readers hear as
  the list's description (#130); where the
  list is narrower than 40 rem (phones, a portrait tablet with the rail) each
  call is a two-line card: callsign, mode and duration, then time, target and
  source, with the DMR ID left to the sheet and the end state shrunk to its
  icon. Long text is cut with an ellipsis; nothing scrolls sideways.
- **Caller names** (#184, decision 42): when the hotspot's DMR ID database
  knows a caller, the row shows the callsign, then the first name (muted, the
  first thing cut when the row is narrow, and left out rather than cut to a
  stub like `A…` once fewer than about three letters fit, #339), then the
  DMR ID; an ID the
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
  entry. No row says "N/A". An M17 RF call's RSSI reads *Not reported*,
  since m17-gateway never measures it (#275), so the gap doesn't look
  broken.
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
- **Context columns:** the source is a muted icon (an antenna for *RF*, a
  globe for *Network*) named in words as its tooltip and for screen readers
  (#130); an unknown duration is an empty cell, not a dash.

## Simple view

`/simple` (#36) is the kiosk page: the caller, big, for a 7" 800 × 480 panel
read from 1–2 m, and for any other screen left on all day (a FerroScreen
kiosk on HDMI, a spare tablet). It has three parts and nothing else: no
navigation, status bar, cards, setup card or restart notice.

![Simple view with a call on air, 800 × 480, dark](../img/screenshots/simple-active-800x480-dark.png)
![Simple view while idle, 800 × 480, light](../img/screenshots/simple-idle-800x480-light.png)

- **Top strip**, one line: the hotspot's name on the left (the station
  callsign once the feed carries it, #684), the clock in the
  [display settings](#display-settings)' style, and the connection pill in
  the [status bar](#status-bar)'s words (*Live*, *Stale*, *Offline*).
  After the name, muted and in the mono face, the host's IP addresses
  (#972): per interface its IPv4 and global IPv6 address, the interface
  name only when there are several, wired first, at most three and then
  *+2 more*. They wrap under the first address (under the name on a phone),
  never with an ellipsis, while the clock and pill stay on the first row.
  *No network address* with the warning icon when the host has none;
  nothing while unknown (FerroSpot in a bridged container), and nothing for
  a viewer who isn't at the hotspot's own screen or signed in (decision
  145). Screen readers get one phrase, *IP addresses: eth0 192.168.1.20;
  wlan0 192.168.1.31*, and a change isn't announced.
- **Hero** (`SimpleNow`), plain content on the page surface:
  - *On air:* the **RX** or **TX** tag with its dot and the mode tag; the
    callsign, the biggest thing on the screen (72 px or more at 800 × 480,
    an ellipsis past about 10 characters); name and location on one line
    when known; `→` the target and the source as icon plus word; then the
    stats, label above value. Only what was measured (#178): *On air*,
    *RSSI* and *BER* for an RF call, *On air* and *Packet loss* for a
    network call. A stat with no reading is left out.
  - *Idle:* a small *Idle*, the last caller's callsign in the muted colour
    (still the largest text), *Last heard 2 min ago*, its mode tag and
    target.
  - *Nothing heard yet* when no call was heard since the hotspot started
    (Recent is then hidden completely), and *Connecting to the hotspot…*
    before the first data. No skeleton and no spinner.
  - When the stream is not open, the timer gives way to *Was on air when
    contact was lost* and the dot stops pulsing.
- **Recent**: the calls before the hero's, newest first, one row each:
  callsign, age (*46 s*, *2 min*), mode tag and target. Short key-ups
  follow the Activity card's *hide short calls* setting. As many whole rows
  as fit, never a cut-off one (at least five at 800 × 480).

**Layout.** Landscape: the hero beside Recent, about 60 / 40. Portrait: one
column, hero on top. Type and gaps are the `--kiosk-*`
[tokens](#design-tokens), which follow the screen's size, so the page
doesn't scroll at 800 × 480 or larger; a phone held upright may scroll.

**No interaction.** Nothing on the page is focusable or tappable: no links,
no buttons, no call sheet (it would hide the live caller on a screen nobody
is at), no lookup link, no hover-only content. A tap or a swipe does
nothing, and a long press selects no text. To leave, change the address.
The [duck](#easter-eggs) never shows here, even when *Show the duck* is on
or the URL asks for it.

**Screen readers.** A hidden `h1` (*ferro-pi5: simple view*); the hero is a
region named *On air* or *Last heard*; Recent is a region holding a list,
each row read as one phrase (*N0CALL, DMR slot 2, TG 312752, 46 seconds
ago*). New calls are announced only by the app's
[announcer](#announcing-new-calls): the page adds no live region, and the
timer is in none.

**Sign-in** follows decision 53 like the dashboard: a kiosk needs the
anonymous view on, or a signed-in browser. The demo serves the page with
its simulated calls.

Not built yet (#36 part B): the frozen look of a call when contact is
lost beyond the line above, the burn-in shift, a demo switch for the idle
and empty states. Not tried on a real panel yet (NFR-10).

## Program your radio

One sheet with everything a radio needs to work through this hotspot (#439,
draft D3 of `docs/research/hotspot-usability-2026.md`: a colour code, slot or
frequency that doesn't match is the most common reason a radio hears
nothing, finding 31). It opens from the Radio card's *Program your radio*
button and from the frequency pill's sheet, which it replaces (two sheets
never stack); focus returns to the button or pill that opened it. The end of
[first-run setup](#first-run-setup) has the same button, by *Done* once the
apply has succeeded.
The sheet is its own chunk, loaded when it first opens
(`web/src/program/`).

It uses only what the web already has: the live snapshot (frequencies,
duplex, colour code, slots, the talkgroups heard per slot) and the link
providers the link control reads (`GET /api/v1/links`: the parrot and
BrandMeister's statics, decision 85), which someone signed in and an
anonymous viewer both get (decision 98, #509). No other request. A fact
that isn't known is left out, never *N/A*, and before the hotspot has sent
its settings the sheet says so.

- **Frequencies:** first, the radio's side only, never a bare *RX* or *TX*
  label: *Your radio receives* (the hotspot's TX), *Your radio transmits*
  (the hotspot's RX), receive first as in a channel of the programming
  software, and the *Offset*, the radio's (transmit minus receive, *+5.000
  MHz*), on a row of its own with its direction in words under it (*Transmit
  is 5.000 MHz above receive.*, or *below*), since a sign doesn't say whose
  offset it is and screen readers often skip "−". The figures are exact as
  configured, three decimals or more (`438.80625`), in the Radio card's mono
  digits and `translate="no"`. Under them one note gives the hotspot's own
  numbers, the reverse, and says the Radio card and Settings show those as
  its TX and RX. On simplex both facts show the one frequency, offset *None*,
  with the simplex note instead.
- **DMR** (while DMR is on): the colour code; the timeslot (*TS2* on
  simplex, *TS1 and TS2* on duplex; the config's slots, else that rule);
  per slot in use, the statics, then the talkgroups heard (*Static: TG 91 ·
  Heard: TG 313136*, a whole row; *TG* and its number are joined by a
  no-break space, so a 360 px phone never wraps them apart); the parrot
  (*Private call 9990*, with its slot); and *Admit criteria: Colour code*,
  with plain advice: set it in each channel and put the talkgroups in the
  channel's RX group list (*the talkgroups above* when the sheet lists some,
  *the talkgroups you use* when it lists none). A slot set to *Radio and
  web* (#510: the links give it a rule the radio keys on TG 9) starts its
  row with *Radio and web: TG 9*, and one line under the DMR facts, before
  the advice, says *TS2 uses Radio and web: put TG 9 in that channel's RX
  group list.*, since calls for the chosen talkgroup come back on TG 9. A
  slot on *Radio only* gets neither.
- **YSF** (while YSF is on): the linked room and the parrot room to search
  for, when known, and a note that YSF has no colour code or timeslot (set
  the radio to C4FM digital). The status the web gets carries no DG-ID, so
  the sheet doesn't show one.
- **When the links call fails** (signed in or a viewer; the sheet is never
  open signed out or unreachable, so it has no sign-in line): each section
  that lost rows says so where they would be, with the warning icon: DMR
  *The static talkgroups and the parrot couldn't be loaded.*, YSF *The
  parrot couldn't be loaded.* While it loads, nothing is added, and the rows
  arrive below the frequencies, which don't move.
- **Copy as text**, the last control: the sheet from top to bottom as plain
  lines (*Colour code: 1*, details in brackets, a blank line between
  sections) for a notes app beside the radio's programming software. The
  first line names the hotspot, *Program your radio for ferro-pi5* (the Host
  pill's name), and the note with the hotspot's own frequencies is left out:
  only the radio's frequencies belong beside the programming software. It
  goes through the About page's copy helper, with a polite *Copied.* status
  level with the middle of the button (or what to do when the browser
  refuses). On plain HTTP the fallback gives
  focus back to the button.

The facts use the Radio card's fact list (`.facts`, two columns, long ones
on a row of their own), so a 360 px phone reads them without scrolling
sideways. Each section has a heading; every fact is a labelled term.

## Link control

Link control (#241, decision 77) changes a mode's link now, without a
restart: the same control on the **Networks** page, in the Networks card's
*Change reflector* sheet, and in the YSF and DMR pill sheets of the status
bar. It only offers what the hotspot's link provider says it can do (`GET
/api/v1/links`); a mode the hotspot can't change says why in plain words
(mode off, an outside message server, a slot whose talkgroup is picked from
the radio).

- **Signed out (#509, decision 98):** on the Networks page what's linked
  shows to everyone: the YSF link (in the YSF row's pill on the page, which
  says it once, #415; the *Change reflector* sheet, which has no row, keeps
  the line *Linked to …* / *Not linked*), the DMR slots
  with their statics and the talkgroup set from here, and the parrot section.
  The controls (the search, *Unlink*, *Find a parrot*, the talkgroup form) are
  replaced in place by one line per mode, *Sign in to change links.*, where
  *Sign in* goes to the sign-in page and back. A mode with nothing to change
  here gets no such line. The status bar's and the Networks card's sheets
  still open only for someone signed in. Screenshots:
  `img/screenshots/networks-signed-out-*.png`.

- **YSF:** the current link (*Linked to US-KCWide*, *Not linked*), a search
  field over the same reflector list as Settings' startup picker (#353) with
  at most 8 matches as *Link to …* buttons (name, ID and place in the
  button's name), *Unlink* while linked, and *Find a parrot*, which searches
  the list for parrot reflectors.
- **Keep after restart (#610, YSF and D-Star):** a link made here isn't
  the link the hotspot starts on. Under the current link, for someone signed
  in, one quiet muted line says where it goes back to, only for an event
  that lands somewhere else: *Returns to US-KCWide on restart.*, *… on
  restart or after 15 min without traffic.*, *Returns to … on restart.
  Unlinks after 15 min without traffic.*, *Unlinks on restart.* with no
  default link, *Always returns to …* (D-Star's fixed mode); in the warn
  tone with its icon and *Open Host files*, *Starts unlinked: the default
  link … isn't in the reflector list.* On the default link there is no
  line: the current line reads *Linked to US-KCWide (default)*. Beside the
  line (under it on a phone) the secondary button **Keep after restart**
  asks inline, in place of the line and with focus on the question: *Start
  on {target}?*, *Default link: {old} → {target}.* and, when the hotspot's
  preview says so, *The YSFGateway restarts once no call is on air; the link
  drops for a few seconds.*, then *Keep after restart* and *Cancel* (Esc is
  Cancel; focus goes back to the button). The save is the validated config
  apply (`{"action": "keep"}`, when idle): the live region reads *Saving …
  as the default link…*, the link buttons wait, then *… is now the default
  link.* takes focus and the line and button go. A refusal shows the
  hotspot's sentence (else *The default link wasn't changed.* and why),
  keeps the line and offers *Try again*. One component (`links/Returns.tsx`)
  wherever the link control renders; the Now card doesn't change, and
  someone signed out sees none of it. A DMR talkgroup switched from here has
  no startup setting, so its slot says *Dropped on restart.* M17 saves every
  link a reflector accepts as its startup link already (decisions 135 and
  144): no line, no button.
  D-Star's panel has the same line and button at its top, above the search:
  the default link is `[dstar] default_link`, the quiet spell is `reconnect`'s
  minutes, *Always returns to …* is its `fixed`, and a link still waiting
  for the reflector's answer counts as no link (the line names the restart
  only, with no button). No D-Star host file is checked for the default
  link, so it never takes the warn tone. Screenshots: `networks-keep-*`.
- **DMR:** one group per slot. A slot with a dynamic talkgroup rule has a
  *Talkgroup* number field with *Switch* (and *Clear* once FerroSpot switched
  it), with the slot's range under it; a pass-all slot is one line. On
  BrandMeister each slot shows its **static talkgroups** first, read from
  BrandMeister's public API (#413, decision 85): *Slot 2 · Static: TG 313136
  Missouri · Other talkgroups: key up from your radio*, or *Slot 1 ·
  Talkgroups: key up from your radio* with none. When the statics can't be
  read (offline, BrandMeister down) the slot just shows the second form: no
  error. Then one line on the parrot, *Parrot: private call 9990 from your
  radio*, and the last parrot call's result (below).
- **Parrot result (#447):** once the RF call to the parrot has ended, a
  verdict on its BER comes first, with a toned icon (`aria-hidden`) and the
  word in the sentence, so it never rests on colour: *Good: 0.4 % bit
  errors (aim for under 1 %).* (under 1 %), *Usable: …* (1 % up to 3 %) or
  *Poor: … Calls may break up.* (3 % or more). The levels live in
  `web/src/ber.ts` (`BER_HIGH_PCT`, `BER_POOR_PCT`) and are judged on the
  figure as shown, so a call that reads *1.0 %* is never *Good*. Under a
  *Poor* one, signed in and with a radio to calibrate (not a `null` modem),
  *Check the radio's calibration* opens Settings → Radio with focus on the
  *Calibration* heading (`/settings/radio?section=calibration`). Then one
  quiet line with only what was measured: the RSSI, and *Echo: 0 % lost*
  once the echo is back or *Waiting for the echo.* The echo gets no verdict
  (it is a network measurement). A call under 1 s says *Too short to judge:
  talk for a few seconds, then let go.*; one without a BER shows the figures
  alone; nothing is shown while it is on air or before the first one. The
  verdict sits in the section's polite live region, which changes once per
  call, so it is announced once, not on every frame. The call sheet's BER
  row of an RF call to the parrot (`station.dmr.parrot`, the route the
  Networks card's *No reply* check uses, see [Dashboard](#dashboard)) reads *1.4 %* with *Usable: aim for
  under 1 %* after it, and *Poor* adds the same link under the rows
  (following it closes the sheet); other RF calls keep the plain figure. The
  demo shows each verdict with `?demo-parrot=good`, `usable` (its echo
  arrives 10 s after the page loads) or `poor`. Screenshots:
  `img/screenshots/networks-parrot-*.png`,
  `activity-sheet-parrot-usable-mobile-dark.png`.
- **Brief by default, details on request (decision 85):** each mode's help
  is one line, with a native *How this works* disclosure (`HelpDetails.tsx`)
  holding the rest: for DMR what a static and a dynamic talkgroup are, *A
  private call to 4000 drops a dynamic talkgroup; statics stay.*, the full
  parrot instructions and when the statics were read; for YSF what linking
  does. The disclosures start closed with Display settings → *Help text:
  Brief* (the default, decision 99) and open with *Detailed*; the user
  can open or close each one, which changes no setting. M17 uses the same
  component, and D-Star link control does when it lands.
- **M17 (#704):** under the M17 section's row on the Networks page, which
  stays the only line that says what is linked. One form, in tab order:
  *Find an M17 reflector* (a search over the hotspot's `M17Hosts.txt` names)
  with its count line; at most 8 matches, which only **choose** (the chosen
  one is pressed and carries a check mark, its name fills the field and
  focus goes to the module choice; an exact name typed in any case is chosen
  too, and `M17-XOR C` typed in the field fills both); the module choice,
  on its own row and only once a reflector is chosen (below); one line, *Linking or unlinking restarts
  m17-gateway, so M17 is off the air for a few seconds.*, which both buttons
  are described by and which shows only while the provider's `how` is
  `restart`; *Link*, reading *Link to M17-XOR A* once both parts are valid,
  and *Unlink* while the config has a reflector (so a failed link can be
  dropped); then *How this works*. Enter in either field is Link.
  - **Module choice (#844, `links/ModuleChoice.tsx`):** the modules the
    reflector list offers, never encrypted ones: one to eight as wrapping
    segments (native radios, *Module of M17-SEC*, **C** Tri-State), nine or
    more as a native select starting *Choose a module*, a single one
    checked already. It starts on the module typed with the name, else the
    current link's on that reflector, else the newest *Recent* entry for it
    (a module no longer listed is skipped), else the only one. Recent
    records reflector and module once the stream confirms a link. Focus
    after a pick goes to what is left to choose, or Link. Where the list
    names none, and for your own entries, it is the one-letter *Module
    (A–Z)* field. A URF says *URF, multi-mode* after its name, gets an (i)
    and *Other module*, which swaps in the field (Esc on it empty, or a
    listed letter, brings the choice back). An unlisted letter typed for a
    downloaded reflector shows the amber warning *… doesn't list module Q.
    If it doesn't have one, the link fails …*. Link with none chosen says
    *Choose a module.* with focus on the first option; an unlisted module
    on an M17 reflector, or one listing only encrypted modules, is refused
    the same way. Nothing is sent. Screenshots: `networks-m17-modules-*`.
  - **Checked before anything is sent:** a mistake stays on its field
    (`aria-invalid`, the message tied to it, focus moved there) and Link
    stays enabled: *Type a reflector's name, then pick it from the matches.*,
    *M17-NOPE isn't in the M17 reflector list. Pick one from the matches.*,
    *A module is one letter, A to Z.* A module the reflector doesn't have
    (by the modules `reflectors.json` lists for it; not checked for one of
    your own, or one it lists none for) is refused by the hotspot before
    anything is sent (#819), in the server's sentence (*M17-BYG has no
    module B; it lists A. Nothing was changed: choose one of its
    modules.*), so the current link stays. The reflector and module that are
    linked already (the config has them and m17-gateway reports the link)
    send nothing: *Already linked to M17-DEMO C.* A link that failed can be
    sent again.
  - **Sending:** *Linking to M17-XOR A…* or *Unlinking…* with every field
    and button disabled. While an M17 call is on air the hotspot holds the
    request: *Waiting for the call on M17 to end. Nothing changes until
    then.* with *Stop waiting*, which ends the request (the hotspot then
    changes nothing), returns the panel to idle and hands focus to Link.
    The button goes once the call ends. A call that outlasts the hotspot's
    10 minutes: *The call on M17 is still going after 10 minutes, so nothing
    was changed. Try again once it ends.*
  - **Result, from the stream:** *Linked to M17-XOR A.* (the search field
    empties) or *Unlinked. The hotspot no longer relays a reflector.*; a
    *Link failed* for that reflector and module reported after the request
    in the row's own words (a failure of the old link meanwhile isn't the
    result); after 20 s with no report the same line as YSF, with System →
    Logs. **Still linking (#819, live only):** when m17-gateway has started
    the link (its `linking` report) but the reflector hasn't accepted it
    after those 20 s, the line is *Still linking to M17-XOR A… the
    reflector hasn't answered yet.* instead, the panel keeps following the
    stream with no second limit (a later *Linked* or *Link failed* is the
    result), and *Try again* (primary) and *Cancel* take the place of Link
    and Unlink. *Cancel* unlinks; *Try again* unlinks and then links to the
    same target, because m17-gateway ignores a link to the one it is
    already linking to. Either button goes once pressed, so focus goes to
    Link once the panel takes changes again (the result, or a refusal), as
    after *Stop waiting*. A live change is saved as the startup link too,
    without a restart (*How this works* says so), once m17-gateway reports
    it made: a link once the reflector accepts it (*Linked*), an unlink once
    it stands (decision 144). A refused link, one that never answers, or one
    replaced by a newer request saves nothing, so a restart goes back to the
    last link a reflector accepted. Screenshot:
    `networks-m17-still-linking-mobile-light`. *Saved,
    but m17-gateway didn't restart. Open System to check it.* when the
    restart failed; otherwise the server's sentence. Failures are in the
    error tone, in the same polite live region; focus never moves to it.
  - **Refused link (#847):** a reflector that refuses (m17-gateway's
    `failed` with reason `rejected`) leaves the hotspot with no link,
    because m17-gateway dropped the old one first. The row's chip reads
    *Link refused* and its detail *M17-BYG B refused the link. The hotspot
    is now not linked.* (*…isn't linked.* when nothing was up), here and
    everywhere the M17 state shows; an (i) after the detail, on Networks,
    says why a reflector refuses. The API's link state carries the link
    that was up as `previous`, and the panel offers **Relink to M17-BYG A**
    as the primary button, before Link, which turns secondary; Unlink goes.
    It's a normal link request with the usual settling. There's no Relink
    with no earlier link, after an Unlink, for a viewer, or when the earlier
    link is the one refused. A refusal FerroSpot makes before sending (an
    unknown reflector, an unlisted module) keeps its *…Nothing was
    changed…* sentence and offers no Relink, since nothing was dropped.
    A refusal saves nothing, so the default link stays what it was (#930).
    After your own Link press the sentence is only read out in the progress
    line, and focus goes to Relink (or Link). Screenshots:
    `networks-m17-refused-desktop-light`, `networks-m17-unlisted-module-desktop-light`.
  - **No reflector list yet:** the search and Link are disabled under *The
    hotspot hasn't downloaded the M17 reflector list yet. It usually arrives
    within a few minutes.*; Unlink still works. **A viewer** sees the row
    and *Sign in to change links.* only.
  - **Reflectors of your own (#740 part C):** a match that comes from
    *Your own entries* (Settings → Host files) is a match like any other,
    with the text tag *Yours* after its name, in the look of the browse
    view's *Recent* tag; its accessible name ends *, yours* (*M17-ABC,
    yours*). One that replaces a downloaded entry shows nothing else. One
    only you have shows its address after the tag, where a list with
    details would have them (*M17-ABC, m17.example.org, yours*), wrapping
    inside the match. Yours aren't grouped or pinned: the downloaded list
    keeps its order and one only you have sits where its name sorts
    (`listed` in `links/m17.rs`); the search finds yours by address as
    well as by name. Linking to one shows no extra warning: it is a listed
    reflector. *M17-NOPE isn't in the M17 reflector list. Pick one from the
    matches.* is followed by one link, **Add it to your own entries**, to
    `/settings/hostfiles#m17`, which opens that row and focuses its
    header. The other pickers get the tag and the link as their lists take
    entries of your own. Screenshots: `links-browse-yours-*.png`,
    `links-not-listed-add-own-mobile.png`.
  - The status bar's M17 sheet and the dashboard's *Change reflector* get
    the same panel in a later part of #704. Screenshots:
    `img/screenshots/networks-m17-*.png`.
- **Progress and result:** one polite live region under the controls reads
  *Linking to …*, then the result once the stream's `link` event shows it
  (*Linked to …*), or after 20 s that the gateway hasn't reported a new link,
  with System → Logs as a link. While a request runs the buttons do nothing
  and look disabled (`aria-disabled`), but the pressed one keeps the focus;
  if it is gone afterwards (*Unlink*), Link or the field gets it (#872).
  M17's controls are still `disabled`.
- **A call on air:** the hotspot answers `409`; the control then shows *A call
  is on air. Changing the link now cuts it off for everyone listening.* with
  *Change it anyway* and *Wait*, and moves focus to the question.
- **Failures** are the server's plain sentence when it passes the
  plain-language check (#108), otherwise the status's wording.
- The control is its own chunk outside the Networks page, loaded when a sheet
  opens. The demo answers the requests in the tab and "links" after 1.5 s;
  DMR slot 2 has a dynamic rule there, slot 1 passes every talkgroup, and
  both have a static talkgroup.

![Networks page with the link control](../img/screenshots/networks-desktop.png)

## Display settings

How this browser shows things, behind the sliders button in the sidebar's
foot (the status sheet below 600 px). Everything is stored in
`localStorage` and nothing on the hotspot, so a kiosk and a phone can differ.
The sheet says so. Every choice applies at once, app-wide, and in other open
tabs; *Reset to defaults* puts all of them back.

**Help on demand** (#572, decision 104). The sheet has five static lines:
*Kept in this browser only.* under the title, the Help text hint, *Nothing is
sent to the site until you open a link.* under Callsign lookup links,
*Problems always show.* under Status bar, and *Screen readers say the caller
when a call starts.* under Announce new calls. Time zone, Calls on the
Activity card, History window and Units have no line. The background of
Language, Short key-ups, Callsign lookup links (where the links are, and
whether this browser follows the station default), Show the duck, Open on
problems and Announce new calls (what else is said, the rate limit) is
behind an (i) [toggletip](#component-conventions) next to its name,
or one more line under it with Help text *Detailed*, as on the Settings
pages. Esc closes an open tip and leaves the sheet open. Each tip opens
right above the row that holds its (i), as wide as the sheet, so the pointer
can move onto a hover-opened tip without it closing. The Language tip opens
below its name (the sheet has no room above the first setting). Every string
of the sheet is in the catalogue (`display.*`; `DisplaySettings.tsx` is off
the i18n allowlist, so the lint fails on a new literal, and a test draws the
sheet in a marked catalogue).
Screenshots: `display-settings-desktop*`, `display-settings-mobile*` (top and
`-scrolled-`), `display-settings-tip-desktop-*` (an (i) open),
`display-settings-language-tip-mobile-*` (the Language tip open), both themes.

| Setting | Choices (default first) | Used by |
|---|---|---|
| Language | Automatic, then every language with a catalogue, in its own name with how much is translated (*Deutsch (12 % translated)*) | Every page's text and `<html lang dir>` ([docs/i18n.md](i18n.md#translations-on-demand-phase-b-308-decision-75), decision 75). *Automatic* uses a browser language only when it is at least 80 % translated; a picked language shows its translated text and English for the rest, so translators can preview partial work |
| Appearance | Auto, Light, Dark | Every page (the same preference as the Appearance button; *Auto* follows the system) |
| Clock | 24-hour, 12-hour | Every call time; the time columns widen for AM/PM |
| Time zone | This device's, UTC | Call times and log lines (#28; hams often log in UTC) |
| Short key-ups (kerchunks) | Under 1.5 s, Show them, under 1, 2 or 3 s | The Activity card and page, the heartbeat bar |
| Calls on the Activity card | Automatic (8, 6 on phones), 5, 8, 12, 20 | The dashboard card |
| History window | Last 24 hours, last hour, last 7 days, everything kept | The Activity page; the station map and messages when they land |
| Units | Metric (km), US (mi), both | Distances (station map) |
| Help text | Detailed, Brief (default) | Whether *How this works* disclosures start open (#413, decision 85); Brief, the default, keeps them closed (#509, decision 99). It also decides Settings' (i) notes (#569, decision 104): Brief shows the (i), Detailed shows each note's text under its field; the same in this sheet (#572). Hint: *Detailed shows all help text. Brief keeps it behind (i) and How this works.* Used by link control (Networks page, the Networks card's and pill sheets) and the Settings pages; first start can follow |
| Show the duck | On, off | The [rusty duck](#easter-eggs) easter egg |
| Status bar | Every pill shown: Live, hotspot name, frequency, modem, DMR, YSF, M17 (each can be turned off; problems always show) | The [status bar](#status-bar) (#186), also opened by *Customise status bar* |
| Callsign lookup links | *Station default (QRZ.com)* (names whatever the station's default is, *Station default (no links)* for Off), QRZ.com, HamQTH, RadioID.net, Off | The [lookup links](#callsign-lookup-links) on the Now card, in a call's details and in *Latest per station*. The (i) says which applies: *follows the station default* or *uses its own choice* (#304) |
| Dashboard cards | *Expand all*, *Collapse all*; *Open on problems* per card (System health and Services on; Radio, Modes, Networks off) | The dashboard's cards (see [Card anatomy](#card-anatomy)) |
| Screen readers: *Announce new calls* | Off, on | The [new-call announcement](#announcing-new-calls) (#313), on every page and in kiosk view |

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
decision 56, #297), or wherever the station's default sends it (below):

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
login, no proxy).

**The station default** (#304, decision 89). Settings → Station → *Callsign lookup
links* sets `[web] lookup` (`qrz`, the default, `hamqth`, `radioid` or
`off`; signed in only, and applying it restarts nothing). The hotspot sends
it in the status snapshot's `station.lookup`, to anonymous viewers too
(decision 53: while the anonymous view is on; with it off nobody sees the
dashboard without signing in). Which site a browser uses:

1. **Its own choice**, when it has made one in Display settings: a site or
   Off, QRZ.com included, stored in `ferrospot.display` as `lookup`.
2. **Otherwise the station default**: a browser with no `lookup` in
   `ferrospot.display` (every browser before #304, and every visitor)
   follows it, live, as the owner changes it. The first choice in Display
   settings, *Station default (QRZ.com)*, says where it goes, and the hint
   under the list says whether this browser follows the station or uses its
   own choice. Picking *Station default* again, or *Reset to defaults*,
   removes the browser's choice so it follows the station again.
3. **QRZ.com** while the hotspot hasn't said (the page is still loading, or
   an older server).

So a station that sets Off shows no lookup links to visitors, while a
signed-in operator who picked QRZ.com on their own laptop still gets them.

## Easter eggs

**The rusty duck** (#334, #369, decision 66). Now and then a rubber-duck
antenna, the stubby whip of a handheld without the radio, in rust tones (a
Rust pun) with a tiny bill at its tip, turns up in an empty spot of the
main area for 5 to 30 seconds (random). Clicking it plays a short quack
through the browser with a *Quack!* speech bubble, and then it hops away.

- **Where:** only on empty space in `<main>`. A random spot in its visible
  part is checked with `document.elementsFromPoint` every 8 px over the
  duck's box (its size for this visit, below) and an 8 px margin: every point must hit `<main>` with nothing
  above it but plain layout boxes (no text, control, image, list item or
  table, nothing with a background, border or shadow, i.e. no card, and
  nothing outside `<main>`: status bar, sidebar, sheets). The phone
  dashboard's swipe pages (`role="tabpanel"`) count as layout. Twelve random
  tries, then every spot on a 16 px grid of the visible part in random
  order, because a phone dashboard has only small gaps that random tries
  rarely hit (#366); with no free spot it skips that visit. It is `position: fixed` (no layout shift, no scroll)
  and leaves when the window resizes, the page scrolls, or a once-a-second
  check finds something under it (a card grew, a sheet opened).
- **When:** not before 2 minutes after load, then 3 to 15 minutes apart
  (random), counting only while the tab is visible; a hidden tab sends it
  away. It stays while it has focus or the pointer is on it. It fades in
  with a little pop and a one-time wiggle, so it gets noticed, and hops on
  a click; with `prefers-reduced-motion` it just appears and disappears.
- **Size:** it grows with the window, like `clamp(48px, 2rem + 2.5vw,
  68px)`: 48 px on a phone (little free room there), 64 px on a 1280 px
  window, 68 px on a full-HD or larger one; a fixed 40 px was easy to miss
  on a large high-DPI desktop (#369). The size is worked out once per visit
  (`duckSize` in `web/src/duck/place.ts`) and the free-space check uses it.
  It is a vector drawing that fills the button, so it stays crisp at any
  pixel density. Its colours are theme tokens (`--duck-body`,
  `--duck-accent`, `--duck-patina`, `--duck-outline`, `--duck-eye`,
  `--duck-bill` in `tokens.css`), so it follows the theme setting, the
  system's included: a dark rust duck with rust ribs on the light theme, a
  white rusty duck with rust accents and patina on the dark one. Its body is
  at least 3:1 on the page and the card colours in both themes
  (`contrast.ts`), with a soft drop shadow. In forced colours the tokens
  become system colours (a button-face body outlined in button text) and
  the shadow goes.
- **Quack:** a short recording of a real mallard hen, public domain (CC0
  1.0): one quack cut from ["Mallard Duck Quack Flying Away.wav" by
  WavJunction.com](https://freesound.org/people/WavJunction.com/sounds/456770/)
  on Freesound, trimmed to 0.36 s, mono, normalised to -3 dBFS with 8 ms
  and 45 ms fades, as a 3 KB MP3 (64 kbps; plays everywhere, iOS Safari
  included). It is listed on the Attributions page
  (`web/src/about/components.ts`). The file is a hashed `/assets/` file,
  fetched only when the duck first appears (never at page load, so the
  first-load budgets don't move), decoded on the shared AudioContext at the
  first click and played at a random rate of 0.92-1.08 and a slightly
  varied level; one click in five plays the mallard's descending series of
  2 or 3 quacks, each lower and quieter. If the recording can't be fetched
  or decoded (offline, or a deploy answered HTML for it), a synthesised
  quack plays instead: a reedy ~300 Hz buzz softened above 4.5 kHz, with
  noise-driven pitch jitter (3 %) and amplitude shimmer (15 %), breath
  through the same formants 16 dB under the voice, two nasal formants that
  open on "qua" and close on "ack" (900 → 1300 → 1000 Hz and 2200 → 2700
  → 2350 Hz), a damped beak click, a two-part envelope and a tiny room
  (two quiet echoes at 31 and 47 ms), peaking near 0.27. The first version
  was one clean pitch glide, which sounded like a cat's mew; a perfectly
  steady one sounds robotic. `quack.test.ts` renders the synthesis offline
  and checks that it is a quack (spectral centroid 900-2500 Hz, energy at
  both formants, a 250-350 Hz fundamental moving under 20 %, 0.25-0.45 s,
  no clipping) and not robotic (cycle-to-cycle jitter over 0.5 %). Only on
  a click, never on its own; without audio it stays silent.
- **Speech bubble** (#372): a click shows a bubble saying *Quack!*
  (`t('duck.quack')`), its tail pointing at the duck, for as long as the
  sound plays: `quack()` reports the real length (the recording's duration
  over its playback rate, or the synthesis's length), with a minimum of
  1.2 s, and after the 2-3 quack series until 0.4 s after the last quack.
  The duck stays while it shows; then it hops away. A second click while it
  shows plays another quack and starts the bubble over. It pops in gently
  (220 ms), and just appears with `prefers-reduced-motion`.
  - *Typography:* the bubble's text follows the UI type scale, set like
    the pills (the maintainer found the earlier free-sized 700 text looked
    foreign): `--font-sans` at 600, `--text-xs` (12 px) beside a duck under
    60 px (phones, tablets) and `--text-sm` (14 px) from 60 px (desktop),
    so it still grows with the duck but never lands between the scale's
    steps or near the 20 px page heading. Line height 1.5 and padding
    0.33 × 0.8 em give a pill's 28 px box at 12 px (32 px at 14 px);
    radius `--radius-control`.
  - *Scale:* the button carries `--duck-size` (its size this visit); where
    the bubble stands and its tail are multiples of it (`BUBBLE` in
    `place.ts`, drawn by `web/src/duck/Bubble.css`): a 0.15 × duck tail in
    the bubble's fill and edge, its near edge just past the bill (right),
    the head (left) or above the head. The text stays on one line
    (`white-space: nowrap`) and the bubble sizes to it, so a longer
    translation makes it wider, never clipped.
  - *Colours:* the UI's inverse surface pair, so it reads as a UI element:
    `--duck-bubble-bg` is `--fg` and `--duck-bubble-fg` is `--surface`
    (a near-black bubble with white text on the light theme, a light grey
    one with dark text on the dark theme), and `--duck-bubble-edge` is a
    1 px edge in the duck's rust (`--duck-accent`), so it still belongs to
    the duck. Text 17.5:1 (light) / 14.8:1 (dark) on the fill; fill and
    edge at least 3:1 on the page and the cards (edge 4.1-4.5:1 light,
    4.0-4.7:1 dark; `contrast.ts`). No shadow, like the pills. Forced
    colours: Canvas with CanvasText and a CanvasText border
    (`forced-colors.css`).
  - *Room, tablet and desktop (600 px and up):* the duck's spot is only
    taken with room for the bubble too. The text's width in the active
    language is measured once in an offscreen span at the bubble's weight,
    and the sides are tried in order, right, left, above (left first in a
    right-to-left language, the tail mirrored), with the same free-space
    check as the duck's box; the first free side is kept for the click.
  - *Phones (under 600 px):* the duck is placed alone, as before, so it
    still finds the small gaps of a phone page. On the click a free side is
    looked for the same way; with none, the side inside the viewport that
    covers the least content, but never a control (link, button, field,
    tab); with none of those either, no bubble, and the quack still plays.
  - It is `position: absolute` inside the fixed button and only ever
    placed wholly inside the viewport, so it never scrolls the page or
    shifts the layout.
  - *Translations:* `duck.quack` asks translators for their language's own
    duck sound, not a literal translation (German *Quak!*, French *Coin
    coin !*, Spanish *¡Cuac!*, Japanese *ガーガー*); they arrive through
    Weblate (decision 57).
  - *Accessibility:* decorative: `aria-hidden`, `pointer-events: none`, no
    live region (the button's name already says *Quack!*); the strict axe
    run is clean with it shown, in both themes, on a phone and a desktop
    (`web/e2e/duck.e2e.ts`).
- **Accessibility:** a real `<button>` named *Rubber duck antenna. Quack!*,
  48 to 68 px square (never under the 24 px target minimum), with the usual focus ring. It is the last element
  of `<main>`, so it never sits between a page's controls in the Tab order,
  it never takes focus, and when it leaves while focused, focus goes back
  to `<main>`. Nothing is announced when it appears: it is a joke, not news.
- **Switching it off:** Display settings → *Show the duck* (on by default,
  per browser), or `?duck=0` in the URL (`?duck=1` turns it on). It never
  shows on the [simple view](#simple-view), whatever the setting or the URL
  says: a kiosk has nothing to tap. `?duck=now` brings it in after a second
  and every 10 to 30 seconds, to show someone. It is always off under automation (`navigator.webdriver`:
  the UX suite, `scripts/screenshots.sh`), so screenshots and axe runs stay
  the same; tests force it on with `window.__ferrospotDuck`
  (`web/e2e/duck.e2e.ts`).
- **Cost:** its code (`web/src/duck/`) is a separate chunk of about 5.1 KiB
  gzip (3.9 KiB before the speech bubble) plus the bubble's 0.4 KiB style
  sheet, both fetched only once the page is idle; the first load carries
  only the setting and the loader.
- **Never in the way:** if its chunk can't load (gone after an update, or
  answered with HTML by a CDN) or it throws while drawing, the duck just
  doesn't come: one `console.debug` line, nothing on the page, no reload,
  and the page's error screen never sees it (#364, `web/src/duck/safe.ts`).

## Small screens: curate, then page

Phones and tablets never get the desktop dashboard squeezed into one long
vertical scroll.

1. **Curate per screen size.** Each card declares its variant per device
   class (table above). Cards that don't make sense on a phone (full charts,
   the Services list, System health detail) are left out there and stay
   reachable from their own section page.
2. **Phone (< 600 px): swipeable pages.** The dashboard is a row of pages,
   each fitting the viewport between the status bar and the bottom tab bar
   with no vertical scrolling (the document stays one viewport tall, so
   pull-to-refresh still works: [Scrolling](#scrolling-decision-76-375)). The
   stored pages give the card order; with none saved, the desktop grid's
   reading order (#426), by default Now with a combined health line (Now is
   always first: *Now first*, [The desktop grid](#the-desktop-grid)),
   Activity with the last ~6 calls and the heartbeat bar, Radio, then Networks and
   Modes, then the Satellites card while the hotspot offers it
   (`[gps] sky_card`, an optional card: #296 part B). CSS
   `scroll-snap-type: x mandatory`, no carousel library.
   - **Pages by height (decision 81).** The pager measures each card's
     own height and packs the pages in card order: one column on a phone,
     two on a tablet (filled top to bottom, then side by side, so the
     reading order runs down each column), as many cards to a column as fit
     the pager's height. Only the last page has room left. When every card
     fits on one screen there is a single page and no page nav. A card
     taller than the screen gets a page of its own and scrolls within it
     (decision 90). Cards that change height (a longer call list, the lazy
     Satellites card) repack the pages until the pager is first touched;
     after that a card that grows scrolls within its bound instead, and
     the pages stay until the pager's size changes. A card folded after it was seen open keeps its
     open height, so folding it leaves every card on its page: the cards
     under it move up, none jumps to another page. A card folded from the
     start (Health's "All OK" line) packs at its folded height. While editing the layout the stored pages are
     shown, which the edit controls move cards between. A size change
     (#842 part A) packs them by height as *Done* will, at the room view
     mode last had, so the preview shows the pages *Done* gives, cards
     pulled back onto earlier pages included; the resized card keeps the
     focus and the pager shows its page. The move arrows and *Hide* don't
     repack.
   - Pagination dots below the pages are a tab list (`role="tablist"`/`tab`,
     `aria-selected`, labelled "Page 2 of 3: Activity"), with previous/next
     buttons so it works without swiping, and ArrowLeft/ArrowRight. Only the
     shown page is interactive (the others are `inert`). The page turned to
     from these controls stays the shown one while its smooth scroll passes
     the pages between, so the keyboard focus on it is never lost; a touch,
     wheel or pointer on the track hands the scroll back to the user.
   - The last page shown is remembered per device. With
     `prefers-reduced-motion` the snap is instant.
   - The pages keep a margin from the screen edges so they don't fight the
     browser's back-swipe gesture. Bottom tabs switch sections; swipe
     switches dashboard pages only.
3. **Tablet (600–1023 px):** the same paged model with two columns per
   page, each page fitting the viewport. Desktop keeps the full
   rearrangeable grid. **A tall, wide viewport** (at least 900 px wide and
   900 px tall: a phone browser's desktop mode, about 980 px wide and 2000 px
   tall, or a large tablet held upright) gets the desktop grid instead of
   pages, whatever the pointer, with the document scrolling as on any
   tablet (decision 81).
   - **Short screens (#713).** Below 1024 px wide and at most 500 px tall
     (`SHORT_QUERY` in `deviceClass.ts`: a phone held sideways, an 800 x 480
     panel, a desktop zoomed to 400 %) the dashboard is in the short class
     (`.dashboard[data-short]`), still one page at a time. Its pages are one
     column on a tablet too, packed in card order by the room under the
     pager's top, at least one card to a page. Every card has its natural
     height: none is bounded, none scrolls inside itself, and a table still
     scrolls sideways in its own region. A page taller than the screen
     scrolls the document, which is only as tall as the page shown (the
     pages beside it take no height), and a page turned to while the
     document is scrolled down starts at its top under the status bar.
     Swiping, the dots and the remembered page work as above; a vertical
     scroll never turns a page. The spacing tokens are re-declared there: page
     padding and the gap between cards 8 px (`--space-2`), card padding
     12 px (`--space-3`); type sizes stay. Nothing animates as the class
     comes or goes. Card variants still follow the width, and `/simple` and
     the other kiosk routes ignore the class. Decisions 81 and 90 are
     amended for it.
4. **Layouts per device class.** Phone pages, tablet pages and the desktop
   grid are saved separately. "Edit layout" on a phone or tablet moves cards
   between pages and reorders them within a page; a page that overflows
   pushes its last cards on to the next page.
   - **Card sizes (#811, decision 136).** A card that offers more than
     Normal ([the sizes table](#dashboard)) gets a second row on its edit
     bar, under the move buttons and *Hide*: a segmented control, always
     *Compact · Normal · Tall*, with no visible label or helper text. It is
     a `fieldset` with a visually hidden legend (*Size of Activity*) and one
     native radio per segment, so Tab reaches the checked one and the arrow
     keys choose; each segment is at least 44 × 44 px. The chosen one is
     bold with a 2 px inset accent border and a check (a Highlight border in
     forced colours), never colour alone. A tap applies the size at once,
     with no transition, and the focus stays on the segment; a card that
     no longer fits its page (Tall after another card) moves on to the next
     one, which is shown, with the focus. Too narrow for one row (200 %
     text, a longer language) the segments wrap into full-width rows. The
     stored pages count a phone card as Compact one share, Normal its usual
     share and Tall a page of its own; on *Done* the pages are packed once
     afresh at the new heights, also on a pager touched before (decision 90
     amended), and when that changes how many pages there are the toolbar's
     status line says *Dashboard: 2 pages* once. The sizes are saved with
     the device class's pages (`sizes`, Normal left out) and follow the
     account; *Reset layout* sets every card back to Normal. Screenshots:
     `img/screenshots/dashboard-size-edit-*.png`,
     `dashboard-activity-tall-390x844-dark.png`,
     `dashboard-satellites-tall-390x844-dark.png`,
     `dashboard-short-844x390-compact-dark.png`.

     ![Edit mode on a phone: Activity's edit bar with Compact chosen](../img/screenshots/dashboard-size-edit-activity-390x844-dark.png)
5. **Long lists are paginated** (pages of about 20 with page controls), end
   in a bounded "Show more", or are a windowed list with a fixed bound. No
   endless infinite scroll: prototype lists are paginated, and the Activity
   and [Logs](#logs-page) pages draw only the rows in view of a history
   that is capped (see [Activity page](#activity-page)), so nothing loads as
   you scroll.

## Visual language

- **Theme:** follows the system (*Appearance: Auto*), with the manual toggle kept. Dark mode is
  tuned first for shack and kiosk use: deep neutral surfaces, not pure black.
- **Surfaces:** page < card < raised (sheets, palette), separated by tone and
  a 1 px border, with little shadow.
- **Type:** system UI font. Big numbers in Stat tiles; tabular figures
  everywhere numbers update; monospace for callsigns, IDs, talkgroups and,
  in call lists and sparkline readings, times, durations and values (#130).
  Words stay proportional.
- **Colour:** neutral UI with one accent. Status tones stay as defined in
  `tokens.css` (4.5:1; every pair checked by `web/src/contrast.test.ts`, see
  [Accessibility standard](#accessibility-standard)). Mode hues (DMR, YSF, D-Star, P25, NXDN, M17), always
  with the mode label; YSF, P25 and M17 marks (heartbeat slots, mode swatches)
  are striped, the others solid, and the hues stay apart with colour-blindness
  too (decision 63). RX green, TX red. Healthy states are quiet (an outline,
  muted words, a green tick); strong colour means a warning or an error
  (#130). Sparklines draw in the accent, never a status colour.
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
- **Motion:** short and only where it says something: sheets, the palette
  and popovers take `--motion` (160 ms), the beat on an active call
  `--motion-beat` (300 ms), and live and loading loops `--motion-loop`
  (1.6 s), as in [design tokens](#design-tokens). All of it is off under
  `prefers-reduced-motion`.

### Design tokens

`web/src/tokens.css` is the only place a size, weight, radius, gap, layer,
duration or colour is written down. Stylesheets use the tokens;
`web/src/tokens.test.ts` fails on a literal (its allowlist,
`web/tools/style-allowlist.txt`, only shrinks). Components use role tokens
(`--fg`, `--surface`, `--warn-fg`), never a hex value and never a brand
colour.

| Family | Tokens | Rule |
| --- | --- | --- |
| Type size | `--text-xs` 0.75rem, `-sm` 0.875, `-md` 1, `-lg` 1.25, `-xl` 1.75, `-2xl` 2, `-3xl` 2.5 | `rem` only, so the browser's text size works (WCAG 1.4.4). Inputs are `--text-md` or larger. |
| Kiosk type and gaps (#36) | `--kiosk-xs`, `-sm`, `-md`, `-lg`, `-xl`, `-2xl`, `-3xl`: about 16, 21, 25, 28, 33, 49 and 73 px at 800 × 480; `--kiosk-3xl-tall` for the callsign on a portrait screen; `--kiosk-space-sm`, `--kiosk-space`, `--kiosk-space-lg`: about 8, 16 and 24 px | Only for the simple view (`/simple`) and its hero. Each is `clamp(floor, share, ceiling)`: the share is a part of the container's width (`cqi`), capped by a part of the screen's height (`cqb`) so a wide, short screen still fits; the floor is in `rem`, so the browser's text size still works (WCAG 1.4.4). One layout then serves a 7" 800 × 480 panel and a 1080p screen without breakpoints. |
| Weight | `--weight-regular` 400, `--weight-strong` 600, `--weight-data` 700 | *Strong* for titles, labels, pills and what is pressed; *data* for callsigns and on-air tags. Hierarchy never rests on weight alone: pair it with size or colour (a bold face is missing for some scripts). |
| Line height | `--leading-tight` 1.15, `--leading-snug` 1.3, `--leading-normal` 1.5 | Unitless. *Normal* for anything that wraps. |
| Tracking | `--tracking-caps` 0.06em, `--tracking-tight` -0.01em | Only on the uppercase label style and on big figures. |
| Space | `--space-0-5` 0.125rem, `--space-1` 0.25 … `--space-6` 2rem | Every margin, padding and gap is `0`, `auto`, a space token or a component token. Logical properties only (`padding-inline`, `margin-block`, `inset-inline`). |
| Page and card space (#713) | `--card-pad` (`--space-4`), `--card-gap` (`--space-4`, between cards on a tablet page and in the short class), `--page-pad-top` (`--space-3`) and `--page-pad` (`--space-4`, main's other sides) | Re-declared in the short class (`main:has(.dashboard[data-short])`): `--space-3` card padding, `--space-2` for the rest. |
| Targets | `--target-touch` 2.75rem, `--target-fine` 2.25rem, `--target-min` 1.5rem | 44 px for anything pressed on touch, 36 px with a mouse, never under 24 px (WCAG 2.5.8). |
| Radius | `--radius-sm` 0.25rem, `--radius-control` 0.5, `--radius-card` 0.75, `--radius-pill`, `--radius-round` | Shape says role: a pill is a status you read, the control radius is something you press, the card radius is a container, small is a tag or mark. |
| Layers | `--z-raised` 1, `--z-bar` 5, `--z-banner` 10, `--z-nav` 20, `--z-popover` 30, `--z-overlay` 40, `--z-skip` 50 | No bare `z-index`. |
| Motion | `--motion` 160 ms with `--ease`, `--motion-beat` 300 ms, `--motion-loop` 1.6 s | All `0ms` under `prefers-reduced-motion: reduce`. An `animation` or `transition` uses a duration token or sits in a `no-preference` block (checked by the same test). |
| Shadow | `--shadow`, `--shadow-raised` | On what floats over the page (toggletip, sheet, palette, the settings review bar) and the lone sign-in card. Never on a dashboard tile or a card in a page's flow. |

Breakpoints are 600, 1024, 1280 and 1440 px (custom properties can't be
used in media queries, so they are written here), and the short class's
500 px height below 1024 px (`SHORT_QUERY`, read in script only: the CSS
follows `.dashboard[data-short]`).

### Fonts and other scripts

The app has no webfont: the system font covers every script the device has,
follows the user's font settings and costs nothing on a Pi Zero 2 W (NFR-1).
The base font stack never names a CJK, Arabic or Hebrew font; `<html lang>`
(set by `i18n/locale.ts`) lets the browser pick the face for the language,
and a named font for one language goes under `:lang(xx)` only. Text may
grow 40 % in translation ([i18n](i18n.md) rule 6): boxes with translated
text have no fixed width, text wraps before it is cut, and it is cut only
where the full text is one press away. A callsign is never cut.

### Do and don't

| Do | Don't |
| --- | --- |
| Neutral grounds, one accent, status colour only for status | Gradients, glow, glass, a second accent |
| Line icons from the one set, each with a word | Emoji as icons, decorative illustrations, a pulse with no state behind it |
| One thing per tile that is biggest | A wall of equal tiles; a card inside a card |
| Say what happened and what to do | "Something went wrong", "coming soon", marketing words |
| Use the tokens | A literal size, weight, radius, gap or colour in a stylesheet |
| Keep text out of images | A sentence inside an image; text built from pieces; a fixed-width label |
| Rust once, as the maker's mark ([`BRAND.md`](../img/brand/BRAND.md)) | Rust on a button, a link, a status or a chart |

Accessibility (decision 54) and translation (NFR-14) are part of the visual
language, not a later check: no choice of colour, type, shape or motion is
made that fails contrast, focus, reduced motion, text growth or
right-to-left layout.

## Terms

One word for one idea, everywhere: labels, chips, filters, column heads,
tooltips and accessible names (#130). New text uses these.

| Idea | Say | Not |
|---|---|---|
| Where a call came from | *RF* (over the air), *Network* (from the internet) | *Net*, *Internet*, *Radio* |
| The column of that | *Source* | *Via*, *Origin* |
| A caller's DMR ID | *ID 2345678* after the callsign; *DMR ID* as a field's label | a bare number |
| Mode and timeslot | *DMR TS2*, *YSF* (`callMode`), the same on every card and row | *DMR* alone for a DMR call with a slot, *TS 2* |
| Where a call went | *Target*: *TG 91*, a reflector's name (a YSF call from the network shows the reflector YSFGateway is linked to, never the gateway that sent it; a YSF call without one shows its *DG-ID 0*, #554) | *Destination*, *To* as a head |
| How long ago and how long | *22 s ago · lasted 22.0 s* | *22 s ago · 22.0 s* |
| A short key-up | *short key-up* (*kerchunk* in the docs) | *blip* |
| Calls per minute bar | *heartbeat bar* (docs only) | |

## Prototypes and requirements discovery

Screens not built yet get **clickable prototypes in the public demo**
(decision 21): Settings, System and first-run setup (now built), on mock data, each with a
visible "Prototype" marker. The demo says once that its data is simulated
and nothing is saved: a one-line banner above the app (*Demo: simulated data,
nothing is saved.*, a link to the project, and a dismiss button). Dismissing
hides it for that browser tab (`sessionStorage`) and moves focus to `main`;
the `aside` named *Demo* stays in the page, hidden, with the demo marker, and
the tab title keeps *(demo)* (#130). Prototypes exist only in `vite build --mode demo`; the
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
| Networks | none | "No mode with a network is on.", signed in with "Turn one on in Settings → Modes.", above the `Off:` line of the modes that are off (#415); a row per network while a mode is on |
| Services | none | n/a (the known services are always listed) |
| System health | none | n/a (always has rows) |
| Satellites | none | "Waiting for gpsd." while connecting; "No satellites reported yet." in place of the sky plot |

## Component conventions

- **Status:** `StatusChip` for any state, `Stat`/`StatGroup` for figures, `Callsign` for any callsign. Remote-station text in `<bdi>` (PR #119).
- **Buttons:** one primary (accent fill) per view at most, e.g. *Apply*; secondary is outlined; destructive actions (*Restart*, *Restore*) are secondary with error-tone text and always confirm. Labels are verbs that say what happens ("Restart DMRGateway", not "OK").
- **Confirmations:** a native `<dialog>` that says what will happen and for how long ("DMRGateway restarts. DMR is off the air for about 5 s."), with the safe choice focused first. Restarts and applies only; never for harmless actions.
- **Forms:** label above the field (with its (i) when it has one), at most one line of help below it (see Help text), the error below that with the error icon and what to do ("Enter a 7-digit DMR ID, e.g. 3100000"). Validate when a field loses focus, then live while the user fixes it. Errors from the server map onto fields (#110, #120). Secrets are write-only: the field shows "Saved (hidden)" and a *Change* button, never the value; with none stored it says *Not set*. A changed field says what it was (*Changed, was 1*) with *Undo*, and a field whose value differs from the default says it (*Default: 1*) with *Reset to default*; the words carry the meaning, and an accent edge beside a changed field only repeats it.
- **Help text** (decision 104): a field gets a static line under it only for what the user needs to fill it in right: a format or example the label can't carry, where the value comes from, what an empty field means, or a consequence for transmitting, privacy or signing in. One line, at most 100 characters, never the label, the unit or the range said again (units go in the suffix, ranges in the validation message). A section intro follows the same rule. Background (why, how it works, who sees it) goes behind the field's (i) toggletip, at most 240 characters, or for a procedure a section's *How this works* disclosure, closed with Help text: Brief. First-run, irreversible and licence moments may say more: reading is the task there.
- **Toggletip (i)** (decision 104, `web/src/Toggletip.tsx`): a button named "About {label}"; opens on click, tap, Enter, Space or a 300 ms hover; closes on Esc (only the tip: a sheet around it stays open, #572), a second press or outside; stays open while pointed at; one at a time (WCAG 1.4.13). Never for something the user must read. The icon is 16 px in a 24 px target with a mouse, 44 px on touch screens; the tip is a live region right after the button, drawn above its field so it never covers the field or its error. A tip opened by hovering closes when the pointer leaves; pressing the (i) while it is open that way keeps it open.
- **Page headings:** no subtitle that lists what the page shows.
- **Tiles:** one primary value per tile, first and largest. A fact has one home and other places link to it. Facts that change only when settings change (port, firmware, TCXO) live on System.
- **Calm when healthy:** an OK row is a tick and muted words. Pills are for card-header summaries and for states that need a look or are changing.
- **No filler:** no gradients, glow, emoji as icons or motion as decoration; no indicator without a live state behind it; no "soon" or "later" copy and no entry for an unbuilt page in release builds; no badge that isn't a state or a count.
- **Saving settings:** edits collect into a sticky *Review changes* bar ("3 changes · DMR and YSF go off the air"). Review shows the diff by page (secrets masked), the modes that go off the air and the services that restart, then *Apply*. Leaving with unsaved changes asks first.
- **Live figures:** `Stat` for a number, `Sparkline` for its recent trend (Grafana, Netdata). Charts update at most once a second, without animation, and never reflow the card.
- **Hover:** hover styles (a button's background, a row's tint) sit inside `@media (hover: hover)`, so on a touch screen a tapped button doesn't keep its hover background; pressed and focus states stay for everyone. `hover.test.ts` checks every stylesheet.
- **Pressed and static (#130):** what can be pressed answers the press. A call row (the dashboard's Activity card, the Activity page) and every pressable pill (the status bar's pills, its chip, the Live and health pills, a folded card's summary pills) take the `--hover` background while held down (`:active`), with a finger too; a pressed pill also gets an outline in its own text colour, because a neutral pill's fill is all but the hover colour. Call rows get no chevron: six to eight of them would be a column of noise on a 360 px card. A pill or badge that only states a fact (card rows, Modes, Networks, Services) has the default cursor, no hover change and no Tab stop; inside a control it takes the control's cursor. `pressed.test.ts` and `e2e/pressed.e2e.ts` check it.
- **Sheets and panels:** see [Navigation](#navigation); one sheet at a time, never a sheet on a sheet.
- **Lists:** bounded on screen (the dashboard shows the last 8, 6 on phone and tablet pages; long lists virtualise, #39). Times are relative and tick ("12 s ago") with the absolute time on focus or hover.
- **Messages:** plain language, say what happened and what to do next, no stack traces or internal names (#108, the plain-language check in PR #113). Hardware the UI has not been tried with says "untested" (NFR-10). Dashboard rows follow the same rule (#108): *Degraded* says to wait and then open System → Logs; an invalid config without a line or setting says where to look instead of showing the parser's text; a closed modem, a mode fault and a lockout each say what to check; *Disconnected* says to check the hotspot if it lasts. The error screen tells a page that failed to draw (*This page hit a problem*) from a piece of the page that didn't download even after the one automatic reload (#365): *Part of this page didn't load* says the hotspot may have been updated or the connection dropped, and to reload. Screenshots: `dashboard-problems-desktop`, `crash-chunk-mobile`. A request the hotspot refuses or fails says so in words, never with its path or HTTP status (those go to the browser console). One helper words every failed request, `web/src/httpError.ts` (#339, #108), so no page writes its own: no answer (*The hotspot did not answer. Check it is powered and on the network, then try again.*), 400/422 (*The hotspot refused the request. Reload the page and try again…*), 403 (*This needs another account.*), 404 from an older server (*The hotspot doesn't offer this yet. Update FerroSpot…*), 409 (*Something changed on the hotspot in the meantime. Reload the page…*), 413 (*…Remove some of it, then try again.*), 429 (*Too many requests in a short time. Wait a minute…*), 503 (*The hotspot is starting up or shutting down. Wait a minute…*), other 5xx (*The hotspot ran into a problem answering.* plus *Open System → Logs to see why* when signed in, else *restart the hotspot*). The server's own reason is shown only when it is a plain sentence (capital first, full stop last, no paths, codes or jargon): whole when it already has a next step, else followed by *Correct it, then try again.* or *Reload the page, then try again.*; developer text (*internal server error*) stays in the console. When the API sends message codes (i18n phase B, #308, docs/i18n.md rule 5), the helper translates by `code` first. **Links:** where a message names System → Logs, those words link to the Logs page (`web/src/ProblemText.tsx`; the link's name is its visible text). Screenshots: `settings-load-failed-mobile`, `security-save-failed-desktop`.
- **Disclosures** (`<details>`): the summary line is a target like any other, 44 px tall on touch screens and 24 px with a mouse (*Show as text*, the licence texts, *Forgot the password?*, *Where is the setup code?*).
- **Text is translatable** ([i18n](i18n.md), NFR-14): every visible string and accessible name comes from `t()` and `web/src/i18n/en.json`, as one whole sentence with its plural forms, never pieced together; callsigns, IDs and mode names sit in `translate="no"`. A new component that renders a literal fails `npm run lint`. The sign-in and setup pages are the worked example.
- **Prototype marker (demo only):** prototype pages carry a warn-tone "Prototype" chip beside the page heading and nothing more (#130): that the data is simulated and nothing is saved is the demo banner's to say, once.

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
- **Keyboard and focus:** everything works with the keyboard alone, in a logical order, with no trap and a visible focus ring; sheets and dialogs move focus in and give it back (to the control that opened them, also when a view inside takes focus first). Inside a sheet, Tab stops only at what is drawn and in the Tab order: not at a hidden or folded control, a roving row (`tabindex="-1"`) or an inert part, and once per radio group, as the browser does (`web/src/dialog.ts`, #478).
- **Touch:** targets at least 24 × 24 px, 44 px for primary actions on phones.
- **Forced colours:** in Windows high contrast and other forced-colour modes every mark stays visible and every state stays apart: filled marks (heartbeat bars, mode swatches, the live dot) are drawn in `CanvasText` (striped ones keep their stripes, a mask), pressed, current and selected items use `Highlight`/`HighlightText`, badges get an edge and the call on air a bar at its start (`web/src/forced-colors.css`, loaded last; nothing in it applies outside `@media (forced-colors: active)`).
- **Live data:** the stream updates regions politely (`aria-live="polite"`) and summarises (a new call, not every timer tick); nothing flashes more than 3 times a second. New calls are announced only when the user turns it on ([Announcing new calls](#announcing-new-calls)); the on-air timer is never in a live region.
- **Motion:** transitions are short and off under `prefers-reduced-motion`.
- **Checks:** the UX suite's axe tests (both themes, every page, plus the call sheet, palette, display settings and edit mode), keyboard journeys, and a manual screen-reader pass named in the PR. Known gaps live in `web/e2e/gaps.ts` with their issue, only with the maintainer's agreement.
  - axe runs every WCAG 2.0, 2.1 and 2.2 level A and AA rule, including `target-size`, which axe ships turned off, and a finding of any impact fails (`web/e2e/budgets.ts`): axe's impact rates how much one element hurts, not whether the criterion is met.
  - The accessible-name check (`web/e2e/lib/names.ts`) reads the page's ARIA snapshot and fails on any button, link, field, tab, option, dialog, image or navigation landmark without a name or with a generic one (*button*, *icon*, *click here*); it runs on every page, both error states and the open sheets.
  - Colour pairs: `web/src/contrast.test.ts` (see Colour pairs above, #311).

