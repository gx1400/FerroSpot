Taken for #844 part B (the M17 panel's module choice) on 2026-12-31 from
`vite build --mode demo` of the branch `feat/m17-module-choice` (on
`32b6a79c` plus this change), Playwright 1.66 (Chromium, the pinned image,
`--disable-dev-shm-usage`), reduced motion, UTC, signed in unless named.
Each image keeps its scene's earlier conditions, so before and after compare:
the new images and #847's scenes at 2026-12-19 12:00:34Z (idle in the M17
loop) with the demo notice dismissed, desktop 1280×800 and phone 390×844
with touch, at 2×, scrolled to the M17 tile; #704 part B's scenes as #556
retook them, on the Pixel 7 (`-mobile-`) or 1280×800 at 2× (`-desktop-`),
with the demo notice shown, on 2026-12-24 at the time each used. axe (WCAG
2.2 A/AA, target size on) found nothing in any of the 31 states taken, and
nothing scrolls sideways.

New, on `/networks?demo-m17`:
`networks-m17-modules-mobile-light`: *Recent* holding `M17-XOR C` before the
page loads, *m17-x* typed and M17-XOR picked. The segments **A** Main and
**C** Club net, with C checked (the module last linked there), and *Link to
M17-XOR C*. Focus moved to *Link*; it shows no ring, since the pick was a
tap.

`networks-m17-modules-one-mobile-dark`: *m17-u* typed, M17-USA picked. Its
one module, **A**, as a single segment already checked, and *Link to M17-USA
A*.

`networks-m17-modules-select-desktop-light`: *m17-m* typed, M17-M17 picked.
Nine modules, so a select labelled *Module of M17-M17* showing *Choose a
module*, focused, and *Link*.

`networks-m17-modules-urf-mobile-light`: *urf* typed, URF018 picked (*URF,
multi-mode* after its name in the match), *Other module* pressed and *q*
typed. The field shows *Q* with the (i) after its label, the amber warning
*URF018 doesn't list module Q. If it doesn't have one, the link fails and M17
stays unlinked.*, and *Link to URF018 Q*.

`networks-m17-modules-320-200pct`: 320×2600 at 2× with the root text at
200 %, URF018 picked. The *URF, multi-mode* tag wraps inside the match row,
the segments **A** All modes, **D** D-Star bridge and *Other module* take a
line each, and nothing runs past the edge. The row's *Linked to M17-DEMO C*
pill breaks inside words, as on `main` (#523, #755).

`networks-m17-modules-error-mobile-light`: *m17-e* typed, M17-EUR picked (A
and C, no names, none chosen), *Link* pressed: *Choose a module.* under the
segments. Focus is on the first segment, with no ring after the tap.

Retaken:
- `networks-m17-signed-in-mobile-light` and `-desktop-dark`: the empty panel
  has no *Module (A–Z)* box now (on the desktop it sat beside the search).
- `networks-m17-match-mobile-light`: *m17* typed, M17-XOR picked. The box
  with *A* became the *Module of M17-XOR* segments, with **A** Main tapped.
- `networks-m17-invalid-mobile-light`: M17-XOR offers segments now, so
  *A module is one letter, A to Z.* is shown where the field still is:
  *m17-demo* typed, M17-DEMO picked (it lists no modules), *7*, Enter.
- `networks-m17-no-list-mobile-light` (`=no-list`): no module box.
- `networks-m17-linking-mobile-dark` (12:01:50Z, right after *Link to
  M17-XOR A*), `-linked-mobile-light` (4 s later) and
  `-waiting-call-mobile-light` (12:00:50Z, a call on air): A picked as a
  segment. While busy the segments are disabled with the rest of the form.
  Linked, the choice goes with the search cleared. After *Link* the button
  disables and focus falls to the page, as before.
- `networks-m17-still-linking-mobile-light` (`=live`): M17-EUR **A**,
  because M17-EUR doesn't list B now. The disabled segments sit above *Try
  again* and *Cancel*.
- `networks-m17-refused-desktop-light`, `-refused-mobile-dark`,
  `-refused-why-mobile-light` and `networks-m17-320-200pct` (#847's refused
  state): no module box under the search.
- `networks-m17-unlisted-module-desktop-light`: *M17-DEMO* picked, *B*
  typed in the field (M17-DEMO lists no modules in the demo), and the amber
  warning *M17-DEMO doesn't list module B. If it doesn't have one, the link
  fails and M17 stays unlinked.*. Then *Link to M17-DEMO B* pressed, with
  #820's `422` in place of the hotspot's answer as before. A listed
  reflector refuses an unlisted module in the page now, before anything is
  sent.
- `dashboard-m17-networks-mobile-light` and `-dark` (the Networks page on
  the Pixel 7): no module box in the empty panel.

Checked and kept, being the same or differing only in the clock or in
what other PRs changed since: `networks-m17-signed-out-mobile-light`,
`networks-m17-refused-signed-out-desktop-dark`,
`dashboard-m17-refused-mobile-light`, `dashboard-m17-{desktop,mobile}-*`,
`dashboard-m17-networks-desktop-*` (none shows the panel) and
`statusbar-m17-expanded-*` (this change doesn't touch the status bar).
