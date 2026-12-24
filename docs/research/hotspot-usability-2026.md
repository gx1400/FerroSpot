# Hotspot usability research, 2026

Issue #418. What hotspot operators struggle with in Pi-Star, WPSD and
similar software, and whether FerroSpot's information layout, setup flow
and day-to-day workflows should change because of it.

Research done on 2026-12-20 from public pages only. No accounts, no posts,
no contact with anyone. Everything read was treated as data (AGENTS.md
rule 7). No code from WPSD or Pi-Star was read or copied (clean room).

**Summary.** Keep the information layout, with a few wording changes. Adjust
the setup flow: #127 is the right plan, but it misses the failures that
operators actually hit, above all frequency calibration, which FerroSpot
can't set at all today. Adjust the operating workflows: restart, backup and
calibration are the gaps. Nothing needs an overhaul.

## How this was done

- Pages were read with a web fetch tool. Only pages that were actually read
  count as evidence. Search-result titles and snippets of pages that could
  not be opened are **not** used.
- **Frequency** is marked honestly:
  - *one-off*: one source, or one report;
  - *recurring*: two or more independent sources, or a vendor or network
    page that lists it as a common problem;
  - *top complaint*: three or more independent sources, including vendor
    troubleshooting pages that put it first.
- **Severity** is how badly it stops a ham: 3 = no traffic at all, 2 =
  degraded or a long detour, 1 = an annoyance.
- **FerroSpot today:** *handled*, *partial*, *not handled* or *not
  applicable*, with the doc section, issue or PR.

### Sources

Fifteen independent sources (sites or organisations), 38 pages. Dates are
as the page shows them.

| ID | Source | Page | Date |
|---|---|---|---|
| BM1 | BrandMeister help | [Common connection issues](https://help.brandmeister.network/hotspots/common-connection-issues/) | undated (© 2026) |
| BM2 | BrandMeister help | [Hotspot security](https://help.brandmeister.network/dashboard/hotspot-security/) | undated |
| BM3 | BrandMeister help | [Dynamic vs static](https://help.brandmeister.network/talk-groups/dynamic-vs-static/) | undated |
| BM4 | BrandMeister news | [Hotspot security post](https://news.brandmeister.network/?p=448) | 2019-04-28, updated 2019-10-17 |
| BM5 | BrandMeister news | [News index](https://news.brandmeister.network/) (posts on 1xxxxxx IDs and RadioID verification) | 2025-01-22, 2026-06-15 |
| WP1 | WPSD manual | [Common symptoms](https://manual.wpsd.radio/troubleshooting/common_symptoms/) | 2026-11-29 |
| WP2 | WPSD manual | [Maintenance items](https://manual.wpsd.radio/maintenance_items/) | 2026-08-05 |
| WP3 | WPSD manual | [Initial startup](https://manual.wpsd.radio/initial_startup/) | 2026-08-05 |
| WP4 | WPSD manual | [Network configuration](https://manual.wpsd.radio/network_configuration/) | 2026-11-29 |
| WP5 | WPSD manual | [DMR2YSF](https://manual.wpsd.radio/modes/dmr2ysf/) | 2025-09-19 |
| TG1 | TGIF network | [Home page news](https://tgif.network) | 2026-11-10, 2026-12-07 |
| TG2 | TGIF network | [FAQ](https://tgif.network/faq.php) | undated |
| HS1 | MMDVM_HS firmware | [README](https://github.com/juribeparada/MMDVM_HS) | undated |
| HS2 | MMDVM_HS tracker | [#133](https://github.com/juribeparada/MMDVM_HS/issues/133) | 2020-11-19 |
| HS3 | MMDVM_HS tracker | [#145](https://github.com/juribeparada/MMDVM_HS/issues/145) | 2021-10-28 to 2023-01-28 |
| HS4 | MMDVM_HS tracker | [#159](https://github.com/juribeparada/MMDVM_HS/issues/159) | 2023-05-30 to 2025-07 |
| HS5 | MMDVM_HS tracker | [Issue list](https://github.com/juribeparada/MMDVM_HS/issues) (titles of #131, #153, #165) | 2020-11-16, 2023-01-22, 2025-01-13 |
| HS6 | MMDVM_HS tracker | [#170](https://github.com/juribeparada/MMDVM_HS/issues/170) | 2026-08-09 to 2026-12-20 |
| PD1 | Pi-Star dashboard tracker | [#89](https://github.com/AndyTaylorTweet/Pi-Star_DV_Dash/issues/89) | 2019-07-10 |
| PD2 | Pi-Star dashboard tracker | [#117](https://github.com/AndyTaylorTweet/Pi-Star_DV_Dash/issues/117) | 2020-09-02 |
| PD3 | Pi-Star dashboard tracker | [#128](https://github.com/AndyTaylorTweet/Pi-Star_DV_Dash/issues/128) | 2021-01-03 |
| PD4 | Pi-Star dashboard tracker | [#156](https://github.com/AndyTaylorTweet/Pi-Star_DV_Dash/issues/156) | 2022-08-16 |
| PD5 | Pi-Star dashboard tracker | [#188](https://github.com/AndyTaylorTweet/Pi-Star_DV_Dash/issues/188) | 2025-10-23 |
| PD6 | Pi-Star dashboard tracker | [#190](https://github.com/AndyTaylorTweet/Pi-Star_DV_Dash/issues/190) | 2026-02-10 |
| SR1 | SharkRF openSPOT4 manual | [Troubleshooting](https://manuals.sharkrf.com/openspot4/en/troubleshooting.html) | undated |
| SR2 | SharkRF openSPOT3 manual | [First steps](https://manuals.sharkrf.com/openspot3/en/first-steps.html) | undated |
| DH1 | dmrhub.ru guides | [Hotspot not working](https://dmrhub.ru/tech/en/hotspot-ne-rabotaet) | undated |
| DH2 | dmrhub.ru guides | [Pi-Star login and password](https://dmrhub.ru/tech/en/pistar-login-parol) | undated |
| DH3 | dmrhub.ru guides | [Codeplug mistakes](https://dmrhub.ru/tech/en/oshibki-codeplug) | undated |
| DH4 | dmrhub.ru guides | [WPSD](https://dmrhub.ru/tech/en/wpsd) | undated |
| SS1 | satsignal.eu (personal write-up) | [Hotspots](https://www.satsignal.eu/Radio/hotspots.html) | modified 2020-05-28 |
| RW1 | randomwire (blog) | [Testing a cheap DMR hotspot](https://buttondown.com/randomwire/archive/testing-a-cheap-dmr-hotspot/) | 2024-01-13 |
| OA1 | OARC wiki | [Pi-Star hotspot](https://wiki.oarc.uk/pi_star_hotspot) | modified 2025-02-28 |
| FC1 | feeding.cloud (blog) | [Upgrading a Pi-Star hotspot to 4.1](https://feeding.cloud.geek.nz/posts/upgrade-dmr-hotspot-pistar-4_1) | 2020-03-01, edited 2021-06-11 |
| QS1 | MMDVM troubleshooting checklist (qsl.net) | [Checklist PDF](https://qsl.net/n0djr/Files/MMDVM%20Troubleshooting%20Check%20List.pdf) | file dated 2026-06-13 |
| MN1 | Minnesota DMR | [BrandMeister password change](https://www.minnesotadmr.com/?p=1940) | comments 2021-03 to 2021-04 |
| VN1 | vnutz.com (blog) | [Fixing pistar-ysflink](https://www.vnutz.com/articles/fix_broken_pistar_ysf_link_command) | 2025-09-27 |
| DS1 | DroidStar | [README](https://github.com/nostar/DroidStar) | undated |

**Not reached** (each tried once, not retried):

- forum.pistar.uk: HTTP 403 to every thread.
- groups.io Pi-Star list: HTTP 402. No public YSF or MMDVM archive pages
  turned up.
- Reddit (r/amateurradio, r/hamradio, r/DMR) and its mirrors: refused.
- QRZ forums: 403.
- WPSD's own site and issue tracker (w0chp.radio, repo.w0chp.net): a bot
  check. forum.wpsd.radio needs a sign-in.
- wiki.brandmeister.network: a bot check.
- forums.radioreference.com and forum.sharkrf.com: the pages need
  JavaScript and came back empty.
- hamradiohotspot.com: the name didn't resolve. BridgeCom's Wi-Fi article
  had no readable steps.
- YouTube comment threads: not fetchable, skipped.

So the voices of individual users come mostly from GitHub trackers and
blogs. Vendor and network pages (BM1, WP1, QS1, SR1) stand in for the
forums: they list the problems their support sees most. A second pass with
a real browser on forum.pistar.uk and Reddit would strengthen the frequency
marks.

## Part 1: findings

63 findings. Severity and frequency are combined in the top 15 below.

### Networks and logins

| # | Problem | Software | Sources | Frequency | Sev. | FerroSpot today |
|---|---|---|---|---|---|---|
| 1 | The BrandMeister hotspot security password is confused with the SelfCare login. It is case-sensitive, and a pasted space breaks it. | Pi-Star, openSPOT | BM1, BM2, SR1, RW1, QS1 | top complaint | 3 | **Handled.** On a BrandMeister master the password help names the *Hotspot Security* password from SelfCare, not the SelfCare login, and says it is case-sensitive; a space at either end is warned about as it is typed (#440). *Auth failed* on the Networks card links to the network's password (#440). |
| 2 | BrandMeister's password box shows empty after *Save*, so users think it failed. | BM dashboard | BM2 | one-off | 1 | **Handled** for FerroSpot's own field: *Saved (hidden)* and *Change* (ux.md, settings editor, *Secrets are write-only*). |
| 3 | BrandMeister hotspot passwords must be 20 characters or less, without special characters; longer ones fail. | BM | BM2 | one-off | 2 | **Handled.** A BrandMeister password over 20 characters, or with characters other than letters and digits, is warned about in the field (#440); it is still accepted, as BrandMeister's own page words it as advice. |
| 4 | An empty hotspot password falls back to BrandMeister's shared default, so others can use your ID. | Pi-Star, openSPOT | BM4, MN1 | recurring | 2 | **Handled.** An enabled network without a password is refused by the server, with the error under the password field (#457), and the help says that without Hotspot Security BrandMeister accepts its public default password, which anyone can use with the ID (#440). FerroSpot itself sends no default: an empty field writes no `Password=` line. |
| 5 | When BrandMeister made unique passwords mandatory, most hotspots on one master dropped off the air for days. | BM | MN1 | one-off (event) | 3 | **Not applicable** as an event; #1 and #4 cover the lesson. |
| 6 | A new BrandMeister account takes 24 to 48 hours to approve; the hotspot can't log in until then. | BM | BM1, MN1 | recurring | 2 | **Handled.** *Login failed* on a BrandMeister network that refused the ID says BrandMeister's volunteers approve new accounts by hand, usually in about a day, sometimes more than two (#441; BrandMeister's [recovery](https://help.brandmeister.network/dashboard/recover-account/) and [registration](https://help.brandmeister.network/dashboard/register-for-an-account) help). |
| 7 | The callsign or DMR ID doesn't match the RadioID registration (zero typed as letter O, a changed callsign). | Pi-Star | BM1, BM5 | recurring | 3 | **Handled.** Settings → Station and System health warn when RadioID lists the ID for another callsign, checked against the local database (#184, #441). |
| 8 | Old 1xxxxxx IDs changed on RadioID don't update on BrandMeister and need a new ID. | BM | BM1, BM5 | recurring | 2 | **Partial.** A changed ID that RadioID no longer lists is warned about (#441); BrandMeister's side isn't visible to the hotspot. |
| 9 | RadioID's yearly verification (from 2026-07-01) removes unconfirmed IDs, which then fail to log in. | BM, RadioID | BM5 | one-off (new) | 3 | **Handled.** The check of #7 warns when RadioID no longer lists the ID (#441). |
| 10 | The same DMR ID logged in from a phone app (VoxDMR, QSO One) and the hotspot breaks parrot and routing; the fix is a unique ESSID. | WPSD | WP1, RW1, TG1 | recurring | 2 | **Handled.** Each DMR network picks a *Hotspot suffix (ESSID)*, whose (i) says each hotspot and phone app on one ID needs its own, or the logins knock each other off (#440, #622); quick-start §1. |
| 11 | TGIF: a wrong password keeps retrying, which brings emails and temporary blocks. The security key, account password and static-TG API token get mixed up. | Pi-Star, WPSD | TG1, QS1 | recurring | 2 | **Partial.** On a TGIF master the help names the *Hotspot Security Key*, not the account password or the Static TG API token (#440). Retries after a wrong key are DMRGateway's. |
| 12 | TGIF ESSIDs are 00 to 99; one passcode covers every hotspot on an ID. | TGIF | TG2 | one-off | 1 | **Handled.** The suffix select offers 01 to 99 (TGIF's current help centre lists 01–99; #622), and *Other login ID…* takes any other login; the TGIF password help says one key covers every hotspot on the DMR ID (#440). |
| 13 | TGIF static talkgroups need account security, not the legacy shared password. | TGIF | TG2 | one-off | 1 | **Not applicable** yet: no TGIF static control (#352 is BrandMeister). |
| 14 | BrandMeister's API key is separate from the hotspot password; users don't know they need it. | Pi-Star | RW1 | one-off | 2 | **Partial.** Statics are read from BM's public API without a key (#413, decision 85); editing them is #352. |
| 15 | After a power cut the clock is wrong (no RTC) and networks refuse the login. | WPSD | WP1 | recurring (vendor-listed) | 3 | **Partial.** Quick-start §7 explains the Zero 2 W clock; the clock check is GPS-only (#284). |
| 16 | The old TGIF password stays in the config after switching master, so the new master refuses it. | Pi-Star 4.1.10 | PD6 | one-off | 2 | **Handled.** One password per network entry (ux.md, Settings → Networks). |
| 17 | BrandMeister must be enabled in several places (DMRGateway's network switch, mode switch); one is missed. | Pi-Star | BM1, OA1 | recurring | 2 | **Handled.** One DMR switch and one network list (#355). |
| 18 | After an internet outage the hotspot doesn't reconnect until a reboot or power cycle. | Pi-Star | OA1 | one-off | 2 | **Partial.** s6 restarts a crashed service; no restart button yet (#112). |

### Modem and RF

| # | Problem | Software | Sources | Frequency | Sev. | FerroSpot today |
|---|---|---|---|---|---|---|
| 19 | High BER or no receive until the RX and TX offsets are tuned by hand; cheap TCXOs are hundreds of Hz off. | Pi-Star, WPSD, MMDVM_HS | HS1, SS1, QS1, WP1 | top complaint | 3 | **Partial.** `[modem] rx_offset_hz` and `tx_offset_hz`, in Settings → Radio → *Calibration* with help on which way to move (#438); no BER-guided check yet. MMDVMCal is #14. |
| 20 | MMDVMCal ignores the configured TX offset; the frequency jumps and drifts with temperature. | Pi-Star 3.4.8 | SS1 | one-off | 2 | **Not handled** (#14). |
| 21 | The wrong modem type or port is picked, so MMDVM-Host doesn't start (called "the most common" mistake). | Pi-Star, WPSD | WP1, WP2, QS1, RW1 | top complaint | 3 | **Partial.** No board list to pick from: the board and TCXO come from the firmware (Radio card, ux.md Dashboard §3); the port is still typed (quick-start §7). Detection is planned in #127 step 2 and #419. |
| 22 | Users don't know their TCXO (14.7456 or 12.288 MHz). | WPSD | WP2 | one-off | 1 | **Handled.** Radio card and System → Modem show it from the firmware. |
| 23 | A clone "duplex" board only works simplex; its markings can't be read. | Pi-Star | RW1 | one-off | 2 | **Partial.** The firmware's own description is shown. |
| 24 | Firmware flashing fails on clone hats ("failed to init device"), and fixing it needs soldering. | MMDVM_HS 1.5.2 to 1.6.1 | HS4, HS5 | recurring | 2 | **Not handled** (#14). |
| 25 | After a firmware upgrade the modem NAKs MMDVM-Host until the serial speed is changed. | MMDVM_HS 1.6.0 | HS3 | recurring | 3 | **Partial.** `[modem] speed` is a setting; quick-start §7 step 4. No hint in the UI. |
| 26 | Firmware updates and bootloaders fail (64-bit OS, USB bootloader, Pi 4). | MMDVM_HS | HS5 | recurring | 2 | **Not handled** (#14). |
| 27 | A duplex hat silently stops passing audio; only restarting MMDVM-Host fixes it. | Pi-Star 4.3.7, MMDVM_HS 1.6.1 | HS6 | recurring (3 users in one thread) | 3 | **Not handled.** No restart button (#112); the health check in #190 looks at start-up only. Networks' *No reply* (#446) covers the network side only: a hat that stops transmitting still logs the parrot's echo as received. |
| 28 | The modem link at 460800 baud freezes after about 30 minutes. | Pi-Star 4.3.4 | PD5 | one-off | 2 | **Partial.** Speed is a setting. |
| 29 | A simplex hotspot on a repeater-split channel, or a duplex one with equal RX and TX, or *DUP* set on a simplex node. | Pi-Star, WPSD | BM1, WP1, WP3, QS1 | recurring | 3 | **Handled.** Duplex switch, standard offsets and band check (#172, ux.md *Radio → Frequencies*); the frequency pill's sheet says what to program in the radio. |
| 30 | BER on a duplex hat climbs to about 30 % after a firmware change. | MMDVM_HS 1.5.2 | HS2 | one-off | 2 | **Partial.** BER is shown per call; no trend or warning. |

### Talkgroups and reflectors

| # | Problem | Software | Sources | Frequency | Sev. | FerroSpot today |
|---|---|---|---|---|---|---|
| 31 | The radio hears nothing: colour code, timeslot (TS1 on a simplex hotspot), RX group list or "colour code free" don't match. | any MMDVM, openSPOT | DH1, DH3, QS1, SR1, SS1 | top complaint | 3 | **Partial.** The Radio card shows the colour code and *TS2* simplex (ux.md Dashboard §3); quick-start §6. Nothing gathers "what to program in your radio" in one place. |
| 32 | Static, dynamic and auto-static talkgroups are confused; dynamic ones time out. | BM, TGIF | BM3, TG2 | recurring | 2 | **Partial.** Link control's *How this works* (#413, decision 85). |
| 33 | Adding static talkgroups from the dashboard fails or the button is greyed out. | Pi-Star 4.1.7 | PD3, RW1 | recurring | 2 | **Not handled** yet (#352). |
| 34 | The same talkgroup arrives twice (a static plus a manual link), giving ghost audio. | WPSD | WP1 | one-off (vendor-listed) | 1 | **Not handled.** |
| 35 | Linking fails: a delisted reflector, a mistyped name, a script bug with long reflector numbers. | WPSD, Pi-Star | WP1, VN1 | recurring | 2 | **Handled.** Picker from the host files with *Not in the host file* (#353); link control (#241). |
| 36 | DMR rewrite rules are wrong and nothing links. | WPSD | WP1 | one-off (vendor-listed) | 2 | **Partial.** Rules are kept but have no readable editor yet (ux.md, *Not yet*). |
| 37 | FCS rooms don't map to DMR talkgroups cleanly; unlinking from the radio takes several tries; WiRES-X is only partly reachable. | WPSD DMR2YSF | WP5 | one-off | 1 | **Partial.** YSF link and unlink in the UI (#241); no DMR2YSF. |
| 38 | A hand-edited host file is overwritten by the nightly update. | WPSD | WP1 | one-off | 1 | **Partial.** Sources are in the config (FR-10); local additions are #11. |

### Updates and upgrades

| # | Problem | Software | Sources | Frequency | Sev. | FerroSpot today |
|---|---|---|---|---|---|---|
| 39 | A unit ships with an image too old to reach BrandMeister, and upgrading it wipes the config. | Pi-Star | RW1 | one-off | 3 | **Handled.** The image updates itself (quick-start §4.3); the config is a separate file. |
| 40 | Major versions need a fresh SD card image and every setting typed again (Pi-Star 4.1 to 4.2, Pi-Star to WPSD). | Pi-Star, WPSD | DH4, WP2, FC1 | recurring | 2 | **Handled** for FerroSpot itself (one container, NFR-12). Host OS upgrades remain the owner's job. |
| 41 | An update fails or hangs: auto-update off, power lost mid-update, a failing SD card. | WPSD | WP1, WP2 | recurring | 2 | **Partial.** `podman auto-update` with rollback (untested); a health check is #190. The UI shows no update history. |
| 42 | Restore is fragile: a second click starts a second restore, there is no progress, passwords aren't in the backup. | WPSD, Pi-Star | WP1, WP2, FC1 | recurring | 2 | **Not handled** in the UI. Backup and restore is #12; quick-start §8 uses `tar`. |
| 43 | An upgrade turns settings back on (UPnP) or loses them (Auto AP), and the UI is slow while the OS upgrades in the background. | Pi-Star 4.1 RC | FC1 | one-off | 1 | **Not applicable.** |
| 44 | Network support's first answer is "update the software first". | BM | BM1 | recurring | 1 | **Handled.** About shows the build and *Check for updates* (#259). |

### Wi-Fi and networking

| # | Problem | Software | Sources | Frequency | Sev. | FerroSpot today |
|---|---|---|---|---|---|---|
| 45 | The dashboard can't be found: `.local` doesn't resolve, the address changed, guest-network isolation, slow first boot. | Pi-Star, WPSD | WP1, WP4, DH2, QS1 | top complaint | 3 | **Partial.** The host name comes from Raspberry Pi Imager (quick-start §2). FerroSpot adds a trap of its own: an address not in `FSP_ALLOWED_HOSTS` gets a 403, which names the address and the line to add (#444); quick-start §5.1 says how to find the Pi. |
| 46 | Wi-Fi won't join: interface down, special characters or spaces in the SSID, phone tethering settings. | Pi-Star | RW1, OA1, QS1 | recurring | 3 | **Not applicable.** Wi-Fi belongs to the host OS (quick-start §2, §3.1); there is no fallback access point. |
| 47 | Wi-Fi drops and needs a power cycle. | Pi-Star | OA1 | one-off | 2 | **Partial.** Power save off (#196, quick-start §3.1). |
| 48 | UDP modes break behind CGNAT, symmetric NAT or strict firewalls: no link, one-way audio. | WPSD, Pi-Star | WP4, DH1, QS1 | recurring | 3 | **Partial.** Quick-start §7 names the ports and the NAT and firewall fix; Networks shows *No reply* with that advice when a parrot call gets nothing back (#446). No link at all still reads *Not logged in*. |
| 49 | A firewall blocks local SNMP or NTP. | Pi-Star 3.4.8 | SS1 | one-off | 1 | **Not applicable** (host firewall). Metrics: [observability](../observability.md). |

### The dashboard and its data

| # | Problem | Software | Sources | Frequency | Sev. | FerroSpot today |
|---|---|---|---|---|---|---|
| 50 | The network status stays green after the DMR login fails; the error is only in the live log. | Pi-Star | PD1 | one-off | 3 | **Handled.** *Auth failed*, *Login failed* with the reason (#193; ux.md *Status bar*, *Dashboard*). |
| 51 | A transmission never ends on the dashboard; its duration keeps counting. | Pi-Star, WPSD | WP1, PD2 | recurring | 1 | **Partial.** Calls end from MMDVM-Host's events; untested against a network watchdog expiry on hardware. |
| 52 | P25 and NXDN show *Not linked* while they still pass traffic. | Pi-Star (M17 build) | PD4 | one-off | 1 | **Partial.** Link state from the gateways' reports; P25/NXDN are #13. |
| 53 | Caller details and talkgroup names don't show on single-core boards. | WPSD | WP1 | recurring (vendor-listed) | 1 | **Handled** on the floor board (#184 on the Zero 2 W); the Pi Zero W (armv6) isn't supported (FR-1). Talkgroup names are #245, #425. |
| 54 | Callsign data is wrong or missing in the activity. | Pi-Star | QS1 | one-off | 1 | **Handled** (#184, *Not in the RadioID.net database* explained). |
| 55 | BrandMeister's first troubleshooting step is to read the device's errors in BrandMeister's own dashboard, not on the hotspot. | BM | BM1 | recurring (vendor-listed) | 2 | **Handled.** Login errors show on the hotspot with the reason (#193), and the Logs page has filters (#28, ux.md *Logs page*). |

### Security

| # | Problem | Software | Sources | Frequency | Sev. | FerroSpot today |
|---|---|---|---|---|---|---|
| 56 | Default credentials (the same for dashboard and SSH) stay in place on exposed hotspots. | Pi-Star, WPSD | DH2, OA1, WP3 | recurring | 3 | **Handled.** No default password; setup code in the log (decision 33, ux.md *Signing in*); loopback by default (NFR-9). |
| 57 | There is no "forgot password" in the dashboard; only a reinstall or a backup gets you back. | WPSD | WP3, DH4 | recurring | 2 | **Partial.** *Forgot the password?* explains deleting `accounts.json`, which needs a shell; #204. |
| 58 | The setup access point is open. | WPSD | WP3 | one-off | 2 | **Not applicable** (no access point). |
| 59 | An upgrade turned UPnP back on. | Pi-Star | FC1 | one-off | 2 | **Not applicable** (no UPnP). |

### First setup and hardware

| # | Problem | Software | Sources | Frequency | Sev. | FerroSpot today |
|---|---|---|---|---|---|---|
| 60 | Each settings section has its own *Apply*, so edits are lost; the modem type resets during setup. | Pi-Star | OA1 | one-off | 2 | **Handled.** One draft for all pages, one review (ux.md, settings editor). |
| 61 | First boot takes 2 to 5 minutes and users give up before the dashboard answers. | Pi-Star, WPSD | WP3, DH2, OA1 | recurring | 2 | **Partial.** 37 s on the Zero 2 W (quick-start §6), but first setup needs SSH, `nano` and the container log (quick-start §4, §5). |
| 62 | A weak power supply causes reboot loops and modem dropouts. | Pi-Star, openSPOT | DH1, SR1 | recurring | 3 | **Not handled.** No under-voltage warning. |
| 63 | The SD card corrupts or settings don't save; the fix is a reinstall. | Pi-Star, WPSD | BM1, WP2 | recurring | 3 | **Partial.** Few SD writes (NFR-1 budget); the config is one file; no backup in the UI (#12). |

DroidStar's README (DS1) adds a comparison point rather than a finding: it
offers no support, and a USB modem on Linux needs ModemManager off and the
`dialout` group. FerroSpot's USB modems are #232.

## Part 2: analysis and recommendations

### Top 15

Ranked by frequency (top complaint 3, recurring 2, one-off 1) times
severity, then by how much FerroSpot could do about it. Ties go to the
problem that blocks a first call.

| Rank | Challenge | Findings | Score | Evidence | FerroSpot |
|---|---|---|---|---|---|
| 1 | RX/TX frequency offset and BER calibration | 19, 20, 30 | 9 | [HS1](https://github.com/juribeparada/MMDVM_HS) "adjust frequency offset, specially RXOffset"; [QS1](https://qsl.net/n0djr/Files/MMDVM%20Troubleshooting%20Check%20List.pdf); [SS1](https://www.satsignal.eu/Radio/hotspots.html); [WP1](https://manual.wpsd.radio/troubleshooting/common_symptoms/) | **Not handled**: offsets fixed at 0 |
| 2 | Radio and hotspot don't match: colour code, timeslot, group list | 31 | 9 | [DH1](https://dmrhub.ru/tech/en/hotspot-ne-rabotaet) "check the CC first"; [DH3](https://dmrhub.ru/tech/en/oshibki-codeplug); [QS1](https://qsl.net/n0djr/Files/MMDVM%20Troubleshooting%20Check%20List.pdf); [SR1](https://manuals.sharkrf.com/openspot4/en/troubleshooting.html) | Partial |
| 3 | BrandMeister hotspot password vs SelfCare login | 1, 3, 4 | 9 | [BM1](https://help.brandmeister.network/hotspots/common-connection-issues/) "It is case sensitive."; [BM2](https://help.brandmeister.network/dashboard/hotspot-security/); [RW1](https://buttondown.com/randomwire/archive/testing-a-cheap-dmr-hotspot/); [SR1](https://manuals.sharkrf.com/openspot4/en/troubleshooting.html) | Partial |
| 4 | Wrong modem type or port; modem not detected | 21, 25 | 9 | [WP1](https://manual.wpsd.radio/troubleshooting/common_symptoms/), [WP2](https://manual.wpsd.radio/maintenance_items/), [QS1](https://qsl.net/n0djr/Files/MMDVM%20Troubleshooting%20Check%20List.pdf), [HS3](https://github.com/juribeparada/MMDVM_HS/issues/145) | Partial (#127, #419) |
| 5 | Can't find the dashboard on the network | 45 | 9 | [WP1](https://manual.wpsd.radio/troubleshooting/common_symptoms/) "your network doesn't support mDNS"; [WP4](https://manual.wpsd.radio/network_configuration/); [DH2](https://dmrhub.ru/tech/en/pistar-login-parol) | Partial; `FSP_ALLOWED_HOSTS` adds a 403 |
| 6 | Callsign and DMR ID don't match the registration, or the ID is gone | 7, 8, 9 | 6 | [BM1](https://help.brandmeister.network/hotspots/common-connection-issues/) "make sure you typed a zero and not the letter O."; [BM5](https://news.brandmeister.network/) | Not handled |
| 7 | A duplex hat stops passing audio; only a restart helps | 27, 18 | 6 | [HS6](https://github.com/juribeparada/MMDVM_HS/issues/170) "recoverable only via MMDVMHost service restart"; [OA1](https://wiki.oarc.uk/pi_star_hotspot) | Not handled (#112, #190) |
| 8 | Weak power supply | 62 | 6 | [DH1](https://dmrhub.ru/tech/en/hotspot-ne-rabotaet) "Nine out of ten "mysterious" hotspot problems are power."; [SR1](https://manuals.sharkrf.com/openspot4/en/troubleshooting.html) | Not handled |
| 9 | SD card corruption, settings lost, and no easy backup | 63, 42 | 6 | [BM1](https://help.brandmeister.network/hotspots/common-connection-issues/); [WP2](https://manual.wpsd.radio/maintenance_items/) "a second, overlapping restore"; [FC1](https://feeding.cloud.geek.nz/posts/upgrade-dmr-hotspot-pistar-4_1) | Partial (#12) |
| 10 | NAT, CGNAT and firewalls break the network side | 48 | 6 | [WP4](https://manual.wpsd.radio/network_configuration/); [DH1](https://dmrhub.ru/tech/en/hotspot-ne-rabotaet) "the return UDP packets from the master can't find their way"; [QS1](https://qsl.net/n0djr/Files/MMDVM%20Troubleshooting%20Check%20List.pdf) | Partial (docs only) |
| 11 | Wrong clock after a power cut, so logins fail | 15 | 6 | [WP1](https://manual.wpsd.radio/troubleshooting/common_symptoms/) "Many digital voice networks reject connections from a device whose time is significantly wrong" | Partial (GPS only) |
| 12 | Same DMR ID twice: ESSID and phone apps | 10, 12 | 4 | [WP1](https://manual.wpsd.radio/troubleshooting/common_symptoms/); [RW1](https://buttondown.com/randomwire/archive/testing-a-cheap-dmr-hotspot/); [TG1](https://tgif.network) | Partial |
| 13 | TGIF's three secrets and its retry blocks | 11, 13 | 4 | [TG1](https://tgif.network) "The Static Talkgroup API Token used for Pi-Star talkgroup management is separate"; [QS1](https://qsl.net/n0djr/Files/MMDVM%20Troubleshooting%20Check%20List.pdf) | Not handled |
| 14 | Updates, re-imaging and migrations | 39, 40, 41 | 4 | [DH4](https://dmrhub.ru/tech/en/wpsd) "There is no direct in-place upgrade"; [WP2](https://manual.wpsd.radio/maintenance_items/); [RW1](https://buttondown.com/randomwire/archive/testing-a-cheap-dmr-hotspot/) | Mostly handled (container, #190) |
| 15 | Firmware flashing on clone hats | 24, 26 | 4 | [HS4](https://github.com/juribeparada/MMDVM_HS/issues/159); [HS5](https://github.com/juribeparada/MMDVM_HS/issues) | Not handled (#14) |

Already solved well by FerroSpot, and worth keeping: the network status
that lied (50), default passwords (56), settings lost between *Apply*
buttons (60), re-imaging for upgrades (40), simplex/duplex mix-ups (29) and
the reflector picker (35).

Wi-Fi joining (46) ranks high in the sources but is outside FerroSpot: the
host OS owns Wi-Fi. The quick start is the right place for it.

### Information layout

**What operators look for first.** In every source the first question is
"is my hotspot on the network?" (the red or green network indicator of WP1,
PD1), then "does my radio reach the hotspot?" (BER, RX), then "who is
talking, on which talkgroup?". FerroSpot's order (ux.md, *Principles* 1 and
3) matches: the status bar's DMR and YSF pills, the Now card, then
Activity. The persistent pills answer the first question on every page,
which Pi-Star's single dashboard page doesn't.

**What they can't find.**

- **Calibration.** Pi-Star and WPSD hide RX/TX offsets under an expert or
  advanced page (WP3). FerroSpot has no such setting at all (finding 19).
  It belongs on Settings → Radio, beside the frequencies.
- **What to program in the radio.** The facts exist but are spread out:
  the frequency pill's sheet (radio RX and TX), the Radio card (colour
  code, slots), link control (parrot 9990, talkgroups). The top-2 problem
  needs them on one sheet.
- **Recovery actions.** Restart (#112) and backup (#12) don't exist yet;
  the command palette lists actions as *Coming soon* (ux.md,
  *Navigation*). These are where operators go when something is stuck.

**What they misread.**

- **Two "Networks".** The top-level *Networks* page is the links now;
  *Settings → Networks* is the logins. A ham with a failed login will open
  the first. Suggest renaming the settings page *Network logins*, a
  wording change only (ux.md, *Settings sub-pages*).
- **Statics that aren't shown.** The DMR pill lists talkgroups heard, and
  its sheet says statics show once traffic arrives (ux.md, *Status bar*).
  Link control now reads BrandMeister's statics (#413); the pill sheet
  should use the same data so "no traffic" isn't read as "not linked".
- **Green means "logged in", not "working".** Like PD1, a hotspot can be
  logged in but pass no audio (finding 27, NAT in 48). FerroSpot's pills
  are honest about login state; a "no traffic from the network for N
  minutes while linked" hint would close the gap without new pills.

**Verdict: keep, with small adjustments.** The five sections, the status
bar and the cards fit how operators think. The changes are wording, one
sheet and two rows of health, not structure. This respects the maintainer's
wish to keep the UI's look.

### Setup flow

FerroSpot's first start today: flash the OS, prepare the host, edit
`ferrospot.toml` with `nano`, start the quadlet, read the setup code from
the log, create the admin (quick-start §2 to §5). #109 adds a "set up your
station" call to action; #127 plans a guided setup (station, modem, modes
and network, review and apply).

| Common failure | Sources | Pi-Star / WPSD | FerroSpot today | #109 / #127 as planned | Gap |
|---|---|---|---|---|---|
| Wrong frequency offset, high BER | 19 | Offsets on an expert page; MMDVMCal from SSH | Not possible: offsets are 0 | Not mentioned | **Large.** Add RX/TX offset to the schema and to setup step 2; a BER-guided check after the first parrot call. |
| BM password vs SelfCare, case, spaces, 20 characters | 1, 3, 4 | One password box, no hint | One help line; *Auth failed* after the fact | Step 3 "enter its credentials" | **Medium.** Per-network help (BM hotspot password, TGIF security key), checks for spaces and BM's limit, a warning when empty. |
| Colour code and timeslot on simplex | 31 | Settings only; the radio side is left to the user | Radio card shows CC and *TS2* | Not mentioned | **Medium.** Setup ends with *Program your radio* (frequency, CC, slot, parrot), and the parrot test as the last step. |
| Modem not detected, wrong type or speed | 21, 25 | Pick a board from a long list; `wpsd-detectmodem` on the CLI | Port and speed typed; board read from firmware | Step 2 "detect or select the port, show what it reports" | **Small.** #127 covers it; add a speed retry (115200, 460800) and the plain reason when nothing answers. |
| Wi-Fi | 45, 46 | Wi-Fi builder, auto access point | Host OS (Imager) | Not in scope | **Docs.** Stays with the host; the quick start already covers Imager and power save. |
| Can't reach the dashboard | 45 | `pi-star.local` | Host name from Imager; 403 for a name not in `FSP_ALLOWED_HOSTS` | Not mentioned | **Medium.** The 403 page should say which name to add; consider allowing the Pi's own host name and `.local` name by default (needs a decision: DNS rebinding, decision 17). |
| Callsign and ID typos, unapproved account | 6, 7, 9 | Nothing checks | Nothing checks | Step 1 "callsign, DMR ID" | **Small.** Check the pair against the local RadioID database (#184), and say that a new BM account can take 24 to 48 hours. |
| First boot is slow; setup needs a shell | 61 | 2 to 5 minutes, then a browser | 37 s, but SSH, `nano` and `podman logs` | #127 removes `nano`; the setup code still comes from the log | **Accepted.** The log-based setup code is a deliberate security choice (decision 33). The UI's hint (ux.md, *Signing in*) is the right mitigation. |

**Verdict: adjust.** The plan in #127 is the right shape and openSPOT's
wizard (SR2: owner, radio, frequency, network) confirms the order. But it
misses three of the five classic failures: calibration, the radio side
(colour code and slot) and network-specific password rules. Add those to
#127's acceptance, add the offset settings it needs, and end setup with a
parrot test, as openSPOT's echo and AutoCal do (SR1). Effort: the offset
setting is small (schema, render, Radio page); #127 grows from large to
large plus about a week.

### Operating workflows

| Workflow | What operators hit | FerroSpot today | Change |
|---|---|---|---|
| Change a talkgroup or reflector | Static/dynamic confusion (32), static editing broken (33), ghost duplicates (34) | Link control on Networks, the card and the pill sheets (#241); BM statics read-only (#413) | Keep. Finish #352 (edit statics). Later, warn when a talkgroup is both static and dynamic on a slot. |
| Parrot and audio checks | No reference for "good"; BER tuning is a video link (WP2) | Parrot line in link control with BER, RSSI and loss; quick-start says below 1 % BER is good | Adjust. After a parrot call, say whether the BER is good and, when it isn't, point to the offset setting. |
| Updating | Updates hang or fail silently (41) | Auto-update hourly, About's update check; rollback untested (#190) | Adjust. Show the last update and its result on System → Versions once #190 records it. |
| Reading logs | Errors only in the live log (50, 55) | Logs page with filters, download without secrets (#28) | Keep. Link health problems straight to a filtered log (done for several). |
| Recovering from failures | Restart a stuck service (27, 18), clock wrong (15), power (62), SD card (63), restore (42) | No restart (#112), no backup (#12); clock check needs GPS | Adjust. #112 and #12 first; add clock-sync and under-voltage rows to System health; a "modem silent" check that restarts MMDVM-Host when idle. |

**Verdict: adjust.** The day-to-day paths exist and are better than
Pi-Star's (link control without a restart, logs with filters, updates
without re-imaging). The gaps are recovery tools and a few health checks.
Effort: medium overall; most of it is already filed (#12, #14, #112, #190,
#352).

## Recommendations

| Area | Verdict | Why | Effort |
|---|---|---|---|
| Information layout | **Keep**, with small adjustments | Operators' first questions match the status bar and Now; only wording, one sheet and two health rows are missing | Small: a few days in total |
| Setup flow | **Adjust** | #127 has the right steps but misses calibration, the radio side and password rules, which are three of the top five failures | Medium: offsets ~2 days; #127 additions ~1 week on top of #127 |
| Operating workflows | **Adjust** | Recovery (restart, backup) and health checks (clock, power, silent modem) are the gaps; the rest is ahead of Pi-Star | Medium: mostly existing issues; new checks ~1 week |

Existing issues that this research says to move forward: #127 and #109
(setup), #112 (restart), #12 (backup and restore), #14 (calibration and
flashing), #190 (update health), #352 (BrandMeister statics), #419 (modes
follow the radio).

## Draft follow-up issues

For the maintainer's delegate to file after review. Each names its findings.
None is filed by this PR.

### D1. Radio: RX and TX frequency offset (calibration) settings

- **User problem:** Cheap hats are hundreds of Hz off, which gives high BER
  or no receive (findings 19, 20, 30). FerroSpot writes `RXOffset=0` and
  `TXOffset=0` (`render.rs`) and has no setting, so such a hat can't be
  fixed at all.
- **Acceptance:**
  - [ ] `[modem]` gains optional RX and TX offsets in Hz, with a range and
        a default of 0; existing configs load unchanged (NFR-12).
  - [ ] MMDVM-Host.ini renders them; golden files updated.
  - [ ] Settings → Radio shows them under the frequencies, with help in
        plain words (which way to move when BER is high).
  - [ ] Changing them reviews as an MMDVM-Host restart and waits for idle.

### D2. Parrot result: say whether the BER is good, and what to do

- **User problem:** Operators don't know what a good BER is and how to fix
  a bad one; WPSD points to a video (WP2). Findings 19, 30.
- **Acceptance:**
  - [ ] After an RF parrot call, link control and the call sheet say *Good*
        (below 1 %), *Usable* or *Poor*, with the threshold in words.
  - [ ] *Poor* links to Settings → Radio's offsets (D1).
  - [ ] Plain-language check passes; translated through the catalogue.

### D3. *Program your radio*: one sheet with everything the radio needs

- **User problem:** The most common reason a radio hears nothing is a
  colour code, slot or frequency that doesn't match (finding 31). FerroSpot
  shows these facts in three places.
- **Acceptance:**
  - [ ] One sheet, reachable from the Radio card, the frequency pill and the
        end of first-run setup: radio RX and TX frequency, colour code,
        timeslot (*TS2* on simplex), the parrot and the talkgroups on each
        slot, and *Admit: colour code* advice.
  - [ ] Copyable as text; readable on a 360 px phone.
  - [ ] No new look: the existing sheet and fact styles.

### D4. Network logins: per-network help and checks for passwords and ESSIDs

- **User problem:** The BrandMeister hotspot password is confused with the
  SelfCare login; TGIF has three different secrets; an empty BM password
  falls back to a shared one; duplicate IDs break routing (findings 1, 3,
  4, 10, 11, 12).
- **Acceptance:**
  - [ ] Help names the right secret per network: BrandMeister's *Hotspot
        Security* password (not the SelfCare login), TGIF's security key
        (not the account password or API token).
  - [ ] Warnings (not errors): spaces at either end; a BrandMeister password
        over 20 characters or with special characters. An enabled network
        with no password is an error instead: the server refuses it (#457).
  - [ ] The ESSID help says why a suffix matters (a phone app or second
        hotspot on the same ID).
  - [ ] *Auth failed* on the Networks card links to these fields.

### D5. Station check: callsign and DMR ID against RadioID

- **User problem:** A typo in the callsign or ID, an old ID or one removed
  by RadioID's yearly check stops every DMR login (findings 7, 8, 9).
- **Acceptance:**
  - [ ] Once the DMR ID database is loaded (#184), Settings → Station and
        System health warn when the station's ID is missing or belongs to
        another callsign.
  - [ ] No network call beyond the existing download (NFR-3).
  - [ ] *Login failed* mentions that a new BrandMeister account can take
        24 to 48 hours to approve.

### D6. System health: clock not synchronised

- **User problem:** After a power cut a Pi without an RTC has the wrong
  time and networks refuse it (finding 15). The clock check needs GPS
  today (#284).
- **Acceptance:**
  - [ ] System health shows *Clock: not synchronised yet* while the host
        reports no NTP sync, without GPS, readable from the rootless
        container (or the row is left out where it can't be read).
  - [ ] It clears by itself; tested with a fake source.

### D7. System health: under-voltage and throttling on a Raspberry Pi

- **User problem:** Weak supplies cause reboot loops and modem dropouts that
  look like software faults (finding 62).
- **Acceptance:**
  - [ ] Where the Pi firmware's under-voltage and throttling flags (what
        `vcgencmd get_throttled` reports) are readable without extra
        privileges, System health shows *Power: under-voltage seen* with
        advice on the supply; elsewhere the row is absent.
  - [ ] No `--privileged`, no new device by default (NFR-2).
  - [ ] Tested with fixtures; hardware result recorded.

### D8. Detect a modem that stops passing traffic, and restart it when idle

- **User problem:** A duplex hat can go silent until MMDVM-Host restarts
  (finding 27); a hotspot can stay down after an outage (finding 18).
- **Acceptance:**
  - [ ] A rule decides "silent" from what the feed already has (for example
        the modem stops answering status requests); documented, with the
        limits.
  - [ ] System health shows it; with an opt-in setting FerroSpot restarts
        MMDVM-Host through the idle gate (decision 70) and logs why.
  - [ ] Depends on #112.

### D9. Reaching the dashboard: a helpful 403 and the Pi's own names

- **User problem:** Not finding the dashboard is a top complaint (finding
  45). FerroSpot adds a 403 for a name not in `FSP_ALLOWED_HOSTS`.
- **Acceptance:**
  - [ ] The 403 page names the host it got and the setting to change, in
        plain words.
  - [ ] A decision (amending decision 17 if needed) on whether the host's
        own name and `<name>.local` are allowed by default.
  - [ ] Quick start: how to find the Pi's address (router list, Imager host
        name).

### D10. Rename *Settings → Networks* to *Network logins*

- **User problem:** Two pages are called Networks; someone with a failed
  login opens the live links page (Information layout, above).
- **Acceptance:**
  - [ ] The settings page, its palette entry and its links say *Network
        logins*; the path may stay.
  - [ ] ux.md updated; no change in look.

### D11. #127 acceptance additions

- **User problem:** The guided setup as planned skips calibration, the radio
  side and password rules (Setup flow, above).
- **Acceptance (added to #127, not a new issue):**
  - [ ] Step 2 offers the offsets (D1) and tries the usual serial speeds
        when the modem doesn't answer, saying why in words.
  - [ ] Step 3 uses D4's help and checks.
  - [ ] The last step shows D3's *Program your radio* and asks for a parrot
        call, then shows D2's verdict.

### D12. System health: linked but no network traffic

- **User problem:** A hotspot can be logged in yet pass no audio, behind
  NAT or with a silent master (findings 27, 48). Green pills hide it.
- **Acceptance:**
  - [ ] When a DMR network is logged in but nothing arrived from it after
        the operator keyed up on RF, Networks says so once, with the
        NAT and firewall advice from quick-start §7.
  - [ ] No false alarm on a quiet talkgroup: only after an RF call that
        expected an answer (for example a parrot call).
