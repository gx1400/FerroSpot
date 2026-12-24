# FerroSpot documentation

| Document | What it covers |
|---|---|
| [Quick start](quick-start.md) | **Start here:** a Raspberry Pi + MMDVM hat from a blank SD card to a first call on the air, commissioning checklist, troubleshooting, updates and backups |
| [SX1255 quick start](quick-start-sx1255.md) | M17 on the M17 Project SX1255 shield: host prep, receive-only config and the first receive check (TX untested) |
| [Upgrade notes](upgrade-notes.md) | Changes an update makes to how an existing install behaves, and how to keep the old behaviour |
| [Requirements](requirements.md) | Goal, functional and non-functional requirements (with IDs and status), out of scope |
| [Architecture](architecture.md) | Components, API, data flows, storage, hardware interfaces, build and delivery |
| [UX](ux.md) | Page map, navigation, status bar, dashboard cards and visual language (decisions 25 and 27) |
| [Internationalization](i18n.md) | Translatable text, message codes in the API, locale formatting, right-to-left, translation workflow (decision 57, NFR-14) |
| [One radio or many](fleet.md) | Where FerroSpot runs (SBC, VM, Docker, Kubernetes), hubs and nodes, and the fleet UI (decision 32) |
| [Authentication](auth.md) | Logins, the setup code, API keys and scopes for radios and hubs, hub links, audit (decision 33) |
| [Security model](security.md) | What is protected and from whom, the security requirements SR-1 to SR-19, how findings are tracked and what each review checks (NFR-15) |
| [Decisions](decisions.md) | Design decisions and their reasons |
| [Methodology](methodology.md) | Issue tracking, branches and reviews, quality gates, testing strategy, UI screenshots |
| [Style guide](style-guide.md) | Coding, scripting, container, CI, commit, and documentation conventions |
| [Host preparation](host-prep.md) | One-time host setup per hardware platform |
| [Nextion displays](nextion.md) | Nextion wiring and settings, screen layouts, and which screen field shows what (decision 43) |
| [D-Star](dstar.md) | D-Star settings, DStarGateway's host files, link control and which network logins need a registration (decision 79) |
| [APRS-IS](aprs.md) | FerroSpot's own APRS-IS client: settings, the write-only passcode, the station beacon, login, keepalive and reconnect, the device ID, and the gateways' APRS left off (decision 110, #236) |
| [Reverse proxies](reverse-proxy.md) | Running behind Caddy, nginx or Traefik: trusted proxies, forwarded headers, the public URL, stream timeouts and security notes (decision 68, #205) |
| [Observability](observability.md) | Prometheus metrics at `/metrics`: turning it on, who may scrape, every metric, scrape configs and alert examples (decision 61, #299) |
| [Host files](hostfiles.md) | The verified upstream source of each host file (DMR IDs, reflectors, talkgroups), its format, terms and checks (FR-10, #11) |
| [Host-file method research](research/hostfiles-method.md) | How hotspots get reflector host files: options, measurements, upstream terms and the chosen method (#431, decision 87) |
| [Resource budgets](resource-budgets.toml) | Memory, CPU and SD-card write budgets for the floor board (NFR-1, decision 22), read by `scripts/resource-check.sh` |
| [Size baseline](resource-baseline.toml) | Image and web bundle sizes for the size ratchet, read by `scripts/size-check.sh` |
| [Hotspot usability research, 2026](research/hotspot-usability-2026.md) | What operators struggle with in Pi-Star, WPSD and similar hotspots, and what it means for FerroSpot's layout, setup and workflows (#418) |
| [Rig test: CW ID timer](rig-tests/cw-id-timer.md) | The over-the-air check of the CW ID timer on the test beds (decision 92, #382) |
| [Agent practices](agent-practices.md) | Optional advice for running AI agents here: splitting work, watchdogs, reviews |

UI screenshots for review: [`img/screenshots/`](../img/screenshots/).
Work in progress: [GitHub issues](https://github.com/gx1400/FerroSpot/issues) and
[milestones](https://github.com/gx1400/FerroSpot/milestones).
