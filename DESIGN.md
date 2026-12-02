# Kraeon Design System: "Stationery"

Mode: Operate (app UI). The world lends only type, palette, density, and one signature move. Layout, navigation and controls are standard and familiar (side rail, top bar, tabs, inputs, tables, dialogs). Chosen from `design-options/a-stationery.html` (Japanese stationery: Kokuyo Campus / Midori / Muji — index tabs, dot-grid pages, ink stamps).

Scene: people documenting processes at a desk, switching between the app they are recording and Kraeon. **Dark theme is the default**; light theme via the rail toggle or Settings → Appearance (persisted in `localStorage['kraeon.theme']`, applied pre-paint).

## Palette (CSS custom properties in `src/renderer/src/styles/tokens.css`)

| Token | Dark (default) | Light | Use |
|---|---|---|---|
| `--ground` | `#141518` | `#F5F6F3` | app ground (cool paper white in light, sumi in dark) |
| `--panel` | `#1C1E22` | `#FFFFFF` | panels, cards, rail |
| `--sunk` | `#23262B` | `#EFF1ED` | wells, hover rows, editor dot-grid field |
| `--line` / `--line-soft` | `#2C2F35` / `#262931` | `#DCDFDA` / `#E7E9E4` | borders / row separators |
| `--ink` | `#ECEDEA` | `#1B1D1F` | primary text |
| `--ink-2` / `--ink-3` | `#A4A8AE` / `#8E929B` | `#55595E` / `#64676E` | secondary / tertiary text (≥4.5:1) |
| `--accent` | `#7E9BFF` | `#2346B8` | primary action, selection, focus, links |
| `--accent-ink` | `#141518` | `#FFFFFF` | text on accent fills |
| `--accent-soft` | `rgba(126,155,255,.13)` | `rgba(35,70,184,.09)` | selected-row tint, focus halo |
| `--danger` | `#E0655B` | `#C33A32` | recording, destructive, revisions |
| `--success` | `#6FBF95` | `#2F7A55` | published stamp |
| `--warning` | `#D9A44A` | `#9A6212` | paused, warnings, saving |
| `--tab-blue/-green/-orange/-plum` | `#7E9BFF` `#6FBF95` `#E8915A` `#B57FC0` | `#2346B8` `#2F7A55` `#D2691E` `#7B3F8C` | index-tab palette (nav items, step rows, branch lanes) |
| `--dot` | `rgba(236,237,234,.07)` | `rgba(27,29,31,.09)` | editor canvas dot grid |

Legacy Drafting Set names (`--vellum`, `--sheet`, `--cobalt`, `--red-pencil`, `--rail`, …) remain as aliases to these tokens. `color-scheme` follows the theme so native controls/scrollbars match. Selection, caret, focus ring (2px accent) themed per theme.

## Type
- UI/body: **Hanken Grotesk** (variable, self-hosted `@fontsource-variable/hanken-grotesk`, offline-safe). Body 14px/1.5 chrome, 16px/1.6 reading view (65–75ch).
- Headings/wordmark only: **Zen Kaku Gothic New** 500/700/900 (`@fontsource/zen-kaku-gothic-new`, latin) — page titles, card titles, brand.
- Mono: **JetBrains Mono** only for real data: URLs, selectors, tokens, coordinates, revision IDs.
- Numerals: `font-variant-numeric: tabular-nums` for step numbers, counts, dates. Functional text floor 11px.

## Shape and depth
- Radius 6px controls, 10px panels. Panels: 1px `--line` border + soft offset shadow (`--shadow`).
- Index tabs: 6–7px rounded protrusions in the tab palette on the right edge of active nav items and selected step rows.
- No gradient text, no glass, no colored side-borders >1px, no eyebrow/kicker labels, no hard offset shadows.
- Icons: `lucide-react`, 1.5px stroke. No emoji/unicode glyph icons.

## Signature moves
1. **Ink-stamp step marker**: every step marker is a 24px rounded-square stamp — number inside (branch steps show letter+index once, e.g. "A1"/"B1"); filled accent when the step is selected/open, outlined otherwise. Same component in step list, screenshots, reading view, exports.
2. **Click marker**: on screenshots, stamp + short straight leader ending in a small ring at the exact click point (from `click` data, never baked into the image).
3. **Index tabs + dot grid**: editor step rows and nav items get protruding colored tabs; the editor canvas behind the step card is a faint 16px dot grid. Branch lanes/keys use the tab palette (first path green, second plum, then orange/blue).
4. **Status stamps**: Published = small round thin-bordered stamp (rotated −2°, uppercase); Draft = outlined pill with a dot.
5. **Title block**: guide header keeps the ruled stationery card (Title, Workspace, Author, Created, Revised, Rev, Steps) on panel ground.
6. **Revision mark**: red-pencil "r{n}" tag on steps edited after capture.

## Motion
State transitions 140ms ease-out; skeleton shimmer for loading; spinner for busy. Respect `prefers-reduced-motion` (transitions/spinner/skeleton animation disabled).

## States
Every view ships hover (`--sunk`), focus-visible (accent ring), disabled (50% opacity), loading (skeleton on `--sunk`/`--panel`), empty (one sentence + the action that fills it), error (names the problem and the fix, `--danger` text).

## Not yet migrated
Still on the old Drafting Set/Archivo look (out of scope for the Stationery pass): guide **exports** (HTML/PDF/GIF/MP4/markdown), **share/embed/public pages** (`/s/`, `/embed/`, server-rendered), the **recording HUD + countdown overlay**, and the **browser extension**.
