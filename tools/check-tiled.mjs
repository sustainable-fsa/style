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

  return {
    sourceType: src.type,
    sourceUrl: src.url,
    promoteId: src.promoteId,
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
check('all six layer ids are present and unchanged from the geojson path',
  Object.keys(laid.specs).length === 6
  && Object.keys(laid.specs).every((k) => k.startsWith('sfsa-')), JSON.stringify(Object.keys(laid.specs)));
check('every county layer carries source-layer "counties"',
  ['sfsa-county-fill', 'sfsa-county-line', 'sfsa-county-hover',
    'sfsa-county-selected-casing', 'sfsa-county-selected']
    .every((id) => laid.specs[id].sourceLayer === 'counties'),
  JSON.stringify(Object.fromEntries(Object.entries(laid.specs).map(([k, v]) => [k, v.sourceLayer]))));
check('the state line layer carries source-layer "states"',
  laid.specs['sfsa-state-line'].sourceLayer === 'states');
check('both selection filters compare [get, id] — the PROPERTY, never [id]',
  ['sfsa-county-selected-casing', 'sfsa-county-selected'].every((id) => {
    const f = laid.specs[id].filter;
    return Array.isArray(f) && f[0] === '==' && Array.isArray(f[1]) && f[1][0] === 'get' && f[1][1] === 'id';
  }), JSON.stringify(laid.specs['sfsa-county-selected'].filter));
check('handle.featureRef() carries source, sourceLayer and a STRING id',
  laid.featureRef.source === 'sfsa-counties' && laid.featureRef.sourceLayer === 'counties'
  && laid.featureRef.id === COUNTY, JSON.stringify(laid.featureRef));
check('handle.sourceRef() carries the sourceLayer a wipe needs',
  laid.sourceRef.source === 'sfsa-counties' && laid.sourceRef.sourceLayer === 'counties',
  JSON.stringify(laid.sourceRef));
check('handle.tiled, .sourceLayers and .layers are exposed',
  laid.tiled === true && laid.sourceLayers.counties === 'counties'
  && laid.sourceLayers.states === 'states' && laid.layers.fill === 'sfsa-county-fill');
check('THE PAINT LANDED: recolor() put the colour in feature state on a vector source',
  laid.state && laid.state.color === 'rgb(1, 2, 3)', JSON.stringify(laid.state));

/* ── 3. Rendered features: the id type, and the ring ─────────────────────── */
const rendered = await page.evaluate(async ({ county }) => {
  const map = window.map, handle = window.handle;
  const bbox = window.A.index.get(county).bbox;
  map.jumpTo({ center: [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2], zoom: 9 });
  await new Promise((r) => map.once('idle', r));

  const fills = map.queryRenderedFeatures({ layers: ['sfsa-county-fill'] });
  const mine = fills.filter((f) => f.properties.id === county);
  handle.setSelected(county);
  await new Promise((r) => map.once('idle', r));
  const q = (layer) => map.queryRenderedFeatures({ layers: [layer] }).length;
  const lit = { ring: q('sfsa-county-selected'), casing: q('sfsa-county-selected-casing') };
  handle.setSelected(null);
  await new Promise((r) => map.once('idle', r));
  const cleared = { ring: q('sfsa-county-selected'), casing: q('sfsa-county-selected-casing') };
  return {
    fillCount: fills.length,
    mineCount: mine.length,
    idType: mine.length ? typeof mine[0].id : 'none',
    idValue: mine.length ? mine[0].id : null,
    stateCount: q('sfsa-state-line'),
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

/* ── 4. Swapping authority in place ──────────────────────────────────────── */
const swapped = await page.evaluate(async ({ b, county }) => {
  const map = window.map, handle = window.handle;
  const next = await window.kit.loadCountyIndex(b.url, { key: b.key });
  handle.setSelected(county);
  handle.swapVintage(next);
  handle.recolor(new Map([[county, 'rgb(4, 5, 6)']]));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await new Promise((r) => map.once('idle', r));
  const srcUrl = map.getStyle().sources[handle.sourceId].url;

  let crossPathError = null;
  try {
    handle.swapVintage({ fc: { type: 'FeatureCollection', features: [] }, index: new Map() });
  } catch (err) { crossPathError = err.message; }

  return {
    url: srcUrl,
    handleN: handle.counties.n,
    indexSize: handle.counties.index.size,
    ct: ['09001', '09110'].map((id) => handle.counties.index.has(id)),
    state: map.getFeatureState(handle.featureRef(county)),
    rendered: map.queryRenderedFeatures({ layers: ['sfsa-county-fill'] }).length,
    crossPathError,
  };
}, { b: B, county: COUNTY });

check('swapVintage() re-points the vector source with setUrl()',
  typeof swapped.url === 'string' && swapped.url === 'pmtiles://' + TILES + B.key + '.pmtiles',
  JSON.stringify(swapped.url));
check('the handle now reports the new authority\'s county count',
  swapped.handleN === B.n && swapped.indexSize === B.n,
  `n=${swapped.handleN} index=${swapped.indexSize}, expected ${B.n}`);
check('the new authority really is a different county set: census 2022 has '
  + 'Connecticut\'s nine planning regions and none of its eight old counties',
  swapped.ct[0] === false && swapped.ct[1] === true, JSON.stringify(swapped.ct));
check('the paint lands again after the swap', swapped.state && swapped.state.color === 'rgb(4, 5, 6)',
  JSON.stringify(swapped.state));
check('the swapped archive renders', swapped.rendered > 0, `${swapped.rendered} rendered`);
check('crossing from the tiled path to a TopoJSON result is refused, loudly',
  typeof swapped.crossPathError === 'string' && /cannot cross geometry paths/.test(swapped.crossPathError),
  JSON.stringify(swapped.crossPathError));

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
  handle.swapVintage(await window.kit.loadCounties(2011));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

  const before = Object.keys(map.getStyle().sources).length;
  handle.dispose();
  const after = Object.keys(map.getStyle().sources).length;

  return {
    tiled: handle.tiled,
    sourceLayers: handle.sourceLayers,
    featureRef: handle.featureRef(county),
    sourceRef: handle.sourceRef(),
    sourceTypes: handle.layerIds.map((id) =>
      style.sources[style.layers.find((l) => l.id === id).source].type),
    layerSpecs,
    sourceCount: Object.keys(style.sources).length,
    stateSourceSeparate: handle.stateSourceId !== handle.sourceId,
    refsHadSourceLayer: calls.some((c) => 'sourceLayer' in c.ref),
    refCount: calls.length,
    state: paintedState,
    swapCalls,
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
check('dispose() still removes both sources', geo.disposedSources === 2,
  `${geo.disposedSources} removed`);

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
