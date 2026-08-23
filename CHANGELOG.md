# Changelog

All notable changes to the Sustainable FSA style kit. Format follows
[Keep a Changelog](https://keepachangelog.com); versioning follows the SemVer
policy in [README.md](README.md) — **PATCH** = fix with no observable-contract
change · **MINOR** = additive · **MAJOR** = any rename, removal, or default
change.

Releases are immutable directories: `vX.Y.Z/` is a byte-copy snapshot with a
`MANIFEST.sha256`, re-verified by CI on every run. A bad release gets a new
patch version, never an edit.

## [0.4.1] — 2026-08-23

One fix, on the tiled county path, and it is a fix to v0.4.0's own new code:
**hiding a retired layer stack must not touch a data-driven paint property.** No
API, selector, token or default changed — a drop-in bump from 0.4.0, and a
necessary one for any consumer using the buffered swap.

### Fixed

- **`TypeError: this.expression.evaluate is not a function`, from inside a
  render.** v0.4.0 hid every layer of a retired stack by setting its opacity to
  zero, and the hover layer's `line-opacity` is not a number — it is
  `['case', ['boolean', ['feature-state','hover'], false], 1, 0]`, because the
  halo is drawn by feature state. Flipping that property between the expression
  and `0`, while the zero-duration transition v0.4.0 declares on it is in force,
  leaves MapLibre's paint binder for the property holding a value whose
  `expression` has no `evaluate`. The **next feature-state change** — the next
  mouse move over a county, or the next `recolor()` — then throws inside
  `updatePaintArray`, which is inside a render: an uncaught page error, not a
  rejected promise, so whatever transition it belonged to simply stops half-way.

  Found in lfp-explorer's CI, which hovers and swaps closer together than a
  developer's machine does — a view switch left the app on the outgoing view with
  four cascading failures behind one page error — then reduced to forty lines. The
  reduction is what made it actionable, and it isolates the two ingredients:

  | what is flipped | transition declared | result |
  | --- | --- | --- |
  | `line-opacity` (data-driven) | yes | **throws, every round** |
  | `line-opacity` (data-driven) | no | clean |
  | `line-width` (a constant) | yes | clean |

  So the hover layer is now hidden by `line-width` — a plain number in both
  states — and its `line-opacity` expression is never written again. Every other
  layer in the stack hides by an opacity that was already a constant.

  Two assertions in `tools/check-tiled.mjs` (81 now) hold the invariant rather
  than the symptom: **no transition in the stack governs an expression**, and
  the one layer whose opacity IS data-driven is hidden by width. Reverting
  either fails both.

## [0.4.0] — 2026-08-23

**Changing county authority no longer shows the reader a hole.** One change, on
the tiled path, and it is the one an app cannot make for itself: `swapVintage()`
is double-buffered and `await`-able, and `warmGeometry()` lets an app load the
next archive before it is asked for. MINOR rather than PATCH because the tiled
path's layer id STRINGS moved and the swap's return type changed; the TopoJSON
path is byte-for-byte what it was.

### Fixed

- **A change of authority used to be three wrong maps in half a second.**
  Measured in lfp-explorer, switching a drought map from the 2025 Census
  counties to the FSA LFP determination boundaries — local server, warm CDN,
  per-frame sampling of what the fill layer was actually rendering:

  | | what the reader saw |
  |---|---|
  | t+359 ms | **grey** — `removeFeatureState()` had run and the repaint had not; ~100 ms |
  | t+460 ms | **the new dataset's numbers on the old authority's polygons**; ~100 ms |
  | t+563 ms | **blank** — `clearTiles()`, nothing drawn at all; ~400 ms |
  | t+963 ms | the new archive |

  All three came from one source trying to be two things. The middle one is the
  serious one, and it is the one no consumer could see coming: **`setUrl()` does
  not clear tiles when it is called, it clears them when the new TileJSON
  resolves.** An app that awaited the swap before painting — lfp-explorer did,
  deliberately, with a comment saying why — still painted one dataset's numbers
  onto another authority's boundaries for as long as the pmtiles header and
  directory reads took. That is the misregistration this fleet treats as a wrong
  map (HOUSE-STYLE §7), arriving through the one call that was supposed to
  prevent it.

  Now: the incoming archive gets its own source and its own six layers at zero
  opacity, is given the colours and the selection while nobody can see it, and
  is flipped to only once it is really drawable. The outgoing stack keeps
  drawing the last true picture until that instant. `tools/check-tiled.mjs`
  asserts it by reading PIXELS — Connecticut is eight traditional counties on
  dd22 and nine planning regions on census 2022, so colouring one blue and the
  other green makes every frame of a swap classifiable: **every sampled frame is
  one authority or the other, never grey and never background.**

- **The feature-state wipe and the repaint are one task on both paths.** The
  wipe is still necessary — state is keyed by id and survives `setData()` and
  `setUrl()`, so a stale id would keep the old authority's colour — but
  `swapVintage(counties, { colors })` now applies the new colours in the same
  task, so no frame of `--no-data` grey can escape between them.

### Added

- **`handle.warmGeometry(counties)`** — load an archive drawable without showing
  it, so a later swap to it is a paint property and nothing else. The signal is
  intent: `pointerenter` or `focus` on the control that would cause the swap is
  about the half-second an archive needs. Best-effort by contract; a warm-up
  that fails costs a slower swap and nothing else.
- **`addCountyLayers({ buffers, swapTimeoutMs })`**, `GEOMETRY_BUFFERS` (2) and
  `SWAP_TIMEOUT_MS` (8000). `buffers` is how many archives may be resident,
  counting the one on screen: the second is what makes going BACK instant, and
  it is a knob because it is not free — a retired stack is transparent rather
  than hidden, so it goes on requesting tiles for the current view (~200 KB per
  camera settle on this family). `buffers: 1` gives that up and keeps the
  blank-free swap. The cap is a ceiling at every instant, including while a swap
  or a warm-up is in flight: an arriving archive is trimmed into the cap as soon
  as it is built, because a resident stack is one asking for tiles.
- **`handle.geometry()`** — `{front, resident, cap, pending}`, for a harness or a
  debug readout.

### Changed

- **`swapVintage()` returns a Promise** of
  `{flipped, key, timedOut, reused, superseded}`. `timedOut` means it flipped on
  the ceiling rather than on evidence, the same shape and the same obligation as
  `captureCompositeMap()`'s. `superseded` means a later swap won the race — the
  reader's last request is always the one that lands, including when that
  request is "back to where I was", which cancels the swap in flight.
- **Tiled layer ids carry a stack slot suffix**: `sfsa-county-fill#0`,
  `sfsa-county-line#0`, … and `#1` for the next archive. **Read
  `handle.layers`** — which is what it has been for since v0.3.0 — and read it
  at the moment of use.

  The alternative was canonical ids for the front stack and suffixes for the
  buffer, and it was rejected on purpose: a retired stack is transparent, not
  hidden, so it still answers `queryRenderedFeatures`, and a consumer holding
  the literal `'sfsa-county-fill'` would have read the right geometry after an
  even number of swaps and a plausible-looking wrong one after an odd number.
  This kit has shipped that failure shape twice (the missing `sourceLayer` in
  0.3.0, the `['id']` filter in 0.2.1). With every id suffixed a stale literal
  names no layer at all, which is loud.

  **The geojson path keeps the canonical six, unsuffixed.** It has no buffering
  to need slots — `setData()` swaps geometry in place without a blank — and
  there is no reason to break a consumer that has been drawing TopoJSON since
  0.1.0. `tools/check-tiled.mjs` asserts that half too.
- **`initCountyTooltip` re-asks which layer to query on every move** instead of
  capturing one at init, for the same reason.
- **A disposed handle throws when asked about geometry** (`handle.layers`,
  `.counties`, `.sourceId`, `featureRef()`) rather than answering with the stack
  it used to have — every one of those answers becomes an id handed to MapLibre,
  where a stale one is a silent no-op. `setHover(null)` / `setSelected(null)`
  stay safe after dispose, so a tooltip torn down after its handle cannot throw.

## [0.3.1] — 2026-08-23

One fix, on the tiled county path: **an aborted tile request is silent again.**
No API, selector, token or default changed, so this is a drop-in bump from
0.3.0 — and a necessary one for any consumer with a console-clean gate.

### Fixed

- **Cancelling a tile request no longer reaches the console as an error.**
  MapLibre aborts requests it no longer wants, and it is right to: a camera
  move, a `setUrl()` (which calls `clearTiles()`), or removing a map all cancel
  whatever is in flight. Cancelling a fetch for geometry nobody wants is
  correct behaviour and has to be silent.

  It was not. MapLibre decides whether a rejection was an abort with exactly one
  test — `function at(t) { return t.name === "AbortError" }` — and an aborted
  `fetch()` does not always reject with that name. When the abort lands at the
  network layer rather than through the signal, Chrome rejects with
  `TypeError: Failed to fetch` (`net::ERR_ABORTED` in the request log). Name
  `"TypeError"`, so MapLibre fired an `ErrorEvent`, and with no `'error'`
  listener that is a `console.error` reading, unhelpfully, just **`Error`**.

  Two real consequences. A consumer with a console-clean gate failed it on
  ordinary map interaction — this was found as an intermittent
  `console clean · export run` failure in lfp-explorer's harness, against an app
  that was working perfectly, and it took a `requestfailed` listener to see that
  the "error" was an `ERR_ABORTED` on a range request. And a consumer *without*
  such a gate got noise that would hide the tile failures that do matter.

  `registerTileProtocol()` now wraps the protocol handler: if the abort
  controller really was aborted, the rejection is re-thrown as an
  `AbortError` — the language MapLibre understands. **Anything else is re-thrown
  untouched.** A 404, a CORS refusal or a genuine network drop still surfaces,
  which is the point of not simply swallowing rejections there.

### Gates

`tools/check-tiled.mjs` grows four assertions and now runs 53. Three drive the
cancellation paths that actually occur — re-pointing a source three times while
tiles are in flight, and removing a map with tiles outstanding, both of which
must be silent — and the fourth is the **negative control**: a source pointed at
an archive that does not exist must still report. Without that one, "silent" and
"swallowed" would be indistinguishable, and the deliberate 404 it provokes is
named in the console-clean check rather than dodged by not testing for it.

## [0.3.0] — 2026-08-22

The county module can now draw its counties from **PMTiles vector tiles**
instead of TopoJSON. Purely additive: `loadCounties()` takes the same argument
and returns the same shape, `addCountyLayers()` adds the same six layers with
the same ids and the same paint expressions, and **an app that changes nothing
renders exactly what it rendered on 0.2.1.** The tiled path is reached only by
asking for it, through `loadCountyIndex()`.

Why it exists: a single simplified TopoJSON cannot be both small enough to boot
with and detailed enough to compare boundary authorities at high zoom — and it
cannot express more than one authority at all. There are now three that matter
(the FSA composite, the FSA LFP determination boundaries, and eighteen annual
Census vintages), and which one a dataset belongs on is *policy*. So this module
takes a sidecar URL and asks no questions: `BOUNDARY_INDEX_URLS` carries the two
FSA vintages and nothing else, because "the vintage follows the program year" is
the only boundary policy the kit owns.

Admitted under the two-consumer rule: **lfp-explorer** is the pilot — it needs
three disagreeing county sets, one per dataset, which the TopoJSON path cannot
represent — and **fsa-lfp-eligibility-web** / **fsa-lfp-eligibility** are
county-choropleth apps that will need the same Census vintages.

### Added

- **`loadCountyIndex(url, { key })`** — fetch + decode a county index sidecar
  (`sfsa-county-index/1`), promise-cached per URL for the session. The tiled
  counterpart of `loadCounties()`, taking a URL rather than a vintage because
  there are far more tilesets than there are FSA vintages.
- **`_decodeIndex(json, { key, baseUrl })`** — the sidecar decode, underscored
  and exported for the same reason `_decodeTopology` is. Returns the same shape
  minus the geometry: `index` and `names` are the same Maps, `fc` and
  `statesMesh` are `null`, and `tiled: true` is the marker.
  - `index` holds **records** — `{id, county, state, bbox}` — not Features.
    A `{type:'Feature', geometry:null}` stand-in would satisfy every truthiness
    check and make `countyCentroid()` silently return `null`, which is a fly-to
    landing nowhere.
  - `bounds` is **read, not recomputed**, which is the opposite of the TopoJSON
    path's rule and deliberate: on this path it is the fixed definition of the
    coordinate space, not a measurement of one tileset's geometry.
  - `tiles.url` is resolved **relative to the sidecar**. The sidecar names its
    own archive, so a producer can rename or content-hash it and no consumer
    changes a line. Never compose an archive filename in app code.
- **`TILE_BASE`, `BOUNDARY_INDEX_URLS`, `registerTileProtocol()`** and the
  tiled branch of `addCountyLayers` — one vector source with two source-layers,
  since the counties and the state mesh live in the same tile of the same
  archive.
- **`handle.featureRef(id)` / `handle.sourceRef()` / `handle.sourceLayers` /
  `handle.layers` / `handle.tiled`.** `layers` is the six ids by role, so an app
  inserting its own layer can anchor to `handle.layers.selectedCasing` instead
  of indexing `layerIds`.
- **`countyCentroid()` accepts a sidecar record.** The two paths give the *same
  number*, and that is why the sidecar publishes a bbox rather than a centroid:
  this function has always returned the mean of the feature bbox, so a `?lng&lat`
  deep link minted on one path still lands on the other.
- **`swapVintage()` refuses to cross transports**, loudly. A layer's source type
  and its `source-layer` are both fixed when the source is created, so there is
  nothing to swap — `dispose()` and re-add is the honest cost.
- **`MAX_BOUNDS_PAD_DEG`** (map.js) — the cage padding, named and exported
  because **re-caging is the consumer's job and there is no helper for it.** An
  app whose extent changes after boot has to re-point four things and only three
  have a method; the fourth is
  `map.setMaxBounds(padBounds(next, MAX_BOUNDS_PAD_DEG))`. Forgetting it is
  invisible while every extent is the same shape, and stops being invisible the
  moment a composite arrives in a different coordinate space. The demo was
  missing exactly this call.
- **`captureCompositeMap({ idleTimeoutMs })`, and `timedOut` on its result.**
  The 20 s default was set for a GeoJSON composite that settles in under a
  second; a tiled one is waiting on network range requests. A timeout is not an
  error but a possibly-incomplete picture, so it is reported rather than thrown
  — **check it**, or you cannot tell a good export from a bad one.
- `vendor/pmtiles-4.5.0/` — the pmtiles IIFE browser global, one more classic
  script, only for apps on the tiled path.
- **`tools/check-tiled.mjs`** (49 assertions) and a fourth check in
  `tools/check-frozen.mjs` (vendor trees must contain nothing the manifest does
  not name — check 2 was table-driven and never walked them).
- A **Geometry** control in `demo/`, plus `?geometry=pmtiles`.

### `['get', 'id']` is now the only thing that *can* work

v0.2.1 was a precondition for this release, not just a fix. These MVTs carry
**no feature id at all** — tippecanoe wrote the 5-character FSA code as a string
*property* and nothing else — and MapLibre evaluates a layer filter in the
worker against the **raw** vector-tile feature, before `promoteId` is applied.
So `['id']` in a filter reads `undefined` and matches *nothing*: not "matches
the wrong number", as on the GeoJSON path, but nothing at all. Both selection
layers already compare the property, so the ring works on the tiled path from
the first frame.

### MapLibre does not throw when `sourceLayer` is missing

This is why `handle.featureRef()` is a helper and a gate rather than a comment.
All three call sites in MapLibre 5.18 read

```js
: this.fire(new t.k(new Error("The sourceLayer parameter must be provided for vector source types.")));
```

and then the statement ends. `Evented.fire` finishes with
`else t instanceof gt && console.error(t.error)` — so an app with **no** `error`
listener gets a console line and a no-op, an app **with** one gets silence, and
`getFeatureState()` answers `undefined` either way. The observable failure is a
completely grey choropleth with no exception anywhere to catch: the same shape as
the v0.2.1 ring bug. Every feature-state call in `county.js` now goes through
`featureRef()`, and `check-tiled.mjs` asserts the silent failure as a negative
control so it cannot be deleted as ceremony.

**Consumers should route their own feature-state calls through it too** — most
of all verification harnesses, which are the likeliest place for this to hide,
because "every county is `undefined`" reads as "nothing painted yet".

### Unchanged, and worth stating

`applyThemePaints()` needed no change at all: every call is layer-addressed, and
paint properties know nothing about `source-layer`. `BOUNDARY_URLS`,
`loadCounties()`, `_decodeTopology()`, `vintageForYear()`, `searchItems()` and
`initCountyTooltip()` are untouched. The last eight assertions of
`check-tiled.mjs` are the no-regression half: on the TopoJSON path, two geojson
sources rather than one, not one layer carrying a `source-layer` key,
`featureRef()` without a `sourceLayer` member, `setData` twice and never
`setUrl`.

### Fixed (docs)

- **HOUSE-STYLE §7 said `setData` wipes feature-state. It does not** — and the
  paragraph's own conclusion ("the last hovered county keeps its halo forever")
  only follows if state *survives*. `GeoJSONSource.setData` forwards data to the
  worker and never touches the feature-state store, which lives on the tile
  manager. `county.js` had it right; the guidance was self-contradictory.
- HOUSE-STYLE §7's layer order omitted the hover outline and collapsed the
  two-layer selection into one.
- AGENTS.md §7 said "no tile provider"; there is now one, and the reason the
  rule exists is unchanged — it is this project's own origin, public and
  CORS-`*`, and nothing authenticates to it.
- README's CSP paragraph claimed `'self'` plus one origin is the entire policy
  for every consumer. True on the TopoJSON path, and one origin short on the
  tiled one.

## [0.2.1] — 2026-08-21

One fix: the county selection ring, which has never drawn. No API, selector, or
token changed — `setSelected()` takes the same argument and the layers keep their
ids, so this is a drop-in bump from 0.2.0.

### Fixed

- **`county/county.js`** — the selection ring and its casing filter on the
  feature id, and that filter **never matched**, so no consumer has ever seen a
  selected county outlined. `promoteId: 'id'` does lift the 5-character FSA
  string into the feature-id slot, and `setFeatureState()` keeps it a string —
  which is why the choropleth join, keyed the same way, has always worked. But
  the tile encoder behind the **filter** path coerces a numeric-looking id to a
  **number**, and every FSA id is numeric-looking: `'01001'` becomes `1001`,
  leading zero and all, so `['==', ['id'], '01001']` compared a string against a
  number and matched nothing. Both selection layers now compare
  `['get', 'id']` — the property, which is never coerced. `['to-string',
  ['id']]` would **not** have fixed it: it yields `'1001'` for a leading-zero id,
  and no expression recovers a zero the encoder has already dropped. This is
  guardrail 10 — county ids are strings, never `parseInt` — enforced against
  MapLibre, which does the coercion internally where no review can see it.

  Measured in `lfp-explorer` before the change: `queryRenderedFeatures()` on
  `sfsa-county-selected` and `sfsa-county-selected-casing` returned **0**
  features for every selection the app had ever made, while
  `sfsa-county-fill` returned 3,232. After: **1** on each, the ring surviving a
  year change and a view switch, and back to 0 when the detail card closes.

  **Consumers get this for free by bumping the pin** — no app-side change. If an
  app worked around the missing ring with its own highlight layer, that
  workaround is now redundant and should come out.

## [0.2.0] — 2026-08-19

The control drawer, and the full-height dock for the detail surface that sits
beside it. Purely additive: every 0.1.0 selector and export keeps its shape, and
a page that adopts neither new component renders exactly as it did.

### Added

- **`ui/drawer.js`** — `initDrawer`, one module over **two surfaces**. On a
  desktop viewport the drawer is a **real column** of the app's map row, so
  closing it hands its width to the map — the one camera change the reader
  actually asked for; under compact the same element is an **off-canvas overlay**
  over the map with a scrim behind it, because a 272px fixture on a phone leaves
  no map to control. Both handles (the edge tab and the navbar hamburger) carry
  `aria-expanded` and a swapped `aria-label`, written in the same call that flips
  `.is-closed`, so the accessible state cannot drift from the geometry. Escape
  closes the drawer **only** while it is compact and open — the desktop fixture
  is part of the page, not a layer — and `preventDefault()`s the key it consumes
  so the surfaces below it stand down. Focus follows the overlay in and the
  opener back out, and it is always moved out **before** the closing slide, since
  the browser would otherwise blur it to `<body>`. The desktop open/closed state
  persists under an app-prefixed key; compact starts closed, never persists, and
  is force-closed on the way in, so a phone visit cannot rewrite a desktop
  preference. Every one of those decisions reads the live `viewport` helper rather
  than a boot snapshot. **`map.resize()` is deliberately not wired here** — the
  kit does not know the app has a map; `onToggle` is the seam, and the recipe
  (resize ~240ms after the slide, immediately under `reducedMotion()`) is in the
  module header. Ported from `mt-climate-office/mesonet-explorer` (MIT), which
  hand-rolls the pattern per app; the deltas — generic selectors, ARIA on both
  handles, Escape participation, focus management, a closed drawer that leaves
  the tab order, and the caller-owned resize — are enumerated in the header's
  § Attribution.
- **`theme/sfsa-theme.css`** — the `.sfsa-drawer` component family:
  `.sfsa-drawer` with its single state class `.is-closed`,
  `.sfsa-drawer-scroll`, `.sfsa-drawer-section`, `.sfsa-drawer-title`, the
  `.sfsa-drawer-tab` edge handle, the compact-only `.sfsa-drawer-toggle`
  hamburger, and full-width rules that put the kit's navbar-shaped controls
  (`.sfsa-range` and its output, `.seg-btns`, `.sfsa-combobox`) into a 272px
  column. Two contracts are load-bearing and documented in place: the **tab must
  be the drawer's next sibling**, because both its resting position and its
  chevron direction are selected through
  `.sfsa-drawer.is-closed + .sfsa-drawer-tab` and CSS has no previous-sibling
  selector; and a **closed drawer leaves the tab order with zero JS**, because
  `visibility` is transitioned alongside the slide in the **closing direction
  only** — it interpolates discretely, so it holds `visible` for the whole slide
  and drops out of the accessibility tree exactly when the drawer is gone, while
  an opening drawer is focusable in the same style pass that focuses it.
- **`.sfsa-drawer-scrim`**, and the z-index tier it rides on,
  **`--z-drawer-scrim: 65`**. Deliberately *not* `.sfsa-scrim`: the drawer's
  scrim is **absolute inside the app's positioned map row** rather than
  viewport-fixed, so it dims the map — and an open bottom sheet at `--z-detail`
  (60) — while staying under the drawer that raised it at `--z-drawer` (70) and
  leaving the chrome above it live. A control drawer is not a modal, and the
  theme toggle and help button are up there. `.sfsa-scrim` keeps its own meaning
  (viewport-fixed, at `--z-map-panel`) for anything that must dim the whole
  window.
- **`.sfsa-card.dock-right`** and the `sfsa-dock-in` keyframe — an opt-in desktop
  variant that docks the detail surface **full-height against the right edge of
  the map** instead of floating in a corner, opaque `--bg-surface` rather than
  glass, for an app whose card carries a long readout. **CSS-only:**
  `ui/card.js` is not told about it, and the enter-only animation re-runs by
  itself every time that module flips `[hidden]` off. Scoped to the not-compact
  complement of the compact query, so a phone still gets the bottom sheet.
- **`--drawer-w` (`272px`)** — the desktop drawer's width: a dimension, so it has
  no theme variant, and a slot an app may override on its own `:root`, because
  the drawer's width, the margin it slides out by, and the resting position of
  its edge tab all derive from it. Mirrored in `tokens/tokens.json` and added to
  the parity-exempt set in `tools/check-tokens.mjs`, which cross-checks that
  exemption against the JSON in both directions.
- **`demo/`** — `#sec-drawer` exercises the whole component: live controls inside
  the drawer, both handles, the contained scrim, and a status line reporting
  which of the two surfaces the current viewport is getting and where Escape
  goes. `initDrawer` is wired **before** `initDetailCard` there, because
  registration order on `document` *is* the Escape order. The map section gained
  a **Dock right** toggle for `.sfsa-card.dock-right`.

### Fixed

- **`ui/card.js`** — the open-focus is now
  `card.focus({ preventScroll: true })`. The `dock-right` variant enters under a
  `translateX` animation, so at focus time the card can still overhang its
  scroll ancestors; the default focus-scroll-into-view then dragged an
  `overflow: hidden` map row sideways, and the shift outlived the animation.
  Caught by `lfp-explorer`'s verify harness. Not a contract change — the card is
  always fully in view once settled, so this focus never needed to scroll
  anything.

### Notes

- **The admission rule (AGENTS.md §5) is satisfied on arrival.**
  `lfp-explorer` is live on the drawer — it is the consumer that proved it, and
  the `preventScroll` fix above is a defect its verification found — and
  `fsa-lfp-eligibility-web` is already named in [CONSUMERS.md](CONSUMERS.md) as
  needing its controls relocated into a drawer, since its dependent control
  groups (pasture type, then the weeks and thresholds that follow from it) do not
  fit a navbar. Two properties, one of them already shipping on it — the drawer
  did not enter the kit as one app's code.
- The pattern itself — desktop fixture vs compact overlay, the contained scrim
  against the page-level one, the Escape layering, and the `onToggle` resize
  seam — is codified in [HOUSE-STYLE.md](HOUSE-STYLE.md) §3.

## [0.1.0] — 2026-08-18

First release. Built alongside `fsa-normal-grazing-period`, which is the pilot
consumer and the reference implementation; nothing here entered the kit that the
pilot did not first prove.

### Added

- **`theme/sfsa-theme.css`** — design tokens in **two** themes, **light
  (default)** and **high-contrast**, on the project palette (terracotta
  `#B7410E` fill-only with `--accent-line` `#8f320a` for lines, icons, and text;
  sage and ochre tokenized at the grade each is safe at; cream ground).
  Z-index ladder, reset and a11y utilities (`.sr-only`,
  universal `:focus-visible`, reduced-motion blanket, skip link, touch targets),
  self-hosted Roboto `@font-face`, MapLibre control polish, and component shells
  (navbar with banner lockup, panel, county card, toast, tooltip, modal, scrim)
  with the 1400/1060/750/640 responsive ladder.
- **`theme/fonts/`** — Roboto variable woff2, the whole 100–900 axis in one
  file; body 400, headings 900 via
  `--heading-weight`. No font request leaves the origin.
- **`tokens/tokens.json`** — machine-readable mirror of the CSS custom
  properties for Quarto, Tailwind, and R consumers, plus the z-index and
  breakpoint ladders and the measured contrast matrix for both themes. CI
  enforces parity with the theme.
- **`core/core.js`** — `KIT_VERSION`, throw-safe storage (`sfsa-<app>-*`
  namespace, `sfsa-theme` shared org-wide), HTML escaping, **UTC-only civil-date
  helpers**, `fetchJSON` + promise cache, live `reducedMotion()`, `viewport`
  compact/touch pub-sub, toast, theme management + toggle with an `onChange`
  hook, live region, `<dialog>` modal with opener-captured focus restore,
  collapsible panels, and URL-state helpers with default elision.
- **`map/map.js`** — the basemap-less MapLibre setup: cream canvas, no basemap,
  no rotation, no pitch; navigation and fit controls, zoom floor, feature-state
  helpers, and token→paint resolution (re-applied on theme change, because GL
  paints cannot read CSS custom properties).
- **`county/county.js`** — the FSA county layer: **vintage selection by program
  year** (dd17 ≤ 2014, dd22 ≥ 2015), runtime TopoJSON fetch from the boundary
  archives' Pages with a per-session cache, **joins on 5-character FSA string
  ids** (never FIPS, never `parseInt`), unmatched-id reporting in both
  directions, and `swapVintage`, which clears feature-state before `setData` so
  hover and selection survive a vintage change.
- **`ui/search.js`** — county search combobox with the keyboard contract.
- **`ui/card.js`** — the county detail card; the numeric redundancy channel for
  the choropleth, and a bottom sheet on compact.
- **`ui/legend.js`** — continuous, cyclic (month-labeled wheel for day-of-year),
  and categorical legends, each an accessible surface rather than a picture.
- **`ui/export.js`** — branded PNG export behind the `?export=` convention,
  with banner and credit line composited in.
- **`ui/help.js`** — markdown help and info modal, rendered with the vendored
  `marked`. **Repo-authored markdown only** — never user-supplied content.
- **`snippets/`** — canonical `<head>` (same-origin CSP included), the inline
  anti-flash theme boot, the skip link.
- **`vendor/`** — MapLibre GL **5.18.0** and topojson-client **3.1.0** as UMD
  globals, pinned by **library** version and living **outside** release
  snapshots, so a kit release never re-copies a megabyte of JavaScript.
  **`vendor-esm/marked-18.0.10/`** is inside the snapshot. Provenance, sha256s,
  and licenses in [`vendor/VENDORED.md`](vendor/VENDORED.md); upgrades write a
  new sibling directory and never edit an existing one.
- **`tools/`** — `release.sh` (byte-copy snapshot + `MANIFEST.sha256`),
  `check-tokens.mjs` (theme ↔ JSON parity across both themes),
  `check-contrast.mjs` (the WCAG matrix), `check-frozen.mjs` (re-verifies every
  released byte on every CI run — the integrity story, since SRI cannot cover an
  ES-module graph), and `a11y-audit.mjs`.
- **`demo/`** — living demo of every component in both themes; the axe and
  html-validate target, and the coverage requirement for anything new.
- **Docs** — [HOUSE-STYLE.md](HOUSE-STYLE.md) (the rules),
  [AGENTS.md](AGENTS.md) (the guardrails), [CONSUMERS.md](CONSUMERS.md)
  (adoption), [MIGRATING.md](MIGRATING.md) (the playbook).

### Fixed

Defects the demo and the audit gate found in the kit's own code before 0.1.0 was
cut. Nothing here is a contract change for a consumer that does not exist yet;
the API additions are listed with the fix that needed them.

- **`map/map.js`** — `cameraParamsIfDefault()` now compares against the pose a
  fit ACTUALLY settles at inside the `maxBounds` cage, remembered from the last
  fit the kit saw land, rather than asking `map.cameraForBounds()`, which
  ignores the cage. On the wide, short containers this fleet's maps live in the
  cage holds a higher zoom than the fit reports (measured on the demo's 1048×460
  map: 3.385 against 2.922), so the comparison never matched, every untouched
  map emitted `?lng&lat&zoom`, and the clean-URL rule (HOUSE-STYLE §4) was
  broken on arrival. Adds **`fitDefault()`** — the fit an app calls instead of
  `map.fitBounds()` so the pose stays known — and **`defaultPose()`**, plus a
  `defaultPose` option on `cameraParamsIfDefault()` for an app that tracks its
  own.
- **`map/map.js`** — `installZoomFloor()`'s `refresh(newBounds)` takes the new
  extent, which is what its JSDoc always told callers to do after a bounds
  change even though `bounds` was captured at install; `bounds` may now be a
  function like `fitOpts` in both `installZoomFloor()` and `addFitControl()`;
  and the fit control gained `setBounds()`. Re-pointing either helper at a new
  vintage no longer means removing and re-installing it.
- **`ui/search.js`** — the zero-results row and the counted overflow row are
  `role="option"` + `aria-disabled="true"` instead of `role="presentation"`. A
  listbox whose only child was a presentation row had no options at all, which
  axe scores **critical** (`aria-required-children`) — it fired in all four
  theme×viewport combos on any query that matched nothing. The rows stay
  unselectable: skipped by arrow navigation, never active, inert to Enter and to
  the pointer. `tools/a11y-audit.mjs` now runs its combobox probe over the
  zero-result state as well as the matching one.
- **`ui/card.js`** — the card calls `preventDefault()` on an Escape it consumes,
  so the layers below it can stand down; it already yielded to the layers above
  it by reading `defaultPrevented`. Without it one Escape dismissed the card AND
  the surface underneath it. Anything listening for Escape below a card must
  check `event.defaultPrevented`.
- **`theme/sfsa-theme.css`** — `.sfsa-modal .info-section` tables have house
  styling (`ui/help.js` enables GFM tables and help copy in this fleet is mostly
  tables); the demo's local `kit-override` table block is gone. Deliberately no
  scroll container of their own — that would be an axe-serious
  `scrollable-region-focusable` waiting to happen.

### Notes

- Architecture re-implemented from
  [mt-climate-office/mco-web-style](https://github.com/mt-climate-office/mco-web-style)
  (MIT), with attribution. Deliberate divergences: **ES modules instead of
  classic-script globals**; **same-origin GitHub Pages with versioned paths
  instead of a CDN with SRI**; **two themes instead of three**, light-first;
  **no basemap**; and a stricter `--text-muted` contract (≥ 4.5:1 on raised as
  well as deep and surface).
- The county-id rule is a response to a live defect: `fsa-lfp-eligibility-web`
  joins FIPS-derived ids against FSA-coded geometry, which draws a plausible map
  that is wrong in exactly the counties FSA administers differently. Fixing it
  is step 0 of that app's migration.
