# FerroSpot brand

The FerroSpot mark is a handheld radio whose antenna is a rubber duck: a
"rubber duck" antenna taken literally, with a duck head on a banded whip,
quacking on the air. Rust is the iron in *Ferro*.

There are two marks, cut from the same drawing:

| Mark | What it is | Use it at | Files |
|---|---|---|---|
| **Large mark** | Handheld radio with the banded duck whip and two signal arcs | 64 px and up | `svg/ferrospot-mark*.svg`, lockups |
| **Small mark** (icon) | The banded duck whip on its own, with the same two arcs | under 64 px | `svg/ferrospot-icon*.svg`, `svg/favicon.svg`, app icons |

The full radio stops reading below about 48 px, so never shrink the large
mark into a favicon, tab, sidebar or avatar. Use the small mark there.

## Colours

| Token | Hex | Role |
|---|---|---|
| Ink | `#23272E` | Mark and wordmark on light grounds |
| Ink, dark | `#EDE8E3` | Mark on dark grounds (wordmark `#F2EEE9`) |
| Rust | `#C8501E` | Bill, neck bands, screen wave; app-icon tile |
| Tile ink | `#1C1F24` | Bill and bands when the mark sits on the rust tile |
| Paper | `#F5F1EC` | Preferred light ground |
| Night | `#16191E` | Preferred dark ground |

Contrast: ink on paper 13.3:1, dark ink on night 14.5:1, rust on white 4.5:1,
rust on night 3.9:1, white on rust 4.5:1, tile ink on rust 3.6:1. All pass
3:1 for graphics.

Rust is a **brand** colour for the logo, app icon and favicon. It does not
replace the dashboard's UI accent (`--accent` in `web/src/tokens.css`) unless
the maintainer decides so separately.

## The brand in the app

The dashboard's own rules (tokens, type, components, motion) are the design
system in [`docs/ux.md`](../../docs/ux.md#visual-language). This is how the
brand meets it.

- **Rust is the maker's mark.** It shows once per screen at most: the tile in
  the sidebar, a lockup, the duck. Never on a button, a link, text, a chart
  or a status.
- **Why rust is not the accent.** As text it is under 4.5:1 on the light page
  (4.1:1), on input wells (3.9:1) and on every dark surface (3.6 to 4.2:1).
  A rust dark or light enough to pass sits too close to colours that already
  mean something: *degraded* amber, *error* and TX red, and the D-Star and
  M17 mode hues (decision 63 keeps those apart for colour-blind operators).
- **The tile on the app's surfaces:** 4.1:1 on the light page, 4.5:1 on a
  light card, 4.2:1 on the dark page, 3.9:1 on a dark card.
- **The wordmark on the app's page:** ink 13.6:1 in light, light ink 16.6:1
  in dark.
- **Fonts.** The app uses the device's system font for every script it
  supports. Space Grotesk has no Cyrillic, Greek, Arabic, Hebrew or CJK, so
  it stays in the logo files.

## Accessibility and translation rules for the assets

These are part of the brand, not extras, and no use of an asset may break
them (decision 54, NFR-14).

- A mark that carries meaning has a text alternative (*FerroSpot*) from the
  translation catalogue; a mark beside the product name is decorative
  (`alt=""`).
- The mark and the wordmark keep 3:1 or more against their ground. Use the
  dark files on dark grounds; never place a light file on a mid-tone.
- The wordmark is a logotype and stays an image. Text in an image can't be
  translated, resized or read aloud, so a new asset never adds words beyond
  the wordmark and the existing tagline lockups.
- Brand motion never carries information, and under
  `prefers-reduced-motion` nothing of the brand animates (the duck appears
  and leaves without moving).
- The marks don't mirror in right-to-left languages.

## Type

The wordmark is **Space Grotesk Bold** (SIL OFL 1.1), set at -0.03 em
tracking and **outlined to paths** in every SVG, so no font is needed to
render it. The tagline in the tagline lockups is Space Grotesk Regular, also
outlined. Inside the dashboard, keep the system UI font for the text
"FerroSpot" next to the icon; only the logo files carry Space Grotesk.
Licence: `licenses/SpaceGrotesk-OFL.txt`.

## Lockups

- `ferrospot-lockup(-dark).svg`: large mark left, wordmark right. The main logo.
- `ferrospot-lockup-tagline(-dark).svg`: adds "Digital voice hotspot in one container".
- `ferrospot-lockup-stacked(-dark).svg`: mark above the wordmark, for square spaces.

Keep clear space around a lockup equal to the height of the duck head on all
sides. Don't recolour, rotate, stretch, outline, add shadows or gradients, or
set the wordmark in another font.

## App icons and favicons

The small mark sits white on a rust tile, with the bill and bands in tile
ink. The tile works on light and dark browser tabs alike, so the favicon
needs no `prefers-color-scheme` switching (FerroSpot's CSP, `style-src
'self'`, would block the inline style that switching needs anyway).

| File | Size | For |
|---|---|---|
| `svg/favicon.svg` | vector, rounded tile | `<link rel="icon">` |
| `png/favicon.ico` | 16, 32, 48 | legacy browsers, optional |
| `png/apple-touch-icon.png` | 180, full bleed | iOS home screen (iOS rounds it) |
| `png/icon-192.png`, `png/icon-512.png` | rounded tile | the web manifest (`web/public/manifest.webmanifest`, #713) |
| `png/icon-maskable-512.png` | full bleed, 80 % safe zone | maskable manifest icon |
| `png/github-avatar-500.png` | full bleed | GitHub org or repo avatar |
| `png/social-preview.png` | 1280 x 640 | GitHub social preview |

## All files

```
svg/   ferrospot-mark, ferrospot-mark-dark          large mark
       ferrospot-icon, ferrospot-icon-dark          small mark
       ferrospot-lockup[-tagline|-stacked][-dark]   lockups
       favicon, app-icon, app-icon-maskable         tiles
       social-preview                               1280 x 640 source
png/   renders of the above (see table)
web/   BrandMark.tsx                                inline React marks for the dashboard
```

All SVGs are mask-free and style-free (plain paths with `fill-rule`), so they
render the same in browsers, GitHub, rsvg and Inkscape.
