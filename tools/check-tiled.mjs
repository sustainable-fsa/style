#!/usr/bin/env node
/* ============================================================================
   sustainable-fsa/style · tools/check-tiled.mjs
   The gate for county/county.js's VECTOR TILE path (v0.3.0).

     node tools/check-tiled.mjs [rootDir]

   Requires tooling installed EPHEMERALLY — never kit dependencies, and
   package.json is gitignored on purpose (AGENTS.md §1):

     npm init -y && npm install --no-save playwright
     npx playwright install --with-deps chromium

   ── Why this file exists, and why it is not an a11y or a contrast check ─────
   The tiled path's failure modes are all INVISIBLE. A geojson source and a
   vector source take the same layer specs, the same paint expressions and the
   same handle methods, and the three ways this path can be wrong all render a
   map that looks plausible:

     1. A feature-state call without `sourceLayer` DOES NOT THROW. MapLibre
        fires an error event and returns, so the choropleth is never painted,
        every county falls through to --no-data, and getFeatureState() answers
        undefined. A screenshot of that is a legal-looking grey map, and there
        is no exception anywhere to catch.
     2. A selection filter keyed on ['id'] rather than ['get', 'id'] matches
        NOTHING, because the tile encoder coerces '01001' to 1001. That is the
        v0.2.1 bug verbatim (CHANGELOG.md), it shipped once, and the tiled path
        is fresh code walking past the same trap.
     3. promoteId naming the wrong source-layer leaves features with no id at
        all, which looks exactly like (1).

   So this gate asserts the PAINT and the TYPE, never the filter or the spec —
   what was read back in the v0.2.1 post-mortem was the filter, and the filter
   was fine. It reads feature state and counts rendered features.

   It talks to the live tile host, deliberately: the artifacts are a runtime
   contract of every consumer of this path, and a run that stubbed them would
   gate a different module. An outage there fails this check, which is correct.
   ========================================================================== */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.argv[2] || join(HERE, '..'));

/* The tileset pair the assertions below are written against. Two AUTHORITIES,
   not two vintages of one: the swap has to survive a change of county set, and
   these two differ by 115 counties and by whether Connecticut is eight
   counties or nine planning regions. */
const TILES = 'https://data.sustainable-fsa.com/data-tiles/tiles/';
const A = { key: 'fsa-counties-dd22', url: TILES + 'fsa-counties-dd22-index.json', n: 3106 };
const B = { key: 'census-counties-2022', url: TILES + 'census-counties-2022-index.json', n: 3222 };
/* A THIRD, for the eviction case alone: warming an archive while the resident
   cap is already full has to retire something COLDER than the warm-up itself,
   and two tilesets cannot tell that apart from doing nothing. */
const C = { key: 'fsa-counties-dd17', url: TILES + 'fsa-counties-dd17-index.json', n: 3104 };

/* Autauga County, Alabama. Chosen because its id has a LEADING ZERO — the
   whole v0.2.1 bug class — and because it exists in every authority in the
   family, so one probe id works before and after a swap. */
const COUNTY = '01001';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

/* The probe page is served from a string rather than committed to demo/: it is
   a harness fixture, it would be the only page in the repo that is not a
   demo, and keeping it here means the assertions and the page they run against
   cannot drift apart. */
const PROBE = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>tiled probe</title>
<link rel="stylesheet" href="/vendor/maplibre-gl-5.18.0/maplibre-gl.css">
<style>html,body,#map{margin:0;height:100%;width:100%}</style>
</head><body><div id="map"></div>
<script src="/vendor/maplibre-gl-5.18.0/maplibre-gl.js"></script>
<script src="/vendor/pmtiles-4.5.0/pmtiles.js"></script>
<script src="/vendor/topojson-client-3.1.0/topojson-client.min.js"></script>
<script type="module">
import { loadCountyIndex, loadCounties, addCountyLayers, countyCentroid, _decodeIndex }
  from '/county/county.js';
window.kit = { loadCountyIndex, loadCounties, addCountyLayers, countyCentroid, _decodeIndex };
window.maplibregl = maplibregl;
document.documentElement.dataset.probeReady = '1';
</script></body></html>`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/__probe') {
    res.writeHead(200, { 'content-type': MIME['.html'] });
    res.end(PROBE);
    return;
  }
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  const file = join(ROOT, rel);
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

let pass = 0;
const failures = [];
function check(what, ok, detail = '') {
  if (ok) { pass += 1; console.log('  ok   ' + what); }
  else { failures.push(what + (detail ? ' — ' + detail : '')); console.log('  FAIL ' + what + (detail ? ' — ' + detail : '')); }
}

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + String(e).split('\n')[0]));

console.log('\ncounty/county.js — vector tile path\n');
await page.goto(base + '/__probe', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.documentElement.dataset.probeReady === '1');

/* ── 1. The sidecar decode ───────────────────────────────────────────────── */
const idx = await page.evaluate(async ({ a }) => {
  const r = await window.kit.loadCountyIndex(a.url, { key: a.key });
  window.A = r;
  return {
    tiled: r.tiled, key: r.key, vintage: r.vintage, space: r.space, n: r.n,
    indexSize: r.index.size, namesSize: r.names.size, bounds: r.bounds,
    tiles: r.tiles, fc: r.fc, statesMesh: r.statesMesh,
    rec: r.index.get('01001'), name: r.names.get('01001'),
    centroid: window.kit.countyCentroid(r.index.get('01001')),
    cachedSame: (await window.kit.loadCountyIndex(a.url, { key: a.key })) === r,
  };
}, { a: A });

check('the sidecar decodes to a tiled result', idx.tiled === true);
check('n, index and names all agree', idx.n === A.n && idx.indexSize === A.n && idx.namesSize === A.n,
  `n=${idx.n} index=${idx.indexSize} names=${idx.namesSize}, expected ${A.n}`);
check('the space identifier is carried through', idx.space === 'sfsa-albers-usa/1', idx.space);
check('bounds arrive as MapLibre\'s [[w,s],[e,n]], converted from the sidecar\'s flat four',
  Array.isArray(idx.bounds) && Array.isArray(idx.bounds[0]) && idx.bounds[0].length === 2
  && idx.bounds[0][0] === -5 && idx.bounds[1][0] === 5, JSON.stringify(idx.bounds));
check('tiles.url is resolved ABSOLUTE against the sidecar, not left relative',
  typeof idx.tiles.url === 'string' && idx.tiles.url === TILES + A.key + '.pmtiles', idx.tiles.url);
check('fc and statesMesh are null — there is no client-side geometry to reach for',
  idx.fc === null && idx.statesMesh === null);
check('an index record carries id, county, state and a four-number bbox',
  idx.rec && idx.rec.id === COUNTY && typeof idx.rec.county === 'string'
  && typeof idx.rec.state === 'string' && Array.isArray(idx.rec.bbox) && idx.rec.bbox.length === 4,
  JSON.stringify(idx.rec));
check('countyCentroid() accepts a record and returns the mean of its bbox',
  Array.isArray(idx.centroid)
  && Math.abs(idx.centroid[0] - (idx.rec.bbox[0] + idx.rec.bbox[2]) / 2) < 1e-12
  && Math.abs(idx.centroid[1] - (idx.rec.bbox[1] + idx.rec.bbox[3]) / 2) < 1e-12,
  JSON.stringify(idx.centroid));
check('the loader is promise-cached per sidecar URL', idx.cachedSame === true);

/* ── 2. Layers, and the paint that proves feature state landed ───────────── */
const laid = await page.evaluate(async ({ county }) => {
  const map = new window.maplibregl.Map({
    container: 'map',
    style: { version: 8, sources: {}, layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#faf7f2' } }] },
    center: [0, 0], zoom: 4, attributionControl: false,
  });
  window.map = map;
  await new Promise((r) => map.on('load', r));
  const handle = window.kit.addCountyLayers(map, window.A);
  window.handle = handle;

  // The TileJSON has to resolve before the archive's own zooms and bounds
  // exist on the source — that resolution IS the metadata event.
  await new Promise((r) => {
    const done = (e) => {
      if (e.sourceId === handle.sourceId && e.sourceDataType === 'metadata') {
        map.off('data', done); r();
      }
    };
    map.on('data', done);
  });
  const src = map.getStyle().sources[handle.sourceId];
  const live = map.getSource(handle.sourceId);
  const specs = {};
  for (const id of handle.layerIds) {
    const L = map.getStyle().layers.find((l) => l.id === id);
    specs[id] = { source: L.source, sourceLayer: L['source-layer'], filter: L.filter };
  }

  // The choropleth, through the public API, exactly as an app paints it.
  handle.recolor(new Map([[county, 'rgb(1, 2, 3)']]));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

  // Every -transition declared in the stack, with the value of the property it
  // governs — which is what says whether a transition sits on a data-driven
  // value (§ 2b below).
  const transitions = [];
  for (const id of handle.layerIds) {
    const L = map.getStyle().layers.find((l) => l.id === id);
    for (const key of Object.keys(L.paint || {})) {
      if (!key.endsWith('-transition')) continue;
      const prop = key.slice(0, -'-transition'.length);
      transitions.push({
        layer: id,
        prop,
        duration: (L.paint[key] || {}).duration,
        // An ARRAY is an expression; a number or a string is a constant.
        governsExpression: Array.isArray(L.paint[prop]),
      });
    }
  }
  // Which property hides each layer, and whether the value it flips between is
  // data-driven. The hover layer's line-opacity must be left alone.
  const hidden = handle.layerIds.map((id) => {
    const L = map.getStyle().layers.find((l) => l.id === id);
    return { id, type: L.type, keys: Object.keys(L.paint || {}).sort(),
      lineOpacityIsExpression: Array.isArray((L.paint || {})['line-opacity']) };
  });

  return {
    sourceType: src.type,
    sourceUrl: src.url,
    promoteId: src.promoteId,
    sourceId: handle.sourceId,
    geometry: handle.geometry(),
    transitions,
    hidden,
    minzoom: live.minzoom, maxzoom: live.maxzoom,
    hasTileBounds: !!live.tileBounds,
    vectorLayerIds: live.vectorLayerIds,
    stateSourceCollapsed: handle.stateSourceId === handle.sourceId,
    secondSource: Object.keys(map.getStyle().sources).length,
    specs,
    tiled: handle.tiled,
    sourceLayers: handle.sourceLayers,
    layers: handle.layers,
    featureRef: handle.featureRef(county),
    sourceRef: handle.sourceRef(),
    // THE ASSERTION THAT MATTERS: feature state, read back off the map.
    state: map.getFeatureState(handle.featureRef(county)),
  };
}, { county: COUNTY });

check('the source is a vector source pointed at the archive by pmtiles:// url',
  laid.sourceType === 'vector'
  && laid.sourceUrl === 'pmtiles://' + TILES + A.key + '.pmtiles',
  JSON.stringify(laid.sourceUrl));
check('the ARCHIVE\'s own TileJSON supplied the zoom range and a tileBounds, so '
  + 'a sidecar can never mis-declare them',
  laid.minzoom === 0 && laid.maxzoom === 15 && laid.hasTileBounds === true,
  `minzoom=${laid.minzoom} maxzoom=${laid.maxzoom} tileBounds=${laid.hasTileBounds}`);
check('metadata:true put vector_layers in the TileJSON — what makes a wrong '
  + 'source-layer loud instead of blank',
  Array.isArray(laid.vectorLayerIds) && laid.vectorLayerIds.includes('counties')
  && laid.vectorLayerIds.includes('states'), JSON.stringify(laid.vectorLayerIds));
check('promoteId is the OBJECT form, naming the counties source-layer',
  laid.promoteId && typeof laid.promoteId === 'object' && laid.promoteId.counties === 'id',
  JSON.stringify(laid.promoteId));
check('one source, not two: the state mesh is a source-layer of the same archive',
  laid.stateSourceCollapsed === true && laid.secondSource === 1, `sources=${laid.secondSource}`);
check('all six layer roles are present, and on this path every id carries the '
  + 'stack SLOT SUFFIX — the canonical six belong to the geojson path alone',
  Object.keys(laid.specs).length === 6
  && Object.keys(laid.specs).every((k) => k.startsWith('sfsa-') && k.endsWith('#0')),
  JSON.stringify(Object.keys(laid.specs)));
check('every county layer carries source-layer "counties"',
  [laid.layers.fill, laid.layers.line, laid.layers.hover,
    laid.layers.selectedCasing, laid.layers.selected]
    .every((id) => laid.specs[id].sourceLayer === 'counties'),
  JSON.stringify(Object.fromEntries(Object.entries(laid.specs).map(([k, v]) => [k, v.sourceLayer]))));
check('the state line layer carries source-layer "states"',
  laid.specs[laid.layers.stateLine].sourceLayer === 'states');
check('both selection filters compare [get, id] — the PROPERTY, never [id]',
  [laid.layers.selectedCasing, laid.layers.selected].every((id) => {
    const f = laid.specs[id].filter;
    return Array.isArray(f) && f[0] === '==' && Array.isArray(f[1]) && f[1][0] === 'get' && f[1][1] === 'id';
  }), JSON.stringify(laid.specs[laid.layers.selected].filter));
check('EVERY layer that gets hidden declares a ZERO-duration transition on the '
  + 'property that hides it — the spec default of 300ms would cross-fade the '
  + 'flip, showing two archives at once',
  laid.transitions.length === 6
  && laid.transitions.every((t) => t && t.duration === 0),
  JSON.stringify(laid.transitions));
check('NOT ONE TRANSITION SITS ON A DATA-DRIVEN VALUE. Setting a feature-state '
  + 'expression back onto a property that carries a transition leaves its paint '
  + 'binder holding a value whose `expression` has no `evaluate`, and the next '
  + 'feature-state change throws inside a render — an uncaught page error, not a '
  + 'rejected promise. This shipped once, in v0.4.0',
  laid.transitions.every((t) => t.governsExpression === false),
  JSON.stringify(laid.transitions.filter((t) => t.governsExpression)));
check('...and the layer whose opacity IS data-driven — the hover halo — is '
  + 'hidden by line-width instead, so nothing ever flips that expression',
  laid.hidden.some((l) => /county-hover/.test(l.id) && l.lineOpacityIsExpression
    && l.keys.includes('line-width-transition')
    && !l.keys.includes('line-opacity-transition')),
  JSON.stringify(laid.hidden.filter((l) => /county-hover/.test(l.id))));
check('handle.featureRef() carries source, sourceLayer and a STRING id',
  laid.featureRef.source === laid.sourceId && laid.featureRef.sourceLayer === 'counties'
  && laid.featureRef.id === COUNTY, JSON.stringify(laid.featureRef));
check('handle.sourceRef() carries the sourceLayer a wipe needs',
  laid.sourceRef.source === laid.sourceId && laid.sourceRef.sourceLayer === 'counties',
  JSON.stringify(laid.sourceRef));
check('handle.tiled, .sourceLayers and .layers are exposed',
  laid.tiled === true && laid.sourceLayers.counties === 'counties'
  && laid.sourceLayers.states === 'states' && laid.layers.fill === 'sfsa-county-fill#0');
check('handle.geometry() reports the archive on screen, what is resident, and the cap',
  laid.geometry.front === TILES + A.key + '.pmtiles'
  && laid.geometry.resident.length === 1 && laid.geometry.cap === 2
  && laid.geometry.pending === null, JSON.stringify(laid.geometry));
check('THE PAINT LANDED: recolor() put the colour in feature state on a vector source',
  laid.state && laid.state.color === 'rgb(1, 2, 3)', JSON.stringify(laid.state));

/* ── 3. Rendered features: the id type, and the ring ─────────────────────── */
const rendered = await page.evaluate(async ({ county }) => {
  const map = window.map, handle = window.handle;
  const bbox = window.A.index.get(county).bbox;
  map.jumpTo({ center: [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2], zoom: 9 });
  await new Promise((r) => map.once('idle', r));

  const L = handle.layers;
  const fills = map.queryRenderedFeatures({ layers: [L.fill] });
  const mine = fills.filter((f) => f.properties.id === county);
  handle.setSelected(county);
  await new Promise((r) => map.once('idle', r));
  const q = (layer) => map.queryRenderedFeatures({ layers: [layer] }).length;
  const lit = { ring: q(L.selected), casing: q(L.selectedCasing) };
  handle.setSelected(null);
  await new Promise((r) => map.once('idle', r));
  const cleared = { ring: q(L.selected), casing: q(L.selectedCasing) };
  return {
    fillCount: fills.length,
    mineCount: mine.length,
    idType: mine.length ? typeof mine[0].id : 'none',
    idValue: mine.length ? mine[0].id : null,
    stateCount: q(L.stateLine),
    lit, cleared,
  };
}, { county: COUNTY });

check('the fill layer renders features from the archive',
  rendered.fillCount > 0, `${rendered.fillCount} rendered`);
check('the state mesh source-layer renders too',
  rendered.stateCount > 0, `${rendered.stateCount} rendered`);
check('promoteId lifted the id and it is a STRING with its leading zero intact',
  rendered.idType === 'string' && rendered.idValue === COUNTY,
  `typeof=${rendered.idType} value=${JSON.stringify(rendered.idValue)}`);
check('THE RING DRAWS for a leading-zero id (the v0.2.1 bug, on the new path)',
  rendered.lit.ring >= 1 && rendered.lit.casing >= 1, JSON.stringify(rendered.lit));
check('the ring clears when the selection is dropped',
  rendered.cleared.ring === 0 && rendered.cleared.casing === 0, JSON.stringify(rendered.cleared));

/* ── 4. Swapping authority: the buffered flip ─────────────────────────────────
   Before v0.4.0 this was `setUrl()` on one source, and every assertion below
   the fold passed while the reader watched the map go grey, then wrong, then
   blank (county.js § Layers has the measured timeline). So the assertions here
   are about the MECHANISM — a second stack, and the outgoing one still drawing
   until the incoming is really drawable — and § 4b is about what a reader would
   have seen. */
const swapped = await page.evaluate(async ({ b, county }) => {
  const map = window.map, handle = window.handle;
  const next = await window.kit.loadCountyIndex(b.url, { key: b.key });
  const outgoing = { sourceId: handle.sourceId, layers: handle.layers };

  // Did anything re-point the OUTGOING source? That is the pre-v0.4.0 swap, and
  // it is the one call that cannot be made without a blank.
  const setUrlCalls = [];
  const src = map.getSource(outgoing.sourceId);
  const origSetUrl = src.setUrl.bind(src);
  src.setUrl = (...a) => { setUrlCalls.push(a[0]); return origSetUrl(...a); };

  handle.setSelected(county);
  const result = await handle.swapVintage(next, {
    colors: new Map([[county, 'rgb(4, 5, 6)']]),
  });
  await new Promise((r) => map.once('idle', r));

  // The retired stack: still there, still following the camera, and TRANSPARENT
  // rather than hidden — which is what keeps it warm. A future tidy-up to
  // visibility:none would pass every other assertion in this file and make
  // going back slow again.
  const retiredSpec = map.getStyle().layers.find((l) => l.id === outgoing.layers.fill);
  const retired = retiredSpec ? {
    present: true,
    opacity: retiredSpec.paint['fill-opacity'],
    visibility: (retiredSpec.layout || {}).visibility ?? 'visible',
    sourceAlive: !!map.getSource(outgoing.sourceId),
  } : { present: false };

  let crossPathError = null;
  try {
    await handle.swapVintage({ fc: { type: 'FeatureCollection', features: [] }, index: new Map() });
  } catch (err) { crossPathError = err.message; }

  return {
    result,
    setUrlCalls,
    sourceChanged: handle.sourceId !== outgoing.sourceId,
    layersChanged: handle.layers.fill !== outgoing.layers.fill,
    frontUrl: map.getStyle().sources[handle.sourceId].url,
    geometry: handle.geometry(),
    handleN: handle.counties.n,
    indexSize: handle.counties.index.size,
    ct: ['09001', '09110'].map((id) => handle.counties.index.has(id)),
    state: map.getFeatureState(handle.featureRef(county)),
    rendered: map.queryRenderedFeatures({ layers: [handle.layers.fill] }).length,
    ring: map.queryRenderedFeatures({ layers: [handle.layers.selected] }).length,
    retired,
    crossPathError,
  };
}, { b: B, county: COUNTY });

check('swapVintage() resolves with the archive it flipped to, on evidence '
  + 'rather than on a timer',
  swapped.result.flipped === true && swapped.result.timedOut === false
  && swapped.result.superseded === false
  && swapped.result.key === TILES + B.key + '.pmtiles', JSON.stringify(swapped.result));
check('IT NEVER RE-POINTS THE OUTGOING SOURCE. setUrl() is the pre-v0.4.0 swap, '
  + 'and it clears the tiles it was drawing — there is no way to call it and '
  + 'keep a picture on screen',
  swapped.setUrlCalls.length === 0, JSON.stringify(swapped.setUrlCalls));
check('the arriving archive got its OWN source and its own six layers',
  swapped.sourceChanged === true && swapped.layersChanged === true
  && swapped.frontUrl === 'pmtiles://' + TILES + B.key + '.pmtiles',
  JSON.stringify({ url: swapped.frontUrl, layers: swapped.layersChanged }));
check('the handle now reports the new authority\'s county count',
  swapped.handleN === B.n && swapped.indexSize === B.n,
  `n=${swapped.handleN} index=${swapped.indexSize}, expected ${B.n}`);
check('the new authority really is a different county set: census 2022 has '
  + 'Connecticut\'s nine planning regions and none of its eight old counties',
  swapped.ct[0] === false && swapped.ct[1] === true, JSON.stringify(swapped.ct));
check('the paint lands again after the swap', swapped.state && swapped.state.color === 'rgb(4, 5, 6)',
  JSON.stringify(swapped.state));
check('the swapped archive renders', swapped.rendered > 0, `${swapped.rendered} rendered`);
check('THE RING SURVIVED THE FLIP: the selection was applied to the incoming '
  + 'stack before it was shown, not after',
  swapped.ring >= 1, `${swapped.ring} ring features`);
check('the retired stack stays resident and TRANSPARENT — not hidden, because a '
  + 'hidden layer\'s source is never updated and would not be warm to come back to',
  swapped.retired.present === true && swapped.retired.opacity === 0
  && swapped.retired.visibility === 'visible' && swapped.retired.sourceAlive === true,
  JSON.stringify(swapped.retired));
check('two archives resident under the default cap of two, front first',
  swapped.geometry.resident.length === 2
  && swapped.geometry.front === TILES + B.key + '.pmtiles'
  && swapped.geometry.resident[0] === swapped.geometry.front,
  JSON.stringify(swapped.geometry));
check('crossing from the tiled path to a TopoJSON result is refused, loudly',
  typeof swapped.crossPathError === 'string' && /cannot cross geometry paths/.test(swapped.crossPathError),
  JSON.stringify(swapped.crossPathError));

/* ── 4a. Going back, warming ahead, and losing a race ─────────────────────── */
const again = await page.evaluate(async ({ a, b, c, county }) => {
  const map = window.map, handle = window.handle;
  const A2 = await window.kit.loadCountyIndex(a.url, { key: a.key });
  const B2 = await window.kit.loadCountyIndex(b.url, { key: b.key });

  // Back to A. Its stack is still resident, so nothing is fetched or built.
  const before = handle.geometry();
  const back = await handle.swapVintage(A2, { colors: new Map([[county, 'rgb(9, 9, 9)']]) });
  await new Promise((r) => map.once('idle', r));

  // A swap to the archive already on screen is not a no-op — it adopts the
  // colours — but it must not build anything either.
  const same = await handle.swapVintage(A2, { colors: new Map([[county, 'rgb(8, 8, 8)']]) });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const sameColour = map.getFeatureState(handle.featureRef(county));

  // TWO SWAPS AT ONCE, twice over, because the last request wins by two
  // different routes and both have to hold.
  //
  //   (i) …→B while …→A is still warming, with A ALREADY on screen: the second
  //       call is answered by the "already there" branch, and the FIRST must
  //       still be cancelled — otherwise it lands later and the reader ends up
  //       on the archive they changed their mind about.
  const raceBack = await Promise.all([
    handle.swapVintage(B2, { colors: new Map([[county, 'rgb(1, 1, 1)']]) }),
    handle.swapVintage(A2, { colors: new Map([[county, 'rgb(2, 2, 2)']]) }),
  ]);
  await new Promise((r) => map.once('idle', r));
  await new Promise((r) => setTimeout(r, 300));
  const afterRaceBack = handle.geometry().front;

  //  (ii) two calls for the same NEW archive: the first is superseded, the
  //       second flips, and only one stack is ever built for it.
  const raceFwd = await Promise.all([
    handle.swapVintage(B2, { colors: new Map([[county, 'rgb(1, 1, 1)']]) }),
    handle.swapVintage(B2, { colors: new Map([[county, 'rgb(2, 2, 2)']]) }),
  ]);
  await new Promise((r) => map.once('idle', r));
  const afterRaceFwd = handle.geometry();
  // Back to A for the warm-up case below.
  await handle.swapVintage(A2, { colors: new Map([[county, 'rgb(9, 9, 9)']]) });
  await new Promise((r) => map.once('idle', r));
  const race = raceBack;
  const afterRace = { front: afterRaceBack, key: handle.counties.key };

  // warmGeometry: bring B in without showing it, then flip to it.
  const warm = await handle.warmGeometry(B2);
  const residentAfterWarm = handle.geometry();
  const frontDuringWarm = handle.geometry().front;
  const flip = await handle.swapVintage(B2, { colors: new Map([[county, 'rgb(3, 3, 3)']]) });
  await new Promise((r) => map.once('idle', r));

  // THE EVICTION CASE. The front is B and A is the retired buffer, so the cap
  // of two is full — warming a THIRD archive has to keep the third and retire
  // A, not fetch the third and immediately throw it away.
  const beforeEvict = handle.geometry();
  const C2 = await window.kit.loadCountyIndex(c.url, { key: c.key });
  // Read the resident set WHILE the warm-up is in flight, not only after it:
  // an archive that is resident is an archive requesting tiles on every camera
  // move, so the cap has to hold here too.
  const warming = handle.warmGeometry(C2);
  const midFlight = handle.geometry();
  const warmThird = await warming;
  const afterEvict = handle.geometry();
  const thirdSourceAlive = !!map.getSource(
    // The stack for C, addressed the only way an outsider can: its layers are
    // in the style and its source id is on the handle only while it is front.
    (map.getStyle().layers.find((l) => /^sfsa-county-fill#/.test(l.id)
      && map.getStyle().sources[l.source].url === 'pmtiles://' + c.url
        .replace('-index.json', '.pmtiles')) || {}).source || '__none__');

  return {
    beforeEvict, warmThird, afterEvict, thirdSourceAlive, midFlight,
    before, back, same, sameColour, race, afterRace, warm,
    raceFwd, afterRaceFwd,
    residentAfterWarm, frontDuringWarm, flip,
    cap: handle.geometry().cap,
  };
}, { a: A, b: B, c: C, county: COUNTY });

check('going BACK reuses the retired stack rather than fetching it again — the '
  + 'whole reason a buffer stays resident',
  again.back.flipped === true && again.back.reused === true
  && again.back.key === TILES + A.key + '.pmtiles', JSON.stringify(again.back));
check('a swap to the archive already on screen flips nothing and adopts the colours',
  again.same.flipped === false && again.same.reused === true
  && again.sameColour && again.sameColour.color === 'rgb(8, 8, 8)',
  JSON.stringify({ same: again.same, colour: again.sameColour }));
check('a swap that changes its mind back CANCELS the one in flight — the loser '
  + 'reports superseded and never lands, and the map stays where the reader '
  + 'last asked for',
  again.race[0].superseded === true && again.race[0].flipped === false
  && again.race[1].flipped === false && again.race[1].reused === true
  && again.afterRace.front === TILES + A.key + '.pmtiles',
  JSON.stringify({ race: again.race, after: again.afterRace }));
check('and when two overlapping swaps want the SAME new archive, the second one '
  + 'flips, the first stands down, and only one stack was built for it',
  again.raceFwd[0].superseded === true && again.raceFwd[1].flipped === true
  && again.afterRaceFwd.front === TILES + B.key + '.pmtiles'
  && new Set(again.afterRaceFwd.resident).size === again.afterRaceFwd.resident.length,
  JSON.stringify({ race: again.raceFwd, after: again.afterRaceFwd }));
check('warmGeometry() loads an archive drawable WITHOUT showing it',
  again.warm.drawable === true && again.frontDuringWarm === TILES + A.key + '.pmtiles'
  && again.residentAfterWarm.resident.includes(TILES + B.key + '.pmtiles'),
  JSON.stringify({ warm: again.warm, geom: again.residentAfterWarm }));
check('...and the swap that follows it is a flip onto geometry already in hand',
  again.flip.flipped === true && again.flip.reused === true
  && again.flip.timedOut === false, JSON.stringify(again.flip));
check('the resident set never grows past the cap',
  again.residentAfterWarm.resident.length <= again.cap,
  JSON.stringify(again.residentAfterWarm));
check('WARMING WITH THE CAP FULL retires something colder, never the archive it '
  + 'just fetched — a warm-up that evicts itself leaves the resident set '
  + 'unchanged and the next swap as cold as if nothing had been asked for',
  again.beforeEvict.resident.length === again.cap
  && again.afterEvict.resident.length === again.cap
  && again.afterEvict.resident.includes(TILES + C.key + '.pmtiles')
  && !again.afterEvict.resident.includes(TILES + A.key + '.pmtiles')
  && again.afterEvict.front === again.beforeEvict.front
  && again.warmThird.drawable === true && again.thirdSourceAlive === true,
  JSON.stringify({ before: again.beforeEvict, after: again.afterEvict,
    warm: again.warmThird, sourceAlive: again.thirdSourceAlive }));
check('...and the cap holds WHILE the warm-up is in flight, because a resident '
  + 'archive is one requesting tiles on every camera move',
  again.midFlight.resident.length <= again.midFlight.cap
  && again.midFlight.resident.includes(TILES + C.key + '.pmtiles'),
  JSON.stringify(again.midFlight));

/* ── 4b. WHAT A READER WOULD HAVE SEEN ───────────────────────────────────────
   The assertion this release exists for, and it reads PIXELS, because every
   cheaper proxy passed while the bug was shipping.

   The trick is Connecticut. On dd22 the state is its eight traditional
   counties; on census-counties-2022 it is nine planning regions, and the two
   sets share no id at all. So: colour dd22's Connecticut BLUE and census
   2022's Connecticut GREEN, park the camera over Hartford, and read the centre
   pixel on every rendered frame across the swap. Every frame must be blue or
   green — one authority's polygons or the other's, painted with that
   authority's own colours.

   Any other value is one of the three artifacts, and each has its own
   signature:
     · the theme's --no-data grey  → a frame with the wipe done and the repaint
       not yet landed, OR one authority's polygons carrying the other's colours
       (which cannot match an id here, so they fall through to grey)
     · the map background         → clearTiles(), with nothing drawn at all
   The pixel is read inside a 'render' listener, which is the only place the
   drawing buffer is readable without preserveDrawingBuffer. */
const seen = await page.evaluate(async ({ a, b }) => {
  const BLUE = [0, 0, 255];
  const GREEN = [0, 255, 0];
  const CT_DD22 = ['09001', '09003', '09005', '09007', '09009', '09011', '09013', '09015'];
  const CT_2022 = ['09110', '09120', '09130', '09140', '09150', '09160', '09170', '09180', '09190'];
  const rgb = (c) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
  const paintOf = (ids, colour) => new Map(ids.map((id) => [id, rgb(colour)]));

  const A2 = await window.kit.loadCountyIndex(a.url, { key: a.key });
  const B2 = await window.kit.loadCountyIndex(b.url, { key: b.key });

  // A fresh map, so no warm stack from the sections above can flatter the
  // result: this is a cold change of authority, the case that used to blank.
  const container = document.createElement('div');
  Object.assign(container.style,
    { position: 'absolute', left: '0', top: '0', width: '800px', height: '600px' });
  document.body.appendChild(container);
  const map = new window.maplibregl.Map({
    container,
    style: { version: 8, sources: {}, layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#faf7f2' } }] },
    center: [0, 0], zoom: 4, attributionControl: false, fadeDuration: 0,
  });
  await new Promise((r) => map.on('load', r));
  const handle = window.kit.addCountyLayers(map, A2);

  // Hartford, in the dummy Albers space the archives are laid out in.
  const bb = A2.index.get('09003').bbox;
  map.jumpTo({ center: [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2], zoom: 8 });
  handle.recolor(paintOf(CT_DD22, BLUE));
  await new Promise((r) => map.once('idle', r));

  const canvas = map.getCanvas();
  const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
  const buf = new Uint8Array(4);
  const readCentre = () => {
    // Device pixels, and readPixels' origin is the BOTTOM-left.
    const x = Math.floor(canvas.width / 2);
    const y = Math.floor(canvas.height / 2);
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return [buf[0], buf[1], buf[2]];
  };
  // ONLY valid inside a 'render' handler. A live map has no
  // preserveDrawingBuffer — it taxes every frame, and ui/export.js sets it on
  // its own throwaway map for exactly this reason — so a read taken between
  // frames comes back BLACK. That is not a blank map; it is a wrong measurement,
  // and it is the trap this whole section would otherwise fall into.
  const readOnRender = () => new Promise((resolve) => {
    const once = () => { map.off('render', once); resolve(readCentre()); };
    map.on('render', once);
    map.triggerRepaint();
  });
  const near = (px, c) => Math.abs(px[0] - c[0]) < 24 && Math.abs(px[1] - c[1]) < 24
    && Math.abs(px[2] - c[2]) < 24;

  const steadyBefore = await readOnRender();
  const frames = [];
  const onRender = () => { frames.push(readCentre()); };
  map.on('render', onRender);
  const result = await handle.swapVintage(B2, { colors: paintOf(CT_2022, GREEN) });
  await new Promise((r) => map.once('idle', r));
  await new Promise((r) => setTimeout(r, 400));
  map.off('render', onRender);
  const steadyAfter = await readOnRender();

  const classify = (px) => (near(px, BLUE) ? 'blue' : near(px, GREEN) ? 'green'
    : near(px, [204, 204, 204]) ? 'GREY'
    : near(px, [250, 247, 242]) ? 'BACKGROUND' : 'other:' + px.join(','));
  const tally = {};
  for (const f of frames) { const k = classify(f); tally[k] = (tally[k] || 0) + 1; }

  map.remove();
  container.remove();
  return {
    steadyBefore: classify(steadyBefore),
    steadyAfter: classify(steadyAfter),
    frames: frames.length,
    tally,
    timedOut: result.timedOut,
  };
}, { a: A, b: B });

check('the pixel probe is looking at what it thinks it is: Connecticut is blue '
  + 'on dd22 before the swap and green on census 2022 after it',
  seen.steadyBefore === 'blue' && seen.steadyAfter === 'green' && seen.timedOut === false,
  JSON.stringify(seen));
check('the swap was actually watched — frames were sampled, not zero',
  seen.frames >= 3, `${seen.frames} rendered frames`);
check('NOT ONE FRAME OF BLANK. clearTiles() showing the map background through '
  + 'the composite is the artifact this release removes',
  !seen.tally.BACKGROUND, JSON.stringify(seen.tally));
check('NOT ONE FRAME OF GREY. That is either the feature-state wipe repainting '
  + 'a frame late, or one authority\'s polygons wearing the other\'s numbers',
  !seen.tally.GREY, JSON.stringify(seen.tally));
check('every sampled frame is one authority or the other, and nothing else',
  Object.keys(seen.tally).every((k) => k === 'blue' || k === 'green')
  && (seen.tally.blue || 0) > 0 && (seen.tally.green || 0) > 0,
  JSON.stringify(seen.tally));

/* ── 5. The traps, asserted ──────────────────────────────────────────────────
   These two are the whole reason featureRef() and metadata:true exist.
   Asserting them is what stops a later reader deleting either as ceremony. */
const traps = await page.evaluate(async ({ county }) => {
  const map = window.map, handle = window.handle;
  const errs = [];
  const onErr = (e) => errs.push(String(e && e.error && e.error.message));
  map.on('error', onErr);

  // (a) The sourceLayer trap: a hand-rolled ref, exactly what a harness writes.
  let threw = null;
  let bare;
  try { bare = map.getFeatureState({ source: handle.sourceId, id: county }); }
  catch (err) { threw = err.message; }

  // (b) The wrong-source-layer trap, loud only because of metadata:true.
  map.addLayer({
    id: 'probe-bad-source-layer', type: 'fill', source: handle.sourceId,
    'source-layer': 'counties-typo', paint: { 'fill-color': '#000000' },
  });
  await new Promise((r) => setTimeout(r, 250));
  map.removeLayer('probe-bad-source-layer');
  map.off('error', onErr);
  return { bare, threw, errs };
}, { county: COUNTY });

check('a feature-state ref WITHOUT sourceLayer answers undefined and does NOT '
  + 'throw — the silent failure featureRef() exists to prevent',
  traps.bare === undefined && traps.threw === null,
  `value=${JSON.stringify(traps.bare)} threw=${JSON.stringify(traps.threw)}`);
check('...and it is at least reported as an error event naming sourceLayer',
  traps.errs.some((m) => /sourceLayer parameter must be provided/.test(m)),
  JSON.stringify(traps.errs.slice(0, 2)));
check('a layer naming a source-layer the archive does not have is LOUD',
  traps.errs.some((m) => /counties-typo/.test(m)), JSON.stringify(traps.errs.slice(0, 4)));

/* ── 5b. AN ABORTED TILE REQUEST IS SILENT ───────────────────────────────────
   MapLibre cancels tile requests it no longer wants, and every one of those
   cancellations used to reach the console as a bare "Error" — because an
   aborted fetch can reject with `TypeError: Failed to fetch` and MapLibre's
   abort test is `err.name === 'AbortError'` and nothing else. The symptom was a
   consumer's console-clean gate failing on ordinary map interaction.

   This drives the two cancellation paths that actually occur: re-pointing the
   source while tiles are in flight (setUrl → clearTiles) and removing a map
   with tiles outstanding. Both must be silent, and a REAL failure must still
   be loud — which the negative control below checks by pointing a source at an
   archive that does not exist. */
const aborts = await page.evaluate(async ({ a, b }) => {
  const errs = [];
  const onErr = (e) => errs.push(String(e && e.error && e.error.name) + ': '
    + String(e && e.error && e.error.message).slice(0, 80));

  // (a) Swap the archive out from under in-flight requests, repeatedly.
  const map = new window.maplibregl.Map({
    container: document.createElement('div'),
    style: { version: 8, sources: {}, layers: [] },
    center: [2.4, -0.85], zoom: 9, attributionControl: false,
  });
  Object.assign(map.getContainer().style,
    { position: 'absolute', left: '-9999px', width: '800px', height: '600px' });
  document.body.appendChild(map.getContainer());
  await new Promise((r) => map.on('load', r));
  map.on('error', onErr);
  map.addSource('s', {
    type: 'vector', url: 'pmtiles://' + a, promoteId: { counties: 'id' },
  });
  map.addLayer({ id: 'l', type: 'fill', source: 's', 'source-layer': 'counties',
    paint: { 'fill-color': '#123456' } });
  for (const url of [b, a, b]) {
    await new Promise((r) => setTimeout(r, 120));   // let requests get going
    map.getSource('s').setUrl('pmtiles://' + url);
  }
  await new Promise((r) => setTimeout(r, 1500));
  const afterSwaps = errs.length;

  // (b) Remove the map with tiles outstanding.
  map.jumpTo({ center: [-1.75, 2.36], zoom: 11 });
  await new Promise((r) => setTimeout(r, 100));
  map.remove();
  await new Promise((r) => setTimeout(r, 1200));
  const afterRemove = errs.length;

  // (c) NEGATIVE CONTROL: a real failure must still be reported.
  const m2 = new window.maplibregl.Map({
    container: document.createElement('div'),
    style: { version: 8, sources: {}, layers: [] },
    center: [0, 0], zoom: 4, attributionControl: false,
  });
  Object.assign(m2.getContainer().style,
    { position: 'absolute', left: '-9999px', width: '400px', height: '300px' });
  document.body.appendChild(m2.getContainer());
  await new Promise((r) => m2.on('load', r));
  const realErrs = [];
  m2.on('error', (e) => realErrs.push(String(e && e.error && e.error.message).slice(0, 90)));
  m2.addSource('bad', { type: 'vector', url: 'pmtiles://' + a.replace('.pmtiles', '-does-not-exist.pmtiles') });
  await new Promise((r) => setTimeout(r, 2500));
  m2.remove();

  return { afterSwaps, afterRemove, errs: errs.slice(0, 4), realErrs: realErrs.slice(0, 2) };
}, { a: TILES + A.key + '.pmtiles', b: TILES + B.key + '.pmtiles' });

check('re-pointing a vector source while tiles are in flight aborts them '
  + 'SILENTLY — no error event, three swaps deep',
  aborts.afterSwaps === 0, JSON.stringify(aborts.errs));
check('removing a map with tiles outstanding is silent too',
  aborts.afterRemove === 0, JSON.stringify(aborts.errs));
check('...and a REAL failure is still loud: an archive that does not exist '
  + 'reports, so the fix narrows what is swallowed to actual aborts',
  aborts.realErrs.length > 0, JSON.stringify(aborts.realErrs));

/* ── 6. THE NO-REGRESSION HALF ───────────────────────────────────────────────
   The release claims to be additive: an app that changes nothing must render
   exactly what it rendered on v0.2.1. That claim is only worth as much as this
   section, which drives the TopoJSON path through the same handle and asserts
   the absence of every tiled artifact — two geojson sources, no `source-layer`
   anywhere, no `sourceLayer` in a feature-state ref, setData rather than
   setUrl. A `...null` spread that silently became `...{}` would pass every
   assertion above and fail here. */
await page.goto(base + '/__probe', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.documentElement.dataset.probeReady === '1');

const geo = await page.evaluate(async ({ county }) => {
  const calls = [];
  const loaded = await window.kit.loadCounties(2023);
  const map = new window.maplibregl.Map({
    container: 'map',
    style: { version: 8, sources: {}, layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#faf7f2' } }] },
    center: [-96, 38], zoom: 3, attributionControl: false,
  });
  await new Promise((r) => map.on('load', r));

  // Record what the handle asks of the map, without changing what it does.
  for (const m of ['setFeatureState', 'removeFeatureState']) {
    const orig = map[m].bind(map);
    map[m] = (ref, st) => { calls.push({ m, ref }); return orig(ref, st); };
  }
  const srcs = {};
  for (const id of Object.keys({})) void id;

  const handle = window.kit.addCountyLayers(map, loaded);
  const style = map.getStyle();
  const layerSpecs = handle.layerIds.map((id) => {
    const L = style.layers.find((l) => l.id === id);
    return { id, source: L.source, hasSourceLayer: 'source-layer' in L };
  });

  handle.recolor(new Map([[county, 'rgb(7, 8, 9)']]));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  // Read the paint HERE: the swap below wipes feature state on purpose, and
  // dispose() takes the source with it.
  const paintedState = map.getFeatureState({ source: handle.sourceId, id: county });
  handle.setHover(county);
  handle.setSelected(county);

  // setData vs setUrl on the swap.
  const swapCalls = [];
  for (const sid of [handle.sourceId, handle.stateSourceId]) {
    const src = map.getSource(sid);
    for (const m of ['setData', 'setUrl']) {
      if (typeof src[m] === 'function') {
        const orig = src[m].bind(src);
        src[m] = (...a) => { swapCalls.push(m); return orig(...a); };
      }
    }
  }
  const swapResult = await handle.swapVintage(await window.kit.loadCounties(2011),
    { colors: new Map([[county, 'rgb(7, 8, 9)']]) });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const afterSwapState = map.getFeatureState({ source: handle.sourceId, id: county });

  // Read the handle BEFORE dispose(). A disposed handle throws rather than
  // answering with the stack it used to have (county.js § front) — which is
  // itself worth asserting, below.
  const snapshot = {
    tiled: handle.tiled,
    sourceLayers: handle.sourceLayers,
    featureRef: handle.featureRef(county),
    sourceRef: handle.sourceRef(),
    sourceTypes: handle.layerIds.map((id) =>
      style.sources[style.layers.find((l) => l.id === id).source].type),
    stateSourceSeparate: handle.stateSourceId !== handle.sourceId,
    canonicalIds: handle.layerIds,
  };

  const before = Object.keys(map.getStyle().sources).length;
  handle.dispose();
  const after = Object.keys(map.getStyle().sources).length;
  let deadRead = null;
  try { void handle.layers; } catch (err) { deadRead = err.message; }
  // Teardown-shaped calls stay safe: a tooltip's own dispose() clears the hover
  // through the handle, and the order the two disposals happen in must not
  // matter.
  let deadClear = null;
  try { handle.setHover(null); handle.setSelected(null); } catch (err) { deadClear = err.message; }

  return {
    ...snapshot,
    deadRead,
    deadClear,
    layerSpecs,
    sourceCount: Object.keys(style.sources).length,
    refsHadSourceLayer: calls.some((c) => 'sourceLayer' in c.ref),
    refCount: calls.length,
    state: paintedState,
    swapCalls,
    swapResult,
    afterSwapState,
    disposedSources: before - after,
  };
}, { county: COUNTY });

check('the TopoJSON path still reports itself untiled, with no source-layers',
  geo.tiled === false && geo.sourceLayers.counties === null
  && geo.sourceLayers.states === null, JSON.stringify(geo.sourceLayers));
check('it still creates TWO geojson sources, kept separate',
  geo.sourceCount === 2 && geo.stateSourceSeparate === true
  && geo.sourceTypes.every((t) => t === 'geojson'),
  `sources=${geo.sourceCount} separate=${geo.stateSourceSeparate} types=${JSON.stringify(geo.sourceTypes)}`);
check('NOT ONE layer carries a source-layer key — the ...null spread really is a no-op',
  geo.layerSpecs.every((l) => l.hasSourceLayer === false),
  JSON.stringify(geo.layerSpecs.filter((l) => l.hasSourceLayer)));
check('featureRef() omits sourceLayer entirely on this path (not undefined — absent)',
  !('sourceLayer' in geo.featureRef) && geo.featureRef.id === COUNTY
  && !('sourceLayer' in geo.sourceRef), JSON.stringify(geo.featureRef));
check('every feature-state call the handle made was sourceLayer-free',
  geo.refCount > 0 && geo.refsHadSourceLayer === false, `${geo.refCount} calls`);
check('the paint still lands, addressed the old way',
  geo.state && geo.state.color === 'rgb(7, 8, 9)', JSON.stringify(geo.state));
check('swapVintage() still uses setData twice and never setUrl',
  geo.swapCalls.filter((m) => m === 'setData').length === 2
  && !geo.swapCalls.includes('setUrl'), JSON.stringify(geo.swapCalls));
check('THE CANONICAL SIX IDS ARE STILL THIS PATH\'S, unsuffixed — a TopoJSON '
  + 'consumer has no buffering to need slots and must not be broken for one',
  geo.canonicalIds.length === 6 && geo.canonicalIds.every((id) => !id.includes('#'))
  && geo.canonicalIds[0] === 'sfsa-county-fill', JSON.stringify(geo.canonicalIds));
check('it resolves like the tiled path — one shape for both, flipped and never '
  + 'timed out, because setData needs nothing warmed',
  geo.swapResult && geo.swapResult.flipped === true
  && geo.swapResult.timedOut === false && geo.swapResult.superseded === false,
  JSON.stringify(geo.swapResult));
check('and the colours handed to the swap are on the new geometry in the SAME '
  + 'task as the wipe — no frame of grey on this path either',
  geo.afterSwapState && geo.afterSwapState.color === 'rgb(7, 8, 9)',
  JSON.stringify(geo.afterSwapState));
check('dispose() still removes both sources', geo.disposedSources === 2,
  `${geo.disposedSources} removed`);
check('a DISPOSED handle refuses to answer about geometry it no longer draws — '
  + 'loudly, because every answer becomes a layer id handed to MapLibre, where '
  + 'a stale one is a silent no-op',
  typeof geo.deadRead === 'string' && /has been disposed/.test(geo.deadRead),
  JSON.stringify(geo.deadRead));
check('...but clearing hover and selection on it is still safe, so a tooltip '
  + 'disposed after the handle cannot throw',
  geo.deadClear === null, JSON.stringify(geo.deadClear));

/* ── 7. The demo, on the tiled path ──────────────────────────────────────────
   The integration test the two groups above cannot be: the real demo page, the
   real controls, the kit's own map helpers, and a transport SWITCH at runtime —
   which is the path that has to dispose and re-add rather than swapVintage. */
await page.goto(base + '/demo/index.html?geometry=pmtiles', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(
  () => document.documentElement.dataset.demoReady === '1', null, { timeout: 60000 });

const demo = await page.evaluate(async () => {
  const map = window.__demoMap || null;
  const note = document.getElementById('map-note').textContent;
  const summary = document.getElementById('sr-summary').textContent;
  const sel = document.getElementById('demo-geometry');
  const errText = document.querySelector('.demo-error');
  return {
    note, summary,
    selectValue: sel ? sel.value : null,
    degraded: !!errText,
    url: location.search,
  };
});

check('the demo boots straight into the tiled path from ?geometry=pmtiles',
  demo.selectValue === 'pmtiles' && demo.degraded === false,
  `select=${demo.selectValue} degraded=${demo.degraded}`);
check('its note and screen-reader summary both name the transport',
  /pmtiles/.test(demo.note) && /pmtiles/.test(demo.summary),
  JSON.stringify({ note: demo.note, summary: demo.summary }));
check('the tiled composite really drew in the demo — a county count, not zero',
  /^3,?\d\d\d counties/.test(demo.note.replace(/^\s+/, '')) || /^\d{4} counties/.test(demo.note),
  JSON.stringify(demo.note));

// The runtime switch: tiled -> TopoJSON, which must dispose and re-add.
const switched = await page.evaluate(async () => {
  const sel = document.getElementById('demo-geometry');
  sel.value = 'topojson';
  sel.dispatchEvent(new Event('change'));
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    const note = document.getElementById('map-note').textContent;
    if (/topojson/.test(note) && !/Loading/.test(note)) return { note, ok: true };
    await new Promise((r) => setTimeout(r, 200));
  }
  return { note: document.getElementById('map-note').textContent, ok: false };
});

check('switching transport at runtime tears the composite down and re-adds it, '
  + 'landing on the TopoJSON path with a drawn map',
  switched.ok === true && /topojson/.test(switched.note), JSON.stringify(switched.note));

/* ── 8. Nothing complained ───────────────────────────────────────────────── */
/* The trap section provokes two error EVENTS on purpose and absorbs them with
   its own 'error' listener, so those never reach the console. The abort
   section's NEGATIVE CONTROL does reach it: pointing a source at an archive
   that does not exist is a real 404, and the browser logs the failed request
   whatever any listener does. That one line is the evidence the fix did not
   over-reach, so it is named and allowed here rather than being dodged by not
   testing for it. Everything else is a defect. */
const DELIBERATE = /Failed to load resource.*404|does-not-exist\.pmtiles/;
const unexpected = consoleErrors.filter((m) => !DELIBERATE.test(m));
check('no console errors beyond the one the negative control provokes on purpose',
  unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
check('...and that deliberate 404 DID reach the console, so the allowance above '
  + 'is covering something real rather than nothing',
  consoleErrors.some((m) => DELIBERATE.test(m)),
  JSON.stringify(consoleErrors.slice(0, 2)));

await browser.close();
server.close();

console.log(`\n${pass} passed, ${failures.length} failed\n`);
if (failures.length) {
  for (const f of failures) console.log('  · ' + f);
  process.exit(1);
}
