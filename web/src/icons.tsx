// Line icons as inline SVG: no icon font, no CDN (the CSP allows only `self`).
//
// Paths are adapted from Lucide (https://lucide.dev, https://github.com/lucide-icons/lucide),
// with circles and rectangles rewritten as paths so each icon is a list of `d` strings.
// Lucide is under the ISC licence:
//
//   Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of
//   Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.
//
//   Permission to use, copy, modify, and/or distribute this software for any purpose with or
//   without fee is hereby granted, provided that the above copyright notice and this
//   permission notice appear in all copies.
//
//   THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO
//   THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT
//   SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR
//   ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
//   OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE
//   USE OR PERFORMANCE OF THIS SOFTWARE.

/** A circle as a path. */
const c = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`

/** A rounded rectangle as a path. */
const rr = (x: number, y: number, w: number, h: number, r: number) =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${2 * r - w}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - h}a${r} ${r} 0 0 1 ${r} ${-r}z`

const ICONS = {
  // layout-dashboard
  dashboard: [rr(3, 3, 7, 9, 1), rr(14, 3, 7, 5, 1), rr(14, 12, 7, 9, 1), rr(3, 16, 7, 5, 1)],
  // activity
  activity: ['M22 12h-4l-3 9L9 3l-3 9H2'],
  // radio-tower
  networks: [
    'M4.9 16.1C1 12.2 1 5.8 4.9 1.9',
    'M7.8 4.7a6.14 6.14 0 0 0-.8 7.5',
    c(12, 9, 2),
    'M16.2 4.8c2 2 2.26 5.11.8 7.47',
    'M19.1 1.9a9.96 9.96 0 0 1 0 14.1',
    'M9.5 18h5',
    'm8 22 4-11 4 11',
  ],
  // server
  system: [rr(2, 2, 20, 8, 2), rr(2, 14, 20, 8, 2), 'M6 6h.01', 'M6 18h.01'],
  // settings
  settings: [
    'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
    c(12, 12, 3),
  ],
  // search
  search: [c(11, 11, 8), 'm21 21-4.3-4.3'],
  // sun
  sun: [
    c(12, 12, 4),
    'M12 2v2M12 20v2m-7.07-17.07 1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41',
  ],
  // moon
  moon: ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z'],
  // monitor
  monitor: [rr(2, 3, 20, 14, 2), 'M8 21h8M12 17v4'],
  // panel-left
  panel: [rr(3, 3, 18, 18, 2), 'M9 3v18'],
  // Display settings (#178): apart from Settings' gear.
  sliders: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M2 14h4', 'M10 8h4', 'M18 16h4'],
  // grip-vertical
  grip: [c(9, 5, 1), c(9, 12, 1), c(9, 19, 1), c(15, 5, 1), c(15, 12, 1), c(15, 19, 1)],
  // Dashboard edit mode (#426). Resize: two strokes across the end corner.
  resize: ['M21 10 10 21', 'M21 16l-5 5'],
  // Fit to content: a card's top and bottom edges closing on its content.
  fit: ['M4 4h16', 'M4 20h16', 'm8 9 4-4 4 4', 'm8 15 4 4 4-4'],
  // chevron-up / chevron-down / chevron-right / chevron-left
  up: ['m18 15-6-6-6 6'],
  down: ['m6 9 6 6 6-6'],
  right: ['m9 18 6-6-6-6'],
  left: ['m15 18-6-6 6-6'],
  // eye-off
  hide: [
    'M9.88 9.88a3 3 0 1 0 4.24 4.24',
    'M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68',
    'M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61',
    'M2 2l20 20',
  ],
  // eye
  show: ['M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z', c(12, 12, 3)],
  // x
  close: ['M18 6 6 18', 'M6 6l12 12'],
  // rotate-ccw
  reset: ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5'],
  // pencil (edit layout: not a grid, so it differs from the Dashboard tab, #130)
  edit: ['M21.17 6.81a1 1 0 0 0-3.98-3.98L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z', 'm15 5 4 4'],
  // cpu (modem)
  modem: [
    rr(4, 4, 16, 16, 2),
    rr(9, 9, 6, 6, 1),
    'M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2',
  ],
  // link
  link: [
    'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71',
    'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  ],
  // radio
  radio: [
    'M4.9 19.1C1 15.2 1 8.8 4.9 4.9',
    'M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5',
    c(12, 12, 2),
    'M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5',
    'M19.1 4.9C23 8.8 23 15.1 19.1 19',
  ],
  // globe (a call from the network, #130)
  globe: [c(12, 12, 10), 'M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20', 'M2 12h20'],
  // heart-pulse (health)
  health: [
    'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z',
    'M3.22 12H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27',
  ],
  // zap (action)
  action: ['M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z'],
  // user (callsign)
  user: ['M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2', c(12, 7, 4)],
  // lock (sign in)
  lock: [rr(3, 11, 18, 11, 2), 'M7 11V7a5 5 0 0 1 10 0v4'],
  // info (about)
  info: [c(12, 12, 10), 'M12 16v-4', 'M12 8h.01'],
  // external-link (callsign lookup, #297)
  external: ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
  // log-out (sign out)
  logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'm16 17 5-5-5-5', 'M21 12H9'],
  // The Logs page (#28): pause and resume following, copy, download.
  pause: [rr(6, 4, 4, 16, 1), rr(14, 4, 4, 16, 1)],
  play: ['M6 4l14 8-14 8Z'],
  copy: [rr(8, 8, 14, 14, 2), 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'],
  download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M7 10l5 5 5-5', 'M12 15V3'],
  // check (the chosen match in the M17 link control, #704)
  check: ['M20 6 9 17l-5-5'],
  // star (favourites in the browse view, #424)
  star: ['M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z'],
} satisfies Record<string, string[]>

export type IconName = keyof typeof ICONS

/** A decorative stroke icon in the current text colour. Pair it with text or
 * an `aria-label` on the control: the icon itself is hidden from assistive tech. */
export default function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg
      className={className ? `icon ${className}` : 'icon'}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  )
}
