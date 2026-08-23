/* ============================================================================
   Sustainable FSA house-style kit · county/county.js · v0.4.1
   The FSA county composite: vintage selection, geometry decode, MapLibre
   layers, hover/selection state, and the pointer tooltip.

   ES module, no build step. Import it pinned to a release:

     import { loadCounties, addCountyLayers, vintageForYear }
       from 'https://sustainable-fsa.com/style/v0.4.1/county/county.js';

   ==========================================================================
   TWO GEOMETRY PATHS, ONE LAYER CONTRACT
   ==========================================================================
   This module draws the composite from either of two sources, and everything
   downstream of `addCountyLayers` — the six layer ROLES, the paint expressions,
   the feature-state protocol, the handle's methods — is IDENTICAL on both.
   That is the whole design: an app switches paths by choosing a loader, not by
   learning a second API.

     TopoJSON (v0.1.0+)   loadCounties(year)      → a GeoJSON source
     Vector tiles (v0.3.0) loadCountyIndex(url)   → a PMTiles vector source

   ONE THING IS NOT IDENTICAL, from v0.4.1: the layer ID STRINGS. The tiled
   path holds more than one archive's geometry at a time — that is what makes a
   change of authority arrive without a blank — so its layers carry a slot
   suffix and the six canonical ids belong to the geojson path alone. Read ids
   off `handle.layers`, which has existed for exactly this since v0.3.0, and
   never hold one across a swap. § Layers has the whole story.

   The tiled path exists because a single simplified TopoJSON cannot be both
   small enough to boot with and detailed enough to compare boundary
   authorities at high zoom. The tilesets are lossless at their maxzoom, and
   they carry MANY authorities and vintages — the FSA composite, the FSA LFP
   FOIA set, and an annual Census vintage — where `BOUNDARY_URLS` has exactly
   two. Which tileset a given dataset should be drawn on is POLICY, and policy
   lives in the app: this module takes a sidecar URL and asks no questions.

   `BOUNDARY_URLS` and `loadCounties()` are untouched by v0.3.0. Every existing
   consumer keeps its bytes.

   ── What each path REQUIRES as a classic script, before the app module ─────
   TopoJSON path — `window.topojson`:

     <script src="https://sustainable-fsa.com/style/vendor/topojson-client-3.1.0/topojson-client.min.js"></script>

   Tiled path — `window.pmtiles`, and `connect-src` must reach the tile host:

     <script src="https://sustainable-fsa.com/style/vendor/pmtiles-4.5.0/pmtiles.js"></script>

   Each decode asserts only the global IT needs, and throws with that tag in
   the message. An app that uses one path never has to load the other's
   library.

   ==========================================================================
   THE DESIGN RULE: COUNTY KEYS ARE 5-CHARACTER FSA STRINGS
   ==========================================================================
   Every county id in this module — every Map key, every `feature.id`, every
   argument and every return value — is the topojson's own **5-character FSA
   string id**: the 2-character State FSA code concatenated with the
   3-character county FSA code, zero-padded ("01001", "06003"). This API never
   accepts and never emits a numeric id, and **no integer parse of an id
   appears anywhere in this file** — not one call, not one coercion. Neither
   should one appear in yours (kit rule 10, AGENTS.md).

   FSA county codes are NOT FIPS codes. They coincide for most counties and
   diverge exactly where it matters: FSA splits some FIPS counties into several
   administrative offices that each set their own program dates (East and West
   Lucas, Ohio; North and South St. Louis, Minnesota), and merges others (one
   office in Palmer, Alaska covers fourteen census areas).

   The motivating incident: a sibling dashboard built its join key as
   `paste0(FIPS state, FIPS county)` — an integer-derived key — and joined it
   against FSA-coded dd17 geometry. Most counties matched, so the map drew and
   looked right; the rest were silently blank or silently attributed to the
   wrong office. **A join that is 97% correct on a federal eligibility map is a
   wrong map, and nothing in the rendering says so.**

   Two corollaries this module enforces:
     · A numeric round-trip DESTROYS leading zeros ("01001" → 1001), which is
       every county in Alabama, Alaska, Arizona, Arkansas, California,
       Colorado, Connecticut and Delaware.
     · Unmatched ids are REPORTED, not swallowed. recolor() returns the ids it
       was given that have no polygon in the current vintage — an id in the
       data with no geometry is a real fact (the island territories are in
       neither archive) and belongs in the legend or the summary.

   ── Attribution ────────────────────────────────────────────────────────────
   New in this kit — mco-web-style has no county module (its maps are station
   points on a tiled basemap). Ported from mt-climate-office/mco-web-style
   (MIT) all the same: map/mco-map.js for the token→paint resolution and the
   theme re-apply contract, and the cursor-tooltip pattern that kit specced as
   `MCO.map.initCursorTooltip` in CHANGELOG.md § "Planned for 0.7.0" (element +
   cursor+14 positioning + `.visible` toggle + a single map-level mousemove
   dispatcher doing its own queryRenderedFeatures), as implemented in
   mt-climate-office/mesonet-status app.js. Both kits are MIT.
   ========================================================================== */

import { escapeHTML, fetchJSON, promiseCache } from '../core/core.js';
import { resolveToken } from '../map/map.js';

/* ── Requirements ────────────────────────────────────────────────────────── */

const TOPOJSON_TAG =
  '<script src="https://sustainable-fsa.com/style/vendor/topojson-client-3.1.0/topojson-client.min.js"></script>';

/**
 * The topojson-client UMD global, or a thrown Error naming the missing tag.
 * Read off globalThis (not `window`) so the decode is testable under node.
 * @returns {any} window.topojson
 */
function topojsonLib() {
  const tj = (typeof globalThis !== 'undefined') ? globalThis.topojson : undefined;
  if (!tj || typeof tj.feature !== 'function' || typeof tj.mesh !== 'function') {
    throw new Error(
      '[sfsa/county] window.topojson is not defined. Load the vendored UMD '
      + 'build as a classic script BEFORE your app module:\n  ' + TOPOJSON_TAG);
  }
  return tj;
}

/* ── Vintage ─────────────────────────────────────────────────────────────────
   The boundary vintage follows the PROGRAM YEAR. Never interpolated, never one
   vintage for a whole app (HOUSE-STYLE §7). */

/** First program year drawn on dd22 boundaries. */
export const VINTAGE_SWITCH_YEAR = 2015;

/**
 * Geometry is fetched at RUNTIME from the boundary archives' own Pages sites —
 * a named runtime dependency of every county app in this fleet. Same origin as
 * the kit and the app, so `connect-src 'self'` covers it and no consumer
 * vendors a copy. One archive, one truth: a re-simplification or a correction
 * reaches every app with no release.
 */
export const BOUNDARY_URLS = {
  dd17: 'https://sustainable-fsa.com/fsa-counties-dd17/fsa-counties-dd17.topojson',
  dd22: 'https://sustainable-fsa.com/fsa-counties-dd22/fsa-counties-dd22.topojson',
};

/**
 * Program year → boundary vintage. `'dd17'` / `'dd22'` pass through unchanged,
 * so anything taking "a year or a vintage" can normalize through this one call.
 *
 * FSA RE-DREW EIGHT COUNTY FOOTPRINTS between the dd17 and dd22 handbook
 * digests — Shoshone, ID split out of the Benewah and Kootenai offices; Sioux,
 * NE consolidated into 31165; King, WA into 53033; Richmond City, VA out of
 * Henrico — and six codes map to a different set of FIPS counties in each.
 * Program years 2015+ use the dd22 definitions: 16079 (Shoshone) first appears
 * in the reported data that year, and from then on 16009, 16055 and 16079 all
 * report, which only holds under the dd22 arrangement.
 *
 * NEVER MIX VINTAGES WITHIN A YEAR. Drawing a 2011 program year on dd22
 * boundaries leaves the territory of a since-split county blank even though its
 * grazing period *was* reported, under the office that then administered it —
 * a data-availability claim that is simply false. Drawing 2020 on dd17 does the
 * reverse.
 *
 * @param {number|string} year a program year, or 'dd17'/'dd22'
 * @returns {'dd17'|'dd22'}
 */
export function vintageForYear(year) {
  if (year === 'dd17' || year === 'dd22') return year;
  // Number() coerces a PROGRAM YEAR here, never a county id. Ids stay strings
  // end to end — see the design rule at the top of this file.
  const y = (typeof year === 'number') ? year : Number(String(year).trim());
  if (!Number.isFinite(y)) {
    throw new Error("[sfsa/county] vintageForYear: expected a program year or "
      + "'dd17'/'dd22', got " + JSON.stringify(year));
  }
  return y < VINTAGE_SWITCH_YEAR ? 'dd17' : 'dd22';
}

/* ── Vector tiles ────────────────────────────────────────────────────────────
   The tiled path's addressing. Three things and no policy: where the sidecars
   live, how a sidecar's relative tile reference resolves, and the one-time
   registration of the `pmtiles://` protocol with MapLibre.

   WHY THE SIDECAR IS NOT OPTIONAL. `queryRenderedFeatures()` returns only what
   is rendered — clipped to the tile and simplified for the zoom — so vector
   tiles cannot supply `counties.index`, `counties.names` or a county centroid.
   The producer publishes a companion JSON carrying exactly those, and this
   module reads it INSTEAD of geometry, not in addition to it.

   WHY `tiles.url` IS RESOLVED RELATIVE TO THE SIDECAR rather than built from
   the key. The sidecar NAMES its tileset, which is the producer's one chance to
   rename it — to content-hash a correction, or to split a vintage — and have
   every consumer follow with no release on either side. A consumer that
   concatenates a key has quietly frozen the producer's filenames forever.

   (Both files are served `public, max-age=3600`, deliberately NOT `immutable`:
   the filenames are stable across rebuilds, and `immutable` under a stable
   filename means a correction is invisible to anyone holding a copy. Nothing
   here depends on that policy — the indirection above is what makes the app
   indifferent to it — but do not write a comment that promises immutability.)  */

const PMTILES_TAG =
  '<script src="https://sustainable-fsa.com/style/vendor/pmtiles-4.5.0/pmtiles.js"></script>';

/** Where the project's county tilesets and their sidecars are published. */
export const TILE_BASE = 'https://data.sustainable-fsa.com/data-tiles/tiles/';

/**
 * Sidecar URLs for the two FSA boundary vintages — the tiled counterpart of
 * `BOUNDARY_URLS`, and deliberately just as short. An app drawing only the FSA
 * composite needs nothing else; an app drawing other authorities (the LFP FOIA
 * set, an annual Census vintage) builds those URLs itself and hands them to
 * `loadCountyIndex()`, because choosing them is policy this module has no
 * business encoding.
 */
export const BOUNDARY_INDEX_URLS = {
  dd17: TILE_BASE + 'fsa-counties-dd17-index.json',
  dd22: TILE_BASE + 'fsa-counties-dd22-index.json',
};

/** The sidecar schema this module can read. */
const COUNTY_INDEX_SCHEMA = 'sfsa-county-index/1';

/**
 * The pmtiles UMD global, or a thrown Error naming the missing tag. Read off
 * globalThis for the same reason topojsonLib() is.
 * @returns {any} window.pmtiles
 */
function pmtilesLib() {
  const pm = (typeof globalThis !== 'undefined') ? globalThis.pmtiles : undefined;
  if (!pm || typeof pm.Protocol !== 'function') {
    throw new Error(
      '[sfsa/county] window.pmtiles is not defined. Load the vendored UMD '
      + 'build as a classic script BEFORE your app module:\n  ' + PMTILES_TAG);
  }
  return pm;
}

// Registered at most once per module instance. MapLibre's addProtocol is global
// to the maplibregl instance, so ONE registration also covers the throwaway
// offscreen map that ui/export.js builds for a PNG — which is why nothing here
// takes a map argument. Two copies of this module would be two registrations of
// the same scheme, which is one more reason kit URLs are pinned and consistent.
let _protocolRegistered = false;

/**
 * Teach MapLibre the `pmtiles://` scheme. Idempotent, and safe to call before
 * any map exists.
 *
 * The handler runs on the MAIN thread (MapLibre 5 moved custom protocols off
 * the worker), so the CSP directive that governs tile fetches is `connect-src`
 * — NOT `worker-src`. A page whose connect-src omits the tile host fails here
 * with a network error and an empty map, not with a CSP message about workers.
 */
export function registerTileProtocol() {
  if (_protocolRegistered) return;
  const pm = pmtilesLib();
  const gl = (typeof globalThis !== 'undefined') ? globalThis.maplibregl : undefined;
  if (!gl || typeof gl.addProtocol !== 'function') {
    throw new Error('[sfsa/county] window.maplibregl is not defined, or is too '
      + 'old to have addProtocol(). The tiled path needs MapLibre GL 5.');
  }
  // `.tile` rather than `.tilev4`: it is the version-compatible wrapper the
  // library exposes for exactly this call.
  //
  // `metadata: true` costs one extra range read of the archive's ~640-byte
  // metadata block and buys the one safety net this module cannot build for
  // itself: it puts `vector_layers` into the TileJSON, which makes MapLibre
  // re-validate every layer's `source-layer` against the archive and FIRE AN
  // ERROR naming a layer that does not exist. Without it, a source-layer the
  // archive does not have is an empty layer and nothing else — the same
  // silent-blank failure as a mis-keyed selection filter, which this kit has
  // already shipped once (CHANGELOG, v0.2.1).
  const tile = new pm.Protocol({ metadata: true }).tile;

  /* ── WHY THE HANDLER IS WRAPPED ─────────────────────────────────────────────
     MapLibre aborts tile requests it no longer wants, and it is RIGHT to: a
     camera move, a `setUrl()` (which calls clearTiles()), or removing a map all
     cancel whatever is in flight. Cancelling a fetch for geometry nobody wants
     is correct behaviour and must be silent.

     It is not silent. MapLibre decides whether a rejection was an abort with
     exactly one test —

         function at(t) { return t.name === "AbortError" }

     — and an aborted `fetch()` does not always reject with that name. When the
     abort lands at the network layer rather than through the signal, Chrome
     rejects with `TypeError: Failed to fetch` (`net::ERR_ABORTED` in the
     request log). Name "TypeError", so MapLibre fires an ErrorEvent, and with
     no 'error' listener that is a `console.error` reading, unhelpfully, just
     "Error".

     Consequences, both real: a consumer with a console-clean gate fails it on
     ordinary map interaction, and a consumer WITHOUT one gets noise that hides
     the tile failures that do matter. So: if the controller really was aborted,
     say so in the language MapLibre understands. Anything else is re-thrown
     untouched — a 404, a CORS refusal or a genuine network drop still surfaces,
     which is the whole point of not simply swallowing rejections here. */
  gl.addProtocol('pmtiles', (params, abortController) => Promise.resolve()
    .then(() => tile(params, abortController))
    .catch((err) => {
      const aborted = !!(abortController && abortController.signal
        && abortController.signal.aborted);
      if (!aborted || (err && err.name === 'AbortError')) throw err;
      const e = new Error('pmtiles request aborted');
      e.name = 'AbortError';
      throw e;
    }));
  _protocolRegistered = true;
}

/**
 * A resolved archive URL → the `url` a vector source wants.
 *
 * The source is declared with `url`, NOT with a `tiles` template, so MapLibre
 * asks the protocol for TileJSON and the archive itself supplies `minzoom`,
 * `maxzoom` and `bounds`. Three things follow, and all three are the reason:
 *
 *   · the archive is the single source of truth for its own zoom range, so a
 *     sidecar that disagrees with its tileset cannot mis-declare it here;
 *   · the archive's bbox becomes MapLibre's `tileBounds`, which trims tile
 *     requests outside the composite for free;
 *   · with `metadata: true` above, the TileJSON carries `vector_layers`, and a
 *     wrong `source-layer` becomes a loud error instead of a blank layer.
 *
 * Do NOT also state minzoom/maxzoom/bounds on the source. MapLibre merges the
 * source options OVER the TileJSON, so anything stated here would outlive a
 * `setUrl()` to an archive with a different range — a latent wrong answer for
 * no gain, since no tile is requested until the TileJSON resolves anyway.
 *
 * @param {string} archiveUrl absolute
 * @returns {string}
 */
function archiveRef(archiveUrl) {
  return 'pmtiles://' + archiveUrl;
}

/* ── Load + decode ───────────────────────────────────────────────────────── */

// Per-session, per-(vintage,url). Storing PROMISES dedupes the concurrent
// double-load an app does when the year control and a deep link both resolve
// on the same tick; a rejected fetch evicts itself so a retry refetches.
const _boundaryCache = promiseCache();

/** A well-formed FSA county key: exactly five digits, leading zeros intact. */
const FSA_ID_RE = /^[0-9]{5}$/;

/**
 * Decode a boundary topology. Pure apart from the topojson global — exported
 * (underscored) so the decode contract can be tested outside a browser.
 *
 * @param {object} topo a parsed topology with `objects.counties` and
 *        `objects.states`
 * @param {string|null} [vintage]
 * @returns {{vintage: string|null, fc: object, statesMesh: object,
 *            bounds: number[][], index: Map<string, object>,
 *            names: Map<string, {county: string, state: string}>}}
 */
export function _decodeTopology(topo, vintage = null) {
  const tj = topojsonLib();
  const objects = topo && topo.objects;
  if (!objects || !objects.counties || !objects.states) {
    throw new Error('[sfsa/county] not an FSA boundary topology: expected '
      + "objects.counties and objects.states, got "
      + JSON.stringify(objects ? Object.keys(objects) : objects));
  }

  const fc = tj.feature(topo, objects.counties);
  // Interior borders only: (a, b) => a !== b drops each state's outer ring
  // where it coincides with a neighbor, so the shared edge is drawn once.
  const statesMesh = tj.mesh(topo, objects.states, (a, b) => a !== b);

  const index = new Map();
  const names = new Map();
  // Bounds are RECOMPUTED from the decoded features rather than read from
  // topo.bbox: the archives' bbox is written by the exporter and can drift
  // from the geometry after a re-simplification, and a stale bbox silently
  // mis-frames every fit and every zoom-floor snap.
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;

  const malformed = [];
  const duplicates = [];

  for (const f of fc.features) {
    // topojson.feature() carries geometry.id through to feature.id; the
    // archives also repeat it in properties.id (which is what MapLibre's
    // promoteId reads). Both are the 5-character string; String() here is a
    // no-op that documents the type, NOT a coercion from a number.
    const raw = (f.id != null) ? f.id : (f.properties && f.properties.id);
    const id = (raw == null) ? '' : String(raw);
    f.id = id;
    if (!FSA_ID_RE.test(id)) malformed.push(id);
    if (index.has(id)) duplicates.push(id);

    index.set(id, f);
    const p = f.properties || {};
    names.set(id, { county: p.county, state: p.state });

    const bb = featureBBox(f);
    if (bb) {
      if (bb[0] < w) w = bb[0];
      if (bb[1] < s) s = bb[1];
      if (bb[2] > e) e = bb[2];
      if (bb[3] > n) n = bb[3];
    }
  }

  if (malformed.length) {
    console.warn('[sfsa/county] ' + malformed.length + ' feature id(s) are not '
      + '5-character FSA strings — joins will silently miss: '
      + malformed.slice(0, 5).join(', '));
  }
  if (duplicates.length) {
    console.warn('[sfsa/county] duplicate feature id(s) in the topology; the '
      + 'last polygon wins: ' + duplicates.slice(0, 5).join(', '));
  }

  return {
    vintage,
    fc,
    statesMesh,
    bounds: [[w, s], [e, n]],
    index,
    names,
  };
}

/**
 * Fetch + decode a boundary vintage, cached for the session.
 *
 * @param {number|string} yearOrVintage a program year, or 'dd17'/'dd22'
 * @param {{urls?: {dd17: string, dd22: string}}} [opts]
 * @returns {Promise<{vintage: string, fc: object, statesMesh: object,
 *                    bounds: number[][], index: Map<string, object>,
 *                    names: Map<string, {county: string, state: string}>}>}
 *          `bounds` is [[w,s],[e,n]] — MapLibre's array form, ready for
 *          fitBounds() and installZoomFloor().
 */
export async function loadCounties(yearOrVintage, { urls = BOUNDARY_URLS } = {}) {
  const vintage = vintageForYear(yearOrVintage);
  const url = (urls && urls[vintage]) || BOUNDARY_URLS[vintage];
  if (!url) {
    throw new Error('[sfsa/county] no boundary URL for vintage ' + JSON.stringify(vintage));
  }
  return _boundaryCache.cached(vintage + '|' + url, async () => {
    const topo = await fetchJSON(url);
    return _decodeTopology(topo, vintage);
  });
}

/**
 * Decode a county index sidecar (`sfsa-county-index/1`) into the SAME shape
 * `_decodeTopology()` returns, minus the geometry. Pure — exported
 * (underscored) so the contract can be tested outside a browser.
 *
 * The sidecar is seven index-aligned parallel arrays plus a `tiles` block. It
 * is transposed into a Map here and never kept in array form, because the
 * `counties` array is NOT GLOBALLY SORTED: the producer appends Alaska, Hawaii
 * and Puerto Rico after CONUS, so there is exactly one descent in the middle of
 * it and a binary search would silently miss every id after that point.
 *
 * `index` values are RECORDS, not Features — `{id, county, state, bbox}` — for
 * the honest reason that there is no client-side geometry to hand back. Every
 * consumer of `counties.index` in this fleet either tests membership
 * (`.has(id)`) or asks for a centroid, and `countyCentroid()` accepts a record.
 * An app that walks a polygon needs the TopoJSON path.
 *
 * @param {object} json a parsed sidecar
 * @param {{key?: string|null, baseUrl?: string|null}} [opts]
 *        baseUrl: the URL the sidecar was fetched from. `tiles.url` is resolved
 *        against it (see § Vector tiles) — omit it only when the sidecar
 *        already carries an absolute reference.
 * @returns {{vintage: string|null, key: string|null, tiled: true,
 *            space: string, maskYear: number|null, n: number,
 *            tiles: {url: string, minzoom: number, maxzoom: number,
 *                    layers: {counties: string, states: string}},
 *            bounds: number[][], index: Map<string, object>,
 *            names: Map<string, {county: string, state: string}>,
 *            fc: null, statesMesh: null}}
 */
export function _decodeIndex(json, { key = null, baseUrl = null } = {}) {
  if (!json || json.schema !== COUNTY_INDEX_SCHEMA) {
    throw new Error('[sfsa/county] not a county index sidecar: expected schema '
      + JSON.stringify(COUNTY_INDEX_SCHEMA) + ', got '
      + JSON.stringify(json && json.schema));
  }
  const t = json.tiles;
  if (!t || !t.url || !t.layers || !t.layers.counties || !t.layers.states) {
    throw new Error('[sfsa/county] sidecar has no usable `tiles` block: expected '
      + 'url and layers.counties/.states, got ' + JSON.stringify(t));
  }

  const n = json.n;
  const ids = json.counties;
  const ARRAYS = ['counties', 'county_names', 'state_names', 'x0', 'y0', 'x1', 'y1'];
  for (const a of ARRAYS) {
    if (!Array.isArray(json[a]) || json[a].length !== n) {
      throw new Error('[sfsa/county] sidecar array ' + a + ' is not length n='
        + n + ' (got ' + (Array.isArray(json[a]) ? json[a].length : typeof json[a])
        + '). The arrays are index-aligned; a ragged one would misattribute '
        + 'every county after the short array.');
    }
  }

  const index = new Map();
  const names = new Map();
  const malformed = [];
  const duplicates = [];

  for (let i = 0; i < n; i++) {
    // String() is a no-op documenting the type, NOT a coercion from a number —
    // the sidecar's ids are JSON strings and the design rule up top applies
    // here exactly as it does to the topology.
    const id = String(ids[i]);
    if (!FSA_ID_RE.test(id)) malformed.push(id);
    if (index.has(id)) duplicates.push(id);
    const county = json.county_names[i];
    const state = json.state_names[i];
    index.set(id, {
      id,
      county,
      state,
      // [w, s, e, n], the same order featureBBox() returns, so countyCentroid()
      // needs no second code path for the arithmetic.
      bbox: [json.x0[i], json.y0[i], json.x1[i], json.y1[i]],
    });
    names.set(id, { county, state });
  }

  if (malformed.length) {
    console.warn('[sfsa/county] ' + malformed.length + ' sidecar id(s) are not '
      + '5-character FSA strings — joins will silently miss: '
      + malformed.slice(0, 5).join(', '));
  }
  if (duplicates.length) {
    console.warn('[sfsa/county] duplicate id(s) in the sidecar; the last record '
      + 'wins: ' + duplicates.slice(0, 5).join(', '));
  }

  const b = json.bounds;
  if (!Array.isArray(b) || b.length !== 4) {
    throw new Error('[sfsa/county] sidecar bounds must be [w, s, e, n], got '
      + JSON.stringify(b));
  }

  return {
    // The sidecar's own word for which authority/vintage this is ('dd22',
    // 'fsa-lfp', '2014'); `key` is the tileset name the caller asked for.
    vintage: (json.vintage == null) ? null : String(json.vintage),
    key,
    tiled: true,
    space: json.space,
    // Census sidecars only: the coastline the geometry was actually CUT at,
    // which is not always the vintage. Nothing else publishes it and the app
    // has no other way to know it, so it is carried through verbatim.
    maskYear: (json.mask_year == null) ? null : json.mask_year,
    n,
    tiles: {
      url: baseUrl ? new URL(t.url, baseUrl).href : t.url,
      minzoom: t.minzoom,
      maxzoom: t.maxzoom,
      layers: { counties: t.layers.counties, states: t.layers.states },
    },
    // Converted to MapLibre's [[w,s],[e,n]] form, matching _decodeTopology().
    // NOT recomputed: on this path `bounds` is the producer's declaration of
    // the space the tiles were laid out in, and a consumer that reframes to
    // whatever geometry happened to load would defeat the point of a fixed one.
    bounds: [[b[0], b[1]], [b[2], b[3]]],
    index,
    names,
    // Absent, not empty: an app that reaches for geometry on this path should
    // fail where it does so, not draw nothing and look fine.
    fc: null,
    statesMesh: null,
  };
}

// Keyed on the sidecar URL, so two datasets that resolve to the same tileset
// share one fetch and one decode — which is the common case when a year slider
// moves inside a vintage.
const _indexCache = promiseCache();

/**
 * Fetch + decode a county index sidecar, cached for the session. The tiled
 * counterpart of `loadCounties()`.
 *
 * Takes a URL rather than a vintage on purpose: there are far more tilesets
 * than there are FSA vintages, and which one a dataset belongs on is the app's
 * decision. `BOUNDARY_INDEX_URLS` is there for the FSA composite case.
 *
 * @param {string} url a sidecar URL
 * @param {{key?: string|null}} [opts] key: a label for the tileset, carried
 *        through onto the result for an app's own bookkeeping.
 * @returns {Promise<object>} see _decodeIndex()
 */
export async function loadCountyIndex(url, { key = null } = {}) {
  if (!url) {
    throw new Error('[sfsa/county] loadCountyIndex needs a sidecar URL.');
  }
  return _indexCache.cached(String(url), async () => {
    const json = await fetchJSON(url);
    return _decodeIndex(json, { key, baseUrl: url });
  });
}

/* ── Geometry helpers ────────────────────────────────────────────────────── */

// Non-enumerable caches: they must not ride along when the FeatureCollection is
// structured-cloned into MapLibre's worker, or serialized by an app.
const BBOX_KEY = '_sfsaBBox';
const CENTROID_KEY = '_sfsaCentroid';

function stash(obj, key, value) {
  try {
    Object.defineProperty(obj, key, {
      value, writable: true, configurable: true, enumerable: false,
    });
  } catch (err) { /* frozen feature — recompute next time */ }
  return value;
}

/**
 * [w, s, e, n] for a Feature, cached on it.
 * @param {object} feature
 * @returns {number[]|null}
 */
function featureBBox(feature) {
  if (!feature) return null;
  const hit = feature[BBOX_KEY];
  if (hit) return hit;
  // A tiled index record carries its bbox from the sidecar: there is no
  // geometry client-side to walk, and the producer measured it on the
  // unsimplified polygon, which is better than anything a tile could give us.
  // (A GeoJSON Feature may legitimately carry `bbox` too, RFC 7946 §5 — using
  // it when present is correct there as well, so this needs no guard.)
  if (Array.isArray(feature.bbox) && feature.bbox.length === 4) return feature.bbox;
  const g = feature.geometry;
  if (!g || !g.coordinates) return null;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  (function walk(a) {
    if (!a || !a.length) return;
    if (typeof a[0] === 'number') {
      const x = a[0], y = a[1];
      if (x < w) w = x;
      if (y < s) s = y;
      if (x > e) e = x;
      if (y > n) n = y;
      return;
    }
    for (let i = 0; i < a.length; i++) walk(a[i]);
  })(g.coordinates);
  if (!Number.isFinite(w)) return null;
  return stash(feature, BBOX_KEY, [w, s, e, n]);
}

/**
 * [lng, lat] at the mean of the feature's bbox — the label/flyTo anchor.
 *
 * A bbox center, not a true polygon centroid: the Alaska, Hawaii and Puerto
 * Rico insets are PRE-BAKED into the archives' coordinates, so there is no
 * reprojection to respect and no wrap-around case; for these compact
 * administrative polygons the bbox center lands inside or beside the shape
 * either way. Cached on the feature.
 *
 * Pass the value from `counties.index.get(id)`, NOT a feature from
 * queryRenderedFeatures() — rendered features are clipped to the tile and
 * simplified for the current zoom, so their bbox is not the county's.
 *
 * BOTH PATHS ARE THE SAME NUMBER, and that is not a coincidence to be grateful
 * for — it is why the sidecar publishes a bbox rather than a centroid. This
 * function has always returned the mean of the feature bbox, so a record whose
 * bbox the producer measured on the unsimplified polygon gives the identical
 * answer, and a `?lng&lat` deep link minted on one path still lands on the
 * other. A record from `_decodeIndex()` is accepted here for that reason.
 *
 * @param {object} feature a Feature, or a tiled index record
 * @returns {[number, number]|null}
 */
export function countyCentroid(feature) {
  if (!feature) return null;
  const hit = feature[CENTROID_KEY];
  if (hit) return hit;
  const bb = featureBBox(feature);
  if (!bb) return null;
  return stash(feature, CENTROID_KEY, [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2]);
}

/* ── Layers ──────────────────────────────────────────────────────────────────
   Order, per HOUSE-STYLE §7: county fills → county strokes → hover → state
   mesh → selection halo. Thin lines above fills, always; the selection halo
   sits above the state mesh so a selected county on a state line still reads
   as selected.

   ── SIX LAYERS PER STACK, AND MORE THAN ONE STACK (v0.4.1) ─────────────────
   Those six ids used to be the whole story. On the tiled path they are now the
   six ids of ONE STACK, a stack is one archive's geometry, and the map holds
   more than one — because re-pointing a single vector source cannot change
   authority without showing the reader a hole.

   Measured, on lfp-explorer, switching a drought map from the 2025 Census
   counties to the FSA LFP determination boundaries (local server, warm CDN):

     t+0     the reader clicks
     t+359   removeFeatureState() has run and setUrl() is in flight: the
             OLD polygons, with NO colours on them          ~100 ms of grey
     t+460   the app's recolour lands: the NEW dataset's numbers, still on the
             OLD authority's polygons                       ~100 ms of a map
                                                            that is 97% right
     t+563   the TileJSON resolves, clearTiles() fires: NOTHING is drawn
                                                           ~400 ms of blank
     t+963   the new archive's tiles are up

   All three are the same defect — a source cannot be two things at once — and
   the middle one is the serious one. `setUrl()` does not clear tiles when it is
   called; it clears them when the new TileJSON RESOLVES, which is hundreds of
   milliseconds later, so an app that awaits the swap before painting (which
   lfp-explorer does, deliberately, and says so in a comment) still paints one
   dataset's numbers onto another authority's boundaries. That is the exact
   misregistration this fleet treats as a wrong map.

   So the swap became double-buffered: build the incoming archive's layers
   FIRST, at zero opacity, colour them while nobody can see them, wait until
   they are really drawable, and only then flip. Nothing is ever removed before
   its replacement is on screen, and one `setPaintProperty` per layer in a
   single task is the whole transition.

   THREE FACTS THAT MAKE IT WORK, all of them measured rather than assumed:

     · A layer at ZERO OPACITY loads its source's tiles. (A layer at
       `visibility: none` does NOT — MapLibre's `isHidden()` takes it out of
       `Style._updateSources`, so its source is never updated. That is why the
       buffer is transparent and not hidden.)
     · `map.isSourceLoaded()` answers TRUE for a source whose tile list is
       still empty — a brand-new source, or one whose layers are all hidden.
       It is therefore NOT a readiness test on its own; the source's own
       `loaded()` (the TileJSON) has to be true first. Getting this wrong
       flips instantly onto an empty archive, which looks exactly like the
       blank this file exists to remove.
     · Paint transitions default to 300 ms, so an un-zeroed opacity flip
       CROSS-FADES: two archives half-visible over each other, the background
       showing through both. Every opacity property below therefore declares a
       zero-duration transition.

   ── WHY THE LAYER IDS CARRY A SLOT SUFFIX ON THE TILED PATH ────────────────
   Two stacks cannot share six ids. The front stack's layers are
   `sfsa-county-fill#0`, `sfsa-county-line#0`, …; the next archive's are `#1`.
   READ THEM OFF `handle.layers` — that is what it has been for since v0.3.0,
   and on this path it is no longer optional.

   The alternative — canonical ids for the front stack, suffixes for the buffer
   — was rejected on purpose. A retired stack is transparent, not hidden, so it
   still answers `queryRenderedFeatures`; a consumer holding the literal
   `'sfsa-county-fill'` would have read the RIGHT geometry after an even number
   of swaps and a plausible-looking wrong one after an odd number. Silent 50%
   wrongness is worse than a loud break, and this kit has already shipped that
   failure shape twice (the missing `sourceLayer`, the `['id']` filter). With
   every id suffixed, a stale literal names no layer at all: MapLibre fires an
   error event and `queryRenderedFeatures` answers `[]`.

   THE GEOJSON PATH KEEPS THE CANONICAL SIX, unsuffixed. It has no buffering to
   need them: `setData()` swaps geometry in place without a blank, so there is
   nothing to fix and no reason to break a consumer that has been drawing
   TopoJSON since v0.1.0.  */

const LAYER = {
  fill: 'sfsa-county-fill',
  line: 'sfsa-county-line',
  hover: 'sfsa-county-hover',
  stateLine: 'sfsa-state-line',
  selectedCasing: 'sfsa-county-selected-casing',
  selected: 'sfsa-county-selected',
};

/** The six roles, bottom to top. Draw order, and the order every loop below
    walks — so "the stack" means one thing in every function. */
const ROLES = Object.freeze(['fill', 'line', 'hover', 'stateLine',
  'selectedCasing', 'selected']);

// Fallbacks for a page whose theme CSS has not applied yet. Restated light
// values only — theme/sfsa-theme.css owns all of these.
const FALLBACK = {
  '--no-data': '#cccccc',
  '--map-county-line': 'rgba(31,41,55,0.25)',
  '--map-state-line': '#ffffff',
  '--selection-ring': '#8f320a',
  '--selection-casing': '1px',
  '--accent-line': '#8f320a',
  '--bg-surface': '#ffffff',
  '--map-bg': '#faf7f2',
};

function token(name) { return resolveToken(name, FALLBACK[name] || ''); }

/**
 * A length token ('1px', '1.5px') as a number of pixels. Regex + Number, never
 * an integer parse — partly on principle in this file, mostly because the
 * high-contrast theme's --selection-casing is 1.5px and an integer parse would
 * floor the casing to 1, silently un-thickening exactly the theme that asked
 * for more separation.
 */
function px(name, fallback) {
  const m = /(-?\d*\.?\d+)/.exec(token(name));
  const v = m ? Number(m[1]) : NaN;
  return Number.isFinite(v) ? v : fallback;
}

// Line weights. Not tokens: the theme carries COLOR, and these widths are the
// same in both themes except where the theme deliberately strengthens the
// county stroke (see countyLinePaint below).
const RING_WIDTH = 2.2;
const HOVER_WIDTH = 1.6;
const STATE_WIDTH = 1.2;

// Empty string, not null: a filter needs a comparable value, and no FSA id is
// ever ''. `['==', ['get', 'id'], '']` matches nothing, which is exactly "no
// selection".
const NO_SELECTION = '';

// Zero, not omitted. See § THREE FACTS above: a paint property with the spec
// default transition would cross-fade the flip over 300 ms.
const NO_TRANSITION = Object.freeze({ duration: 0, delay: 0 });

/**
 * How many archives' geometry may be resident at once on the tiled path,
 * counting the one on screen.
 *
 * TWO is the default because the second one is what makes going BACK instant:
 * the retired stack keeps its tiles and keeps following the camera, so
 * flipping between two authorities — the comparison these tilesets exist for —
 * costs one paint property each way, forever, with no refetch.
 *
 * It is a ceiling at every instant, not just at rest. An archive arriving for a
 * swap, or being warmed ahead of one, is trimmed INTO the cap as soon as it is
 * built rather than once it lands — because a resident stack is a stack asking
 * for tiles, and a cap that only held between transitions would not be a cap.
 *
 * It is not free, and the cost is the honest reason this is a knob. A retired
 * stack is transparent, not hidden, so it goes on requesting tiles for the
 * current view as the reader pans and zooms: one extra archive's worth of
 * range reads per camera settle (~200 KB at national zoom on this family).
 * `buffers: 1` gives that up and keeps the whole point — the swap is still
 * blank-free, because the incoming stack is always built before the outgoing
 * one is retired — at the price of a full warm-up every time.
 */
export const GEOMETRY_BUFFERS = 2;

/**
 * How long a buffered swap waits for the incoming archive before flipping to it
 * anyway.
 *
 * It flips on timeout rather than giving up: the reader asked for a different
 * county set, and leaving the old one on screen forever is a worse answer than
 * the pre-v0.4.1 blank. `swapVintage()` reports it as `timedOut`, the same
 * shape `captureCompositeMap()` uses for the same kind of ceiling — check it.
 */
export const SWAP_TIMEOUT_MS = 8000;

/**
 * Add the county composite to a map. Call after `map.on('load')`.
 *
 * Takes EITHER kind of loader result. Both paths give the same six layer ROLES
 * with the same paint and the same handle; on the tiled path the ids carry a
 * slot suffix, because that path holds more than one archive at a time (see
 * § Layers above). Read ids off `handle.layers`, never as literals.
 *
 * @param {any} map
 * @param {object} counties the resolved value of loadCounties() OR of
 *        loadCountyIndex()
 * @param {{before?: string, sourceId?: string, noDataColor?: string,
 *          buffers?: number, swapTimeoutMs?: number}} [opts]
 *        before: insert beneath this layer id (e.g. an app's label layer).
 *        buffers / swapTimeoutMs: tiled path only — see GEOMETRY_BUFFERS and
 *        SWAP_TIMEOUT_MS.
 * @returns {object} the layer handle — see the individual methods below.
 */
export function addCountyLayers(map, counties, {
  before, sourceId = 'sfsa-counties', noDataColor,
  buffers = GEOMETRY_BUFFERS, swapTimeoutMs = SWAP_TIMEOUT_MS,
} = {}) {
  const tiled = !!(counties && counties.tiled);
  // One stack is the floor: the geojson path swaps in place and never needs a
  // second, and `buffers: 0` from a caller must not mean "draw nothing".
  const cap = tiled ? Math.max(1, Math.floor(Number(buffers)) || 1) : 1;

  /* ── paint builders ───────────────────────────────────────────────────────
     Every value here that comes from a token is re-resolved by
     applyThemePaints(). GL paints cannot read CSS custom properties. */

  function fillColorExpr(noData) {
    return ['coalesce', ['feature-state', 'color'], noData ?? token('--no-data')];
  }
  function countyLinePaint() {
    // The light theme's --map-county-line is a LOW-ALPHA rgba: at national
    // zoom a solid county stroke reads as noise over the fills. The
    // high-contrast theme makes it solid, because polygon shape has to survive
    // without color. The layer is always present either way — hiding it by
    // visibility would mean re-adding a layer on theme change instead of
    // re-painting one, and the alpha does the job.
    return {
      'line-color': token('--map-county-line'),
      'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.5, 8, 1.1],
    };
  }
  function hoverPaint() {
    // Driven by feature-state, not by a filter — filters cannot read feature
    // state, and re-filtering a layer on every mousemove would re-tessellate.
    return {
      'line-color': token('--accent-line'),
      'line-width': HOVER_WIDTH,
      'line-opacity': ['case', ['boolean', ['feature-state', 'hover'], false], 1, 0],
    };
  }
  function statePaint() {
    return { 'line-color': token('--map-state-line'), 'line-width': STATE_WIDTH };
  }
  function casingPaint() {
    return {
      // --bg-surface is white in both themes: the casing reads as the page's
      // own surface color showing through, which is why it separates the ring
      // from any fill.
      'line-color': token('--bg-surface'),
      'line-width': RING_WIDTH + 2 * px('--selection-casing', 1),
    };
  }
  function ringPaint() {
    return { 'line-color': token('--selection-ring'), 'line-width': RING_WIDTH };
  }

  /* ── Showing and hiding a whole stack ─────────────────────────────────────
     ONE property per layer, and it is a paint value rather than `visibility` for
     the reason in § THREE FACTS: a hidden layer's source is never updated, so a
     hidden buffer would not be warm and the flip would blank exactly as before.
     A layer at zero opacity — or a line at zero WIDTH — is not hidden, and goes
     on loading its tiles.

     WHICH property, per role, is not a detail. Two rules, and the second one
     cost a CI failure:

       1. NEVER FLIP A DATA-DRIVEN PROPERTY. The hover layer's `line-opacity` is
          `['case', ['boolean', ['feature-state','hover'], …]]` — the halo is
          drawn by feature state — so this stack hides it by `line-width`, which
          is a plain number in both states. Every other opacity here is a
          constant, and safe.
       2. NEVER DECLARE A TRANSITION ON A DATA-DRIVEN PROPERTY. Doing both at
          once is fatal, and nothing says so: setting a feature-state expression
          back onto a property that carries a zero-duration transition leaves its
          paint binder holding a value whose `expression` has no `evaluate`, and
          the NEXT feature-state change throws

            TypeError: this.expression.evaluate is not a function
                at updatePaintArray → updatePaintArrays

          from inside a render — an uncaught page error rather than a rejected
          promise, so the transition it belonged to simply stops half-done.

     Found in lfp-explorer's CI, which hovers and swaps closer together than a
     developer's machine does, and then reduced to forty lines: flipping
     `line-opacity` between the expression and `0` throws ONLY with the
     transition declared, and flipping `line-width` never throws. Hence a table
     rather than one property for every role. */
  const hideProp = (role) => {
    if (role === 'fill') return 'fill-opacity';
    // The one data-driven opacity in the stack. Hide the stroke, not the
    // expression that decides which county wears it.
    if (role === 'hover') return 'line-width';
    return 'line-opacity';
  };
  const shownValue = (role) => (role === 'hover' ? HOVER_WIDTH : 1);

  /* ── Handle-level state ───────────────────────────────────────────────────
     What OUTLIVES a stack: the selection, the hover, and the last colours the
     app asked for. A buffer has to arrive already carrying all three, or the
     flip would show a frame with no choropleth and no ring — which is the grey
     flash, moved rather than fixed. */
  let disposed = false;
  let selectedId = null;
  let hoverId = null;
  let lastColors = null;
  let pendingColors = null;
  let raf = 0;
  let slotSeq = -1;
  let swapSeq = 0;
  // The stack a swap in flight will flip to. Held so recolor() paints what is
  // ABOUT to be on screen rather than what is leaving, and so the LRU cannot
  // evict the archive the reader is waiting for.
  let incoming = null;
  // Most-recently-fronted first. stacks[0] IS the front, always.
  const stacks = [];

  const rAF = (typeof requestAnimationFrame === 'function')
    ? requestAnimationFrame : ((fn) => setTimeout(fn, 16));
  const cancelRAF = (typeof cancelAnimationFrame === 'function')
    ? cancelAnimationFrame : clearTimeout;

  function entries(colors) {
    if (!colors) return [];
    if (colors instanceof Map) return Array.from(colors.entries());
    if (Array.isArray(colors)) return colors;
    return Object.entries(colors);
  }

  /**
   * The front stack — the geometry on screen.
   *
   * THROWS after dispose(), rather than answering with the stack it used to
   * have. Every reader below turns its answer into a source id or a layer id
   * and hands it to MapLibre, where a stale id is the silent no-op this whole
   * module is arranged to prevent; a use-after-dispose deserves a sentence, not
   * a grey map. The two calls that are part of TEARDOWN rather than of asking a
   * question — setHover(null), setSelected(null), which is what a tooltip's own
   * dispose() does — no-op instead, so the order two disposals happen in cannot
   * matter.
   */
  function front() {
    const s = stacks[0];
    if (!s) {
      throw new Error('[sfsa/county] this county handle has been disposed — its '
        + 'layers and sources are gone, so there is no geometry left for it to '
        + 'answer about. Call addCountyLayers() again for a new one.');
    }
    return s;
  }

  /**
   * What identifies an archive, and therefore a stack.
   *
   * The TILE URL, not `counties.key` — the key is a label the CALLER chose and
   * may be null, while two sidecars naming the same archive really are the same
   * geometry and must share one stack rather than quietly doubling it.
   */
  const stackKeyOf = (c) => (tiled ? String(c.tiles.url) : 'geojson');

  /**
   * Where a new stack's layers go: directly beneath the lowest county layer
   * already on the map, so every stack stays one contiguous block at the bottom
   * of the county group and an app layer inserted ABOVE the composite stays
   * above it after a swap.
   *
   * (An app layer anchored to a specific stack's id — `map.addLayer(spec,
   * handle.layers.selectedCasing)` — is anchored to THAT stack, and a swap
   * leaves it where it is. Re-anchor it against the new `handle.layers` from
   * an onFlip caller if the relative order matters.)
   */
  function anchorFor() {
    if (!stacks.length) return before;
    const mine = new Set();
    for (const s of stacks) for (const id of s.layerIds) mine.add(id);
    for (const l of (map.getStyle().layers || [])) if (mine.has(l.id)) return l.id;
    return before;
  }

  /**
   * Build one archive's source(s) and six layers, transparent unless told
   * otherwise, and push it onto the registry.
   *
   * @param {object} c a loader result
   * @param {boolean} visible true only for the first stack, which has nothing
   *        to hide behind
   * @returns {object} the stack
   */
  function buildStack(c, visible) {
    const slot = (slotSeq += 1);
    const suffix = tiled ? '#' + slot : '';
    const sid = sourceId + suffix;
    const countyLayer = tiled ? c.tiles.layers.counties : null;
    const stateLayer = tiled ? c.tiles.layers.states : null;
    // On the tiled path the counties and the state mesh are two source-layers
    // of ONE vector source, so there is no second source — and `stateSourceId`
    // collapses onto `sourceId`, which dispose() below is already safe for.
    const stateSid = tiled ? sid : sid + '-states';

    /* ── Feature-state addressing ───────────────────────────────────────────
       A vector source requires `sourceLayer` on EVERY feature-state call, and a
       geojson source must not carry one. Both forms are built here once and
       exposed on the handle so that no consumer — and no test harness — hand-
       rolls the object and gets it right on only one of the two paths.

       AND IT DOES NOT THROW. All three call sites in MapLibre 5.18 read

         : this.fire(new t.k(new Error("The sourceLayer parameter must be
                                       provided for vector source types.")));

       and then the statement ends. `Evented.fire` finishes with
       `else t instanceof gt && console.error(t.error)`, so an app with no
       'error' listener gets a console line and a NO-OP, an app WITH one gets
       silence, and getFeatureState() returns undefined either way. The visible
       result of forgetting `sourceLayer` is therefore a completely grey
       choropleth — every county falling through to --no-data — with no
       exception anywhere to catch. That is the same shape as the v0.2.1
       selection-ring bug, which is why this is a helper and a gate rather than
       a comment.  */
    const sourceRef = tiled
      ? { source: sid, sourceLayer: countyLayer }
      : { source: sid };
    const featureRef = (id) => (tiled
      ? { source: sid, sourceLayer: countyLayer, id: String(id) }
      : { source: sid, id: String(id) });

    // `source-layer` is mandatory over a vector source and forbidden over a
    // geojson one, so every layer spec below spreads this. `{...null}` is `{}`.
    const on = (layerName) => (tiled ? { 'source-layer': layerName } : null);

    const ids = {};
    for (const role of ROLES) ids[role] = LAYER[role] + suffix;

    if (tiled) {
      registerTileProtocol();
      map.addSource(sid, {
        type: 'vector',
        // `url`, and no minzoom/maxzoom/bounds beside it — see archiveRef().
        url: archiveRef(c.tiles.url),
        // promoteId lifts properties.id to feature.id so setFeatureState() and
        // ['feature-state', …] expressions key on the 5-CHARACTER FSA STRING.
        // MVT features carry NO id of their own here — the producer
        // deliberately keeps the id a string PROPERTY, because MVT feature ids
        // are uint64 and '01001' would arrive as 1001 — so without this there
        // is nothing to key on at all. Object form, not the bare string: the
        // states source-layer has no properties, and naming the layer says
        // which one is meant.
        //
        // The sidecar's minzoom/maxzoom are still read (into `counties.tiles`)
        // and its `extent` is deliberately NOT: MapLibre reads each tile's
        // extent from the MVT layer header, so a sidecar that misreports it —
        // and this family does, claiming 8192 where z0-z14 are 4096 — cannot
        // affect rendering. Nothing here should ever wire that field up.
        promoteId: { [countyLayer]: 'id' },
      });
    } else {
      map.addSource(sid, {
        type: 'geojson',
        data: c.fc,
        // promoteId lifts properties.id to feature.id so setFeatureState() and
        // ['feature-state', …] expressions key on the 5-CHARACTER FSA STRING.
        // Without it MapLibre assigns its own numeric ids and every join in the
        // app is against a number that means nothing.
        promoteId: 'id',
      });
      map.addSource(stateSid, {
        type: 'geojson',
        // topojson.mesh() returns a bare MultiLineString geometry; wrap it,
        // because a geojson source's `data` is specced as a Feature or
        // FeatureCollection.
        data: { type: 'Feature', geometry: c.statesMesh, properties: {} },
      });
    }

    // WHY THE SELECTION FILTERS BELOW COMPARE ['get', 'id'] AND NOT ['id'],
    // on BOTH paths. promoteId does not make ['id'] usable in a FILTER: the
    // feature-state map keeps the string, but the tile encoder behind the
    // filter path coerces a numeric-looking id to a NUMBER — '01001' becomes
    // 1001, leading zero and all — so `['==', ['id'], '01001']` matches
    // nothing, and `['to-string', ['id']]` does not recover it either ('1001'
    // is not '01001'). Every FSA id is numeric-looking, so a filter keyed on
    // ['id'] silently never matches ANY selection. This cost v0.2.1 a release;
    // see CHANGELOG.md. The fix is to compare the PROPERTY, which is a string
    // in the TopoJSON and a string in the MVT. Guardrail 10 (AGENTS.md),
    // enforced against MapLibre itself, which does the forbidden parseInt
    // internally.
    const anchor = anchorFor();
    const dim = (role) => ({
      [hideProp(role)]: visible ? shownValue(role) : 0,
      [hideProp(role) + '-transition']: NO_TRANSITION,
    });
    const selFilter = ['==', ['get', 'id'],
      (selectedId != null && c.index.has(selectedId)) ? selectedId : NO_SELECTION];

    map.addLayer({
      id: ids.fill,
      type: 'fill',
      source: sid,
      ...on(countyLayer),
      paint: { 'fill-color': fillColorExpr(noDataColor), ...dim('fill') },
    }, anchor);

    map.addLayer({
      id: ids.line,
      type: 'line',
      source: sid,
      ...on(countyLayer),
      paint: { ...countyLinePaint(), ...dim('line') },
    }, anchor);

    map.addLayer({
      id: ids.hover,
      type: 'line',
      source: sid,
      ...on(countyLayer),
      paint: { ...hoverPaint(), ...dim('hover') },
    }, anchor);

    map.addLayer({
      id: ids.stateLine,
      type: 'line',
      source: stateSid,
      ...on(stateLayer),
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { ...statePaint(), ...dim('stateLine') },
    }, anchor);

    // The selection is TWO line layers: a light casing underneath, the ring on
    // top. A single ring is unreadable where it crosses a fill of similar
    // lightness, and the choropleth's colors are not knowable in advance — the
    // casing guarantees a boundary between ring and fill whatever is beneath it.
    map.addLayer({
      id: ids.selectedCasing,
      type: 'line',
      source: sid,
      ...on(countyLayer),
      filter: selFilter,
      paint: { ...casingPaint(), ...dim('selectedCasing') },
    }, anchor);

    map.addLayer({
      id: ids.selected,
      type: 'line',
      source: sid,
      ...on(countyLayer),
      filter: selFilter,
      paint: { ...ringPaint(), ...dim('selected') },
    }, anchor);

    const stack = {
      key: stackKeyOf(c),
      counties: c,
      slot,
      sourceId: sid,
      stateSourceId: stateSid,
      sourceLayers: Object.freeze({ counties: countyLayer, states: stateLayer }),
      sourceRef,
      featureRef,
      layers: Object.freeze({ ...ids }),
      layerIds: ROLES.map((role) => ids[role]),
      shown: !!visible,
      alive: true,

      /** Reveal or retire the whole stack. One task, no transitions. */
      show(on2) {
        stack.shown = !!on2;
        for (const role of ROLES) {
          map.setPaintProperty(stack.layers[role], hideProp(role),
            on2 ? shownValue(role) : 0);
        }
      },

      /** Re-resolve every token-derived paint for this stack, preserving
          whether it is the one being shown. */
      applyPaints() {
        map.setPaintProperty(stack.layers.fill, 'fill-color',
          fillColorExpr(noDataColor));
        const line = countyLinePaint();
        map.setPaintProperty(stack.layers.line, 'line-color', line['line-color']);
        map.setPaintProperty(stack.layers.line, 'line-width', line['line-width']);
        // line-COLOR only. The hover layer's line-opacity is the feature-state
        // expression, and re-setting it is the one thing that breaks — see
        // hideProp() above.
        map.setPaintProperty(stack.layers.hover, 'line-color',
          hoverPaint()['line-color']);
        map.setPaintProperty(stack.layers.stateLine, 'line-color',
          statePaint()['line-color']);
        const casing = casingPaint();
        map.setPaintProperty(stack.layers.selectedCasing, 'line-color',
          casing['line-color']);
        map.setPaintProperty(stack.layers.selectedCasing, 'line-width',
          casing['line-width']);
        map.setPaintProperty(stack.layers.selected, 'line-color',
          ringPaint()['line-color']);
        // The widths and colours above are the SHOWN values, so re-assert
        // whether this stack is the one being shown — otherwise a theme change
        // reveals a retired stack behind the front one.
        stack.show(stack.shown);
      },

      /**
       * Put the whole feature-state picture on this stack in ONE task: the
       * wipe, the colours, and the hover halo.
       *
       * The wipe and the colours cannot be two tasks. Feature state is keyed by
       * id and survives both setData() and setUrl(), so a stale id would keep
       * the previous authority's colour — but a wipe whose repaint lands a frame
       * later is a frame of every county grey, which is flash #1 in the table at
       * the top of this section. One removeFeatureState, then one setFeatureState
       * per entry, then done.
       */
      applyState(colors, hover) {
        map.removeFeatureState(sourceRef);
        for (const [id, color] of entries(colors)) {
          if (color == null) continue;         // let it fall through to --no-data
          map.setFeatureState(featureRef(id), { color });
        }
        if (hover) map.setFeatureState(featureRef(hover), { hover: true });
      },

      /** The selection ring, on this stack. A county the stack has no polygon
          for cannot be ringed — its ring would hang over whatever polygon now
          covers that ground. */
      applySelection(id) {
        const has = id != null && stack.counties.index.has(id);
        const f = ['==', ['get', 'id'], has ? id : NO_SELECTION];
        map.setFilter(stack.layers.selectedCasing, f);
        map.setFilter(stack.layers.selected, f);
      },

      /** Remove every layer and source this stack added. */
      dispose() {
        stack.alive = false;
        for (const id of stack.layerIds) {
          if (map.getLayer(id)) map.removeLayer(id);
        }
        if (map.getSource(sid)) map.removeSource(sid);
        // On the tiled path stateSid IS sid, so the guard above has already
        // taken it and this is a no-op. Deliberately not branched: the guard is
        // the branch.
        if (map.getSource(stateSid)) map.removeSource(stateSid);
      },
    };

    stacks.push(stack);
    return stack;
  }

  /** The resident stack for this archive, or a new transparent one. */
  function ensureStack(c) {
    const key = stackKeyOf(c);
    const hit = stacks.find((s) => s.key === key);
    if (hit) {
      // Same archive, possibly a fresher sidecar object. The index and names
      // are what the handle answers with, so take the new record.
      hit.counties = c;
      return hit;
    }
    return buildStack(c, false);
  }

  /**
   * Retire whatever the cap no longer allows, coldest first.
   *
   * `stacks` is in MRU order, so the tail is the coldest — and the two things
   * that can never be retired are the front (it is what is on screen) and the
   * archive a swap is waiting on (the reader is watching a pill that promises
   * it).
   */
  function trim() {
    for (let i = stacks.length - 1; i >= 1 && stacks.length > cap; i -= 1) {
      const victim = stacks[i];
      if (victim === incoming) continue;
      stacks.splice(i, 1);
      victim.dispose();
    }
  }

  /** Make `s` the front, and trim. */
  function promote(s) {
    const at = stacks.indexOf(s);
    if (at > 0) stacks.splice(at, 1);
    if (at !== 0) stacks.unshift(s);
    trim();
  }

  /**
   * Mark a stack as recently WANTED without putting it on screen: it moves to
   * directly behind the front, and the trim then evicts something colder.
   *
   * This is the difference between a warm-up that works and one that undoes
   * itself. A new stack is pushed to the TAIL of the MRU list, which is exactly
   * where trim() looks first — so warming an archive while the cap was already
   * full used to dispose the archive it had just fetched, leaving the resident
   * set unchanged and the next swap as cold as if nothing had been warmed. The
   * gate caught it as three residents under a cap of two, which is the same bug
   * seen a moment before the eviction landed.
   */
  function touch(s) {
    const at = stacks.indexOf(s);
    if (at > 1) {
      stacks.splice(at, 1);
      stacks.splice(1, 0, s);
    }
    trim();
  }

  /**
   * Is this stack really drawable?
   *
   * Both halves are load-bearing, and the second is the trap: `isSourceLoaded()`
   * asks the source CACHE whether every tile it holds has loaded, and a source
   * whose TileJSON has not resolved holds none — so it answers true for an
   * archive that has not been touched yet. Flipping on that alone is flipping
   * onto nothing.
   */
  function sourceReady(s) {
    if (!s || !s.alive || disposed) return false;
    const src = map.getSource(s.sourceId);
    if (!src) return false;
    if (typeof src.loaded === 'function' && !src.loaded()) return false;
    return map.isSourceLoaded(s.sourceId);
  }

  /** How many county polygons this stack is actually drawing right now. */
  function drawn(s) {
    if (!s || !map.getLayer(s.layers.fill)) return 0;
    return map.queryRenderedFeatures({ layers: [s.layers.fill] }).length;
  }

  /**
   * Resolve once `s` can be flipped to, or false on the ceiling.
   *
   * Polled on animation frames rather than driven by 'sourcedata', because the
   * condition is a conjunction over two objects and MapLibre fires that event
   * for reasons unrelated to either. The poll costs two boolean reads a frame
   * until the source is ready, and one queryRenderedFeatures after it — not on
   * every frame, only once the tiles claim to be in.
   *
   * THE FEATURE COUNT IS A CONFIRMATION, NOT THE TEST. It has to be allowed to
   * be zero: a reader parked over open ocean has no county in the viewport, and
   * a swap that refused to complete there would hang until the ceiling. So zero
   * is accepted when the OUTGOING stack draws nothing either — same camera, same
   * answer, nothing to do with the incoming archive.
   */
  function waitDrawable(s, ms) {
    return new Promise((resolve) => {
      let done = false;
      let poll = 0;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (poll) cancelRAF(poll);
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), Math.max(0, ms));
      const tick = () => {
        if (done) return;
        if (!s.alive || disposed) { finish(false); return; }
        if (sourceReady(s)) {
          // One frame, so the buckets this stack just parsed have been through
          // a render before the reader is shown them.
          poll = rAF(() => {
            if (done) return;
            if (drawn(s) > 0 || drawn(front()) === 0) { finish(true); return; }
            poll = rAF(tick);
          });
          return;
        }
        poll = rAF(tick);
      };
      tick();
    });
  }

  function flushColors() {
    raf = 0;
    const colors = pendingColors;
    pendingColors = null;
    if (disposed || !colors) return;
    // The INCOMING stack when a swap is in flight, the front otherwise. Never
    // both: painting the outgoing geometry with the arriving dataset's numbers
    // is the 97%-right map in the table at the top of this section, and the
    // whole point of buffering is that nobody ever sees it.
    const target = incoming || front();
    if (!target) return;
    target.applyState(colors, hoverId);
  }

  // The first stack is the only one that has nothing to hide behind.
  buildStack(counties, true);

  const handle = {
    /** Which geometry path this handle owns. */
    tiled,

    /** The loader result the FRONT stack is drawing. Replaced by a swap. */
    get counties() { return front().counties; },

    /** The front stack's source id. A swap changes it on the tiled path — read
        it, never remember it. */
    get sourceId() { return front().sourceId; },
    get stateSourceId() { return front().stateSourceId; },

    /** Source-layer names, or nulls on the geojson path. */
    get sourceLayers() { return front().sourceLayers; },

    /**
     * The layer ids BY ROLE, for the geometry ON SCREEN, so an app inserting its
     * own layer can anchor to one by name instead of hardcoding a string:
     * `map.addLayer(spec, handle.layers.selectedCasing)`.
     *
     * ON THE TILED PATH THESE MOVE. The map holds one stack per resident
     * archive and the ids carry a slot suffix (§ Layers); a literal
     * 'sfsa-county-fill' names no layer on this path at all. Read this
     * property at the moment of use — a value captured before a swap is a
     * value for geometry the reader is no longer looking at.
     */
    get layers() { return front().layers; },

    /** Draw order of the front stack, bottom to top. */
    get layerIds() { return front().layerIds.slice(); },

    /**
     * The `{source, [sourceLayer], id}` object MapLibre's feature-state calls
     * want, built for whichever path this handle owns and for whichever stack
     * is on screen.
     *
     * USE THIS RATHER THAN BUILDING ONE. A vector source needs `sourceLayer`
     * and a geojson source must not have it, so a hand-rolled object is
     * correct on exactly one path — and on the other it does not throw. It
     * fires an error event and no-ops, so the whole choropleth silently goes
     * grey and getFeatureState() returns undefined. A verification harness
     * that reads feature state directly is the likeliest place for that to
     * hide, because "every county is undefined" reads as "nothing painted
     * yet".
     *
     * @param {string} id a 5-character FSA county id
     * @returns {{source: string, sourceLayer?: string, id: string}}
     */
    featureRef(id) { return front().featureRef(id); },

    /**
     * The same, without an id: what `removeFeatureState()` wants to wipe this
     * handle's whole county layer.
     * @returns {{source: string, sourceLayer?: string}}
     */
    sourceRef() { return front().sourceRef; },

    /**
     * What geometry is resident, for a harness or a debug readout: the archive
     * on screen, every archive still holding tiles, and the cap.
     *
     * @returns {{front: string, resident: string[], cap: number,
     *            pending: string|null}}
     */
    geometry() {
      return {
        front: front().key,
        resident: stacks.map((s) => s.key),
        cap,
        pending: incoming ? incoming.key : null,
      };
    },

    /**
     * Paint the choropleth. Coalesced to one flush per animation frame — a
     * year slider dragged across a decade otherwise issues thousands of
     * setFeatureState calls per second, and only the last frame is ever seen.
     * A queued payload is REPLACED, not merged: each call is the complete
     * picture.
     *
     * WHILE A SWAP IS IN FLIGHT THIS PAINTS THE INCOMING ARCHIVE, not the one
     * on screen — see flushColors(). The colours an app computes for a new
     * dataset belong to the geometry that dataset was computed against, and the
     * outgoing stack must keep the last picture that was true until it is
     * retired.
     *
     * @param {Map<string, string>|object|Array} colors id → CSS color. An id
     *        absent from the map falls through to --no-data.
     * @returns {string[]} ids with no polygon in the geometry these colours are
     *          FOR — the incoming archive mid-swap, the front otherwise.
     *          Reported, never swallowed (see the design rule up top). Expect
     *          entries here for data-only territories; investigate any others,
     *          because that is what a FIPS-keyed join looks like.
     */
    recolor(colors) {
      const against = (incoming || front()).counties;
      const unmatched = [];
      for (const [id] of entries(colors)) {
        if (!against.index.has(String(id))) unmatched.push(String(id));
      }
      lastColors = colors;
      pendingColors = colors;
      if (!raf) raf = rAF(flushColors);
      return unmatched;
    },

    /**
     * Bring other geometry on screen — the ONLY sanctioned way to change
     * vintage, or, on the tiled path, to change authority.
     *
     * ON THE TILED PATH THIS IS DOUBLE-BUFFERED AND ASYNCHRONOUS. The incoming
     * archive gets its own source and its own six layers at zero opacity, is
     * given the colours and the selection before anyone can see it, and is
     * flipped to only once it is really drawable. The outgoing stack keeps
     * drawing the last true picture until that instant, and is then retired —
     * kept resident, so going back is a paint property rather than a download,
     * until the `buffers` cap pushes it out. AWAIT IT: the promise resolving is
     * what says the new authority is what the reader is looking at.
     *
     * ON THE GEOJSON PATH it is the same one-task setData() it always was, with
     * the feature-state wipe and the recolour fused so no frame of grey escapes.
     * The returned promise is already resolved.
     *
     * @param {object} counties2 another result from the SAME loader — a
     *        loadCounties() result on the geojson path, a loadCountyIndex() one
     *        on the tiled path. Crossing between them is refused: the source
     *        type is fixed when it is created, and a setData() against a vector
     *        source (or the reverse) fails in MapLibre's internals with nothing
     *        on screen to say why.
     * @param {{colors?: Map<string, string>|object|Array, timeoutMs?: number}}
     *        [opts] colors: what to paint the arriving geometry with, applied
     *        while it is still invisible. Omit it and the last colours this
     *        handle was given are re-used, which is right for a pure vintage
     *        change and wrong for a change of dataset — pass them.
     * @returns {Promise<{flipped: boolean, key: string, timedOut: boolean,
     *          reused: boolean, superseded: boolean}>}
     *          `timedOut` means it flipped on the ceiling rather than on
     *          evidence, so the first frame may be incomplete — check it, the
     *          way captureCompositeMap()'s is checked. `superseded` means a
     *          later swap started while this one was warming and won; nothing
     *          was flipped and the caller's own race guard should already agree.
     */
    async swapVintage(counties2, { colors = null, timeoutMs = swapTimeoutMs } = {}) {
      const nextTiled = !!(counties2 && counties2.tiled);
      if (nextTiled !== tiled) {
        throw new Error('[sfsa/county] swapVintage cannot cross geometry paths: '
          + 'this handle owns a ' + (tiled ? 'vector-tile' : 'geojson')
          + ' source and was handed a ' + (nextTiled ? 'tiled' : 'TopoJSON')
          + ' result. Dispose the handle and call addCountyLayers() again.');
      }
      if (colors) lastColors = colors;

      if (!tiled) {
        const s = front();
        hoverId = null;
        pendingColors = null;
        if (raf) { cancelRAF(raf); raf = 0; }
        s.counties = counties2;
        map.getSource(s.sourceId).setData(counties2.fc);
        map.getSource(s.stateSourceId).setData({
          type: 'Feature', geometry: counties2.statesMesh, properties: {},
        });
        // A county that does not exist in the new vintage cannot stay selected.
        if (selectedId && !counties2.index.has(selectedId)) selectedId = null;
        s.applySelection(selectedId);
        s.applyState(lastColors, null);
        return { flipped: true, key: s.key, timedOut: false, reused: false,
          superseded: false };
      }

      const seq = (swapSeq += 1);
      const key = stackKeyOf(counties2);
      if (front().key === key) {
        // Already on screen. Not a no-op: the caller may have handed us new
        // colours for it, and a sidecar object worth adopting.
        front().counties = counties2;
        if (colors) { pendingColors = colors; if (!raf) raf = rAF(flushColors); }
        return { flipped: false, key, timedOut: false, reused: true,
          superseded: false };
      }

      const reused = stacks.some((s) => s.key === key);
      const target = ensureStack(counties2);
      incoming = target;
      // TRIM NOW, not after the flip. A resident stack is a stack requesting
      // tiles for every camera move, so the cap has to mean something while a
      // swap is in flight and not only once it has landed. trim() cannot touch
      // the front or the arriving archive, so what goes is the previously
      // retired one — which the flip was about to retire anyway.
      touch(target);
      // Everything the reader must not see arrive late: the choropleth, and the
      // ring on a county this authority still has.
      target.applyState(lastColors, null);
      target.applySelection(selectedId);

      const ok = await waitDrawable(target, timeoutMs);

      if (seq !== swapSeq) {
        // A later swap owns the map now. Leave the stack resident — it is warm,
        // and the reader may well come back to it — and let promote() decide
        // whether the cap can afford it.
        if (incoming === target) incoming = null;
        return { flipped: false, key, timedOut: !ok, reused, superseded: true };
      }
      if (disposed || !target.alive) {
        incoming = null;
        return { flipped: false, key, timedOut: !ok, reused, superseded: true };
      }

      /* ── THE FLIP ─────────────────────────────────────────────────────────
         One task, zero-duration transitions, and the reveal BEFORE the retire:
         two paint properties on one layer never land in different frames, but
         the order still says what is meant — at no instant is there nothing to
         draw. */
      target.show(true);
      for (const s of stacks) if (s !== target) s.show(false);
      // The hover halo belongs to the geometry it was measured on: the county
      // under the cursor is a different polygon now, and the next mousemove is
      // what says which.
      hoverId = null;
      incoming = null;
      promote(target);
      if (!ok) {
        console.warn('[sfsa/county] swapVintage: ' + key + ' was not drawable '
          + 'within ' + timeoutMs + 'ms — flipped to it anyway, so the reader '
          + 'gets the county set they asked for. The first frame may be '
          + 'incomplete; `timedOut` is true on the result.');
      }
      return { flipped: true, key, timedOut: !ok, reused, superseded: false };
    },

    /**
     * Load another archive's geometry WITHOUT showing it, so a later
     * swapVintage() to it is a paint property and nothing else.
     *
     * This is the "immediate" half of the fix, and it is the app's to time. The
     * signal is intent — a pointer entering the button that would switch
     * datasets, a control taking focus — because that is the half-second before
     * the click, and it is exactly the half-second the archive needs.
     *
     * Costs one archive's tiles for the current view, and the stack counts
     * against `buffers`, so warming a third archive under the default cap
     * retires the coldest one. Failures are the caller's to swallow: a warm-up
     * that did not happen costs a slower swap and nothing else.
     *
     * @param {object} counties2 a loadCountyIndex() result
     * @param {{timeoutMs?: number}} [opts]
     * @returns {Promise<{key: string, drawable: boolean, reused: boolean}>}
     */
    async warmGeometry(counties2, { timeoutMs = swapTimeoutMs } = {}) {
      if (!tiled) {
        throw new Error('[sfsa/county] warmGeometry is a vector-tile mechanism; '
          + 'this handle owns a geojson source, where setData() replaces the '
          + 'geometry in place and there is nothing to warm.');
      }
      const key = stackKeyOf(counties2);
      if (front().key === key) {
        return { key, drawable: true, reused: true };
      }
      const reused = stacks.some((s) => s.key === key);
      const target = ensureStack(counties2);
      // Before the wait, for the same reason as in swapVintage: the cap is a
      // promise about how many archives are pulling tiles, and it would be an
      // empty one if it only held at rest. `touch` also puts the warm-up out of
      // its own trim's reach — a new stack lands at the cold TAIL of the MRU
      // list, so warming with the cap full used to dispose the very archive it
      // had just fetched.
      touch(target);
      // Warmed stacks carry the current picture too: it costs one pass over the
      // colours now, and it means a swap has nothing left to do but flip.
      target.applyState(lastColors, null);
      target.applySelection(selectedId);
      const drawable = await waitDrawable(target, timeoutMs);
      return { key, drawable, reused };
    },

    /** @param {string|null} id */
    setHover(id) {
      const next = (id == null) ? null : String(id);
      if (next === hoverId) return;
      if (disposed) { hoverId = next; return; }
      const s = front();
      if (hoverId) map.setFeatureState(s.featureRef(hoverId), { hover: false });
      hoverId = next;
      if (hoverId) map.setFeatureState(s.featureRef(hoverId), { hover: true });
    },

    /** @returns {string|null} */
    getHover() { return hoverId; },

    /**
     * Selection is filter-driven rather than feature-state-driven so it
     * survives a recolor's feature-state wipe untouched.
     *
     * Applied to EVERY resident stack, not only the one on screen: a buffer
     * that arrived without the ring would draw the county unringed for the
     * frame after a flip, and the ring is how a reader knows which county the
     * card is about.
     *
     * @param {string|null} id
     */
    setSelected(id) {
      selectedId = (id == null) ? null : String(id);
      if (disposed) return;
      for (const s of stacks) s.applySelection(selectedId);
    },

    /** @returns {string|null} */
    getSelected() { return selectedId; },

    /**
     * Re-resolve every token-derived paint. CALL THIS ON EVERY THEME CHANGE —
     * wire it to core's initThemeToggle({ onChange }). MapLibre resolves paint
     * values in the GL renderer, not the CSS engine, so a theme toggle that
     * only swaps `data-theme` leaves the whole map painted in the old palette.
     *
     * Every resident stack, because a retired one is a stack the reader can be
     * shown again with one click.
     */
    applyThemePaints() {
      for (const s of stacks) s.applyPaints();
      // The blank style's background layer is token-derived too, and it is the
      // canvas the whole composite sits on — repaint it here rather than
      // making every app remember a second theme hook.
      if (map.getLayer('background')) {
        map.setPaintProperty('background', 'background-color', token('--map-bg'));
      }
    },

    /** Remove every layer and source this handle added, on every stack. */
    dispose() {
      disposed = true;
      if (raf) { cancelRAF(raf); raf = 0; }
      pendingColors = null;
      incoming = null;
      while (stacks.length) stacks.pop().dispose();
    },
  };

  return handle;
}

/* ── Tooltip ─────────────────────────────────────────────────────────────── */

const TOOLTIP_OFFSET = 14;   // px from the cursor, matching the house tooltip

/**
 * Pointer-following county tooltip, wired to the fill layer.
 *
 * The tooltip is DECORATIVE for assistive tech (`aria-hidden`) — a screen
 * reader can no more follow a cursor than it can read the WebGL canvas. Route
 * the same content through the app's live region and its on-demand table
 * (HOUSE-STYLE §5.2); this is the sighted-pointer channel only.
 *
 * One map-level `mousemove` doing its own queryRenderedFeatures, rather than
 * layer-scoped listeners: layer handlers can be left detached when a style is
 * swapped, while the map-level handler is stable.
 *
 * WHICH LAYER IT QUERIES IS RE-ASKED ON EVERY MOVE, not captured at init. On
 * the tiled path a swap changes the front stack's ids, and a retired stack is
 * transparent rather than hidden — so it still answers
 * queryRenderedFeatures(). A tooltip holding the id it was built with would go
 * on naming counties from the archive the reader stopped looking at, which is
 * a tooltip that is right about the cursor and wrong about the map.
 *
 * @param {any} map
 * @param {object} handle the addCountyLayers() handle
 * @param {{render?: (feature: object, id: string) => (object|string),
 *          element?: HTMLElement, onClick?: (id: string, feature: object) => void,
 *          layerId?: string}} [opts]
 *        render returns `{name, sub, val}` (each escaped for you) or an HTML
 *        STRING, which is inserted as-is — app-authored markup only, exactly
 *        like ui/help.js. There is no sanitizer in this kit.
 *        layerId pins the query to one layer; omit it (the normal case) and it
 *        follows `handle.layers.fill`.
 * @returns {{dispose: () => void}}
 */
export function initCountyTooltip(map, handle, {
  render, element, onClick, layerId = null,
} = {}) {
  const created = !element;
  const el = element || document.createElement('div');
  if (created) {
    el.className = 'sfsa-tooltip';
    document.body.appendChild(el);
  }
  el.setAttribute('aria-hidden', 'true');

  const canvas = map.getCanvas();
  let raf = 0;
  let pending = null;      // latest mousemove, processed once per frame
  let shownId = null;
  // Touch has no hover: a tap that showed a tooltip would leave it stranded on
  // screen until the next tap. Track the pointer type and show for mice only.
  let touching = false;

  function featureAt(point) {
    const layer = layerId || handle.layers.fill;
    if (!map.getLayer(layer)) return null;
    const hits = map.queryRenderedFeatures(point, { layers: [layer] });
    return hits && hits[0] ? hits[0] : null;
  }

  function idOf(feature) {
    if (!feature) return null;
    const raw = (feature.id != null) ? feature.id
      : (feature.properties && feature.properties.id);
    return (raw == null) ? null : String(raw);
  }

  function defaultRender(feature, id) {
    const nm = handle.counties.names.get(id);
    return nm ? { name: nm.county + ', ' + nm.state, sub: id } : { name: id };
  }

  function html(feature, id) {
    const out = (render || defaultRender)(feature, id);
    if (out == null) return null;
    if (typeof out === 'string') return out;
    let s = '';
    if (out.name != null) s += '<span class="tooltip-name">' + escapeHTML(out.name) + '</span>';
    if (out.sub != null) s += '<span class="tooltip-sub">' + escapeHTML(out.sub) + '</span>';
    if (out.val != null) s += '<span class="tooltip-val">' + escapeHTML(out.val) + '</span>';
    return s;
  }

  function place(clientX, clientY) {
    // Flip to the other side of the cursor near the viewport edge rather than
    // letting the tooltip clip or push a scrollbar.
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    let x = clientX + TOOLTIP_OFFSET;
    let y = clientY + TOOLTIP_OFFSET;
    if (x + r.width > vw - 8) x = Math.max(8, clientX - TOOLTIP_OFFSET - r.width);
    if (y + r.height > vh - 8) y = Math.max(8, clientY - TOOLTIP_OFFSET - r.height);
    el.style.left = x + 'px';
    el.style.top = y + 'px';
  }

  function hide() {
    shownId = null;
    el.classList.remove('visible');
    handle.setHover(null);
    canvas.style.cursor = '';
  }

  function frame() {
    raf = 0;
    const ev = pending;
    pending = null;
    if (!ev) return;
    const f = featureAt(ev.point);
    const id = idOf(f);
    if (!id) { hide(); return; }

    handle.setHover(id);
    canvas.style.cursor = 'pointer';
    if (id !== shownId) {
      const markup = html(f, id);
      if (markup == null) { hide(); return; }
      el.innerHTML = markup;
      shownId = id;
      el.classList.add('visible');
    }
    place(ev.clientX, ev.clientY);
  }

  function onMouseMove(e) {
    if (touching) return;
    // Throttled to one hover set/unset per frame: mousemove fires far faster
    // than the compositor, and each pass costs a queryRenderedFeatures.
    pending = {
      point: e.point,
      clientX: e.originalEvent ? e.originalEvent.clientX : 0,
      clientY: e.originalEvent ? e.originalEvent.clientY : 0,
    };
    if (!raf) raf = requestAnimationFrame(frame);
  }

  function onClickMap(e) {
    const f = featureAt(e.point);
    const id = idOf(f);
    // A tap is a click: MapLibre synthesizes click from touch, so touch users
    // reach the same handler without a hover step.
    if (touching) hide();
    if (id && onClick) onClick(id, f);
  }

  function onPointerDown(e) { touching = (e.pointerType === 'touch'); }
  function onLeave() { hide(); }

  map.on('mousemove', onMouseMove);
  map.on('click', onClickMap);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('mouseleave', onLeave);

  return {
    element: el,
    dispose() {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      pending = null;
      map.off('mousemove', onMouseMove);
      map.off('click', onClickMap);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('mouseleave', onLeave);
      hide();
      if (created && el.parentNode) el.parentNode.removeChild(el);
    },
  };
}

/* ── Search ──────────────────────────────────────────────────────────────── */

/**
 * Rows for the county search combobox (ui/search.js), sorted by label.
 *
 * @param {object} counties a loadCounties() result
 * @param {Array<{id: string, label?: string, county?: string, state?: string,
 *                code?: string}>} [extra]
 *        Data-only territories that are in the DATA but in neither boundary
 *        archive — they must still be findable, and a search that silently
 *        omits them tells the user they do not exist. An extra sharing an id
 *        with a real county REPLACES it, so an app can override a label.
 * @returns {Array<{id: string, label: string, code: string}>}
 */
export function searchItems(counties, extra = []) {
  const rows = new Map();
  counties.names.forEach(({ county, state }, id) => {
    rows.set(id, { id, label: county + ', ' + state, code: id });
  });
  for (const x of (extra || [])) {
    if (!x || x.id == null) continue;
    const id = String(x.id);
    const label = x.label != null ? x.label
      : ((x.county != null && x.state != null) ? x.county + ', ' + x.state : id);
    rows.set(id, { id, label, code: x.code != null ? String(x.code) : id });
  }
  // localeCompare with base sensitivity so "Doña Ana, New Mexico" sorts where a
  // user expects it rather than after Z.
  return Array.from(rows.values())
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
}
