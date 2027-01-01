Taken for #972 (the host's IP addresses in the simple view's strip, fs-ux's
UI criteria lines 23 to 27) on 2026-12-31 from `vite build --mode demo` of
`hermes/972-host-addresses-strip`, Playwright 1.66 (Chromium, the pinned
image, `--disable-dev-shm-usage`), reduced motion, 1× pixels, touch, UTC, the
demo notice dismissed, the clock fixed at the same demo moments as the #36
takes (12:03:07Z on air, 12:02:45Z idle, 12:03:24Z a network call).

Retaken: `simple-idle-800x480-light`, `simple-active-800x480-dark`,
`simple-active-1280x720-light` and `simple-network-1920x1080-dark` (the demo's
two interfaces: eth0 with IPv4 and IPv6, wlan0 wrapping under the first
address), and `simple-active-mobile-light` (`?demo-addresses=one`: one
interface, so no name, wrapping under the host name). New:
`simple-noaddress-800x480-light` (`?demo-addresses=none`). At 800×480 the
strip grows by one text line (56 px), the clock and pill stay on the host
name's row, and nothing scrolls. axe (WCAG 2.x A/AA, 2.2 AA, best practice)
found nothing on any of them.
