/* Trail map: every trail segment around Boulder, coloured by grade, each one
 * markable as done.
 *
 * boulder.json (see make_data.py) holds the network cut at junctions into
 * segments.  Two GeoJSON sources are built from it: `segs`, one line per
 * segment, carries the done state and takes the clicks; `pieces`, the same
 * lines cut every ~100 m, carries the local grade that colours the map.
 *
 * Done marks live in localStorage under STORE as {segment id: ISO date}.
 */
(function () {
  'use strict';

  const STORE = 'boulder-trails:v1';
  const STEEP_OFF = 40;          // slider at its maximum: no fading

  // Lower bound of each grade class (%) and its colour.
  const GRADES = [
    [0, '#1a9850'],
    [5, '#c2a800'],
    [10, '#f08c00'],
    [15, '#d7301f'],
    [25, '#6a1b9a'],
  ];
  const DONE = '#1d4ed8';
  const FADED = '#8b949e';

  const BASEMAPS = {
    topo: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}',
    sat: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
  };

  const $ = (id) => document.getElementById(id);

  // ---------------------------------------------------------- state ----

  function load() {
    try {
      return JSON.parse(localStorage.getItem(STORE)) || {};
    } catch (e) {
      return {};
    }
  }

  const saved = load();
  const state = {
    done: saved.done || {},
    steep: saved.steep || STEEP_OFF,
    hidePaved: !!saved.hidePaved,
    units: saved.units === 'mi' ? 'mi' : 'km',
    base: saved.base === 'sat' ? 'sat' : 'topo',
  };

  function save() {
    try {
      localStorage.setItem(STORE, JSON.stringify(state));
    } catch (e) { /* private mode: marks last for the visit only */ }
  }

  let segments = [];             // records of boulder.json, plus .coords
  let selected = -1;
  let popup = null;

  // ---------------------------------------------------------- units ----

  function fmtDist(m, digits) {
    const v = state.units === 'mi' ? m / 1609.344 : m / 1000;
    const d = digits !== undefined ? digits : (v < 10 ? 2 : 1);
    return v.toFixed(d) + ' ' + state.units;
  }

  function fmtElev(m) {
    return state.units === 'mi'
      ? Math.round(m * 3.28084).toLocaleString('en-US') + ' ft'
      : Math.round(m).toLocaleString('en-US') + ' m';
  }

  // ----------------------------------------------------------- data ----

  function decode(seg, origin, scale) {
    const c = seg.c;
    const out = new Array(c.length / 2);
    let x = 0, y = 0;
    for (let i = 0; i < out.length; i++) {
      x += c[2 * i];
      y += c[2 * i + 1];
      out[i] = [origin[0] + x * scale, origin[1] + y * scale];
    }
    return out;
  }

  function buildSources(data) {
    const segs = [], pieces = [];
    data.segments.forEach((s, i) => {
      s.coords = decode(s, data.origin, data.scale);
      const props = { i: i, s: s.s, k: s.k === 'p' ? 1 : 0 };
      segs.push({
        type: 'Feature', id: i, properties: props,
        geometry: { type: 'LineString', coordinates: s.coords },
      });
      let start = 0;
      s.e.forEach((end, j) => {
        pieces.push({
          type: 'Feature',
          properties: { i: i, s: s.s, k: props.k, g: s.pg[j] },
          geometry: { type: 'LineString', coordinates: s.coords.slice(start, end + 1) },
        });
        start = end;
      });
    });
    return {
      segs: { type: 'FeatureCollection', features: segs },
      pieces: { type: 'FeatureCollection', features: pieces },
    };
  }

  // ------------------------------------------------------------ map ----

  const map = new maplibregl.Map({
    container: 'map',
    center: [-105.29, 39.995],
    zoom: 12,
    minZoom: 9,
    maxZoom: 18,
    maxBounds: [[-106.2, 39.5], [-104.5, 40.6]],
    hash: true,
    attributionControl: { compact: true },
    style: {
      version: 8,
      sources: {
        topo: {
          type: 'raster', tiles: [BASEMAPS.topo], tileSize: 256, maxzoom: 16,
          attribution: 'Base map: <a href="https://www.usgs.gov/programs/national-geospatial-program/national-map">USGS The National Map</a>',
        },
        sat: {
          type: 'raster', tiles: [BASEMAPS.sat], tileSize: 256, maxzoom: 16,
          attribution: 'Imagery: <a href="https://www.usgs.gov/programs/national-geospatial-program/national-map">USGS The National Map</a>',
        },
      },
      layers: [
        { id: 'topo', type: 'raster', source: 'topo' },
        { id: 'sat', type: 'raster', source: 'sat', layout: { visibility: 'none' } },
      ],
    },
  });

  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(new maplibregl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true },
    trackUserLocation: true,
  }), 'top-right');
  const scaleControl = new maplibregl.ScaleControl({ unit: state.units === 'mi' ? 'imperial' : 'metric' });
  map.addControl(scaleControl, 'bottom-left');

  const width = (k) => ['interpolate', ['linear'], ['zoom'], 10, 1.2 * k, 13, 2.6 * k, 16, 5 * k];
  const tooSteep = () => ['>', ['get', 's'], state.steep >= STEEP_OFF ? 1e9 : state.steep];
  const gradeColor = () => {
    const step = ['step', ['get', 'g'], GRADES[0][1]];
    GRADES.slice(1).forEach((g) => step.push(g[0], g[1]));
    return ['case', tooSteep(), FADED, step];
  };
  const isDone = ['boolean', ['feature-state', 'done'], false];

  function addTrailLayers(sources) {
    const attribution = 'Trails © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · elevation USGS 3DEP';
    map.addSource('segs', { type: 'geojson', data: sources.segs, attribution: attribution });
    map.addSource('pieces', { type: 'geojson', data: sources.pieces });
    const round = { 'line-cap': 'round', 'line-join': 'round' };

    map.addLayer({
      id: 'selected', type: 'line', source: 'segs', layout: round,
      filter: ['==', ['get', 'i'], -1],
      paint: { 'line-color': '#111', 'line-width': width(3.2), 'line-opacity': 0.85 },
    });
    map.addLayer({
      id: 'casing', type: 'line', source: 'segs', layout: round,
      paint: { 'line-color': '#fff', 'line-width': width(1.9) },
    });
    map.addLayer({
      id: 'pieces', type: 'line', source: 'pieces', layout: round,
      paint: { 'line-width': width(1) },
    });
    map.addLayer({
      id: 'done', type: 'line', source: 'segs', layout: round,
      paint: {
        'line-color': DONE,
        'line-width': width(1.25),
        'line-opacity': ['case', isDone, 1, 0],
      },
    });
    // Invisible and wide: what a finger or a cursor actually hits.
    map.addLayer({
      id: 'hit', type: 'line', source: 'segs',
      paint: { 'line-color': '#000', 'line-opacity': 0, 'line-width': 20 },
    });
    restyle();
  }

  function restyle() {
    const fade = ['case', tooSteep(), 0.55, 1];
    map.setPaintProperty('pieces', 'line-color', gradeColor());
    map.setPaintProperty('pieces', 'line-opacity', fade);
    map.setPaintProperty('casing', 'line-opacity', ['case', tooSteep(), 0.4, 0.9]);
    const paved = state.hidePaved ? ['!=', ['get', 'k'], 1] : null;
    ['casing', 'pieces', 'done', 'hit'].forEach((id) => map.setFilter(id, paved));
  }

  function setBase(base) {
    state.base = base;
    map.setLayoutProperty('topo', 'visibility', base === 'topo' ? 'visible' : 'none');
    map.setLayoutProperty('sat', 'visibility', base === 'sat' ? 'visible' : 'none');
  }

  // ------------------------------------------------------- progress ----

  // A segment counts towards the total only while it is shown at full
  // strength, so the percentage is about the trails she would actually run.
  function counts(s) {
    if (state.hidePaved && s.k === 'p') return false;
    return state.steep >= STEEP_OFF || s.s <= state.steep;
  }

  function updateProgress() {
    let total = 0, done = 0;
    segments.forEach((s) => {
      if (!counts(s)) return;
      total += s.l;
      if (state.done[s.id]) done += s.l;
    });
    const pct = total ? 100 * done / total : 0;
    $('bar-fill').style.width = pct + '%';
    $('bar').setAttribute('aria-valuenow', pct.toFixed(1));
    $('progress-text').innerHTML =
      '<strong>' + fmtDist(done, 1) + '</strong> of ' + fmtDist(total, 0) +
      ' · ' + pct.toFixed(pct < 10 ? 1 : 0) + '%';
  }

  // Local calendar date: an evening run must not be dated tomorrow (UTC).
  function today() {
    const d = new Date();
    const two = (v) => String(v).padStart(2, '0');
    return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
  }

  function setDone(i, on) {
    const s = segments[i];
    if (on) state.done[s.id] = today();
    else delete state.done[s.id];
    map.setFeatureState({ source: 'segs', id: i }, { done: on });
    save();
    updateProgress();
  }

  function applyDoneStates() {
    map.removeFeatureState({ source: 'segs' });
    segments.forEach((s, i) => {
      if (state.done[s.id]) map.setFeatureState({ source: 'segs', id: i }, { done: true });
    });
  }

  // ----------------------------------------------------------- card ----

  function el(tag, attrs, text) {
    const node = document.createElement(tag);
    for (const k in attrs || {}) node.setAttribute(k, attrs[k]);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function profileSvg(s) {
    const W = 220, H = 46, h = s.h;
    const lo = Math.min.apply(null, h), hi = Math.max.apply(null, h);
    // Never stretch a flat trail into a mountain: at least 40 m of range.
    const range = Math.max(hi - lo, 40);
    const pts = h.map((v, j) => [
      (j / (h.length - 1)) * W,
      H - 2 - ((v - lo) / range) * (H - 6),
    ]);
    const line = pts.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' L');
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Elevation profile');
    const area = document.createElementNS(ns, 'path');
    area.setAttribute('d', 'M0,' + H + ' L' + line + ' L' + W + ',' + H + ' Z');
    area.setAttribute('fill', '#eaeef2');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M' + line);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', '#59636e');
    path.setAttribute('stroke-width', '1.5');
    svg.append(area, path);
    return svg;
  }

  function card(i) {
    const s = segments[i];
    const root = el('div', { class: 'card' });
    root.append(s.n ? el('h2', {}, s.n) : el('h2', { class: 'unnamed' }, 'Unnamed trail'));

    const line1 = el('p');
    line1.append(el('strong', {}, fmtDist(s.l)),
      ' · ↑ ' + fmtElev(s.u) + (s.d >= 3 ? ' ↓ ' + fmtElev(s.d) : '') +
      (s.k === 'p' ? ' · paved' : ''));
    const line2 = el('p');
    line2.append('Grade ', el('strong', {}, s.g.toFixed(0) + '%'),
      ' on average, ', el('strong', {}, s.s.toFixed(0) + '%'), ' at its steepest');
    root.append(line1, line2);

    if (s.h.length > 1) {
      root.append(profileSvg(s));
      const elev = el('div', { class: 'elev' });
      elev.append(el('span', {}, fmtElev(s.h[0])), el('span', {}, fmtElev(s.h[s.h.length - 1])));
      root.append(elev);
    }

    const when = state.done[s.id];
    const btn = el('button', { class: when ? 'btn' : 'btn primary' },
      when ? 'Mark as not done' : 'Mark as done');
    btn.addEventListener('click', () => {
      setDone(i, !when);
      popup.setDOMContent(card(i));
    });
    root.append(btn);
    if (when) root.append(el('p', { class: 'done-on' }, 'Done on ' + when));
    return root;
  }

  function select(i, lngLat) {
    selected = i;
    map.setFilter('selected', ['==', ['get', 'i'], i]);
    if (popup) { popup.off('close', onPopupClose); popup.remove(); }
    if (i < 0) { popup = null; return; }
    popup = new maplibregl.Popup({ maxWidth: '260px', offset: 8 })
      .setLngLat(lngLat)
      .setDOMContent(card(i))
      .addTo(map);
    popup.on('close', onPopupClose);
  }

  function onPopupClose() {
    popup = null;
    selected = -1;
    map.setFilter('selected', ['==', ['get', 'i'], -1]);
  }

  // Screen distance (px) from a point to a segment's polyline.
  function distanceTo(i, pt) {
    const c = segments[i].coords;
    let best = Infinity, a = map.project(c[0]);
    for (let j = 1; j < c.length; j++) {
      const b = map.project(c[j]);
      const dx = b.x - a.x, dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      let t = len2 ? ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      best = Math.min(best, Math.hypot(pt.x - a.x - t * dx, pt.y - a.y - t * dy));
      a = b;
    }
    return best;
  }

  function pick(pt) {
    const r = 6;
    const hits = map.queryRenderedFeatures(
      [[pt.x - r, pt.y - r], [pt.x + r, pt.y + r]], { layers: ['hit'] });
    let best = -1, bestD = Infinity;
    new Set(hits.map((f) => f.properties.i)).forEach((i) => {
      const d = distanceTo(i, pt);
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }

  // ------------------------------------------------------------- UI ----

  function refreshCard() {
    if (popup && selected >= 0) popup.setDOMContent(card(selected));
  }

  function syncControls() {
    $('steep').value = state.steep;
    $('steep-value').textContent = state.steep >= STEEP_OFF ? 'off' : state.steep + '%';
    $('paved').checked = state.hidePaved;
    document.querySelectorAll('[data-base]').forEach((b) =>
      b.classList.toggle('on', b.dataset.base === state.base));
    document.querySelectorAll('[data-units]').forEach((b) =>
      b.classList.toggle('on', b.dataset.units === state.units));
  }

  function buildLegend() {
    const ul = $('legend');
    GRADES.forEach((g, j) => {
      const next = GRADES[j + 1];
      const li = el('li', {}, next ? g[0] + '–' + next[0] : g[0] + '%+');
      li.style.setProperty('--swatch', g[1]);
      ul.append(li);
    });
    const done = el('li', { class: 'done' }, 'done');
    done.style.setProperty('--swatch', DONE);
    ul.append(done);
  }

  function bindControls() {
    $('toggle').addEventListener('click', () => {
      const collapsed = $('panel').classList.toggle('collapsed');
      $('toggle').setAttribute('aria-expanded', String(!collapsed));
    });
    if (window.matchMedia('(max-width: 600px)').matches) $('toggle').click();

    $('steep').addEventListener('input', (e) => {
      state.steep = +e.target.value;
      syncControls();
      restyle();
      updateProgress();
      save();
    });
    $('paved').addEventListener('change', (e) => {
      state.hidePaved = e.target.checked;
      if (selected >= 0 && segments[selected].k === 'p') select(-1);
      restyle();
      updateProgress();
      save();
    });
    document.querySelectorAll('[data-base]').forEach((b) =>
      b.addEventListener('click', () => {
        setBase(b.dataset.base);
        syncControls();
        save();
      }));
    document.querySelectorAll('[data-units]').forEach((b) =>
      b.addEventListener('click', () => {
        state.units = b.dataset.units;
        scaleControl.setUnit(state.units === 'mi' ? 'imperial' : 'metric');
        syncControls();
        updateProgress();
        refreshCard();
        save();
      }));

    $('export').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify({ done: state.done }, null, 1)],
        { type: 'application/json' });
      const a = el('a', { href: URL.createObjectURL(blob), download: 'boulder-trails-done.json' });
      a.click();
      URL.revokeObjectURL(a.href);
    });
    $('import').addEventListener('click', () => $('import-file').click());
    $('import-file').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      file.text().then((text) => {
        const incoming = JSON.parse(text).done;
        if (!incoming || typeof incoming !== 'object') throw new Error('no done marks');
        // Merge, keeping the earlier date when both sides have a segment.
        for (const id in incoming) {
          const date = String(incoming[id]);
          if (!state.done[id] || date < state.done[id]) state.done[id] = date;
        }
        applyDoneStates();
        updateProgress();
        refreshCard();
        save();
      }).catch(() => alert('That file does not look like an export from this page.'));
      e.target.value = '';
    });
  }

  // ----------------------------------------------------------- boot ----

  buildLegend();
  syncControls();
  bindControls();

  const dataReady = fetch('boulder.json').then((r) => {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  });
  const mapReady = new Promise((resolve) => map.on('load', resolve));

  Promise.all([dataReady, mapReady]).then((res) => {
    segments = res[0].segments;
    setBase(state.base);
    addTrailLayers(buildSources(res[0]));
    applyDoneStates();
    updateProgress();

    map.on('click', (e) => select(pick(e.point), e.lngLat));
    map.on('mousemove', (e) => {
      map.getCanvas().style.cursor = pick(e.point) >= 0 ? 'pointer' : '';
    });
  }).catch((err) => {
    $('progress-text').textContent = 'Could not load the trails (' + err.message + ').';
  });
})();
