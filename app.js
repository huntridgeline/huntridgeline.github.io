{
'use strict';
/* ---------- constants ---------- */
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
const TERRARIUM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const PADUS = 'https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_PADUS_01/MapServer';
const FT = 3.28084;
const USGS_TOPO = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}';
const USGS_IMG = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}';
let offline = !navigator.onLine;
// New York State: free tax parcels (counties that allow public sharing) and DEC state lands
const NYS_PARCELS = 'https://gisservices.its.ny.gov/arcgis/rest/services/NYS_Tax_Parcels_Public/MapServer';
const NYS_DEC = 'https://gisservices.dec.ny.gov/arcgis/rest/services/reference/MapServer';
const FISH_SVC = 'https://gisservices.dec.ny.gov/arcgis/rest/services/dil/dil_water_activities/MapServer'; // trout streams, fishing rights, launches
const NYS_WMU = 'https://gisservices.dec.ny.gov/arcgis/rest/services/dil/dil_land_activities/MapServer'; // layer 4 = Wildlife Management Units
const exportUrl = (base, layers) => `${base}/export?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&format=png32&transparent=true&dpi=96&f=image${layers ? '&layers=' + layers : ''}`;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem('ridgeline.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ridgeline.' + k, JSON.stringify(v)); } catch {} }
};
const toast = (msg, ms = 2600) => { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), ms); };

/* ---------- waypoint types ---------- */
const TYPES = [
  {id:'stand',  label:'Tree stand', color:'#ff6a13', g:'<path d="M8 6v13M16 6v13M8 9h8M8 13h8M8 17h8M6 6h12"/>'},
  {id:'blind',  label:'Ground blind', color:'#8d6e3f', g:'<path d="M5 18 12 7l7 11ZM10 18v-4h4v4"/>'},
  {id:'camera', label:'Trail cam', color:'#3a7bd5', g:'<rect x="6" y="8" width="12" height="9" rx="1.5"/><circle cx="12" cy="12.5" r="2.5"/>'},
  {id:'feeder', label:'Feeder / plot', color:'#4caf50', g:'<path d="M12 18V9M12 12c-3 0-4-2-4-4 2 0 4 1 4 4ZM12 14c3 0 4-2 4-4-2 0-4 1-4 4Z"/>'},
  {id:'bed',    label:'Bedding', color:'#9c27b0', g:'<ellipse cx="12" cy="13" rx="6" ry="4"/>'},
  {id:'sign',   label:'Scrape / rub', color:'#c62828', g:'<path d="M8 17 16 7M10 7l2 3M14 17l-2-3"/>'},
  {id:'kill',   label:'Harvest', color:'#d4a017', g:'<path d="M12 6v12M6 12h12"/><circle cx="12" cy="12" r="4"/>'},
  {id:'fspot',  label:'Fishing spot', color:'#00a6d6', fish:true, g:'<path d="M3 12c3-4 8-5 12-2l4-3v10l-4-3c-4 3-9 2-12-2Z"/><path d="M8 11h.01"/>'},
  {id:'ice',    label:'Ice hole', color:'#7fd3ff', fish:true, g:'<circle cx="12" cy="12" r="4.5"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21"/>'},
  {id:'catch',  label:'Catch', color:'#e91e63', fish:true, g:'<path d="M3 12c3-4 8-5 12-2l4-3v10l-4-3c-4 3-9 2-12-2Z"/><path d="m7 12 2 2 3-4"/>'},
  {id:'launch', label:'Boat launch', color:'#1565c0', fish:true, g:'<path d="M4 15h16l-3 4H7ZM12 15V5l5 7h-5"/>'},
  {id:'park',   label:'Parking', color:'#607d8b', both:true, g:'<path d="M9 18V7h4a3 3 0 0 1 0 6H9"/>'},
  {id:'other',  label:'Other', color:'#e0e0e0', both:true, g:'<circle cx="12" cy="12" r="2.5"/>'}
];
const typeOf = id => TYPES.find(t => t.id === id) || TYPES[TYPES.length - 1];
const huntOnly = w => { const t = typeOf(w.type); return !t.fish && !t.both; };   // stands, blinds, cams…: hidden in Fish mode
const fishOnly = w => !!typeOf(w.type).fish;   // fishing spots, ice holes, catches, launches: hidden in Hunt mode
const pinInMode = w => mode === 'fish' ? !huntOnly(w) : !fishOnly(w);
const pinSvg = t => `<svg viewBox="0 0 36 44"><path d="M18 43s15-14.6 15-25A15 15 0 0 0 3 18c0 10.4 15 25 15 25Z" fill="${t.color}" stroke="#fff" stroke-width="2"/><g transform="translate(6 6)" fill="none" stroke="${t.id==='other'?'#222':'#fff'}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${t.g}</g></svg>`;
const iconSvg = t => `<svg viewBox="0 0 24 24" fill="none" stroke="${t.color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${t.g}</svg>`;

/* ---------- map ---------- */
const view = store.get('view', {center:[-73.6, 43.2], zoom:9.5}); // Saratoga & Washington counties
const dem = new mlcontour.DemSource({url: TERRARIUM, encoding: 'terrarium', maxzoom: 14, worker: true});
dem.setupMaplibre(maplibregl);
// Steepness: colour each elevation tile by slope so flat benches, saddles and steep sides stand out.
const SLOPE_STEPS = [[6, null], [12, [255, 230, 60, 110]], [20, [255, 180, 0, 150]], [30, [255, 105, 0, 165]], [90, [215, 25, 25, 180]]];
const slopeH = new Map();  // decoded elevation tiles, most recent last
function heights(z, x, y) {
  const n = 2 ** z; x = (x + n) % n; if (y < 0 || y >= n) return Promise.resolve(null);
  const k = z + '/' + x + '/' + y;
  if (slopeH.has(k)) { const v = slopeH.get(k); slopeH.delete(k); slopeH.set(k, v); return v; }
  const p = fetch(TERRARIUM.replace('{z}', z).replace('{x}', x).replace('{y}', y)).then(r => r.ok ? r.blob() : null).then(async bl => {
    if (!bl) return null;
    const bmp = await createImageBitmap(bl), N = 256, cv = mkCanvas(N), g = cv.getContext('2d', {willReadFrequently: true});
    g.drawImage(bmp, 0, 0); const d = g.getImageData(0, 0, N, N).data, h = new Float32Array(N * N);
    for (let i = 0; i < N * N; i++) h[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256;
    return h;
  }).catch(() => null);
  slopeH.set(k, p); if (slopeH.size > 60) slopeH.delete(slopeH.keys().next().value);
  return p;
}
const mkCanvas = N => typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(N, N) : Object.assign(document.createElement('canvas'), {width: N, height: N});
maplibregl.addProtocol('slope', async (params) => {
  const [z, x, y] = params.url.replace('slope://', '').split('/').map(Number), N = 256, P = 3, W = N + 2 * P;
  const tiles = await Promise.all([-1, 0, 1].flatMap(dy => [-1, 0, 1].map(dx => heights(z, x + dx, y + dy))));
  const mid = tiles[4]; if (!mid) throw new Error('no elevation');
  // padded grid: this tile plus a few pixels borrowed from its neighbours, so tile edges match
  const H = new Float32Array(W * W);
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
    let gi = i - P, gj = j - P, tx = 1, ty = 1;
    if (gi < 0) { tx = 0; gi += N; } else if (gi >= N) { tx = 2; gi -= N; }
    if (gj < 0) { ty = 0; gj += N; } else if (gj >= N) { ty = 2; gj -= N; }
    const t = tiles[ty * 3 + tx];
    H[j * W + i] = t ? t[gj * N + gi] : mid[Math.min(N - 1, Math.max(0, j - P)) * N + Math.min(N - 1, Math.max(0, i - P))];
  }
  // smooth out the small steps in the elevation data (box blur, two passes)
  const S = new Float32Array(W * W);
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) { let a = 0; for (let k = -1; k <= 1; k++) a += H[j * W + Math.min(W - 1, Math.max(0, i + k))]; S[j * W + i] = a / 3; }
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) { let a = 0; for (let k = -1; k <= 1; k++) a += S[Math.min(W - 1, Math.max(0, j + k)) * W + i]; H[j * W + i] = a / 3; }
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 0.5) / 2 ** z)));
  const px = 40075016.686 * Math.cos(lat) / (N * 2 ** z); // metres per pixel
  const cv = mkCanvas(N), g = cv.getContext('2d'), out = g.createImageData(N, N), o = out.data, at = (i, j) => H[(j + P) * W + i + P];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    // Horn's method: slope from the 3×3 neighbourhood
    const a = at(i - 1, j - 1), b = at(i, j - 1), c = at(i + 1, j - 1), d = at(i - 1, j), f = at(i + 1, j), gg = at(i - 1, j + 1), h = at(i, j + 1), ii = at(i + 1, j + 1);
    const dx = ((c + 2 * f + ii) - (a + 2 * d + gg)) / (8 * px), dy = ((gg + 2 * h + ii) - (a + 2 * b + c)) / (8 * px);
    const col = SLOPE_STEPS.find(st => Math.atan(Math.hypot(dx, dy)) * 57.2958 < st[0])[1];
    if (col) { const k = (j * N + i) * 4; o[k] = col[0]; o[k + 1] = col[1]; o[k + 2] = col[2]; o[k + 3] = col[3]; }
  }
  g.putImageData(out, 0, 0);
  const blob = cv.convertToBlob ? await cv.convertToBlob({type: 'image/png'}) : await new Promise(res => cv.toBlob(res, 'image/png'));
  return {data: await blob.arrayBuffer()};
});
const raster = (tiles, attribution, maxzoom = 19) => ({type:'raster', tiles, tileSize:256, maxzoom, attribution});

const map = new maplibregl.Map({
  container: 'map', center: view.center, zoom: view.zoom, maxPitch: 80, attributionControl: {compact: true},
  style: {
    version: 8,
    glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
    sources: {
      usgs: raster([USGS_IMG], 'Imagery: USGS The National Map', 16),
      sat: raster([ESRI + 'World_Imagery/MapServer/tile/{z}/{y}/{x}'], 'Imagery © Esri, Maxar, Earthstar Geographics'),
      topo: raster([USGS_TOPO], 'Topo: USGS The National Map', 16),
      topoEsri: raster([ESRI + 'World_Topo_Map/MapServer/tile/{z}/{y}/{x}'], 'Topo © Esri, USGS'),
      places: raster([ESRI + 'Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'], ''),
      roads: raster([ESRI + 'Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}'], ''),
      padus: {type:'raster', tileSize:256, minzoom:6, attribution:'Public land: USGS PAD-US',
        tiles:[PADUS + '/export?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&format=png32&transparent=true&dpi=96&f=image']},
      wmu: {type:'raster', tileSize:256, minzoom:6, attribution:'WMUs: NYS DEC', tiles:[exportUrl(NYS_WMU, 'show:4')]},
      dec: {type:'raster', tileSize:256, minzoom:7, attribution:'State land: NYS DEC', tiles:[exportUrl(NYS_DEC, 'show:2')]},
      nyscov: {type:'raster', tileSize:256, maxzoom:12, attribution:'Parcels: NYS ITS Geospatial Services', tiles:[exportUrl(NYS_PARCELS, 'show:0')]},
      terrain: {type:'raster-dem', tiles:[TERRARIUM], encoding:'terrarium', tileSize:256, maxzoom:15, attribution:'Elevation: Mapzen/AWS Terrain Tiles'},
      slope: {type:'raster', tiles:['slope://{z}/{x}/{y}'], tileSize:256, minzoom:11, maxzoom:14},
      hill: {type:'raster-dem', tiles:[TERRARIUM], encoding:'terrarium', tileSize:256, maxzoom:15},
      contours: {type:'vector', maxzoom:15, tiles:[dem.contourProtocolUrl({
        multiplier: FT, contourLayer:'contours', elevationKey:'ele', levelKey:'level',
        thresholds: {10:[200,1000], 12:[100,500], 13:[40,200], 14:[20,100], 15:[10,50]}})]},
      arcParcels: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      hi: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      offAreas: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      tracks: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      perms: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      pubHunt: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      stateLand: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      acc: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      rec: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      recStart: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      meas: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      scent: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      fishAccess: {type:'raster', tileSize:256, minzoom:10, maxzoom:14, attribution:'Fishing access: NYS DEC', tiles:[exportUrl(FISH_SVC, 'show:2')]},
      fishStreams: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      fishPts: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      gauges: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      waters: {type:'geojson', data:{type:'FeatureCollection', features:[]}},
      iceAccess: {type:'geojson', data:{type:'FeatureCollection', features:[]}}
    },
    layers: [
      {id:'usgs', type:'raster', source:'usgs', layout:{visibility:'none'}},
      {id:'sat', type:'raster', source:'sat'},
      {id:'topoEsri', type:'raster', source:'topoEsri', layout:{visibility:'none'}}, // shows through if a USGS tile fails
      {id:'topo', type:'raster', source:'topo', layout:{visibility:'none'}, paint:{'raster-contrast':0.08, 'raster-saturation':0.15, 'raster-resampling':'linear'}},
      {id:'topo-shade', type:'hillshade', source:'hill', layout:{visibility:'none'},
        paint:{'hillshade-exaggeration':['interpolate',['linear'],['zoom'],10,0.25,14,0.4,17,0.5], 'hillshade-shadow-color':'rgba(70,50,30,0.55)', 'hillshade-highlight-color':'rgba(255,255,255,0.25)', 'hillshade-accent-color':'rgba(60,40,20,0.3)'}},
      {id:'hill', type:'hillshade', source:'hill', layout:{visibility:'none'},
        paint:{'hillshade-exaggeration':0.6, 'hillshade-shadow-color':'#1b1b1b', 'hillshade-highlight-color':'#ffffff'}},
      {id:'slope', type:'raster', source:'slope', minzoom:11, layout:{visibility:'none'}, paint:{'raster-opacity':0.75, 'raster-resampling':'linear'}},
      {id:'padus', type:'raster', source:'padus', paint:{'raster-opacity':0.55}},
      {id:'dec', type:'raster', source:'dec', paint:{'raster-opacity':0.6}},
      {id:'wmu', type:'raster', source:'wmu', layout:{visibility:'none'}, paint:{'raster-opacity':0.9}},
      {id:'nyscov', type:'raster', source:'nyscov', layout:{visibility:'none'}, paint:{'raster-opacity':0.45}},
      {id:'contour-line', type:'line', source:'contours', 'source-layer':'contours', layout:{visibility:'none'},
        paint:{'line-color':'#e6c78f', 'line-opacity':0.85, 'line-width':['match',['get','level'],1,1.6,0.7]}},
      {id:'contour-label', type:'symbol', source:'contours', 'source-layer':'contours', filter:['>',['get','level'],0],
        layout:{visibility:'none', 'symbol-placement':'line', 'text-size':11, 'text-field':['concat',['number-format',['get','ele'],{}],"'"], 'text-font':['Open Sans Semibold']},
        paint:{'text-color':'#fff3d6', 'text-halo-color':'#3a2a10', 'text-halo-width':1.2}},
      // topo up close: the USGS map stops at zoom 16, so draw sharp contours from the elevation data
      {id:'topo-con', type:'line', source:'contours', 'source-layer':'contours', minzoom:16.2, layout:{visibility:'none', 'line-join':'round'},
        paint:{'line-color':'#a5683a', 'line-opacity':['interpolate',['linear'],['zoom'],16.2,0,16.8,0.9], 'line-width':['match',['get','level'],1,1.8,0.8]}},
      {id:'topo-con-label', type:'symbol', source:'contours', 'source-layer':'contours', minzoom:16.5, filter:['>',['get','level'],0],
        layout:{visibility:'none', 'symbol-placement':'line', 'text-size':12, 'text-field':['concat',['number-format',['get','ele'],{}],"'"], 'text-font':['Open Sans Semibold']},
        paint:{'text-color':'#7a4520', 'text-halo-color':'rgba(255,255,255,0.9)', 'text-halo-width':1.5}},
      {id:'roads', type:'raster', source:'roads'},
      {id:'places', type:'raster', source:'places'},
      // fishing (shown in Fish mode)
      {id:'fish-access', type:'raster', source:'fishAccess', minzoom:10, layout:{visibility:'none'}, paint:{'raster-opacity':0.85}},
      {id:'fish-stream-case', type:'line', source:'fishStreams', layout:{visibility:'none', 'line-cap':'round', 'line-join':'round'},
        paint:{'line-color':'#ffffff', 'line-opacity':0.75, 'line-width':['interpolate',['linear'],['zoom'],8,3,13,6,17,9]}},
      {id:'fish-stream', type:'line', source:'fishStreams', layout:{visibility:'none', 'line-cap':'round', 'line-join':'round'},
        paint:{'line-color':['match',['get','MGMTCAT'],'Wild-Premier','#00c853','Wild-Quality','#00bfa5','Stocked','#1e88e5','Stocked-Extended','#7c4dff','#78909c'],
          'line-width':['interpolate',['linear'],['zoom'],8,1.8,13,4,17,6]}},
      {id:'fish-special', type:'line', source:'fishStreams', filter:['==',['get','SPEREGAREA'],'Y'], layout:{visibility:'none'},
        paint:{'line-color':'#ff3d00', 'line-width':['interpolate',['linear'],['zoom'],8,1,13,2,17,3], 'line-dasharray':[1,2]}},
      {id:'fish-stream-label', type:'symbol', source:'fishStreams', minzoom:12, layout:{visibility:'none', 'symbol-placement':'line', 'text-field':['get','WATER'], 'text-size':12, 'text-font':['Open Sans Semibold']},
        paint:{'text-color':'#ffffff', 'text-halo-color':'#0b3d6b', 'text-halo-width':1.6}},
      {id:'arc-fill', type:'fill', source:'arcParcels', paint:{'fill-color':'#ffd23f', 'fill-opacity':0.04}},
      {id:'arc-line', type:'line', source:'arcParcels', paint:{'line-color':'#ffd23f', 'line-width':['interpolate',['linear'],['zoom'],13,0.6,17,2]}},
      // landowner permission (Hunt mode): green granted, yellow asked, red denied, gray expired
      {id:'perm-fill', type:'fill', source:'perms', paint:{'fill-color':['get','color'], 'fill-opacity':0.22}},
      {id:'perm-line', type:'line', source:'perms', layout:{'line-join':'round'}, paint:{'line-color':['get','color'], 'line-width':['interpolate',['linear'],['zoom'],11,1.5,16,3.5]}},
      {id:'perm-label', type:'symbol', source:'perms', minzoom:13.5, layout:{'text-field':['get','label'], 'text-size':12, 'text-font':['Open Sans Semibold'], 'text-max-width':10},
        paint:{'text-color':'#ffffff', 'text-halo-color':'#0e1712', 'text-halo-width':1.6}},
      {id:'scent-fill', type:'fill', source:'scent', paint:{'fill-color':['case',['get','ok'],'#ffb347','#ff4d4d'], 'fill-opacity':0.28}},
      {id:'scent-line', type:'line', source:'scent', paint:{'line-color':['case',['get','ok'],'#ffb347','#ff4d4d'], 'line-width':1.5, 'line-dasharray':[2,2]}},
      {id:'off-line', type:'line', source:'offAreas', paint:{'line-color':'#7fd3ff', 'line-width':2, 'line-dasharray':[3,2], 'line-opacity':0.8}},
      {id:'acc-fill', type:'fill', source:'acc', paint:{'fill-color':'#2e8bff', 'fill-opacity':0.12}},
      {id:'acc-line', type:'line', source:'acc', paint:{'line-color':'#2e8bff', 'line-width':1, 'line-opacity':0.5}},
      {id:'fish-pts', type:'symbol', source:'fishPts', minzoom:9, layout:{visibility:'none', 'icon-image':['concat','fi-',['get','kind']], 'icon-allow-overlap':true,
        'text-field':['step',['zoom'],'',13,['get','label']], 'text-size':11, 'text-font':['Open Sans Semibold'], 'text-offset':[0,1.4], 'text-anchor':'top', 'text-optional':true},
        paint:{'text-color':'#ffffff', 'text-halo-color':'#0b3d6b', 'text-halo-width':1.4}},
      {id:'water-pt', type:'symbol', source:'waters', minzoom:8, layout:{visibility:'none', 'icon-image':['case',['get','lake'],'fi-lake','fi-stock'], 'icon-allow-overlap':false, 'icon-padding':1,
        'symbol-sort-key':['case',['get','top'],0,['get','lake'],1,2],
        'text-field':['step',['zoom'],'',11,['get','n']], 'text-size':11, 'text-font':['Open Sans Semibold'], 'text-offset':[0,1.4], 'text-anchor':'top', 'text-optional':true},
        paint:{'text-color':'#ffffff', 'text-halo-color':'#0b3d6b', 'text-halo-width':1.4}},
      {id:'ice-pt', type:'symbol', source:'iceAccess', minzoom:8, layout:{visibility:'none', 'icon-image':'fi-ice', 'icon-allow-overlap':true,
        'text-field':['step',['zoom'],'',12,['get','label']], 'text-size':11, 'text-font':['Open Sans Semibold'], 'text-offset':[0,1.4], 'text-anchor':'top', 'text-optional':true},
        paint:{'text-color':'#e1f5fe', 'text-halo-color':'#01579b', 'text-halo-width':1.5}},
      {id:'gauge-pt', type:'symbol', source:'gauges', layout:{visibility:'none', 'icon-image':'fi-gauge', 'icon-allow-overlap':true,
        'text-field':['step',['zoom'],'',9,['get','label']], 'text-size':11, 'text-font':['Open Sans Semibold'], 'text-offset':[0,1.4], 'text-anchor':'top', 'text-optional':true},
        paint:{'text-color':'#e1f5fe', 'text-halo-color':'#01579b', 'text-halo-width':1.5}},
      // huntable public land (Hunt mode): green tree = hunting allowed, amber = check the rules
      // state forest / DEC land from the Saratoga & Washington tax maps, shaded yellow (Hunt mode)
      {id:'stateland-fill', type:'fill', source:'stateLand', paint:{'fill-color':'#ffd23f', 'fill-opacity':['interpolate',['linear'],['zoom'],9,0.4,15,0.32]}},
      {id:'stateland-case', type:'line', source:'stateLand', layout:{'line-join':'round'}, paint:{'line-color':'#1c2a12', 'line-opacity':0.6, 'line-width':['interpolate',['linear'],['zoom'],9,2,14,7]}},
      {id:'stateland-line', type:'line', source:'stateLand', layout:{'line-join':'round'}, paint:{'line-color':'#ffd23f', 'line-width':['interpolate',['linear'],['zoom'],9,1,14,4]}},
      {id:'pubhunt-pt', type:'symbol', source:'pubHunt', minzoom:9, layout:{'icon-image':['match',['get','k'],'ok','ph-ok','ph-check'], 'icon-allow-overlap':false, 'icon-padding':2,
        'symbol-sort-key':['match',['get','k'],'ok',0,1],
        'text-field':['step',['zoom'],'',11.5,['get','n']], 'text-size':11, 'text-font':['Open Sans Semibold'], 'text-offset':[0,1.5], 'text-anchor':'top', 'text-optional':true, 'text-max-width':9},
        paint:{'text-color':'#ffffff', 'text-halo-color':'#173d1c', 'text-halo-width':1.5}},
      {id:'trk-line', type:'line', source:'tracks', layout:{'line-cap':'round', 'line-join':'round'}, paint:{'line-color':['get','color'], 'line-width':4, 'line-opacity':0.9}},
      {id:'rec-line', type:'line', source:'rec', layout:{'line-cap':'round', 'line-join':'round'}, paint:{'line-color':'#ff2d2d', 'line-width':5}},
      {id:'rec-start', type:'circle', source:'recStart', paint:{'circle-radius':7, 'circle-color':'#2fbf5f', 'circle-stroke-color':'#fff', 'circle-stroke-width':2}},
      {id:'meas-line', type:'line', source:'meas', filter:['==', ['geometry-type'], 'LineString'], layout:{'line-cap':'round', 'line-join':'round'}, paint:{'line-color':'#ffb347', 'line-width':3, 'line-dasharray':[2, 1.5]}},
      {id:'meas-pt', type:'circle', source:'meas', filter:['==', ['geometry-type'], 'Point'], paint:{'circle-radius':6, 'circle-color':'#ffb347', 'circle-stroke-color':'#1a0d03', 'circle-stroke-width':2}},
      {id:'hi-fill', type:'fill', source:'hi', paint:{'fill-color':'#ff6a13', 'fill-opacity':0.18}},
      {id:'hi-line', type:'line', source:'hi', paint:{'line-color':'#ff6a13', 'line-width':3}}
    ]
  }
});
map.addControl(new maplibregl.NavigationControl({visualizePitch: true}), 'bottom-right');
map.addControl(new maplibregl.ScaleControl({unit: 'imperial'}), 'bottom-left');
map.on('moveend', () => { const c = map.getCenter(); store.set('view', {center:[c.lng, c.lat], zoom:map.getZoom()}); });
map.on('error', e => console.warn('map error', e && e.error && e.error.message));

/* ---------- coordinate readout ---------- */
const fmt = (lat, lng) => `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
const showCoords = ll => { $('coords').textContent = fmt(ll.lat, ll.lng); };
map.on('mousemove', e => showCoords(e.lngLat));
map.on('move', () => { if (!matchMedia('(hover:hover)').matches) showCoords(map.getCenter()); });

/* ---------- panels ---------- */
const panels = {party: $('panelParty'), reports: $('panelReports'), wx: $('panelWx'), finder: $('panelFinder'), fish: $('panelFish'), season: $('panelSeason'), layers: $('panelLayers'), list: $('panelList'), wind: $('panelWind'), off: $('panelOff'), sun: $('panelSun'), trk: $('panelTrk')};
const openPanel = name => Object.entries(panels).forEach(([k, p]) => p.hidden = k !== name ? true : !p.hidden);
$('btnLayers').onclick = () => openPanel('layers');
$('btnList').onclick = () => { renderList(); openPanel('list'); };
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('.panel').hidden = true);

/* ---------- layer toggles ---------- */
const vis = (id, on) => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
let mode = store.get('mode', 'hunt') === 'fish' ? 'fish' : 'hunt';   // Hunt or Fish
const prefs = Object.assign({base:'hybrid', pub:true, dec:true, hpub:true, cov:false, wmu:false, par:true, hill:false, con:false, slope:false, trout:true, depth:true, fbase:'topo', facc:true, fpts:true, gauges:true, waters:true, ice:true, scent:true, ex:1.5}, store.get('prefs', {}));
// Hunt and Fish each remember their own base map; fish starts on Topo, where the lake depth charts show
const curBase = () => mode === 'fish' ? prefs.fbase : prefs.base;
const syncBaseRadio = () => { const r = document.querySelector(`input[name=base][value=${curBase()}]`); if (r) r.checked = true; };
function applyLayers() {
  const base = offline ? (curBase() === 'topo' ? 'topo' : 'usgs') : curBase();  // with no service, use what offline areas saved
  vis('usgs', base === 'usgs' || (offline && base === 'topo'));  // saved imagery shows where no topo was saved
  vis('sat', base === 'hybrid' || base === 'satellite'); vis('topo', base === 'topo'); vis('topoEsri', base === 'topo'); vis('topo-shade', base === 'topo' && !prefs.hill);
  vis('roads', base === 'hybrid'); vis('places', base === 'hybrid');
  vis('padus', prefs.pub); vis('dec', prefs.dec); vis('wmu', prefs.wmu); vis('nyscov', prefs.cov); vis('hill', prefs.hill);
  const fish = mode === 'fish';
  ['fish-stream-case','fish-stream','fish-special','fish-stream-label'].forEach(l => vis(l, fish && prefs.trout));
  vis('fish-access', fish && prefs.facc); vis('water-pt', fish && prefs.waters); vis('ice-pt', fish && prefs.ice); vis('fish-pts', fish && prefs.fpts); vis('gauge-pt', fish && prefs.gauges);
  vis('wmu', prefs.wmu && !fish);
  ['perm-fill','perm-line','perm-label'].forEach(l => vis(l, !fish));
  vis('pubhunt-pt', !fish && prefs.hpub); vis('stateland-fill', !fish && prefs.hpub); vis('stateland-line', !fish && prefs.hpub); vis('stateland-case', !fish && prefs.hpub);
  syncDepth();
  vis('slope', prefs.slope); vis('contour-line', prefs.con); vis('contour-label', prefs.con);
  vis('topo-con', base === 'topo' && !prefs.con); vis('topo-con-label', base === 'topo' && !prefs.con);
  ['arc-fill','arc-line','rg-fill','rg-line', ...COUNTY_SERVICES.map((c, i) => 'cty' + i)].forEach(l => vis(l, prefs.par));
  const pc = base === 'topo' ? '#f07800' : '#ffd23f';  // deeper orange stands out on the light topo
  ['arc-line','rg-line'].forEach(l => map.getLayer(l) && map.setPaintProperty(l, 'line-color', pc));
  if (map.getTerrain()) map.setTerrain({source:'terrain', exaggeration: prefs.ex});
  store.set('prefs', prefs);
}
syncBaseRadio();
$('ovPublic').checked = prefs.pub; $('ovParcels').checked = prefs.par; $('ovHill').checked = prefs.hill; $('ovContour').checked = prefs.con;
$('exag').value = prefs.ex; $('exOut').textContent = prefs.ex + '×';
document.querySelectorAll('input[name=base]').forEach(r => r.onchange = () => { prefs[mode === 'fish' ? 'fbase' : 'base'] = r.value; applyLayers(); });
$('ovPublic').onchange = e => { prefs.pub = e.target.checked; applyLayers(); };
$('ovScent').checked = prefs.scent;
$('ovScent').onchange = e => { prefs.scent = e.target.checked; store.set('prefs', prefs); updateCones(); };
$('ovDec').checked = prefs.dec; $('ovCov').checked = prefs.cov;
$('ovDec').onchange = e => { prefs.dec = e.target.checked; applyLayers(); };
$('ovHpub').checked = prefs.hpub; $('ovHpub').onchange = e => { prefs.hpub = e.target.checked; applyLayers(); loadPub(); };
$('ovWmu').checked = prefs.wmu;
$('ovWmu').onchange = e => { prefs.wmu = e.target.checked; applyLayers(); };
$('ovCov').onchange = e => { prefs.cov = e.target.checked; applyLayers(); if (prefs.cov) map.getZoom() > 11 && map.easeTo({zoom: 8}); };
function setLines(on) {
  prefs.par = on; $('ovParcels').checked = on; $('btnLines').setAttribute('aria-pressed', on);
  applyLayers(); loadArcParcels();
  toast(on ? 'Property lines on' : 'Property lines off · tap a property to outline it');
}
$('ovParcels').onchange = e => setLines(e.target.checked);
$('btnLines').onclick = () => setLines(!prefs.par);
$('btnLines').setAttribute('aria-pressed', prefs.par);
$('ovHill').onchange = e => { prefs.hill = e.target.checked; applyLayers(); };
$('ovSlope').checked = prefs.slope;
$('ovSlope').onchange = e => { prefs.slope = e.target.checked; applyLayers(); if (prefs.slope && map.getZoom() < 12) toast('Zoom in to see steepness'); };
$('ovContour').onchange = e => { prefs.con = e.target.checked; applyLayers(); };
$('exag').oninput = e => { prefs.ex = +e.target.value; $('exOut').textContent = prefs.ex.toFixed(1) + '×'; applyLayers(); };

/* ---------- 3D ---------- */
function set3d(on) {
  $('btn3d').setAttribute('aria-pressed', on);
  if (on) {
    map.setTerrain({source:'terrain', exaggeration: prefs.ex});
    if (map.setSky) map.setSky({'sky-color':'#7fb3e6', 'horizon-color':'#dfe9f2', 'fog-color':'#dfe9f2', 'sky-horizon-blend':0.5, 'horizon-fog-blend':0.6, 'fog-ground-blend':0.4});
    map.easeTo({pitch: 65, duration: 900});
    if (map.getZoom() < 12) toast('Zoom in close to see hills, ravines and ridges in 3D');
    else toast('3D on · drag with two fingers or right-click to tilt & rotate');
  } else {
    map.setTerrain(null);
    map.easeTo({pitch: 0, bearing: 0, duration: 700});
  }
  store.set('3d', on);
}
$('btn3d').onclick = () => set3d($('btn3d').getAttribute('aria-pressed') !== 'true');

/* ---------- parcels: Regrid vector tiles or ArcGIS layer ---------- */
const pcfg = store.get('parcel', {src:'nys', token:'', url:'', owner:''});
// NY State moved its public parcel service; try the new home first, then copies of it.
const NYS_PARCEL_LAYERS = ['https://nysgeohub.ny.gov/arcgis/rest/services/Parcels/NYS_Tax_Parcels_Public/FeatureServer/1',
  'https://services6.arcgis.com/EbVsqZ18sv1kVJ3k/arcgis/rest/services/NYS_Tax_Parcels_Public/FeatureServer/1', NYS_PARCELS + '/1'];
let nysIdx = store.get('nysIdx', 0) % NYS_PARCEL_LAYERS.length;
const parcelUrl = () => pcfg.src === 'nys' ? NYS_PARCEL_LAYERS[nysIdx] : pcfg.src === 'arcgis' ? pcfg.url : '';
const ownerField = () => pcfg.src === 'nys' ? 'PRIMARY_OWNER' : pcfg.owner;
function showParcelCfg() {
  const src = document.querySelector('input[name=psrc]:checked')?.value;
  $('cfgRegrid').hidden = src !== 'regrid'; $('cfgArcgis').hidden = src !== 'arcgis';
}
if (pcfg.src) document.querySelector(`input[name=psrc][value=${pcfg.src}]`).checked = true;
$('regridToken').value = pcfg.token; $('arcUrl').value = pcfg.url; $('arcOwner').value = pcfg.owner;
document.querySelectorAll('input[name=psrc]').forEach(r => r.onchange = showParcelCfg);
showParcelCfg();
$('saveParcel').onclick = () => {
  pcfg.src = document.querySelector('input[name=psrc]:checked')?.value || '';
  pcfg.token = $('regridToken').value.trim();
  pcfg.url = $('arcUrl').value.trim().replace(/\/(query)?\/?$/, '');
  pcfg.owner = $('arcOwner').value.trim();
  store.set('parcel', pcfg); setupParcels();
  $('parcelMsg').textContent = pcfg.src ? 'Saved. Zoom in to level 14+ to see property lines.' : 'Choose a source first.';
};
function setupParcels() {
  ['rg-fill','rg-line'].forEach(l => map.getLayer(l) && map.removeLayer(l));
  if (map.getSource('regrid')) map.removeSource('regrid');
  map.getSource('arcParcels').setData({type:'FeatureCollection', features:[]});
  if (pcfg.src === 'regrid' && pcfg.token) {
    map.addSource('regrid', {type:'vector', minzoom:10, maxzoom:21, attribution:'Parcels © Regrid',
      tiles:[`https://tiles.regrid.com/api/v1/parcels/{z}/{x}/{y}.mvt?token=${encodeURIComponent(pcfg.token)}`]});
    map.addLayer({id:'rg-fill', type:'fill', source:'regrid', 'source-layer':'parcels', paint:{'fill-color':'#ffd23f', 'fill-opacity':0.04}}, 'hi-fill');
    map.addLayer({id:'rg-line', type:'line', source:'regrid', 'source-layer':'parcels', paint:{'line-color': curBase() === 'topo' && !offline ? '#f07800' : '#ffd23f', 'line-width':['interpolate',['linear'],['zoom'],12,0.5,17,2]}}, 'hi-fill');
  }
  applyLayers(); loadArcParcels();
}
/* County parcel services that aren't in the free NYS layer. The browser finds the parcel layer on its own. */
const COUNTY_SERVICES = [
  // Saratoga moved its parcels to ArcGIS Online in Dec 2026 (the county's own parcel viewer uses this layer)
  {name:'Saratoga County', url:'https://services8.arcgis.com/L31p4Kvi5t2HjDqc/arcgis/rest/services/Parcels/FeatureServer', test:[-73.6, 43.1], status:'Connecting…',
    alt:['https://spatialags.vhb.com/arcgis/rest/services/29820_Saratoga/NY_County_Saratoga/MapServer'],
    find:{root:'https://spatialags.vhb.com/arcgis/rest/services', match:/saratoga/i}},
  {name:'Washington County', url:'https://gis.washingtoncountyny.gov/arcgis/rest/services/Layers2/MapServer',
    alt:['https://gis.washingtoncountyny.gov/arcgis/rest/services/Layers/MapServer'], test:[-73.43, 43.13], status:'Connecting…'}
];
const APP_VERSION = 73;
let nysStatus = 'not checked yet (zoom in close)';
const countyUrls = () => COUNTY_SERVICES.filter(c => c.mode === 'query').map(c => `${c.url}/${c.qlayer}`);
let pubLots = null, pubParcels = null, stateLand = [], pubLotsP = null, pubStatus = 'not loaded yet';   // public hunting land icons (see below)
function renderStatus() {
  $('srcStatus').innerHTML = COUNTY_SERVICES.map(c => `<li><b>${esc(c.name)} parcels:</b> ${esc(c.status)}${c.qlayer != null ? ` · name search: layer ${c.qlayer}, fields ${esc((c.ownerFields || []).join(', ') || 'all')}` : ''}</li>`).join('') +
    `<li><b>NY State parcels:</b> ${esc(nysStatus)}</li>` +
    `<li><b>Public hunting land icons:</b> ${pubLots ? pubLots.length.toLocaleString() + ' DEC parking areas + ' + (pubParcels || []).length + ' state-land spots from the county tax maps built in' : 'loading'} · live DEC land lookup: ${esc(pubStatus)}</li>` +
    `<li>App version ${APP_VERSION}</li>`;
}
// Does an ArcGIS export image actually contain drawn lines? (A blank transparent PNG means "no".)
async function hasInk(url) {
  try {
    const bmp = await createImageBitmap(await (await fetch(url)).blob());
    const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height;
    const cx = cv.getContext('2d'); cx.drawImage(bmp, 0, 0);
    const d = cx.getImageData(0, 0, cv.width, cv.height).data;
    let n = 0; for (let k = 3; k < d.length; k += 4) if (d[k] > 40 && ++n > 30) return true;
  } catch {}
  return false;
}
async function countyRaster(c, i, L, j, why) {
  if (c.mode === 'raster') return;
  c.mode = 'raster'; c.status = 'switching to county map images…'; renderStatus();
  // Hide the tax-map numbers but keep the county's own line style; check each option really draws something.
  let renderer = null;
  try { renderer = (await (await fetch(`${c.url}/${L.id}?f=json`)).json()).drawingInfo?.renderer || null; } catch {}
  const dyn = di => '&dynamicLayers=' + encodeURIComponent(JSON.stringify([{id: L.id, source: {type:'mapLayer', mapLayerId: L.id}, drawingInfo: di}]));
  const tries = [];
  if (j.supportsDynamicLayers && renderer) tries.push(['no numbers', dyn({showLabels: false, renderer})]);
  tries.push(['county style with numbers', '']);
  // ~2 km test box over farmland near Schuylerville
  const [tx, ty] = c.test, mx = tx * MERC / 180, my = Math.log(Math.tan((90 + ty) * Math.PI / 360)) * 6378137;
  const testUrl = extra => `${c.url}/export?bbox=${Math.round(mx - 1000)},${Math.round(my - 1000)},${Math.round(mx + 1000)},${Math.round(my + 1000)}&bboxSR=3857&imageSR=3857&size=256,256&format=png32&transparent=true&f=image&layers=show:${L.id}${extra}`;
  let extra = '', how = tries[tries.length - 1][0];
  for (const [label, x] of tries) { if (await hasInk(testUrl(x))) { extra = x; how = label; break; } }
  c.status = `connected, county map images: ${how} (“${L.name}”; line data refused: ${why})`;
  map.addSource('cty' + i, {type:'raster', tileSize:256, minzoom:13, attribution:c.name, tiles:[exportUrl(c.url, 'show:' + L.id) + extra]});
  map.addLayer({id:'cty' + i, type:'raster', source:'cty' + i, layout:{visibility: prefs.par ? 'visible' : 'none'}}, 'arc-fill');
  renderStatus();
}
// List the map services on a county's server (and inside folders whose name matches), newest names first.
async function findServices({root, match}) {
  const out = [], get = async u => { try { return await (await fetch(`${u}?f=json`)).json(); } catch { return {}; } };
  const top = await get(root);
  const add = list => (list || []).filter(s => match.test(s.name) && /MapServer|FeatureServer/.test(s.type)).forEach(s => out.push(`${root}/${s.name}/${s.type}`));
  add(top.services);
  for (const f of (top.folders || []).filter(f => match.test(f))) add((await get(`${root}/${f}`)).services);
  return [...new Set(out)];
}
async function discoverCounty(c, i) {
  const remembered = store.get('found:' + c.name, null);
  if (remembered && remembered !== c.url) c.alt = [remembered, ...(c.alt || [])];
  try {
    // try the county's main address, then any backup addresses
    let j = null, lastErr = null;
    for (const u of [c.url, ...(c.alt || [])]) {
      try { const r = await (await fetch(`${u}?f=json`)).json(); if (r.error) throw new Error(r.error.message); if (r.layers?.some(l => /parcel/i.test(l.name))) { c.url = u; j = r; break; } lastErr = new Error('no parcel layer'); }
      catch (e) { lastErr = e; }
    }
    if (!j && c.find) {
      for (const u of await findServices(c.find)) {
        try { const r = await (await fetch(`${u}?f=json`)).json(); if (!r.error && r.layers?.some(l => /parcel/i.test(l.name))) { c.url = u; j = r; store.set('found:' + c.name, u); break; } }
        catch (e) { lastErr = e; }
      }
    }
    if (!j) throw lastErr || new Error('no response');
    if (j.error) throw new Error(j.error.message);
    const layers = j.layers || [];
    const bad = /label|anno|dimension|text|hook|lot.?line|centroid|point/i;
    const L = layers.find(l => /tax.?parcel/i.test(l.name) && !bad.test(l.name)) || layers.find(l => /parcel/i.test(l.name) && !bad.test(l.name));
    if (!L) throw new Error('no parcel layer found (layers: ' + layers.map(l => l.name).slice(0, 8).join(', ') + ')');
    c.layer = L.id;
    // "Parcels" is often a folder (group layer). Searching and line data must use the real polygon layer inside it.
    const infoOf = async id => { try { return await (await fetch(`${c.url}/${id}?f=json`)).json(); } catch { return {}; } };
    let Q = L, info = await infoOf(L.id);
    const kids = id => layers.filter(x => x.parentLayerId === id || (layers.find(y => y.id === id)?.subLayerIds || []).includes(x.id));
    let queue = kids(L.id), guard = 0;
    while ((info.type === 'Group Layer' || (L.subLayerIds || []).length) && queue.length && guard++ < 30) {
      const k = queue.shift();
      if (bad.test(k.name)) continue;
      const ki = await infoOf(k.id);
      if (ki.type === 'Group Layer' || (k.subLayerIds || []).length) { queue.push(...kids(k.id)); continue; }
      if (/Polygon/i.test(ki.geometryType || '')) { Q = k; info = ki; break; }
    }
    c.qlayer = Q.id; c.qname = Q.name;
    c.ownerFields = (info.fields || []).filter(f => /owner|own_?n(a)?me|^own\d?$/i.test(f.name) && !/type|class|code|cd$|occ|flag/i.test(f.name) && /String/i.test(f.type)).map(f => f.name);
    // Prefer bare shapes (we draw clean yellow lines, no labels); fall back to the county's image.
    const [tx, ty] = c.test;
    const q = new URLSearchParams({where:'1=1', geometry:`${tx},${ty},${tx + 0.001},${ty + 0.001}`, geometryType:'esriGeometryEnvelope', inSR:'4326', outFields:'*', outSR:'4326'});
    const q2 = new URLSearchParams(q); q2.set('geometry', JSON.stringify({xmin:tx, ymin:ty, xmax:tx + 0.001, ymax:ty + 0.001, spatialReference:{wkid:4326}}));
    const layerUrl = `${c.url}/${Q.id}`;
    try {
      try { await arcQuery(layerUrl, q); } catch { await arcQuery(layerUrl, q2); }
      c.mode = 'query'; c.L = L; c.j = j; c.i = i; c.fails = 0; c.status = `connected (“${Q.name}”)`; loadArcParcels();
    } catch (qe) { await countyRaster(c, i, L, j, qe.message + ` [layer ${Q.id} “${Q.name}”]`); }
  } catch (e) { c.status = 'not reachable: ' + e.message; }
  renderStatus();
}
// Query an ArcGIS layer as GeoJSON; older servers only speak Esri JSON, so convert that ourselves.
const fmtOf = {};
async function arcQuery(u, params, signal) {
  const get = async f => { params.set('f', f); const j = await (await fetch(`${u}/query?${params}`, {signal})).json(); if (j.error) throw new Error(j.error.message); return j; };
  if (fmtOf[u] !== 'json') {
    try { const j = await get('geojson'); if (j.type === 'FeatureCollection') { fmtOf[u] = 'geojson'; return j.features || []; } }
    catch (e) { if (e.name === 'AbortError' || fmtOf[u] === 'geojson') throw e; }
  }
  const j = await get('json');
  if (!Array.isArray(j.features)) throw new Error('unexpected reply');
  const c0 = j.features[0]?.geometry?.rings?.[0]?.[0];
  if (c0 && (Math.abs(c0[0]) > 180 || Math.abs(c0[1]) > 90)) throw new Error('server ignored lat/lon request');
  fmtOf[u] = 'json';
  return j.features.map(f => ({type:'Feature', properties: f.attributes || {}, geometry: f.geometry && f.geometry.rings ? {type:'Polygon', coordinates: f.geometry.rings} : null})).filter(f => f.geometry);
}
let arcCtl;
/* Every county parcel the app loads is kept on the phone, so lines and owners still show
   if a county server goes down or moves (as Saratoga's did in Dec 2026). Grouped in ~2 km squares. */
const SEEN = 'ridgeline-seen-parcels';
const seenTile = (lng, lat) => `${Math.floor(lng * 50)}_${Math.floor(lat * 50)}`;
const firstPt = f => { let c = f.geometry?.coordinates; while (Array.isArray(c?.[0])) c = c[0]; return c; };
const featId = f => { const p = f.properties || {}; return String(p.OBJECTID ?? p.objectid ?? p.PRINT_KEY ?? p.SBL ?? JSON.stringify(firstPt(f))) + '|' + (p.SWIS ?? p.OWNER ?? ''); };
async function rememberParcels(feats) {
  if (!feats.length || !('caches' in window)) return;
  try {
    const cache = await caches.open(SEEN), groups = {};
    const box = f => { let w = 180, so = 90, e = -180, n = -90; const walk = c => { if (typeof c[0] === 'number') { w = Math.min(w, c[0]); e = Math.max(e, c[0]); so = Math.min(so, c[1]); n = Math.max(n, c[1]); } else c.forEach(walk); }; walk(f.geometry.coordinates); return [w, so, e, n]; };
    for (const f0 of feats) { const pt = firstPt(f0); if (!pt) continue; const f = f0.bbox ? f0 : {...f0, bbox: box(f0)}; (groups[seenTile(pt[0], pt[1])] ||= []).push(f); }
    for (const [k, list] of Object.entries(groups)) {
      const key = `https://ridgeline.seen/${k}.json`, old = await cache.match(key);
      const m = new Map(old ? (await old.json()).map(f => [featId(f), f]) : []);
      list.forEach(f => m.set(featId(f), f));
      await cache.put(key, new Response(JSON.stringify([...m.values()]), {headers: {'Content-Type': 'application/json'}}));
    }
  } catch {}
}
async function seenParcels(b) {
  if (!('caches' in window)) return [];
  try {
    const cache = await caches.open(SEEN), out = [];
    for (let x = Math.floor(b.getWest() * 50); x <= Math.floor(b.getEast() * 50); x++)
      for (let y = Math.floor(b.getSouth() * 50); y <= Math.floor(b.getNorth() * 50); y++) {
        const r = await cache.match(`https://ridgeline.seen/${x}_${y}.json`); if (r) out.push(...await r.json());
      }
    return out.filter(f => bboxHit(f, b));
  } catch { return []; }
}
async function loadArcParcels() {
  const qc = COUNTY_SERVICES.filter(c => c.mode === 'query');
  const urls = [parcelUrl(), ...qc.map(c => `${c.url}/${c.qlayer}`)].filter(Boolean);
  if (!urls.length && !savedParcels.length) return;
  if (!prefs.par || map.getZoom() < 14) { map.getSource('arcParcels').setData({type:'FeatureCollection', features:[]}); return; }
  const b = map.getBounds();
  const q = new URLSearchParams({where:'1=1', geometry:[b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].join(','),
    geometryType:'esriGeometryEnvelope', inSR:'4326', spatialRel:'esriSpatialRelIntersects', outFields:'*', outSR:'4326', f:'geojson'});
  arcCtl?.abort(); arcCtl = new AbortController(); const signal = arcCtl.signal;
  if (offline) {
    const have = savedParcels.filter(f => bboxHit(f, b)), seen = await seenParcels(b);
    map.getSource('arcParcels').setData({type:'FeatureCollection', features: have.length ? [...have, ...seen] : seen}); return;
  }
  // Some older county servers ignore the short "x1,y1,x2,y2" box; if one returns nothing, ask again with a full box description.
  const q2 = new URLSearchParams(q);
  q2.set('geometry', JSON.stringify({xmin: b.getWest(), ymin: b.getSouth(), xmax: b.getEast(), ymax: b.getNorth(), spatialReference: {wkid: 4326}}));
  const results = await Promise.allSettled(urls.map(async u => {
    let f = await arcQuery(u, new URLSearchParams(q), signal);
    if (!f.length && u !== parcelUrl()) f = await arcQuery(u, new URLSearchParams(q2), signal);
    return f;
  }));
  if (signal.aborted) return;
  const off = parcelUrl() ? 1 : 0;
  qc.forEach((c, k) => {
    const r = results[off + k];
    if (r.status === 'fulfilled') { c.fails = 0; c.lastCount = r.value.length; if (r.value.length) c.okOnce = true; c.status = `connected, clean lines (${r.value.length} parcels in view)`; }
    // once clean lines have worked, a weak-signal failure must not switch to the numbered county images
    else if (r.reason.name !== 'AbortError' && !c.okOnce && ++c.fails >= 2) countyRaster(c, c.i, c.L, c.j, r.reason.message);
    else c.status = 'connected, last load failed: ' + r.reason.message;
  });
  renderStatus();
  if (parcelUrl()) { const r0 = results[0]; nysStatus = r0.status === 'fulfilled' ? `connected (${r0.value.length} parcels here)` : 'not reachable: ' + r0.reason.message; renderStatus(); }
  let feats = results.flatMap(r => r.status === 'fulfilled' ? r.value : []);
  const countyFeats = results.slice(off).flatMap(r => r.status === 'fulfilled' ? r.value : []);
  rememberParcels(countyFeats);
  // a county server failed: fill in from the copy kept on the phone
  if (results.slice(off).some(r => r.status === 'rejected' && r.reason.name !== 'AbortError') || qc.length < COUNTY_SERVICES.length) {
    const ids = new Set(feats.map(featId)), seen = (await seenParcels(b)).filter(f => !ids.has(featId(f)));
    if (signal.aborted) return;
    feats = feats.concat(seen);
  }
  if (!feats.length && savedParcels.length) feats = savedParcels.filter(f => bboxHit(f, b));
  if (!feats.length && results.some(r => r.status === 'rejected' && r.reason.name !== 'AbortError')) return; // keep what's showing
  map.getSource('arcParcels').setData({type:'FeatureCollection', features: feats});
  const err = results.find((r, i) => r.status === 'rejected' && urls[i] === parcelUrl() && r.reason.name !== 'AbortError');
  if (err && pcfg.src !== 'nys') toast('Parcel layer error: ' + err.reason.message);
  // state service down at this address? try the next copy on the next map move
  if (err && pcfg.src === 'nys') { nysIdx = (nysIdx + 1) % NYS_PARCEL_LAYERS.length; store.set('nysIdx', nysIdx); }
}
map.on('moveend', loadArcParcels);

/* ---------- reading attributes ---------- */
const pick = (props, ...patterns) => {
  const keys = Object.keys(props || {});
  for (const p of patterns) { const k = keys.find(k => p.test(k) && props[k] != null && String(props[k]).trim() !== ''); if (k) return props[k]; }
  return '';
};
function ownerOf(p) {
  const of = ownerField();
  if (of && p[of]) return p[of];
  return pick(p, /^owner$/i, /^own(er)?_?name1?$/i, /owner.?name/i, /^owner1$/i, /^own/i, /_own/i, /owner/i, /^name$/i);
}
function ringArea(ring) { // m², equirectangular approx — fine at parcel scale
  const R = 6378137, lat0 = ring[0][1] * Math.PI / 180; let a = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i], [x2, y2] = ring[i + 1];
    a += (x1 * Math.cos(lat0)) * y2 - (x2 * Math.cos(lat0)) * y1;
  }
  return Math.abs(a / 2) * (Math.PI / 180) ** 2 * R * R;
}
function acresOf(geom) {
  if (!geom) return null;
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
  const m2 = polys.reduce((s, p) => s + ringArea(p[0]) - p.slice(1).reduce((h, r) => h + ringArea(r), 0), 0);
  return m2 ? m2 / 4046.86 : null;
}
const esriToGeo = g => g && g.rings ? {type:'Polygon', coordinates:g.rings} : null;

/* ---------- elevation & GPS helpers ---------- */
const tileCache = new Map();
async function elevationAt(ll) {
  if (map.getTerrain()) { const e = map.queryTerrainElevation(ll); if (e != null) return e / prefs.ex; }
  const z = 14, n = 2 ** z, lat = ll.lat * Math.PI / 180;
  const fx = (ll.lng + 180) / 360 * n, fy = (1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2 * n;
  const key = `${Math.floor(fx)}/${Math.floor(fy)}`;
  let ctx = tileCache.get(key);
  if (!ctx) {
    const img = new Image(); img.crossOrigin = 'anonymous';
    img.src = TERRARIUM.replace('{z}', z).replace('{x}', Math.floor(fx)).replace('{y}', Math.floor(fy));
    await img.decode();
    const c = document.createElement('canvas'); c.width = c.height = 256;
    ctx = c.getContext('2d', {willReadFrequently: true}); ctx.drawImage(img, 0, 0); tileCache.set(key, ctx);
  }
  const [r, g, b] = ctx.getImageData(Math.floor((fx % 1) * 256), Math.floor((fy % 1) * 256), 1, 1).data;
  return r * 256 + g + b / 256 - 32768;
}
let me = null, meMarker = null;
function distBearing(a, b) {
  const R = 6371008.8, toR = d => d * Math.PI / 180;
  const dLat = toR(b.lat - a.lat), dLng = toR(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(dLng / 2) ** 2;
  const d = 2 * R * Math.asin(Math.sqrt(h));
  const y = Math.sin(dLng) * Math.cos(toR(b.lat)), x = Math.cos(toR(a.lat)) * Math.sin(toR(b.lat)) - Math.sin(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.cos(dLng);
  const brg = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  const dirs = ['N','NE','E','SE','S','SW','W','NW'];
  const yd = d * 1.09361;
  return `${yd < 1760 ? Math.round(yd) + ' yd' : (d / 1609.34).toFixed(2) + ' mi'} ${dirs[Math.round(brg / 45) % 8]} (${Math.round(brg)}°)`;
}
/* ---------- my location: always-on arrow ---------- */
let myHeading = null, compassHeading = null, gpsHeading = null, locWatch = null, accFix = null;
function meEl() {
  const el = document.createElement('div'); el.className = 'me2';
  el.innerHTML = '<svg class="arrow" viewBox="0 0 40 40"><path d="M20 4 31 33 20 27 9 33Z"/></svg><span class="dot"></span>';
  return el;
}
function updateMe(pos) {
  const c = pos.coords;
  me = {lng: c.longitude, lat: c.latitude}; accFix = c.accuracy;
  if (!meMarker) meMarker = new maplibregl.Marker({element: meEl(), rotationAlignment: 'map', pitchAlignment: 'map'}).setLngLat(me).addTo(map);
  meMarker.setLngLat(me);
  checkWmu();
  // moving: GPS direction of travel; standing still: phone compass
  gpsHeading = (c.heading != null && !isNaN(c.heading) && (c.speed || 0) > 0.7) ? c.heading : null;
  setHeading();
  const ring = [];
  for (let a = 0; a <= 360; a += 15) ring.push(dest(me.lng, me.lat, a, Math.min(c.accuracy || 0, 500)));
  map.getSource('acc')?.setData({type:'Feature', properties:{}, geometry:{type:'Polygon', coordinates:[ring]}});
  partyTick();
}
function setHeading() {
  myHeading = gpsHeading ?? compassHeading;
  if (!meMarker) return;
  const el = meMarker.getElement();
  el.classList.toggle('has-heading', myHeading != null);
  if (myHeading != null) meMarker.setRotation(myHeading);
}
function startLocation() {
  if (!navigator.geolocation || locWatch != null) return;
  locWatch = navigator.geolocation.watchPosition(updateMe, err => {
    if (err.code === 1) { toast('Location is off. Allow location for this app to see where you are.'); navigator.geolocation.clearWatch(locWatch); locWatch = null; }
  }, {enableHighAccuracy: true, maximumAge: 2000});
}
let lastCompass = 0;
function onOrient(e) {
  let h = e.webkitCompassHeading != null ? e.webkitCompassHeading : (e.absolute && e.alpha != null ? 360 - e.alpha : null);
  if (h == null || isNaN(h)) return;
  const so = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
  compassHeading = (h + so + 360) % 360;
  const now = Date.now(); if (now - lastCompass > 120) { lastCompass = now; setHeading(); }
}
let compassOn = false;
async function startCompass() {
  if (compassOn) return;
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      if (await DeviceOrientationEvent.requestPermission() !== 'granted') return;   // iPhone: needs a tap
    }
    window.addEventListener('deviceorientationabsolute', onOrient, true);
    window.addEventListener('deviceorientation', onOrient, true);
    compassOn = true;
  } catch {}
}
$('btnLocate').onclick = () => {
  if (!navigator.geolocation) return toast('GPS not available in this browser');
  store.set('compassAsked', true); startCompass(); startLocation();
  if (me) map.flyTo({center: me, zoom: Math.max(map.getZoom(), 15)});
  else {
    toast('Finding you…');
    navigator.geolocation.getCurrentPosition(p => { updateMe(p); map.flyTo({center: me, zoom: Math.max(map.getZoom(), 15)}); }, () => {}, {enableHighAccuracy: true, timeout: 15000});
  }
};

/* ---------- county owner lookups (counties not in the free NYS layer) ---------- */
const COUNTY_LINKS = {
  'saratoga county': [
    ['Saratoga parcel map', 'https://spatial.vhb.com/SaratogaMapViewer'],
    ['Saratoga property records', 'https://saratoga.sdgnys.com']],
  'washington county': [
    ['Washington parcel map', 'https://gis.washingtoncountyny.gov/'],
    ['Washington property records', 'https://imo.washingtoncountyny.gov']]
};
async function placeOf(ll) {
  try {
    const r = await (await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&zoom=14&lat=${ll.lat}&lon=${ll.lng}`)).json();
    const a = r.address || {};
    return {county: a.county || '', town: a.town || a.village || a.hamlet || a.city || a.municipality || '', state: a.state || ''};
  } catch { return {county:'', town:'', state:''}; }
}

/* ---------- tap the land: who owns it? ---------- */
// Who owns it, from the county tax roll: state forest / DEC land (huntable), other state land, other government, or private.
// Same rules as tools/build_stateparcels.py.
const ST_OWN = /state of n(ew )?y|new york state|people of (the )?state|\bny state|^n\.? ?y\.? ?s\b|encon|dept of env|environmental cons/i;
const ST_NOT = /electric|\bgas\b|thru?way|thurway|\bdot\b|dept of trans|canal|retardation|mental|nysarc|\budc\b|correction|power auth|dormitory|univ|suny/i;
const ST_DEC = /encon|\bdec\b|dept of env|environmental cons/i;
const GOV_OWN = /\b(usa|united states|national park|county of|town of|village of|city of)\b|\bcounty\b/i;
function landKind(p) {
  const own = String(ownerOf(p) || '').trim(), code = String(pick(p, /prp_?cls_?code/i, /prop_?class_?code/i, /^prop_?class$/i) || '').slice(0, 3);
  const state = ST_OWN.test(own);
  if (/^9(3[0-2]|4[01])$/.test(code) && !(GOV_OWN.test(own) && !state)) return 'forest';
  if (code === '942') return 'county';
  if (state && /electric|\bgas\b/i.test(own)) return 'private';
  if (state && !ST_NOT.test(own)) {
    const zip = String(pick(p, /mail_?zip/i) || ''), mail = String(pick(p, /mail_?1?_?addr/i) || '');
    const dec = ST_DEC.test(own) || /^1223[23]/.test(zip) || /625\s+broadway|50\s+wolf/i.test(mail);
    if (dec && /^(3|9|120)/.test(code)) return 'dec';
    return 'state';
  }
  if (state) return 'state';
  if (GOV_OWN.test(own)) return 'gov';
  return 'private';
}
function landTag(p) {
  const k = landKind(p);
  if (k === 'forest') return `<span class="tag pubhunt">Public hunting land · State forest</span>` + huntLine('ok');
  if (k === 'dec') return `<span class="tag pubhunt">Public hunting land · NYS DEC</span>` +
    '<p class="huntok">🦌 <b>DEC state land.</b> The tax roll shows the Department of Environmental Conservation owns it. DEC land like this is open to hunting during open seasons unless signs say otherwise. Look for yellow DEC boundary signs and follow posted rules.</p>';
  if (k === 'county') return `<span class="tag pubcheck">County forest</span>` +
    '<p class="huntcheck">⚠️ <b>County reforestation land.</b> Many county forests allow hunting, some need a permit. Check with the county first.</p>';
  if (k === 'state') return `<span class="tag pubcheck">State land</span>` +
    '<p class="huntcheck">⚠️ <b>Owned by New York State</b>, but not marked as DEC hunting land in the tax roll. It may be a road, canal, park or other state property. Only hunt it if you see DEC signs or the DEC page says it is open.</p>';
  if (k === 'gov') return `<span class="tag pubcheck">Government land</span>` +
    '<p class="note">Owned by a town, county or federal agency. Hunting is not allowed unless that owner says so.</p>';
  return `<span class="tag priv">Private parcel</span>`;
}
function parcelHtml(p, ac) {
  return landTag(p) + kv([
    ['Owner', ownerOf(p) || 'Not in this dataset'],
    ['Mailing', [pick(p, /mail_?addr/i, /mailadd/i), pick(p, /mail_?city/i), pick(p, /mail_?state/i)].filter(Boolean).join(', ')],
    ['Site address', pick(p, /^parcel_?addr/i, /^address$/i, /site_?addr/i, /situs/i, /^loc(ation)?$/i, /headline/i)],
    ['Town', [pick(p, /citytown_?name/i, /^muni/i), pick(p, /county_?name/i)].filter(Boolean).join(', ')],
    ['Acres', ac && (+ac).toFixed ? (+ac).toFixed(1) : ac],
    ['Land use', pick(p, /prop_?class/i, /land_?use/i, /usedesc/i)],
    ['Parcel ID', pick(p, /^print_?key$/i, /swis_?sbl/i, /^parcelnumb$/i, /parcel_?id/i, /^pin$/i, /apn/i, /sbl/i)]
  ]);
}
const acresFor = (p, geom) => pick(p, /^ll_gisacre$/i, /gis_?acre/i, /deeded_?acre/i, /acre/i) || (acresOf(geom)?.toFixed(1) ?? '');
const kv = rows => '<dl class="kv">' + rows.filter(r => r[1] !== '' && r[1] != null).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('') + '</dl>';
const setHi = geom => map.getSource('hi').setData(geom ? {type:'Feature', geometry:geom, properties:{}} : {type:'FeatureCollection', features:[]});
function showInfo(html) { $('info').hidden = false; $('infoBody').innerHTML = html; }
$('infoClose').onclick = () => { $('info').hidden = true; setHi(null); };

/* ---------- landowner permission ---------- */
// Kept on the phone with the property outline, so the colors and details work with no service.
const PERM = {
  granted: {label: 'Permission granted', short: 'Granted', color: '#2fd36b'},
  asked: {label: 'Asked, waiting to hear', short: 'Asked', color: '#ffd23f'},
  denied: {label: 'Permission denied', short: 'Denied', color: '#ff4d4d'},
  expired: {label: 'Permission expired', short: 'Expired', color: '#9aa0a6'}
};
let perms = store.get('perms', []);
const parcelIdOf = p => pick(p, /^print_?key$/i, /swis_?sbl/i, /^parcelnumb$/i, /parcel_?id/i, /^pin$/i, /apn/i, /sbl/i);
const permKey = (p, geom) => { const id = parcelIdOf(p); if (id) return (pick(p, /^swis$/i) || '') + '|' + id; const pt = firstPt({geometry: geom}); return pt ? 'pt|' + pt.map(n => (+n).toFixed(5)).join(',') : ''; };
const bboxHitG = (a, b) => { if (!a || !b) return false; const [[aw, as], [ae, an]] = bboxOf(a), [[bw, bs], [be, bn]] = bboxOf(b); return aw < be && ae > bw && as < bn && an > bs; };
// same parcel: same key, or (if a source labels it a little differently) same parcel ID at the same spot
const permFor = (p, geom) => {
  const k = permKey(p, geom); if (!k) return null;
  const hit = perms.find(x => x.key === k); if (hit) return hit;
  const id = String(parcelIdOf(p) || '').replace(/\s/g, '');
  return id ? perms.find(x => String(x.parcelId || '').replace(/\s/g, '') === id && bboxHitG(x.geom, geom)) || null : null;
};
const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const permDays = d => Math.round((new Date(d + 'T12:00') - new Date(isoToday() + 'T12:00')) / 864e5);
const permState = pm => pm.status === 'granted' && pm.expires && pm.expires < isoToday() ? 'expired' : pm.status;
const niceDate = d => new Date(d + 'T12:00').toLocaleDateString([], {month: 'short', day: 'numeric', year: 'numeric'});
function expiryText(pm) {
  if (!pm.expires || pm.status !== 'granted') return '';
  const n = permDays(pm.expires);
  return n < 0 ? `expired ${niceDate(pm.expires)}` : n === 0 ? 'expires today' : `good until ${niceDate(pm.expires)}${n <= 30 ? ` (${n} day${n === 1 ? '' : 's'} left)` : ''}`;
}
function drawPerms() {
  const src = map.getSource('perms'); if (!src) return;
  const fc = {type: 'FeatureCollection', features: perms.filter(pm => pm.geom).map(pm => {
    const st = permState(pm);
    return {type: 'Feature', geometry: pm.geom, properties: {color: PERM[st].color, label: PERM[st].short + (pm.owner ? '\n' + pm.owner : '')}};
  })};
  src.setData(fc);
  // MapLibre 4.7 sometimes skips drawing the first change until the map moves; sending it again shows it right away
  setTimeout(() => src.setData(fc), 400);
}
function savePerms() { store.set('perms', perms); drawPerms(); if (!panels.list.hidden) renderList(); }
function inRing(pt, ring) { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c; } return c; }
function inGeom(pt, g) {
  const polys = g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : [];
  return polys.some(poly => inRing(pt, poly[0]) && !poly.slice(1).some(h => inRing(pt, h)));
}
const permAt = ll => perms.find(pm => pm.geom && inGeom([ll.lng, ll.lat], pm.geom));
const telOf = ph => 'tel:' + ph.replace(/[^\d+]/g, '');
// the block under a property's details: what you have saved, and a button to add or change it
function permBlock(parcel) {
  const pm = permFor(parcel.props, parcel.geom);
  if (!pm) return `<div class="btnrow"><button type="button" id="permBtn">Track permission</button></div>`;
  const st = permState(pm), exp = expiryText(pm);
  return `<div class="permbox" style="border-color:${PERM[st].color}"><b style="color:${PERM[st].color}">● ${esc(PERM[st].label)}</b>${exp ? `<small>${esc(exp)}</small>` : ''}` +
    kv([['Contact', pm.who], ['Phone', pm.phone], ['Notes', pm.notes]]) +
    `<div class="btnrow">${pm.phone ? `<a class="linkbtn" href="${esc(telOf(pm.phone))}">Call</a>` : ''}<button type="button" id="permBtn">Edit permission</button></div></div>`;
}
function wirePerm(parcel, ll) { const b = $('permBtn'); if (b) b.onclick = () => editPerm(parcel, ll); }
// the full outline: a tapped parcel only has the part drawn on screen, so ask the server for the whole thing
async function fullGeom(parcel, ll) {
  if (parcel.full || !ll || offline) return parcel.geom;
  const q = new URLSearchParams({geometry: `${ll.lng},${ll.lat}`, geometryType: 'esriGeometryPoint', inSR: '4326', spatialRel: 'esriSpatialRelIntersects', outFields: '*', outSR: '4326'});
  for (const u of [...countyUrls(), parcelUrl()].filter(Boolean)) {
    try { const f = (await arcQuery(u, new URLSearchParams(q)))[0]; if (f?.geometry && permKey(f.properties, f.geometry) === permKey(parcel.props, parcel.geom)) return f.geometry; } catch {}
  }
  return parcel.geom;
}
function editPerm(parcel, ll) {
  const pm = permFor(parcel.props, parcel.geom), owner = ownerOf(parcel.props) || pm?.owner || 'This property';
  const st = pm?.status || 'granted';
  showInfo(`<span class="tag priv">Landowner permission</span><h2>${esc(owner)}</h2>
    <form id="permForm" class="permform">
      <div class="seg">${['granted', 'asked', 'denied'].map(k => `<label><input type="radio" name="pmst" value="${k}"${k === st ? ' checked' : ''}><span>${PERM[k].short}</span></label>`).join('')}</div>
      <label>Who gave permission<input type="text" id="pmWho" placeholder="Name" value="${esc(pm?.who || '')}"></label>
      <label>Phone<input type="tel" id="pmPhone" placeholder="(518) 555-0123" value="${esc(pm?.phone || '')}"></label>
      <label id="pmExpL">Good until <small>(leave empty if it does not expire)</small><input type="date" id="pmExp" value="${esc(pm?.expires || '')}"></label>
      <label>Notes<textarea id="pmNotes" rows="3" placeholder="Where to park, which seasons, deer only, call before coming…">${esc(pm?.notes || '')}</textarea></label>
      <div class="btnrow"><button class="primary" type="submit" id="pmSave">Save</button><button type="button" id="pmCancel">Cancel</button>${pm ? '<button type="button" class="danger" id="pmDel">Remove</button>' : ''}</div>
    </form>`);
  const syncExp = () => { $('pmExpL').hidden = document.querySelector('input[name=pmst]:checked').value !== 'granted'; };
  document.querySelectorAll('input[name=pmst]').forEach(r => r.onchange = syncExp); syncExp();
  $('pmCancel').onclick = () => { $('info').hidden = true; setHi(null); };
  if (pm) $('pmDel').onclick = e => {
    const b = e.currentTarget;
    if (b.dataset.armed) { perms = perms.filter(x => x !== pm); savePerms(); $('info').hidden = true; setHi(null); return toast('Permission removed'); }
    b.dataset.armed = '1'; b.textContent = 'Tap again to remove'; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = 'Remove'; } }, 3000);
  };
  $('permForm').onsubmit = async e => {
    e.preventDefault();
    const status = document.querySelector('input[name=pmst]:checked').value;
    const rec = pm || {id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), key: permKey(parcel.props, parcel.geom), created: Date.now()};
    Object.assign(rec, {status, who: $('pmWho').value.trim(), phone: $('pmPhone').value.trim(), expires: status === 'granted' ? $('pmExp').value : '', notes: $('pmNotes').value.trim(),
      owner: ownerOf(parcel.props) || rec.owner || '', parcelId: parcelIdOf(parcel.props) || '', acres: acresFor(parcel.props, parcel.geom), props: parcel.props, updated: Date.now()});
    $('pmSave').disabled = true; $('pmSave').textContent = 'Saving…';
    rec.geom = await fullGeom(parcel, ll);
    if (!pm) perms.push(rec);
    savePerms(); $('info').hidden = true; setHi(null);
    toast(`Saved: ${PERM[permState(rec)].short}${rec.owner ? ' · ' + rec.owner : ''}`);
  };
}
// a reminder once a day when a permission runs out within two weeks (or just ran out)
function permReminder() {
  if (store.get('permNag', '') === isoToday()) return;
  const soon = perms.filter(pm => pm.status === 'granted' && pm.expires && permDays(pm.expires) <= 14 && permDays(pm.expires) >= -7)
    .sort((a, b) => a.expires.localeCompare(b.expires));
  if (!soon.length) return;
  store.set('permNag', isoToday());
  const pm = soon[0], n = permDays(pm.expires);
  setTimeout(() => toast(`Permission for ${pm.owner || 'a property'} ${n < 0 ? 'has expired' : n === 0 ? 'expires today' : `expires in ${n} day${n === 1 ? '' : 's'}`}${soon.length > 1 ? ` (+${soon.length - 1} more)` : ''}`), 3500);
}
function renderPerms() {
  const show = mode !== 'fish' && perms.length > 0;
  $('permHead').hidden = $('permList').hidden = !show; if (!show) return;
  const order = {granted: 0, expired: 1, asked: 2, denied: 3};
  const list = perms.slice().sort((a, b) => order[permState(a)] - order[permState(b)] || (a.owner || '').localeCompare(b.owner || ''));
  $('permList').innerHTML = list.map(pm => {
    const st = permState(pm), bits = [PERM[st].short, expiryText(pm), pm.acres ? (+pm.acres).toFixed(1) + ' ac' : '', pm.who].filter(Boolean);
    return `<li data-perm="${esc(pm.id)}"><span class="permdot" style="background:${PERM[st].color}"></span><span class="grow"><b>${esc(pm.owner || 'Property')}</b><small>${esc(bits.join(' · '))}</small></span>` +
      (pm.phone ? `<a class="linkbtn" href="${esc(telOf(pm.phone))}">Call</a>` : '') + `</li>`;
  }).join('');
}
$('permList').onclick = e => {
  if (e.target.closest('a')) return;
  const li = e.target.closest('li[data-perm]'); if (!li) return;
  const pm = perms.find(x => x.id === li.dataset.perm); if (!pm?.geom) return;
  if (matchMedia('(max-width:600px)').matches) panels.list.hidden = true;
  openParcel({props: pm.props || {OWNER: pm.owner}, geom: pm.geom, src: 'your permission list'});
};
/* ---------- huntable public land icons (NYS DEC state land) ---------- */
// One icon inside each DEC property: green where hunting is allowed (State Forests, WMAs, Forest Preserve),
// amber where the rules vary (Unique Areas, Multiple Use Areas...). Points seen once are kept for no service.
const PUB_OK = /state forest|wildlife management|\bwma\b|forest preserve|wild forest|wilderness|primitive|canoe area|reforestation|game farm area/i;
const PUB_CHECK = /unique area|multiple use|nature and historic|state park|recreation area|historic site/i;
const PUB_NO = /hatchery|campground|day use|environmental (education|center)|tree nursery|nursery|office|headquarter|fire tower site|boat launch|fishing access site|easement/i;
function huntClass(a) {
  const txt = Object.values(a || {}).filter(v => typeof v === 'string').join(' ');
  if (PUB_NO.test(txt) && !PUB_OK.test(txt)) return null;
  return PUB_OK.test(txt) ? 'ok' : PUB_CHECK.test(txt) ? 'check' : 'check';
}
const huntLine = k => k === 'ok'
  ? '<p class="huntok">🦌 <b>Hunting allowed</b> on this state land during open seasons. Follow DEC rules for this property (posted signs, tree-stand and blind rules, any closed areas).</p>'
  : k === 'check' ? '<p class="huntcheck">⚠️ <b>Check the rules before hunting.</b> Hunting is allowed on some of these areas and not others. Look for posted signs or the DEC page for this property.</p>' : '';
// a point inside the polygon (the middle of its bounding box when that falls inside, else the middle of the widest crossing)
function labelPt(g) {
  const polys = g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : [];
  if (!polys.length) return null;
  const area = r => Math.abs(r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0));
  const poly = polys.reduce((a, b) => area(b[0]) > area(a[0]) ? b : a);
  let w = 180, e = -180, s = 90, n = -90;
  for (const [x, y] of poly[0]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  const mid = [(w + e) / 2, (s + n) / 2], one = {type: 'Polygon', coordinates: poly};
  if (inGeom(mid, one)) return mid;
  for (const f of [0.5, 0.35, 0.65, 0.2, 0.8]) {
    const y = s + (n - s) * f, xs = [];
    for (const ring of poly) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [x1, y1] = ring[i], [x2, y2] = ring[j];
      if ((y1 > y) !== (y2 > y)) xs.push(x1 + (y - y1) * (x2 - x1) / (y2 - y1));
    }
    xs.sort((a, b) => a - b);
    let best = null; for (let i = 0; i + 1 < xs.length; i += 2) if (!best || xs[i + 1] - xs[i] > best[1] - best[0]) best = [xs[i], xs[i + 1]];
    if (best) return [(best[0] + best[1]) / 2, y];
  }
  return poly[0][0];
}
const pubStore = store.get('pubHunt', {cells: {}, pts: []});
const PUB_CELL = 0.25;   // degrees; each square is asked for once a month
let pubBusy = false;
function addPubIcons() {
  const icon = (id, bg) => {
    if (map.hasImage(id)) return;
    const S = 60, cv = document.createElement('canvas'); cv.width = cv.height = S; const g = cv.getContext('2d');
    g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 3, 0, 7); g.fillStyle = '#ffd23f'; g.fill(); g.lineWidth = 4; g.strokeStyle = '#1c2a12'; g.stroke();
    g.save(); g.translate(4, 4); g.fillStyle = '#1c2a12'; g.beginPath();
    if (bg === 'tree') {   // a pine tree: hunting allowed
      g.moveTo(26, 9); g.lineTo(36, 22); g.lineTo(31, 22); g.lineTo(39, 33); g.lineTo(13, 33); g.lineTo(21, 22); g.lineTo(16, 22); g.closePath(); g.fill();
      g.fillRect(23.5, 33, 5, 8);
    } else { g.fillRect(23, 10, 6, 21); g.arc(26, 38, 3.6, 0, 7); g.fill(); }   // "!": check the rules
    g.restore();
    map.addImage(id, g.getImageData(0, 0, S, S), {pixelRatio: 2});
  };
  icon('ph-ok', 'tree'); icon('ph-check', 'bang');
}
// DEC parking areas at state land, built into the app (data/publand.json from tools/build_publand.py): always there, even with no service
function loadPubLots() {
  return pubLotsP ||= Promise.all(['publand.json', 'stateparcels.json', 'stateland.geojson'].map(f => fetch(`data/${f}?v=${APP_VERSION}`).then(r => r.json()).catch(() => null)))
    .then(([a, b, c]) => {
      pubLots = a || []; pubParcels = b || []; stateLand = c?.features || [];
      if (c) { const src = map.getSource('stateLand'); src?.setData(c); setTimeout(() => src?.setData(c), 400); }
      if (!a) throw 0; drawPub(); renderStatus();
    })
    .catch(() => { pubLotsP = null; });
}
function drawPub() {
  const src = map.getSource('pubHunt'); if (!src) return;
  const fc = {type: 'FeatureCollection', features: [
    ...(pubLots || []).map(p => ({type: 'Feature', geometry: {type: 'Point', coordinates: p.c}, properties: {k: p.k, n: p.n, t: 'lot', h: p.h ? 1 : 0}})),
    ...(pubParcels || []).map(p => ({type: 'Feature', geometry: {type: 'Point', coordinates: p.c}, properties: {k: p.k, n: p.n, t: 'parcel', a: p.a || 0}})),
    ...pubStore.pts.map(p => ({type: 'Feature', geometry: {type: 'Point', coordinates: p.c}, properties: {k: p.k, n: p.n, t: 'land'}}))]};
  src.setData(fc); setTimeout(() => src.setData(fc), 400);   // MapLibre 4.7 can skip the first change until the map moves
}
async function loadPub() {
  if (pubBusy || offline || mode === 'fish' || !prefs.hpub || map.getZoom() < 9) return;
  const b = map.getBounds(), now = Date.now(), cells = [];
  for (let x = Math.floor(b.getWest() / PUB_CELL); x <= Math.floor(b.getEast() / PUB_CELL); x++)
    for (let y = Math.floor(b.getSouth() / PUB_CELL); y <= Math.floor(b.getNorth() / PUB_CELL); y++) {
      const key = x + '_' + y; if (!(now - (pubStore.cells[key] || 0) < 30 * 864e5)) cells.push([key, x, y]);
    }
  if (!cells.length) return;
  pubBusy = true;
  try {
    for (const [key, x, y] of cells.slice(0, 6)) {
      const q = new URLSearchParams({where: '1=1', geometry: JSON.stringify({xmin: x * PUB_CELL, ymin: y * PUB_CELL, xmax: (x + 1) * PUB_CELL, ymax: (y + 1) * PUB_CELL, spatialReference: {wkid: 4326}}),
        geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects', outFields: '*', outSR: '4326', returnGeometry: 'true', maxAllowableOffset: '0.0004'});
      let feats; try { feats = await arcQuery(`${NYS_DEC}/2`, q); } catch (err) { pubStatus = `couldn't reach DEC (${String(err?.message || err).slice(0, 60)})`; renderStatus(); continue; }   // try this square again next time
      for (const f of feats) {
        const k = huntClass(f.properties), c = k && labelPt(f.geometry); if (!c) continue;
        const a = f.properties || {}, n = pick(a, /facility/i, /^name$/i, /unit_?name/i, /name/i) || 'State land';
        const pt = {n: String(n), k, c: [+c[0].toFixed(5), +c[1].toFixed(5)]};
        if (!pubStore.pts.some(p => p.n === pt.n && Math.abs(p.c[0] - pt.c[0]) < 1e-4 && Math.abs(p.c[1] - pt.c[1]) < 1e-4)) pubStore.pts.push(pt);
      }
      pubStore.cells[key] = now;
    }
    if (pubStore.pts.length > 4000) pubStore.pts.splice(0, pubStore.pts.length - 4000);
    if (!/couldn't/.test(pubStatus) || Object.keys(pubStore.cells).length) pubStatus = `working · ${pubStore.pts.length} state lands seen`;
    store.set('pubHunt', pubStore); drawPub(); renderStatus();
  } finally { pubBusy = false; }
}
let pubTimer; map.on('moveend', () => { clearTimeout(pubTimer); pubTimer = setTimeout(loadPub, 600); });
async function identify(e) {
  const ll = e.lngLat, parts = [];
  const placeP = placeOf(ll);
  const head = `<h2>${fmt(ll.lat, ll.lng)}</h2>`;
  showInfo(head + '<p class="note">Looking up land ownership…</p>');
  let hiGeom = null;

  // private parcel
  const rendered = map.queryRenderedFeatures(e.point, {layers: ['rg-fill','arc-fill'].filter(l => map.getLayer(l))});
  let parcel = rendered[0] ? {props: rendered[0].properties, geom: rendered[0].geometry} : null;
  if (!parcel) {
    const q = new URLSearchParams({geometry:`${ll.lng},${ll.lat}`, geometryType:'esriGeometryPoint', inSR:'4326', spatialRel:'esriSpatialRelIntersects', outFields:'*', outSR:'4326', f:'geojson'});
    for (const u of [parcelUrl(), ...countyUrls()].filter(Boolean)) {
      try {
        const fs = await arcQuery(u, new URLSearchParams(q));
        if (fs[0]) {
          parcel = {props: fs[0].properties, geom: fs[0].geometry, full: true};
          const c = COUNTY_SERVICES.find(c => c.mode === 'query' && u === `${c.url}/${c.qlayer}`);
          if (c && c.lastCount === 0 && !c.okOnce && prefs.par) countyRaster(c, c.i, c.L, c.j, 'lines came back empty');
          break;
        }
      } catch {}
    }
  }
  if (!parcel) {
    for (const c of COUNTY_SERVICES.filter(c => c.mode === 'raster')) {
      try {
        const bb = map.getBounds(), cv = map.getCanvas();
        const q = new URLSearchParams({geometry:`${ll.lng},${ll.lat}`, geometryType:'esriGeometryPoint', sr:'4326', layers:'all:' + c.layer, tolerance:'1',
          mapExtent:[bb.getWest(), bb.getSouth(), bb.getEast(), bb.getNorth()].join(','), imageDisplay:`${cv.clientWidth},${cv.clientHeight},96`, returnGeometry:'true', f:'json'});
        const r = ((await (await fetch(`${c.url}/identify?${q}`)).json()).results || [])[0];
        if (r) { parcel = {props: r.attributes || {}, geom: esriToGeo(r.geometry), full: true}; break; }
      } catch {}
    }
  }
  const pubHit = mode !== 'fish' && map.getLayer('pubhunt-pt') ? map.queryRenderedFeatures([[e.point.x - 14, e.point.y - 14], [e.point.x + 14, e.point.y + 14]], {layers: ['pubhunt-pt']})[0] : null;
  if (pubHit && !(pubHit.properties.t === 'parcel' && parcel)) { const q = pubHit.properties;
    parts.push(`<span class="tag pubhunt">Public hunting land</span><h2>${esc(q.n)}</h2>` + huntLine(q.k) +
      (q.t === 'parcel' ? `<p class="note">From the county tax map${q.a ? ` · about ${Number(q.a).toLocaleString()} acres of state land here` : ''}.</p>` : '') +
      (q.t === 'lot' ? `<p class="note">🅿️ ${q.h ? 'DEC <b>designated hunter parking</b> area' : 'DEC parking area'} for this state land.</p>` : '')); }
  if (!parcel && !pubHit && mode !== 'fish') { const sl = stateLand.find(f => inGeom([ll.lng, ll.lat], f.geometry));   // no service: still say it's state land
    if (sl) parts.push(`<span class="tag pubhunt">Public hunting land</span><h2>${esc(sl.properties.n)}</h2>` + huntLine('ok') +
      `<p class="note">From the county tax map · about ${Number(sl.properties.a).toLocaleString()} acres of state land here.</p>`); }
  if (!parcel) { const pm = permAt(ll); if (pm) parcel = {props: pm.props || {OWNER: pm.owner}, geom: pm.geom, full: true}; }  // saved permission, works with no service
  if (parcel) {
    const p = parcel.props, ac = pick(p, /^ll_gisacre$/i, /gis_?acre/i, /deeded_?acre/i, /acre/i) || (acresOf(parcel.geom)?.toFixed(1) ?? '');
    hiGeom = parcel.geom;
    parts.push(parcelHtml(p, ac) + (mode !== 'fish' ? permBlock(parcel) : ''));
  }

  const b0 = map.getBounds(), c0 = map.getCanvas();
  const idParams = layers => new URLSearchParams({geometry:`${ll.lng},${ll.lat}`, geometryType:'esriGeometryPoint', sr:'4326', layers, tolerance:'1',
    mapExtent:[b0.getWest(), b0.getSouth(), b0.getEast(), b0.getNorth()].join(','), imageDisplay:`${c0.clientWidth},${c0.clientHeight},96`, returnGeometry:'true', f:'json'});
  let decHit = false;

  // NYS DEC state land (State Forests, WMAs, Forest Preserve, Unique Areas)
  if (prefs.dec && map.getZoom() >= 7) {
    try {
      const j = await (await fetch(`${NYS_DEC}/identify?${idParams('all:2')}`)).json();
      const r = (j.results || [])[0];
      if (r) {
        const a = r.attributes || {}; decHit = true;
        if (!hiGeom) hiGeom = esriToGeo(r.geometry);
        parts.push(`<span class="tag pub">NYS DEC state land</span><h2>${esc(pick(a, /facility/i, /^name$/i, /unit_?name/i, /name/i) || r.value || 'DEC land')}</h2>` + kv([
          ['Category', pick(a, /category/i, /^type$/i)],
          ['Class', pick(a, /class/i)],
          ['Region', pick(a, /region/i)],
          ['Acres', (v => v ? Math.round(+v).toLocaleString() : '')(pick(a, /acre/i))]
        ]) + (mode !== 'fish' && huntClass(a) ? huntLine(huntClass(a)) : `<p class="note">Check DEC rules for this property (season dates, permits, tree-stand regulations) before hunting.</p>`));
      }
    } catch {}
  }

  // Fish mode: public fishing rights (DEC bought the right to fish along these banks)
  if (mode === 'fish' && map.getZoom() >= 10) {
    try {
      const q = new URLSearchParams({geometry:`${ll.lng},${ll.lat}`, geometryType:'esriGeometryPoint', inSR:'4326', spatialRel:'esriSpatialRelIntersects',
        distance:'15', units:'esriSRUnit_Meter', outFields:'WATER,AGENCY,COMMENTS', returnGeometry:'true', outSR:'4326', f:'geojson'});
      const f = (await arcQuery(`${FISH_SVC}/2`, q))[0];
      if (f) {
        const a = f.properties || {}; hiGeom = f.geometry || hiGeom;
        parts.unshift(`<span class="tag fish">Public fishing access</span><h2>${esc(a.WATER || 'Stream bank')}</h2>` + kv([['Managed by', a.AGENCY], ['Notes', a.COMMENTS]]) +
          `<p class="note">Anglers may fish along this bank (the pink strip). Stay in the strip and respect the landowner’s property beyond it.</p>`);
      }
    } catch {}
  }

  // public land (PAD-US)
  if (prefs.pub && map.getZoom() >= 6 && !decHit) {
    try {
      const b = map.getBounds(), c = map.getCanvas();
      const q = new URLSearchParams({geometry:`${ll.lng},${ll.lat}`, geometryType:'esriGeometryPoint', sr:'4326', layers:'visible', tolerance:'1',
        mapExtent:[b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].join(','), imageDisplay:`${c.clientWidth},${c.clientHeight},96`, returnGeometry:'true', f:'json'});
      const j = await (await fetch(`${PADUS}/identify?${q}`)).json();
      const seen = new Set();
      for (const r of (j.results || []).slice(0, 3)) {
        const a = r.attributes || {};
        const name = pick(a, /unit_?n(a)?m/i, /unit name/i, /loc_?nm/i, /name/i) || r.value || 'Protected area';
        if (seen.has(name)) continue; seen.add(name);
        if (!hiGeom) hiGeom = esriToGeo(r.geometry);
        parts.push(`<span class="tag pub">Public / protected land</span><h2>${esc(name)}</h2>` + kv([
          ['Managed by', pick(a, /mang_?name/i, /manager name/i, /agency/i)],
          ['Type', pick(a, /mang_?type/i, /manager type/i)],
          ['Designation', pick(a, /d_?des_?tp/i, /^des_?tp$/i, /designation type/i)],
          ['Public access', pick(a, /pub_?access/i, /public access/i)],
          ['Acres', (v => v ? Math.round(+v).toLocaleString() : '')(pick(a, /gis_?acres/i, /acres/i))]
        ]));
      }
    } catch {}
  }
  setHi(hiGeom);
  const place = await placeP;
  const links = COUNTY_LINKS[place.county.toLowerCase()];
  const hasParcel = !!parcel;
  if (links && !hasParcel) parts.push(`<span class="tag priv">Owner lookup</span><p class="note">${esc(place.county)} doesn’t share owner names in New York’s free map data.
    Open the county’s free parcel map, find this spot (copy the coordinates below or search the address), and tap the parcel to see the owner.</p>
    <div class="btnrow">${links.map(([t, u]) => `<a class="linkbtn" href="${u}" target="_blank" rel="noopener">${esc(t)} ↗</a>`).join('')}</div>`);
  if (!parts.length) parts.push(`<p class="note">No parcel or public-land record found here. ${pcfg.src === 'nys'
    ? 'This county may not share owner data with New York State. Turn on <b>Counties with owner data</b> under Layers, or use Regrid / the county’s own GIS layer.'
    : pcfg.src ? '' : 'Choose a parcel source under <b>Layers</b> to see owner names.'}</p>`);

  let extra = [place.town, place.county].filter(Boolean).join(', ');
  try { extra += `${extra ? ' · ' : ''}Elevation ${Math.round((await elevationAt(ll)) * FT).toLocaleString()} ft`; } catch {}
  if (me) extra += `${extra ? ' · ' : ''}${distBearing(me, ll)} from you`;
  showInfo(head + (extra ? `<p class="note">${esc(extra)}</p>` : '') + parts.join('<hr class="sep">') +
    `<div class="btnrow"><button class="primary" id="pinHere">Drop pin here</button><button id="copyLL">Copy coordinates</button></div>`);
  $('pinHere').onclick = () => { $('info').hidden = true; editWaypoint(null, ll); };
  if (parcel) wirePerm(parcel, ll);
  $('copyLL').onclick = () => navigator.clipboard.writeText(fmt(ll.lat, ll.lng)).then(() => toast('Copied'), () => toast(fmt(ll.lat, ll.lng)));
}

/* ---------- wind (Open-Meteo, free, no key) ---------- */
const DIRS = ['N','NE','E','SE','S','SW','W','NW'];
const dirOf = deg => DIRS[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
const wind = {deg: null, dir: '', mph: 0, gust: 0, hours: [], at: 0, where: null};
const isStand = w => ['stand', 'blind'].includes(w.type);
// true = wind is one of the stand's good winds, false = it isn't, null = unknown / not set
const windOk = w => (!isStand(w) || !w.winds?.length || wind.deg == null) ? null : w.winds.includes(wind.dir);
async function fetchWind(force) {
  const c = map.getCenter();
  if (!force && wind.where && Date.now() - wind.at < 10 * 60e3 && distM(wind.where, c) < 8000) return;
  try {
    const q = new URLSearchParams({latitude: c.lat.toFixed(3), longitude: c.lng.toFixed(3), current: 'wind_speed_10m,wind_direction_10m,wind_gusts_10m,temperature_2m',
      hourly: 'wind_speed_10m,wind_direction_10m,wind_gusts_10m', wind_speed_unit: 'mph', temperature_unit: 'fahrenheit', timezone: 'auto', forecast_hours: '48'});
    if (offline) throw new Error('offline');
    const j = await (await fetch(`https://api.open-meteo.com/v1/forecast?${q}`)).json();
    if (!j.current) throw new Error(j.reason || 'no data');
    Object.assign(wind, {deg: j.current.wind_direction_10m, mph: Math.round(j.current.wind_speed_10m), gust: Math.round(j.current.wind_gusts_10m),
      temp: Math.round(j.current.temperature_2m), at: Date.now(), where: {lng: c.lng, lat: c.lat}});
    wind.dir = dirOf(wind.deg);
    wind.all = (j.hourly?.time || []).map((t, k) => ({t, deg: j.hourly.wind_direction_10m[k], mph: Math.round(j.hourly.wind_speed_10m[k]), gust: Math.round(j.hourly.wind_gusts_10m[k])}));
    wind.hours = wind.all.slice(1, 13);
    wind.saved = false;
    if (wind.all.length) store.set('windSaved', {at: wind.at, hours: wind.all}); // keeps the stand planner working with no service
    renderWind(); drawMarkers(); renderList();
  } catch (e) {
    // no service: fall back to the forecast saved with an offline area
    const sv = store.get('windSaved', null), now = Date.now();
    const hrs = (sv?.hours || []).filter(h => new Date(h.t).getTime() > now - 3600e3);
    if (hrs.length) {
      const h0 = hrs[0];
      Object.assign(wind, {deg: h0.deg, dir: dirOf(h0.deg), mph: h0.mph, gust: h0.gust, temp: null, at: sv.at, saved: true, hours: hrs.slice(1, 13), all: hrs});
      renderWind(); drawMarkers(); renderList();
    } else $('windTxt').textContent = 'Wind unavailable';
  }
}
function distM(a, b) { const R = 6371e3, r = Math.PI / 180, x = (b.lng - a.lng) * r * Math.cos((a.lat + b.lat) / 2 * r), y = (b.lat - a.lat) * r; return Math.hypot(x, y) * R; }
const arrow = (deg, size = 22) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" style="transform:rotate(${(deg + 180) % 360}deg)"><path d="M12 2l6 18-6-4-6 4z" fill="currentColor"/></svg>`;
function renderWind() {
  if (wind.deg == null) return;
  $('windArrow').style.transform = `rotate(${(wind.deg + 180 - map.getBearing()) % 360}deg)`;
  $('windTxt').textContent = `${wind.dir} ${wind.mph} mph${wind.saved ? ' (saved)' : ''}`;
  $('windNow').innerHTML = `<div class="wbig"><span class="warr">${arrow(wind.deg, 54)}</span><div><b>${esc(wind.dir)} ${wind.mph} mph</b><small>from ${Math.round(wind.deg)}° · gusts ${wind.gust} mph${wind.temp != null ? ' · ' + wind.temp + '°F' : ''}</small></div></div>
    <p class="note">Arrow shows where the wind (and your scent) is blowing <b>to</b>.</p>`;
  renderPlan();
  const stands = wps.filter(isStand);
  const good = stands.filter(w => windOk(w) === true), bad = stands.filter(w => windOk(w) === false), unset = stands.filter(w => windOk(w) === null);
  $('windStands').innerHTML = !stands.length ? '<p class="note">Add tree stands with <b>Pin</b> and pick their good winds to see which to hunt.</p>' :
    [['Hunt these now', good, 'good'], ['Avoid on this wind', bad, 'bad'], ['No good winds set', unset, '']].filter(g => g[1].length)
      .map(([h, list, cls]) => `<h3>${h === 'Hunt these now' ? 'Good wind right now' : h}</h3><ul class="wlist">${list.map(w => `<li><button type="button" data-id="${esc(w.id)}"><span class="wtag ${cls}">${esc((w.winds || []).join(' ') || 'set winds')}</span>${esc(w.name)}</button></li>`).join('')}</ul>`).join('');
  $('windHours').innerHTML = wind.hours.map(h => `<li><span>${new Date(h.t).toLocaleTimeString([], {hour: 'numeric'})}</span><span class="warr">${arrow(h.deg, 18)}</span><b>${dirOf(h.deg)}</b><span>${h.mph} mph</span><small>gust ${h.gust}</small></li>`).join('');
  $('windAge').textContent = wind.saved
    ? `No service: showing the forecast saved ${new Date(wind.at).toLocaleString([], {weekday: 'short', hour: 'numeric', minute: '2-digit'})}. Real wind may differ.`
    : `Wind at map center · updated ${new Date(wind.at).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'})} · Open-Meteo`;
}
/* ---------- best stand: rate each stand for the coming morning and evening sits ---------- */
let planPick = null;
function planSessions() {
  const c = map.getCenter(), now = Date.now(), out = [];
  for (let d = 0; d < 2; d++) {
    const day = new Date(); day.setDate(day.getDate() + d);
    const s = sunTimes(day, c.lat, c.lng); if (!s.sunrise || !s.sunset) continue;
    const word = d ? 'Tomorrow' : 'This';
    out.push({id: `${d}m`, label: `${word} morning`, from: +s.sunrise - 30 * 60e3, to: +s.sunrise + 3 * 3600e3});
    out.push({id: `${d}e`, label: d ? 'Tomorrow evening' : 'This evening', from: +s.sunset - 3 * 3600e3 + 30 * 60e3, to: +s.sunset + 30 * 60e3});
  }
  return out.filter(x => x.to > now).slice(0, 3);
}
const hr = t => new Date(t).toLocaleTimeString([], {hour: 'numeric'});
function rateStand(w, hrs, sess) {
  const marks = hrs.map(h => ({t: h.t, dir: dirOf(h.deg), ok: w.winds.includes(dirOf(h.deg))}));
  const n = marks.filter(m => m.ok).length, k = marks.findIndex(m => !m.ok), last = marks.length - 1;
  let text, cls;
  if (n === marks.length) { text = `Good wind all ${sess.id.endsWith('m') ? 'morning' : 'evening'}`; cls = 'good'; }
  else if (!n) { text = `Wrong wind (${[...new Set(marks.map(m => m.dir))].join(', ')})`; cls = 'bad'; }
  else if (k > 0 && marks.slice(k).every(m => !m.ok)) { text = `Good until about ${hr(marks[k].t)}`; cls = 'part'; }
  else if (!marks[0].ok && marks.slice(marks.findIndex(m => m.ok)).every(m => m.ok)) { text = `Good from about ${hr(marks.find(m => m.ok).t)}`; cls = 'part'; }
  else { text = `Good ${n} of ${marks.length} hours`; cls = 'part'; }
  return {w, marks, score: n / marks.length, text, cls};
}
function renderPlan() {
  const box = $('windPlan'); if (!box) return;
  const all = (wind.all || []).map(h => ({...h, ms: new Date(h.t).getTime()}));
  const sessions = planSessions();
  if (!all.length || !sessions.length) { box.innerHTML = ''; return; }
  if (!sessions.some(x => x.id === planPick)) planPick = sessions[0].id;
  const sess = sessions.find(x => x.id === planPick);
  const hrs = all.filter(h => h.ms >= sess.from - 30 * 60e3 && h.ms <= sess.to + 1);
  const stands = wps.filter(isStand), rated = stands.filter(w => w.winds?.length), unset = stands.filter(w => !w.winds?.length);
  const tabs = `<div class="plantabs">${sessions.map(x => `<button type="button" data-sess="${x.id}" aria-pressed="${x.id === planPick}">${x.label}</button>`).join('')}</div>`;
  const span = `<p class="note">${new Date(sess.from).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'})} – ${new Date(sess.to).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'})}${hrs.length ? ' · wind ' + [...new Set(hrs.map(h => dirOf(h.deg)))].join(' → ') + ` · ${(lo => lo === Math.max(...hrs.map(h => h.mph)) ? lo : lo + '–' + Math.max(...hrs.map(h => h.mph)))(Math.min(...hrs.map(h => h.mph)))} mph` : ''}</p>`;
  let body;
  if (!stands.length) body = '<p class="note">Add your tree stands with <b>Pin</b> and pick their good winds. Then this shows which stand to hunt.</p>';
  else if (!hrs.length) body = '<p class="note">No forecast for this sit yet. Tap Refresh when you have service.</p>';
  else {
    const list = rated.map(w => rateStand(w, hrs, sess)).sort((a, b) => b.score - a.score || a.w.name.localeCompare(b.w.name));
    const tips = [];
    const avg = hrs.reduce((s, h) => s + h.mph, 0) / hrs.length;
    if (avg < 4) tips.push(`Light wind (${Math.round(avg)} mph): it may swirl, and thermals take over. Air drifts downhill ${sess.id.endsWith('m') ? 'early in the morning' : 'as it cools toward dark'} and uphill once the sun warms the slopes.`);
    if (new Set(hrs.map(h => dirOf(h.deg))).size > 2) tips.push('The wind shifts during this sit. Check the hour-by-hour bars.');
    body = (list.length ? `<ul class="planlist">${list.map((r, i) => `<li><button type="button" data-id="${esc(r.w.id)}">
      <span class="prank ${r.cls}">${i === 0 && r.score > 0 ? '★' : i + 1}</span>
      <span class="pmain"><b>${esc(r.w.name)}</b><small class="${r.cls}">${esc(r.text)}</small>
      <span class="pbar">${r.marks.map(m => `<i class="${m.ok ? 'ok' : 'no'}" title="${hr(m.t)} ${m.dir}"></i>`).join('')}</span>
      <span class="pends"><small>${hr(r.marks[0].t)}</small><small>${hr(r.marks[r.marks.length - 1].t)}</small></span></span>
      <span class="wtag">${esc(r.w.winds.join(' '))}</span></button></li>`).join('')}</ul>` : '')
      + (unset.length ? `<p class="note">Pick good winds on ${unset.map(w => '<b>' + esc(w.name) + '</b>').join(', ')} to rate ${unset.length === 1 ? 'it' : 'them'} (tap the stand → Edit).</p>` : '')
      + tips.map(t => `<p class="note tip">${t}</p>`).join('');
  }
  box.innerHTML = `<h3>Best stand</h3>${tabs}${span}${body}`;
}
$('windPlan').onclick = e => {
  const t = e.target.closest('button[data-sess]'); if (t) { planPick = t.dataset.sess; renderPlan(); return; }
  const b = e.target.closest('button[data-id]'); if (!b) return;
  const w = wps.find(x => x.id === b.dataset.id); if (!w) return;
  panels.wind.hidden = true; map.flyTo({center: [w.lng, w.lat], zoom: Math.max(map.getZoom(), 16)}); showWaypoint(w);
};
$('windStands').onclick = e => {
  const b = e.target.closest('button[data-id]'); if (!b) return;
  const w = wps.find(x => x.id === b.dataset.id); if (!w) return;
  panels.wind.hidden = true; map.flyTo({center: [w.lng, w.lat], zoom: Math.max(map.getZoom(), 16)}); showWaypoint(w);
};
$('windBtn').onclick = () => { fetchWind(); renderWind(); openPanel('wind'); };
$('windRefresh').onclick = () => fetchWind(true);
map.on('rotate', renderWind);
map.on('moveend', () => fetchWind());
setInterval(() => fetchWind(true), 15 * 60e3);
// scent cones: a 30° wedge, 300 yards downwind of each stand
function dest(lng, lat, brg, m) {
  const R = 6371e3, r = Math.PI / 180, d = m / R, b = brg * r, p1 = lat * r, l1 = lng * r;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [l2 / r, p2 / r];
}
function updateCones() {
  const src = map.getSource && map.getSource('scent'); if (!src) return;
  if (!prefs.scent || wind.deg == null || mode === 'fish') return src.setData({type:'FeatureCollection', features:[]});
  const down = (wind.deg + 180) % 360, len = 274;
  src.setData({type:'FeatureCollection', features: wps.filter(isStand).map(w => {
    const ring = [[w.lng, w.lat]];
    for (let a = -15; a <= 15; a += 5) ring.push(dest(w.lng, w.lat, down + a, len));
    ring.push([w.lng, w.lat]);
    return {type:'Feature', properties:{ok: windOk(w) !== false}, geometry:{type:'Polygon', coordinates:[ring]}};
  })});
}

/* ---------- waypoints ---------- */
let wps = store.get('wps', []);
const markers = new Map();
let movingId = null, moveTimer;   // pins are locked in place; only the one picked with "Move pin" can be dragged
function lockPins() { clearTimeout(moveTimer); if (movingId) { movingId = null; drawMarkers(); } }
const saveWps = () => { store.set('wps', wps); drawMarkers(); renderList(); };
// Pins are drawn inside the map (a symbol layer), so they stay glued to their spot while you pinch and zoom.
// Only a pin being moved with "Move pin" is a separate draggable marker.
const pinImgs = new Map();   // image id -> Promise
function pinImage(t, wd) {
  const id = `wp-${t.id}-${wd}`;
  if (!pinImgs.has(id)) pinImgs.set(id, new Promise(res => {
    const img = new Image(), R = 3;   // drawn at 3x for sharp edges
    img.onload = () => {
      const cv = document.createElement('canvas'); cv.width = 40 * R; cv.height = 48 * R; const g = cv.getContext('2d');
      g.shadowColor = 'rgba(0,0,0,.5)'; g.shadowBlur = 3 * R; g.shadowOffsetY = 2 * R;
      g.drawImage(img, 2 * R, 2 * R, 36 * R, 44 * R); g.shadowColor = 'transparent';
      if (wd !== 'n') { g.beginPath(); g.arc(34 * R, 7 * R, 6 * R, 0, 7); g.fillStyle = wd === 'g' ? '#2fbf5f' : '#e03b3b'; g.fill(); g.lineWidth = 2 * R; g.strokeStyle = '#fff'; g.stroke(); }
      if (!map.hasImage(id)) map.addImage(id, g.getImageData(0, 0, cv.width, cv.height), {pixelRatio: R});
      res(id);
    };
    img.onerror = () => res(null);
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(pinSvg(t).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="44" '));
  }));
  return pinImgs.get(id);
}
function pinLayer() {
  if (map.getLayer('wp-pin')) return true;
  if (!(map.style && map.style._loaded)) return false;
  map.addSource('wpts', {type: 'geojson', data: {type: 'FeatureCollection', features: []}});
  map.addLayer({id: 'wp-pin', type: 'symbol', source: 'wpts', layout: {
    'icon-image': ['get', 'img'], 'icon-anchor': 'bottom', 'icon-offset': [0, 2], 'icon-allow-overlap': true, 'icon-ignore-placement': true,
    'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.45, 14, 1], 'symbol-sort-key': ['get', 'y'], 'symbol-z-order': 'source'}});
  return true;
}
let pinDraw = 0;
async function drawMarkers() {
  markers.forEach(m => m.remove()); markers.clear();
  const n = ++pinDraw, shown = wps.filter(pinInMode);
  for (const w of shown.filter(w => w.id === movingId)) {   // the one pin being moved: a draggable marker
    const el = document.createElement('div'); el.className = 'pin moving'; el.innerHTML = pinSvg(typeOf(w.type)); el.title = w.name;
    const m = new maplibregl.Marker({element: el, anchor: 'bottom', draggable: true}).setLngLat([w.lng, w.lat]).addTo(map);
    m.on('dragend', () => { const p = m.getLngLat(); w.lng = p.lng; w.lat = p.lat; store.set('wps', wps); lockPins(); updateCones(); toast(`Moved “${w.name}” · locked in place`); });
    markers.set(w.id, m);
  }
  updateCones();
  if (!pinLayer()) return;
  const feats = await Promise.all(shown.filter(w => w.id !== movingId).map(async w => {
    const ok = windOk(w), img = await pinImage(typeOf(w.type), ok === null ? 'n' : ok ? 'g' : 'b');
    return img && {type: 'Feature', geometry: {type: 'Point', coordinates: [w.lng, w.lat]}, properties: {id: w.id, img, y: -w.lat}};
  }));
  if (n !== pinDraw) return;   // a newer redraw started meanwhile
  const fc = {type: 'FeatureCollection', features: feats.filter(Boolean)}, src = map.getSource('wpts');
  src.setData(fc); setTimeout(() => n === pinDraw && src.setData(fc), 400);   // MapLibre 4.7 can skip the first change until the map moves
}
function pinAt(pt) {   // the pin under a tap (the icon sits above its point)
  if (!map.getLayer('wp-pin')) return null;
  const f = map.queryRenderedFeatures([[pt.x - 14, pt.y - 40], [pt.x + 14, pt.y + 6]], {layers: ['wp-pin']});
  if (!f.length) return null;
  const best = f.reduce((a, b) => { const pa = map.project(a.geometry.coordinates), pb = map.project(b.geometry.coordinates); return Math.hypot(pb.x - pt.x, pb.y - 18 - pt.y) < Math.hypot(pa.x - pt.x, pa.y - 18 - pt.y) ? b : a; });
  return wps.find(w => w.id === best.properties.id) || null;
}
async function showWaypoint(w) {
  const t = typeOf(w.type), ll = {lng: w.lng, lat: w.lat};
  let el = ''; try { el = Math.round((await elevationAt(ll)) * FT).toLocaleString() + ' ft'; } catch {}
  setHi(null);
  showInfo(`<span class="tag wp">${esc(t.label)}</span><h2>${esc(w.name)}</h2>` + kv([
    ['Coordinates', fmt(w.lat, w.lng)], ['Elevation', el], ['From you', me ? distBearing(me, ll) : ''],
    ['Good winds', (w.winds || []).join(', ') || (isStand(w) ? 'Not set (Edit to add)' : '')],
    ['Right now', windOk(w) === null ? '' : `${windOk(w) ? 'Good' : 'Bad'} wind: ${wind.dir} ${wind.mph} mph`],
    ['Notes', w.notes], ['Added', new Date(w.created).toLocaleDateString()]
  ]) + `<div class="btnrow"><button class="primary" id="wpEditBtn">Edit</button><button id="wpShare">Share</button><button id="wpMove">Move pin</button><button id="wpCopy">Copy coordinates</button></div>`);
  $('wpMove').onclick = () => {
    $('info').hidden = true; movingId = w.id; drawMarkers();
    toast('Drag the pin to its new spot. It locks again when you let go.');
    clearTimeout(moveTimer); moveTimer = setTimeout(() => { if (movingId === w.id) { lockPins(); toast('Pin locked'); } }, 30000);
  };
  $('wpEditBtn').onclick = () => { $('info').hidden = true; editWaypoint(w); };
  $('wpShare').onclick = () => sharePin(w);
  $('wpCopy').onclick = () => navigator.clipboard.writeText(fmt(w.lat, w.lng)).then(() => toast('Copied'), () => toast(fmt(w.lat, w.lng)));
}
function renderList() {
  renderPerms();
  const f = $('wpFilter').value.toLowerCase();
  const mine = wps.filter(pinInMode);
  const items = mine.filter(w => !f || (w.name + ' ' + w.notes + ' ' + typeOf(w.type).label).toLowerCase().includes(f));
  $('wpEmpty').hidden = mine.length > 0;
  $('wpEmpty').innerHTML = mode === 'fish' ? 'No fishing pins yet. Tap <b>Pin</b>, then tap the map where your spot is. Hunting pins show in Hunt mode.' : 'No pins yet. Tap <b>Pin</b>, then tap the map where your stand is.' + (wps.length ? ' Fishing pins show in Fish mode.' : '');
  $('wpList').innerHTML = items.map(w => `<li data-id="${esc(w.id)}"><span class="ic">${iconSvg(typeOf(w.type))}</span><span><b>${esc(w.name)}</b><small>${esc(typeOf(w.type).label)}${w.winds?.length ? ' · winds ' + esc(w.winds.join(' ')) : ''}</small></span>${windOk(w) === null ? '' : `<span class="wtag ${windOk(w) ? 'good' : 'bad'}">${windOk(w) ? 'Good wind' : 'Bad wind'}</span>`}</li>`).join('');
}
$('wpFilter').oninput = renderList;
$('wpList').onclick = e => {
  const li = e.target.closest('li'); if (!li) return;
  const w = wps.find(x => x.id === li.dataset.id); if (!w) return;
  if (matchMedia('(max-width:600px)').matches) panels.list.hidden = true;
  map.flyTo({center: [w.lng, w.lat], zoom: Math.max(map.getZoom(), 16)}); showWaypoint(w);
};

// pin types: the ones for the current mode (Hunt or Fish), plus the pin's own type when editing
const typesFor = cur => TYPES.filter(t => t.both || (mode === 'fish' ? t.fish : !t.fish) || t.id === cur);
function renderTypes(cur) {
  $('wpTypes').innerHTML = typesFor(cur).map(t => `<label><input type="radio" name="wptype" value="${t.id}"><span>${iconSvg(t)}${t.label}</span></label>`).join('');
  document.querySelectorAll('input[name=wptype]').forEach(r => r.onchange = () => typeChanged(r));
}
$('wpWinds').innerHTML = DIRS.map(d => `<label><input type="checkbox" name="wpwind" value="${d}"><span>${d}</span></label>`).join('');
const showWindSet = () => { const t = document.querySelector('input[name=wptype]:checked')?.value; $('windSet').hidden = !['stand', 'blind'].includes(t); };
let editing = null, editLL = null;
function editWaypoint(w, ll) {
  editing = w; editLL = w ? {lng: w.lng, lat: w.lat} : ll;
  $('dlgTitle').textContent = w ? 'Edit waypoint' : 'New waypoint';
  const t0 = w ? w.type : mode === 'fish' ? 'fspot' : 'stand';
  renderTypes(t0);
  $('wpName').value = w ? w.name : `${typeOf(t0).label === 'Tree stand' ? 'Stand' : typeOf(t0).label} ${wps.filter(x => x.type === t0).length + 1}`;
  $('wpNotes').value = w ? w.notes : '';
  document.querySelector(`input[name=wptype][value=${t0}]`).checked = true;
  document.querySelectorAll('input[name=wpwind]').forEach(cb => cb.checked = !!w?.winds?.includes(cb.value));
  showWindSet();
  $('wpPos').textContent = fmt(editLL.lat, editLL.lng);
  $('wpDelete').hidden = !w; $('dlg').hidden = false; $('wpName').focus(); $('wpName').select();
}
const autoName = new RegExp('^(Stand|' + TYPES.map(t => t.label.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|') + ') \\d+$');
function typeChanged(r) {
  showWindSet();
  if (!editing && autoName.test($('wpName').value)) {
    const t = typeOf(r.value); $('wpName').value = `${t.label} ${wps.filter(x => x.type === t.id).length + 1}`;
  }
}
$('wpCancel').onclick = () => $('dlg').hidden = true;
$('dlg').onclick = e => { if (e.target === $('dlg')) $('dlg').hidden = true; };
$('wpForm').onsubmit = e => {
  e.preventDefault();
  const data = {name: $('wpName').value.trim() || 'Waypoint', notes: $('wpNotes').value.trim(), type: document.querySelector('input[name=wptype]:checked').value,
    winds: [...document.querySelectorAll('input[name=wpwind]:checked')].map(cb => cb.value)};
  if (!['stand', 'blind'].includes(data.type)) data.winds = [];
  if (editing) Object.assign(editing, data);
  else wps.push({id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ...data, lng: editLL.lng, lat: editLL.lat, created: Date.now()});
  $('dlg').hidden = true; saveWps(); toast(editing ? 'Waypoint updated' : `Saved “${data.name}”`);
};
let delArmed = false;
$('wpDelete').onclick = () => {
  if (!delArmed) { delArmed = true; $('wpDelete').textContent = 'Tap again to delete'; setTimeout(() => { delArmed = false; $('wpDelete').textContent = 'Delete'; }, 3000); return; }
  wps = wps.filter(w => w !== editing); delArmed = false; $('wpDelete').textContent = 'Delete';
  $('dlg').hidden = true; saveWps(); toast('Waypoint deleted');
};

/* add-pin mode */
let adding = false;
const setAdding = on => { adding = on; $('btnAdd').setAttribute('aria-pressed', on); $('addHint').hidden = !on; map.getCanvas().style.cursor = on ? 'crosshair' : ''; };
$('btnAdd').onclick = () => { if (measuring) setMeasuring(false); setAdding(!adding); };
$('cancelAdd').onclick = () => setAdding(false);
/* measure distance: tap points, see each leg and the total */
let measuring = false, measPts = [], measLabels = [];
const fmtLen = m => { const yd = m * 1.09361; return yd < 1760 ? Math.round(yd).toLocaleString() + ' yd' : (m / 1609.34).toFixed(2) + ' mi'; };
const bearing = (a, b) => { const r = Math.PI / 180, y = Math.sin((b.lng - a.lng) * r) * Math.cos(b.lat * r), x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lng - a.lng) * r); return (Math.atan2(y, x) / r + 360) % 360; };
const DIR8 = ['N','NE','E','SE','S','SW','W','NW'];
function drawMeas() {
  const src = map.getSource('meas');
  if (src) src.setData({type:'FeatureCollection', features: [
    ...(measPts.length > 1 ? [{type:'Feature', properties:{}, geometry:{type:'LineString', coordinates: measPts.map(p => [p.lng, p.lat])}}] : []),
    ...measPts.map(p => ({type:'Feature', properties:{}, geometry:{type:'Point', coordinates:[p.lng, p.lat]}}))]});
  measLabels.forEach(m => m.remove()); measLabels = [];
  let total = 0;
  for (let k = 1; k < measPts.length; k++) {
    const a = measPts[k - 1], b = measPts[k], d = distM(a, b); total += d;
    {
      const el = document.createElement('div'); el.className = 'mlabel'; el.textContent = fmtLen(d);
      measLabels.push(new maplibregl.Marker({element: el}).setLngLat([(a.lng + b.lng) / 2, (a.lat + b.lat) / 2]).addTo(map));
    }
  }
  const n = measPts.length;
  $('measTotal').textContent = n < 2 ? (n ? 'Tap the next point' : 'Tap the map to start') : fmtLen(total);
  if (n >= 2) {
    const a = measPts[n - 2], b = measPts[n - 1], br = bearing(a, b);
    $('measSub').textContent = (n > 2 ? `${n - 1} legs · last leg ` : 'Heading ') + `${DIR8[Math.round(br / 45) % 8]} ${Math.round(br)}°`;
  } else $('measSub').textContent = n ? '' : 'Tap points along your route';
  $('measUndo').disabled = !n;
  $('measMe').hidden = !me;
}
function setMeasuring(on) {
  measuring = on; $('btnMeas').setAttribute('aria-pressed', on); $('measBar').hidden = !on;
  if (on) { setAdding(false); $('info').hidden = true; Object.values(panels).forEach(p => p.hidden = true); }
  else measPts = [];
  map.getCanvas().style.cursor = on ? 'crosshair' : '';
  drawMeas();
}
$('btnMeas').onclick = () => setMeasuring(!measuring);
$('measDone').onclick = () => setMeasuring(false);
$('measUndo').onclick = () => { measPts.pop(); drawMeas(); };
$('measMe').onclick = () => { if (!me) return toast('Waiting for GPS…'); measPts.unshift({lng: me.lng, lat: me.lat}); drawMeas(); };

map.on('click', e => {
  if (measuring) { measPts.push({lng: e.lngLat.lng, lat: e.lngLat.lat}); drawMeas(); return; }
  if (adding) { setAdding(false); editWaypoint(null, e.lngLat); return; }
  const pw = pinAt(e.point); if (pw) { showWaypoint(pw); return; }
  const pm = partyAt(e.point); if (pm) { showPartyMember(pm); return; }
  if (mode === 'fish' && fishClick(e)) return;
  identify(e);
});

/* export / import */
function download(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], {type})); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const xml = s => esc(s).replace(/&#39;/g, '&apos;');
$('expGpx').onclick = () => download('hunt-waypoints.gpx',
  `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Scrapeline Hunt Map" xmlns="http://www.topografix.com/GPX/1/1">\n` +
  wps.map(w => `  <wpt lat="${w.lat}" lon="${w.lng}"><name>${xml(w.name)}</name><desc>${xml([w.notes, w.winds?.length ? 'Good winds: ' + w.winds.join(' ') : ''].filter(Boolean).join(' | '))}</desc><type>${xml(typeOf(w.type).label)}</type></wpt>`).join('\n') + '\n</gpx>\n', 'application/gpx+xml');
$('expJson').onclick = () => download('hunt-waypoints.geojson', JSON.stringify({type:'FeatureCollection',
  features: wps.map(w => ({type:'Feature', geometry:{type:'Point', coordinates:[w.lng, w.lat]}, properties:{name:w.name, type:w.type, notes:w.notes, winds:w.winds || [], created:w.created}}))}, null, 2), 'application/geo+json');
$('impFile').onchange = async e => {
  const f = e.target.files[0]; if (!f) return; const text = await f.text(); let added = 0;
  const add = (lng, lat, name, notes, type) => { if (isFinite(lng) && isFinite(lat)) { wps.push({id: Math.random().toString(36).slice(2, 10), name: name || 'Imported', notes: notes || '', type: TYPES.find(t => t.id === type || t.label === type)?.id || 'other', lng, lat, created: Date.now()}); added++; } };
  try {
    if (/^\s*</.test(text)) {
      const d = new DOMParser().parseFromString(text, 'application/xml');
      d.querySelectorAll('wpt').forEach(p => add(+p.getAttribute('lon'), +p.getAttribute('lat'), p.querySelector('name')?.textContent, p.querySelector('desc')?.textContent, p.querySelector('type')?.textContent));
    } else {
      (JSON.parse(text).features || []).filter(ft => ft.geometry?.type === 'Point').forEach(ft => add(+ft.geometry.coordinates[0], +ft.geometry.coordinates[1], ft.properties?.name, ft.properties?.notes, ft.properties?.type));
    }
    saveWps(); toast(`Imported ${added} waypoint${added === 1 ? '' : 's'}`);
  } catch (err) { toast('Could not read that file'); }
  e.target.value = '';
};

/* ---------- search: places, coordinates, and owner names ---------- */
const words = q => q.toUpperCase().replace(/[^A-Z0-9 &'-]/g, ' ').split(/\s+/).filter(w => w.length > 1);
const matchesAll = (text, ws) => { const t = String(text || '').toUpperCase(); return ws.every(w => t.includes(w)); };
const sqlLike = w => `UPPER(%F) LIKE '%${w.replace(/'/g, "''")}%'`;
let countyReady = Promise.resolve();
async function searchOwners(q, onPart) {
  await countyReady;
  const ws = words(q); if (!ws.length) return [];
  const key = ws.slice().sort((a, b) => b.length - a.length)[0]; // longest word, usually the last name
  const jobs = [];
  // county servers (e.g. Saratoga): "find" works even where map queries are restricted
  for (const c of COUNTY_SERVICES.filter(c => c.layer != null)) {
    jobs.push((async () => {
      let res = [];
      if (!/FeatureServer\/?$/i.test(c.url)) try {   // FeatureServers have no "find"; go straight to the query below
        const ps = new URLSearchParams({searchText: key, contains: 'true', layers: [...new Set([c.qlayer, c.layer])].join(','), sr: '4326', returnGeometry: 'true', f: 'json'});
        if (c.ownerFields?.length) ps.set('searchFields', c.ownerFields.join(','));
        const j = await (await fetch(`${c.url}/find?${ps}`)).json();
        if (j.error) throw new Error(j.error.message);
        res = (j.results || []).map(r => ({props: r.attributes || {}, geom: esriToGeo(r.geometry), src: c.name}));
      } catch {}
      if (!res.length && c.ownerFields?.length) {
        const where = ws.map(w => '(' + c.ownerFields.map(f => sqlLike(w).replace('%F', f)).join(' OR ') + ')').join(' AND ');
        try { res = (await arcQuery(`${c.url}/${c.qlayer}`, new URLSearchParams({where, outFields: '*', outSR: '4326', returnGeometry: 'true'}))).map(f => ({props: f.properties, geom: f.geometry, src: c.name})); } catch {}
      }
      return res;
    })());
  }
  // NYS free parcels / custom ArcGIS layer with a known owner field
  const u = parcelUrl(), of = ownerField();
  if (u && of) {
    jobs.push((async () => {
      const ps = new URLSearchParams({where: ws.map(w => sqlLike(w).replace('%F', of)).join(' AND '), outFields: '*', outSR: '4326', returnGeometry: 'true'});
      return (await arcQuery(u, ps)).map(f => ({props: f.properties, geom: f.geometry, src: 'NY State parcels'}));
    })());
  }
  // the county servers answer in about a second, the statewide one can take 10+:
  // onPart gets the list so far (same order and rules as the final list) each time a source answers
  // rows are added in the order the sources answer, so rows already on screen never move under a finger
  const parts = jobs.map(() => null), arrived = [];
  const combine = final => {
    let out = offline ? [] : arrived.flatMap(i => parts[i] || []);
    if (final && !out.length) out = savedParcels.map(f => ({props: f.properties, geom: f.geometry, src: 'saved offline area'}));
    const seen = new Set();
    return out.filter(r => r.geom && matchesAll(ownerOf(r.props) || Object.values(r.props).join(' '), ws))
      .filter(r => { const k = ownerOf(r.props) + '|' + JSON.stringify(r.geom.coordinates[0][0]); return !seen.has(k) && seen.add(k); })
      // every Saratoga / Washington match (a common name can have 150+), plus up to 30 from the rest of the state
      .filter((nys => r => r.src !== 'NY State parcels' || nys++ < 30)(0));
  };
  jobs.forEach((j, i) => j.then(v => { parts[i] = v; arrived.push(i); if (onPart && parts.some(x => x == null)) onPart(combine(false)); }, () => { parts[i] = []; arrived.push(i); }));
  await Promise.allSettled(jobs);
  return combine(true);
}
function bboxOf(geom) {
  let w = 180, s = 90, e = -180, n = -90;
  // walk every point, so multi-part properties (MultiPolygon) work too
  const walk = c => { if (typeof c[0] === 'number') { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); } else c.forEach(walk); };
  walk(geom.coordinates);
  return [[w, s], [e, n]];
}
function openParcel(r) {
  $('results').hidden = true;
  map.fitBounds(bboxOf(r.geom), {padding: 60, maxZoom: 17});
  setHi(r.geom);
  showInfo(`<h2>${esc(ownerOf(r.props) || 'Property')}</h2>` + parcelHtml(r.props, acresFor(r.props, r.geom)) +
    (mode !== 'fish' ? permBlock({props: r.props, geom: r.geom}) : '') + `<p class="note">From ${esc(r.src)} records</p>`);
  wirePerm({props: r.props, geom: r.geom, full: true}, null);
}
let lastResults = [], searchSeq = 0;
function showResults(owners, places, more) {
  lastResults = owners;
  const rows = [];
  if (owners.length) rows.push(`<li class="rh">Landowners (${owners.length}${more ? '+' : ''})${owners.length > 30 ? ' · add a first name to narrow it down' : ''}</li>`, ...owners.map((r, k) => {
    const p = r.props, ac = acresFor(p, r.geom);
    const where = [pick(p, /^parcel_?addr/i, /^address$/i, /site_?addr/i, /situs/i, /loc/i), pick(p, /citytown_?name/i, /^muni/i, /town/i)].filter(Boolean).join(', ');
    return `<li><button type="button" data-o="${k}"><b>${esc(ownerOf(p) || 'Owner')}</b><small>${esc([where, ac ? (+ac).toFixed(1) + ' ac' : ''].filter(Boolean).join(' · '))}</small></button></li>`;
  }));
  if (places.length) rows.push('<li class="rh">Places</li>', ...places.map((pl, k) => `<li><button type="button" data-p="${k}"><b>${esc(pl.display_name.split(',')[0])}</b><small>${esc(pl.display_name.split(',').slice(1, 3).join(','))}</small></button></li>`));
  if (more) rows.push('<li class="rh">Still searching the rest of New York…</li>');
  if (!rows.length) rows.push('<li class="rh">No landowners or places found. Owner search covers Saratoga and Washington counties and NY State parcel data.</li>');
  $('results').innerHTML = rows.join(''); $('results').hidden = false;
  $('results').onclick = ev => {
    const bt = ev.target.closest('button'); if (!bt) return;
    if (bt.dataset.o) openParcel(lastResults[+bt.dataset.o]);
    else { const bb = places[+bt.dataset.p].boundingbox.map(Number); $('results').hidden = true; map.fitBounds([[bb[2], bb[0]], [bb[3], bb[1]]], {maxZoom: 15, padding: 40}); }
  };
}
$('searchForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('searchInput').value.trim(); if (!q) return;
  const sp = readPinLink(q);
  if (sp) { $('searchInput').value = ''; $('results').hidden = true; offerSharedPin(sp); return; }
  const m = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (m) { $('results').hidden = true; map.flyTo({center: [+m[2], +m[1]], zoom: 15}); return; }
  $('results').innerHTML = '<li class="rh">Searching landowners and places…</li>'; $('results').hidden = false;
  const seq = ++searchSeq; let places = [];
  const placesP = fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=4&countrycodes=us&viewbox=-74.2,43.6,-73.2,42.8&q=${encodeURIComponent(q)}`).then(r => r.json()).catch(() => []);
  placesP.then(pl => { places = pl; });
  // show county owners as soon as they come in; if the list was closed or a result picked meanwhile, leave it closed
  const owners = await searchOwners(q, part => { if (seq === searchSeq && !$('results').hidden && part.length) showResults(part, places, true); }).catch(() => []);
  places = await placesP;
  if (seq !== searchSeq || $('results').hidden) return;
  showResults(owners, places);
};
$('searchInput').addEventListener('input', () => { if (!$('searchInput').value) $('results').hidden = true; });
map.on('click', () => { $('results').hidden = true; });

/* ---------- sun times (calculated on the phone, works with no service) ---------- */
// Standard solar position formulas (same approach as NOAA / SunCalc).
function sunTimes(date, lat, lng) {
  const rad = Math.PI / 180, deg = 180 / Math.PI;
  const base = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()); // calendar day, UTC midnight
  // solve for an event: iterate twice, starting from local solar noon
  const calc = (ms) => {
    const jd = ms / 864e5 + 2440587.5, T = (jd - 2451545) / 36525;
    const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
    const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
    const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
    const C = Math.sin(M * rad) * (1.914602 - T * (0.004817 + 0.000014 * T)) + Math.sin(2 * M * rad) * (0.019993 - 0.000101 * T) + Math.sin(3 * M * rad) * 0.000289;
    const omega = 125.04 - 1934.136 * T, lam = L0 + C - 0.00569 - 0.00478 * Math.sin(omega * rad);
    const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60, eps = eps0 + 0.00256 * Math.cos(omega * rad);
    const decl = Math.asin(Math.sin(eps * rad) * Math.sin(lam * rad));
    const y = Math.tan(eps * rad / 2) ** 2;
    const eqt = 4 * deg * (y * Math.sin(2 * L0 * rad) - 2 * e * Math.sin(M * rad) + 4 * e * y * Math.sin(M * rad) * Math.cos(2 * L0 * rad) - 0.5 * y * y * Math.sin(4 * L0 * rad) - 1.25 * e * e * Math.sin(2 * M * rad));
    return {decl, eqt};
  };
  const noonAt = ms => base + (720 - 4 * lng - calc(ms).eqt) * 60e3;
  const noon = noonAt(noonAt(base + 12 * 3600e3));
  const event = (h, rising) => {
    let t = noon;
    for (let k = 0; k < 3; k++) {
      const {decl, eqt} = calc(t);
      const c = (Math.sin(h * rad) - Math.sin(lat * rad) * Math.sin(decl)) / (Math.cos(lat * rad) * Math.cos(decl));
      if (c < -1 || c > 1) return null;
      const ha = Math.acos(c) * deg;
      t = base + (720 - 4 * (lng + (rising ? ha : -ha)) - eqt) * 60e3;
    }
    return new Date(t);
  };
  return {dawn: event(-6, true), sunrise: event(-0.833, true), noon: new Date(noon), sunset: event(-0.833, false), dusk: event(-6, false)};
}
const tfmt = t => t ? t.toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'}) : '—';
const dur = ms => { const m = Math.max(0, Math.round(ms / 60e3)), h = Math.floor(m / 60); return h ? `${h} h ${m % 60} min` : `${m} min`; };
function renderSun() {
  const c = map.getCenter(), now = new Date(), t = sunTimes(now, c.lat, c.lng);
  const tm = new Date(now); tm.setDate(now.getDate() + 1); const t2 = sunTimes(tm, c.lat, c.lng);
  // NY deer & bear (since 2021): 30 min before sunrise to 30 min after sunset.
  const first = x => new Date(x.sunrise - 30 * 60e3), last = x => new Date(+x.sunset + 30 * 60e3);
  let chip, count;
  if (now < first(t)) { chip = `Shooting light ${tfmt(first(t))}`; count = `Shooting light in ${dur(first(t) - now)}`; }
  else if (now < last(t)) { chip = `Last shooting light ${tfmt(last(t))}`; count = `Legal to shoot now · last shooting light in ${dur(last(t) - now)}`; }
  else { chip = `Shooting light ${tfmt(first(t2))}`; count = `Shooting is over for today · tomorrow starts at ${tfmt(first(t2))}`; }
  if (mode === 'fish') chip = now < t.sunrise ? `Sunrise ${tfmt(t.sunrise)}` : now < t.sunset ? `Sunset ${tfmt(t.sunset)}` : `Sunrise ${tfmt(t2.sunrise)}`;
  $('sunTxt').textContent = chip;
  if (panels.sun.hidden) return;
  const after = now > last(t), show = after ? t2 : t;  // after shooting hours, show tomorrow
  const len = show.sunset - show.sunrise;
  $('sunNow').innerHTML = `<p class="sbig">${esc(count)}</p><h3>${after ? 'Tomorrow' : 'Today'}</h3>
    <div class="sgrid">
      <div><small>Shooting light</small><b>${tfmt(first(show))}</b></div>
      <div><small>Sunrise</small><b>${tfmt(show.sunrise)}</b></div>
      <div><small>Sunset</small><b>${tfmt(show.sunset)}</b></div>
      <div><small>Last shooting light</small><b>${tfmt(last(show))}</b></div>
    </div>
    <p class="note">${dur(len)} of daylight · solar noon ${tfmt(show.noon)}</p>
    <div class="legal"><b>NY legal hunting hours</b>
      <span>Deer &amp; bear: 30 min before sunrise to 30 min after sunset (${tfmt(first(show))} – ${tfmt(last(show))})</span>
      <span>Waterfowl: 30 min before sunrise to sunset (${tfmt(first(show))} – ${tfmt(show.sunset)})</span>
      <span>Fall turkey &amp; most small game: sunrise to sunset</span>
      <small>Check the current DEC hunting guide; rules can differ by season and species.</small></div>`;
  const rows = [];
  for (let k = 0; k < 7; k++) {
    const dd = new Date(now); dd.setDate(now.getDate() + k); const x = sunTimes(dd, c.lat, c.lng);
    rows.push(`<tr><td>${k === 0 ? 'Today' : dd.toLocaleDateString([], {weekday: 'short', month: 'numeric', day: 'numeric'})}</td><td>${tfmt(first(x))}</td><td>${tfmt(x.sunrise)}</td><td>${tfmt(x.sunset)}</td><td>${tfmt(last(x))}</td></tr>`);
  }
  $('sunWeek').innerHTML = `<thead><tr><th>Day</th><th>Shooting light</th><th>Sunrise</th><th>Sunset</th><th>Last shooting light</th></tr></thead><tbody>${rows.join('')}</tbody>`;
  $('sunWhere').textContent = `For the map center (${c.lat.toFixed(3)}, ${c.lng.toFixed(3)}), in your phone's time zone. Deer & bear shooting hours: 30 min before sunrise to 30 min after sunset.`;
}
$('sunBtn').onclick = () => { openPanel('sun'); renderSun(); };

/* ---------- NY hunting season calendar ---------- */
// 2026-27 dates are DEC's published dates. Other years are built from the same rules DEC uses
// (e.g. Southern Zone gun opens the third Saturday in November) and are shown as "expected".
const VERIFIED_YEAR = 2026;
const D = (y, m, d) => new Date(y, m - 1, d);
const addD = (dt, n) => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + n);
const nthSat = (y, m, n) => { const f = D(y, m, 1); return addD(f, (6 - f.getDay() + 7) % 7 + 7 * (n - 1)); };
const lastSat = (y, m) => { const l = D(y, m + 1, 0); return addD(l, -((l.getDay() + 1) % 7)); };
const firstSun = (y, m) => { const f = D(y, m, 1); return addD(f, (7 - f.getDay()) % 7); };
function seasonsFor(Y) {
  const szGun = nthSat(Y, 11, 3), szGunEnd = addD(szGun, 22);
  const nzGun = nthSat(Y, 10, 4), nzGunEnd = firstSun(Y, 12);
  const oct1 = D(Y, 10, 1), columbus = addD(oct1, (8 - oct1.getDay()) % 7 + 7); // second Monday in October
  const youth = {name: 'Youth deer hunt', start: addD(columbus, -2), end: columbus, note: 'Firearms, ages 12–15, Columbus Day weekend', kind: 'deer'};
  const sat2Sep = nthSat(Y, 9, 2);
  return [
    {zone: 'S', name: 'Early antlerless deer', start: sat2Sep, end: addD(sat2Sep, 8), note: 'Certain WMUs only', kind: 'deer'},
    {zone: 'S', name: 'Early bear', start: sat2Sep, end: addD(sat2Sep, 15), note: 'Certain WMUs only', kind: 'bear'},
    {zone: 'S', name: 'Bowhunting', start: D(Y, 10, 1), end: addD(szGun, -1), note: 'Deer & bear', kind: 'deer'},
    {zone: 'S', ...youth},
    {zone: 'S', name: 'Regular firearms (gun)', start: szGun, end: szGunEnd, note: 'Deer & bear', kind: 'deer'},
    {zone: 'S', name: 'Late bow & muzzleloader', start: addD(szGunEnd, 1), end: addD(szGunEnd, 9), note: 'Deer', kind: 'deer'},
    {zone: 'S', name: 'Holiday deer hunt', start: D(Y, 12, 26), end: D(Y + 1, 1, 1), note: 'Late bow & muzzleloader', kind: 'deer'},
    {zone: 'S', name: 'Fall turkey', start: nthSat(Y, 10, 3), end: addD(nthSat(Y, 10, 3), 13), note: 'Sunrise to sunset', kind: 'turkey'},
    {zone: 'N', name: 'Bear', start: nthSat(Y, 9, 3), end: nzGunEnd, note: 'Bow, muzzleloader & gun, during those seasons', kind: 'bear'},
    {zone: 'N', name: 'Bowhunting', start: D(Y, 9, 27), end: addD(nzGun, -1), note: 'Deer & bear', kind: 'deer'},
    {zone: 'N', ...youth},
    {zone: 'N', name: 'Muzzleloader', start: addD(nzGun, -7), end: addD(nzGun, -1), note: 'Deer & bear', kind: 'deer'},
    {zone: 'N', name: 'Regular firearms (gun)', start: nzGun, end: nzGunEnd, note: 'Deer & bear', kind: 'deer'},
    {zone: 'N', name: 'Fall turkey', start: D(Y, 10, 1), end: D(Y, 10, 14), note: 'Sunrise to sunset', kind: 'turkey'},
    ...['S', 'N'].flatMap(zone => [
      {zone, name: 'Youth spring turkey', start: addD(lastSat(Y + 1, 4), 0), end: addD(lastSat(Y + 1, 4), 1), note: 'Youth hunters only', kind: 'turkey'},
      {zone, name: 'Spring turkey', start: D(Y + 1, 5, 1), end: D(Y + 1, 5, 31), note: '½ hour before sunrise to noon', kind: 'turkey'}])
  ].map(s => ({...s, expected: Y !== VERIFIED_YEAR, end: new Date(s.end.getFullYear(), s.end.getMonth(), s.end.getDate(), 23, 59, 59)}));
}
let zone = store.get('zone', 'S'), zoneManual = store.get('zoneManual', false);
const today0 = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); };
const daysTo = d => Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - today0()) / 864e5);
const sdate = (d, yr) => d.toLocaleDateString([], {month: 'short', day: 'numeric', ...(yr ? {year: 'numeric'} : {})});
const ICON = {deer: '🦌', bear: '🐻', turkey: '🦃'};
function seasonList() {
  const y = new Date().getFullYear(), now = new Date();
  const all = [y - 1, y, y + 1].filter(Y => Y >= VERIFIED_YEAR).flatMap(seasonsFor).filter(s => s.zone === zone);
  return all.filter(s => s.end >= now && daysTo(s.start) <= 330).sort((a, b) => a.start - b.start);
}
function renderSeasons() {
  const list = seasonList(), now = new Date();
  const open = list.filter(s => s.start <= now), next = list.filter(s => s.start > now);
  const deerOpen = open.filter(s => s.kind === 'deer');
  // map chip: the most useful one-liner
  const short = n => n.replace('Regular firearms (gun)', 'Gun season').replace('Late bow & muzzleloader', 'Late bow/muzz').replace('Holiday deer hunt', 'Holiday hunt');
  const chip = deerOpen[0] ? `${short(deerOpen[0].name)} · ${daysTo(deerOpen[0].end) ? daysTo(deerOpen[0].end) + 1 + ' days left' : 'last day'}`
    : open[0] ? `${short(open[0].name)} open` : next[0] ? `${short(next[0].name)} in ${daysTo(next[0].start)} d` : 'Seasons';
  $('seasonTxt').textContent = chip;
  $('seasonBtn').classList.toggle('open', !!open.length);
  if (panels.season.hidden) return;
  document.querySelectorAll('#zoneTabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.zone === zone));
  const card = (s, isOpen) => `<div class="scard${isOpen ? ' open' : ''}"><b>${ICON[s.kind]} ${esc(s.name)}${s.expected ? '<span class="exp">expected</span>' : ''}</b>
    <span>${isOpen ? (daysTo(s.end) ? `Open now · ends ${sdate(s.end)} (${daysTo(s.end) + 1} days left)` : 'Open now · last day today') : `Opens ${s.start.toLocaleDateString([], {weekday: 'short', month: 'short', day: 'numeric'})} · in ${daysTo(s.start)} day${daysTo(s.start) === 1 ? '' : 's'}`}</span></div>`;
  $('seasonNow').innerHTML = `<h3>${open.length ? 'Open now' : 'Next up'}</h3><div class="scards">${open.length ? open.map(s => card(s, true)).join('') : next.slice(0, 1).map(s => card(s, false)).join('')}</div>`;
  const badge = s => s.start <= now ? '<span class="sbadge open">Open</span>' : `<span class="sbadge${daysTo(s.start) <= 14 ? ' soon' : ''}">in ${daysTo(s.start)} d</span>`;
  $('seasonList').innerHTML = `<h3>Coming up</h3><ul class="seasonlist">${list.map(s => `<li><span class="sinfo"><b>${ICON[s.kind]} ${esc(s.name)}${s.expected ? '<span class="exp">expected</span>' : ''}</b>
    <small>${sdate(s.start)} – ${sdate(s.end, s.start.getFullYear() !== s.end.getFullYear())}${s.start.getFullYear() !== now.getFullYear() && s.start.getFullYear() === s.end.getFullYear() ? ', ' + s.start.getFullYear() : ''} · ${esc(s.note)}</small></span>${badge(s)}</li>`).join('')}</ul>
    <p class="note">Deer & bear: legal hours are 30 min before sunrise to 30 min after sunset (see the shooting-hours button for today's times).</p>`;
}
// bottom-left chips (season, sun, wind) can be tucked away with the arrow button
function setChips(show) {
  $('chips').classList.toggle('min', !show); store.set('chipsShown', show);
  $('chipsToggle').setAttribute('aria-expanded', show); $('chipsToggle').title = show ? 'Hide' : 'Show season, sun and wind';
}
setChips(store.get('chipsShown', true));
$('chipsToggle').onclick = () => setChips($('chips').classList.contains('min'));
$('seasonBtn').onclick = () => { openPanel('season'); renderSeasons(); };
$('zoneTabs').onclick = e => { const b = e.target.closest('button[data-zone]'); if (!b) return; zone = b.dataset.zone; zoneManual = true; store.set('zone', zone); store.set('zoneManual', true); renderSeasons(); renderWmu(); };
$('seasonWmu').onclick = e => { if (!e.target.closest('#zoneAuto')) return; zoneManual = false; store.set('zoneManual', false); if (wmuNow) { zone = wmuNow.zone; store.set('zone', zone); } renderSeasons(); renderWmu(); };

/* ---------- WMU: which Wildlife Management Unit (and zone) you're in ---------- */
const NORTH_WMUS = ['5A','5C','5F','5G','5H','5J','6A','6C','6F','6G','6H','6J','6K','6N'];
const zoneOfWmu = u => NORTH_WMUS.includes(u) ? 'N' : 'S';
let wmuNow = null, wmuBusy = false, wmuAt = null;
const wmuCache = store.get('wmuCache', {});   // rounded spot -> unit, so it works with no service
const wmuKey = p => `${p.lat.toFixed(2)},${p.lng.toFixed(2)}`;
async function checkWmu(force) {
  const p = me || map.getCenter(), src = me ? 'gps' : 'map';
  if (!force && wmuAt && wmuAt.src === src && distM(wmuAt, p) < 400) return;
  if (wmuBusy) return; wmuBusy = true;
  let unit = null;
  try {
    if (offline) throw new Error('offline');
    const q = new URLSearchParams({geometry: `${p.lng},${p.lat}`, geometryType: 'esriGeometryPoint', inSR: '4326', spatialRel: 'esriSpatialRelIntersects', outFields: '*', returnGeometry: 'false', f: 'json'});
    const j = await (await fetch(`${NYS_WMU}/4/query?${q}`)).json();
    const a = j.features?.[0]?.attributes;
    if (a) unit = String(a.UNIT ?? Object.values(a).find(v => /^[1-9][A-Z]{1,2}$/.test(String(v).trim())) ?? '').trim().toUpperCase() || null;
    if (j.features) { wmuCache[wmuKey(p)] = unit; const ks = Object.keys(wmuCache); if (ks.length > 300) delete wmuCache[ks[0]]; store.set('wmuCache', wmuCache); }
    else throw new Error('no data');
  } catch { unit = wmuCache[wmuKey(p)] ?? (wmuNow && distM(wmuAt || p, p) < 3000 ? wmuNow.unit : null); }
  wmuBusy = false; wmuAt = {lng: p.lng, lat: p.lat, src};
  wmuNow = unit ? {unit, zone: zoneOfWmu(unit), src} : null;
  if (wmuNow && !zoneManual && zone !== wmuNow.zone) { zone = wmuNow.zone; store.set('zone', zone); }
  renderWmu(); renderSeasons();
}
function renderWmu() {
  const zname = z => z === 'N' ? 'Northern Zone' : 'Southern Zone';
  $('wmuBtn').hidden = !wmuNow;
  if (wmuNow) $('wmuTxt').textContent = `WMU ${wmuNow.unit} · ${zname(wmuNow.zone)}`;
  $('seasonWmu').innerHTML = !wmuNow ? '<p class="note">Your WMU shows here when the app can tell where you are (inside New York).</p>'
    : `<div class="scard"><b>📍 WMU ${esc(wmuNow.unit)} · ${zname(wmuNow.zone)}</b><span>${wmuNow.src === 'gps' ? 'Where you are now' : 'At the center of the map (turn on GPS for your spot)'}</span></div>`
      + (zoneManual && zone !== wmuNow.zone ? `<p class="note">Showing ${zname(zone)} dates because you picked it. <button type="button" id="zoneAuto" class="linkbtn">Use my WMU</button></p>` : '');
}
$('wmuBtn').onclick = () => { openPanel('season'); renderSeasons(); };
map.on('moveend', () => { if (!me) checkWmu(); });
setInterval(() => checkWmu(), 60e3);
setTimeout(() => checkWmu(true), 1500);
renderWmu();
renderSeasons();
setInterval(renderSeasons, 30 * 60e3);
map.on('moveend', renderSun);
setInterval(renderSun, 30e3);
renderSun();

/* ---------- offline areas ---------- */
// Each saved area is its own cache ("ridgeline-off-<id>"); sw.js serves map tiles from these caches with no service.
const OFF_ZOOM = {img: [10, 16], dem: [10, 15], dec: [11, 15], topo: [10, 16]};
const MAX_TILES = 15000;
let savedParcels = [];
let offAreas = store.get('offAreas', []);
const MERC = 20037508.342789244;
const tileRange = (b, z) => {
  const n = 2 ** z, x = lng => Math.floor((lng + 180) / 360 * n), y = lat => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n); };
  return {x0: x(b.w), x1: x(b.e), y0: y(b.n), y1: y(b.s)};
};
function* tilesIn(b, [z0, z1]) { for (let z = z0; z <= z1; z++) { const r = tileRange(b, z); for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) yield [z, x, y]; } }
const countTiles = (b, zr) => { let n = 0; for (let z = zr[0]; z <= zr[1]; z++) { const r = tileRange(b, z); n += (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1); } return n; };
const bbox3857 = (z, x, y) => { const sz = 2 * MERC / 2 ** z, minx = -MERC + x * sz, maxy = MERC - y * sz; return [minx, maxy - sz, minx + sz, maxy].join(','); };
const fill = (t, z, x, y) => t.replace('{z}', z).replace('{x}', x).replace('{y}', y);
const bboxHit = (f, b) => { const c = f.bbox; return c && !(c[2] < b.getWest() || c[0] > b.getEast() || c[3] < b.getSouth() || c[1] > b.getNorth()); };
// cache key: round the box numbers so our copy matches the map's own request
const normKey = u => u.replace(/([?&]bbox=)([^&]+)/, (m, k, v) => k + decodeURIComponent(v).split(',').map(n => Math.round(+n)).join(','));
const mb = n => (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
function viewArea() {
  const b = map.getBounds(), pad = 0.05, w = b.getEast() - b.getWest(), h = b.getNorth() - b.getSouth();
  return {w: b.getWest() - w * pad, e: b.getEast() + w * pad, s: b.getSouth() - h * pad, n: b.getNorth() + h * pad};
}
function offPlan(b) {
  const urls = [];
  for (const [z, x, y] of tilesIn(b, OFF_ZOOM.img)) urls.push(fill(USGS_IMG, z, x, y));
  for (const [z, x, y] of tilesIn(b, OFF_ZOOM.topo)) urls.push(fill(USGS_TOPO, z, x, y));
  for (const [z, x, y] of tilesIn(b, OFF_ZOOM.dem)) urls.push(fill(TERRARIUM, z, x, y));
  for (const [z, x, y] of tilesIn(b, OFF_ZOOM.dec)) urls.push(exportUrl(NYS_DEC, 'show:2').replace('{bbox-epsg-3857}', bbox3857(z, x, y)));
  for (const [z, x, y] of tilesIn(b, [11, 14])) urls.push(exportUrl(FISH_SVC, 'show:2').replace('{bbox-epsg-3857}', bbox3857(z, x, y)));
  urls.push('https://demotiles.maplibre.org/font/Open%20Sans%20Semibold/0-255.pbf');
  for (const d of depthIdx || []) if (d.b[0] < b.e && d.b[2] > b.w && d.b[1] < b.n && d.b[3] > b.s) urls.push(depthUrl(d));
  return urls;
}
function estimate() {
  const b = viewArea(), n = countTiles(b, OFF_ZOOM.img) + countTiles(b, OFF_ZOOM.topo) + countTiles(b, OFF_ZOOM.dem) + countTiles(b, OFF_ZOOM.dec) + countTiles(b, [11, 14]);
  const miles = ((b.e - b.w) * 69 * Math.cos((b.n + b.s) / 2 * Math.PI / 180)) * ((b.n - b.s) * 69);
  return {b, n, miles, bytes: n * 28000};
}
function renderOff() {
  const est = estimate(), tooBig = est.n > MAX_TILES, tooSmall = map.getZoom() < 9.5;
  $('offEst').innerHTML = tooSmall || tooBig
    ? `<b>Zoom in closer.</b> This view is too big to save (about ${Math.round(est.miles).toLocaleString()} sq mi). Save up to about 25 sq mi at a time.`
    : `This view: about <b>${est.miles.toFixed(1)} sq mi</b>, roughly <b>${mb(est.bytes)}</b> (${est.n.toLocaleString()} map pieces).`;
  $('offSave').disabled = tooBig || tooSmall || !!offJob;
  $('offList').innerHTML = offAreas.length ? offAreas.map(a => `<li><div><b>${esc(a.name)}</b><small>${new Date(a.created).toLocaleDateString()} · ${mb(a.bytes || 0)} · ${(a.parcels || 0).toLocaleString()} properties${a.failed ? ` · ${a.failed} pieces missing` : ''}</small></div>
      <button type="button" data-go="${esc(a.id)}">Go</button><button type="button" class="danger" data-del="${esc(a.id)}">Delete</button></li>`).join('')
    : '<li class="note">No saved areas yet.</li>';
  map.getSource('offAreas')?.setData({type:'FeatureCollection', features: offAreas.map(a => ({type:'Feature', properties:{}, geometry:{type:'Polygon', coordinates:[[[a.b.w, a.b.s], [a.b.e, a.b.s], [a.b.e, a.b.n], [a.b.w, a.b.n], [a.b.w, a.b.s]]]}}))});
  navigator.storage?.estimate?.().then(e => { $('offUse').textContent = `Phone storage used by this app: ${mb(e.usage || 0)}`; }).catch(() => {});
}
async function loadSavedParcels() {
  const all = [];
  for (const a of offAreas) {
    try { const r = await caches.match(`https://ridgeline.offline/parcels/${a.id}.json`); if (r) all.push(...(await r.json())); } catch {}
  }
  savedParcels = all;
}
let offJob = null;
async function saveArea() {
  if (offJob || !('caches' in window)) return;
  if (offline) return toast('Connect to Wi-Fi or service to save an area');
  const est = estimate(); if (est.n > MAX_TILES) return;
  const id = Date.now().toString(36), name = $('offName').value.trim() || `Area ${offAreas.length + 1}`, b = est.b;
  const cache = await caches.open('ridgeline-off-' + id);
  navigator.storage?.persist?.().catch(() => {});
  offJob = {cancel: false}; const job = offJob;
  const urls = offPlan(b);
  const steps = urls.length + 3; let done = 0, bytes = 0, failed = 0;
  const prog = msg => { $('offBar').style.width = (100 * done / steps).toFixed(1) + '%'; $('offMsg').textContent = msg || `Saving map… ${Math.round(100 * done / steps)}%`; };
  $('offProg').hidden = false; $('offSave').disabled = true; prog();
  // map pieces, 6 at a time
  let k = 0;
  const worker = async () => {
    while (k < urls.length && !job.cancel) {
      const u = urls[k++];
      try {
        const r = await fetch(u, {mode: 'cors'});
        if (r.ok) { const blob = await r.clone().blob(); bytes += blob.size; await cache.put(normKey(u), r); } else failed++;
      } catch { failed++; }
      done++; if (done % 10 === 0) prog();
    }
  };
  await Promise.all(Array.from({length: 6}, worker));
  if (job.cancel) { await caches.delete('ridgeline-off-' + id); offJob = null; $('offProg').hidden = true; renderOff(); return toast('Download canceled'); }
  // property lines + owners, in ~1 km squares so big counties don't cut the answer short
  prog('Saving property lines and owners…');
  const parcelUrls = [parcelUrl(), ...COUNTY_SERVICES.filter(c => c.mode === 'query').map(c => `${c.url}/${c.qlayer}`)].filter(Boolean);
  const feats = new Map(), step = 0.01;
  for (let x = b.w; x < b.e && !job.cancel; x += step) for (let y = b.s; y < b.n && !job.cancel; y += step) {
    for (const u of parcelUrls) {
      const q = new URLSearchParams({where:'1=1', geometry: JSON.stringify({xmin: x, ymin: y, xmax: Math.min(x + step, b.e), ymax: Math.min(y + step, b.n), spatialReference: {wkid: 4326}}),
        geometryType:'esriGeometryEnvelope', inSR:'4326', spatialRel:'esriSpatialRelIntersects', outFields:'*', outSR:'4326'});
      try {
        for (const f of await arcQuery(u, q)) {
          const ring = f.geometry.coordinates[0] || []; if (!ring.length) continue;
          const key = JSON.stringify(ring[0]) + ring.length;
          if (!feats.has(key)) {
            let w = 180, s2 = 90, e = -180, n = -90;
            for (const poly of f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [f.geometry.coordinates]) for (const [px, py] of poly[0]) { w = Math.min(w, px); e = Math.max(e, px); s2 = Math.min(s2, py); n = Math.max(n, py); }
            feats.set(key, {...f, bbox: [w, s2, e, n]});
          }
        }
      } catch {}
    }
  }
  done++; prog();
  const pBody = JSON.stringify([...feats.values()]); bytes += pBody.length;
  await cache.put(`https://ridgeline.offline/parcels/${id}.json`, new Response(pBody, {headers: {'Content-Type': 'application/json'}}));
  // 24-hour wind forecast for the area
  prog('Saving wind forecast…');
  try {
    const q = new URLSearchParams({latitude: ((b.n + b.s) / 2).toFixed(3), longitude: ((b.e + b.w) / 2).toFixed(3), hourly: 'wind_speed_10m,wind_direction_10m,wind_gusts_10m', wind_speed_unit: 'mph', timezone: 'auto', forecast_hours: '48'});
    const j = await (await fetch(`https://api.open-meteo.com/v1/forecast?${q}`)).json();
    store.set('windSaved', {at: Date.now(), hours: j.hourly.time.map((t, i) => ({t, deg: j.hourly.wind_direction_10m[i], mph: Math.round(j.hourly.wind_speed_10m[i]), gust: Math.round(j.hourly.wind_gusts_10m[i])}))});
  } catch {}
  done = steps; prog('Saved');
  offAreas.push({id, name, b, created: Date.now(), bytes, parcels: feats.size, failed});
  store.set('offAreas', offAreas); await loadSavedParcels();
  offJob = null; $('offName').value = ''; setTimeout(() => { $('offProg').hidden = true; }, 1200);
  renderOff();
  toast(`Saved “${name}” for offline use${failed ? ` (${failed} pieces couldn't be saved)` : ''}`);
}
async function deleteArea(id) {
  await caches.delete('ridgeline-off-' + id).catch(() => {});
  offAreas = offAreas.filter(a => a.id !== id); store.set('offAreas', offAreas);
  await loadSavedParcels(); renderOff(); toast('Offline area deleted');
}
let delOffArmed = null;
$('offList').onclick = e => {
  const g = e.target.closest('[data-go]'), d = e.target.closest('[data-del]');
  if (g) { const a = offAreas.find(x => x.id === g.dataset.go); if (a) { map.fitBounds([[a.b.w, a.b.s], [a.b.e, a.b.n]], {padding: 20}); if (matchMedia('(max-width:600px)').matches) panels.off.hidden = true; } }
  if (d) {
    if (delOffArmed !== d.dataset.del) { delOffArmed = d.dataset.del; d.textContent = 'Tap again'; setTimeout(() => { delOffArmed = null; renderOff(); }, 3000); return; }
    delOffArmed = null; deleteArea(d.dataset.del);
  }
};
$('btnOff').onclick = () => { renderOff(); openPanel('off'); };
$('offSave').onclick = saveArea;
$('offCancel').onclick = () => { if (offJob) offJob.cancel = true; };
map.on('moveend', () => { if (!panels.off.hidden) renderOff(); });
function setOffline(off) {
  offline = off; $('offBadge').hidden = !off;
  applyLayers(); loadArcParcels();
  if (!off) fetchWind(true); else fetchWind(true);
}
window.addEventListener('online', () => setOffline(false));
window.addEventListener('offline', () => setOffline(true));

/* ---------- share a pin with a buddy ---------- */
// The pin travels inside the link itself (no account or server needed).
const b64u = str => btoa(unescape(encodeURIComponent(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = str => decodeURIComponent(escape(atob(str.replace(/-/g, '+').replace(/_/g, '/'))));
function pinLink(w) {
  const data = {n: w.name, t: w.type, a: +w.lat.toFixed(6), o: +w.lng.toFixed(6)};
  if (w.winds?.length) data.w = w.winds;
  if (w.notes) data.x = w.notes.slice(0, 300);
  return location.origin + location.pathname + '#pin=' + b64u(JSON.stringify(data));
}
async function sharePin(w) {
  const url = pinLink(w);
  const text = `${w.name} (${typeOf(w.type).label})${w.winds?.length ? ' · good winds ' + w.winds.join(' ') : ''}`;
  try {
    if (navigator.share) { await navigator.share({title: w.name, text, url}); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(text + '\n' + url); toast('Link copied. Paste it into a text to your buddy.'); }
  catch { toast('Could not open sharing on this phone'); }
}
function readPinLink(str) {
  const m = String(str || '').match(/#pin=([A-Za-z0-9_-]+)/); if (!m) return null;
  try {
    const d = JSON.parse(unb64u(m[1]));
    if (!isFinite(d.a) || !isFinite(d.o) || Math.abs(d.a) > 90 || Math.abs(d.o) > 180) return null;
    return {name: String(d.n || 'Shared pin').slice(0, 60), type: TYPES.some(t => t.id === d.t) ? d.t : 'other', lat: +d.a, lng: +d.o,
      winds: Array.isArray(d.w) ? d.w.filter(x => DIRS.includes(x)) : [], notes: String(d.x || '').slice(0, 300)};
  } catch { return null; }
}
let sharedMk = null;
function offerSharedPin(sp) {
  map.flyTo({center: [sp.lng, sp.lat], zoom: Math.max(map.getZoom(), 16)});
  try { setHi(null); } catch {}
  sharedMk?.remove();
  sharedMk = new maplibregl.Marker({color: typeOf(sp.type).color}).setLngLat([sp.lng, sp.lat]).addTo(map);
  const have = wps.find(w => Math.abs(w.lat - sp.lat) < 1e-5 && Math.abs(w.lng - sp.lng) < 1e-5);
  showInfo(`<span class="tag wp">Shared with you</span><h2>${esc(sp.name)}</h2>` + kv([
    ['Type', typeOf(sp.type).label], ['Coordinates', fmt(sp.lat, sp.lng)], ['Good winds', sp.winds.join(', ')], ['Notes', sp.notes]
  ]) + `<div class="btnrow">${have ? '<span class="note">Already in your pins</span>' : '<button class="primary" id="spAdd">Add to my pins</button>'}<button id="spNo">Close</button></div>`);
  $('spNo').onclick = () => { $('info').hidden = true; sharedMk?.remove(); };
  if (!have) $('spAdd').onclick = () => {
    const w = {id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ...sp, created: Date.now()};
    wps.push(w); saveWps(); sharedMk?.remove(); $('info').hidden = true; toast(`Added “${sp.name}” to your pins`);
  };
  if (location.hash.startsWith('#pin=')) history.replaceState(null, '', location.pathname + location.search);
}
function checkPinLink() {
  const sp = readPinLink(location.hash); if (sp) return offerSharedPin(sp);
  const m = location.hash.match(/^#(import|move)=([A-Za-z0-9_-]+)/); if (m) offerImport(m[2], m[1] === 'move');
}

/* ---------- moving to the new web address ---------- */
// Pins and settings live in the browser per web address, so the old address hands them to the
// new one inside a link (in the #part, which never leaves the phone). Old links (#import=) still work.
const NEW_HOME = 'https://scrapeline.github.io/';
const OLD_HOSTS = ['bullytrades.github.io', 'huntridgeline.github.io'];
const MOVE_KEYS = ['prefs', 'mode', 'view', 'parcel', 'zone', 'zoneManual', 'finder', 'chipsShown', 'compassAsked'];
const isOldHome = OLD_HOSTS.includes(location.hostname);
async function gz(str, back) {
  const cs = back ? new DecompressionStream('gzip') : new CompressionStream('gzip');
  const body = back ? new Blob([str]).stream() : new Blob([new TextEncoder().encode(str)]).stream();
  const buf = await new Response(body.pipeThrough(cs)).arrayBuffer();
  return back ? new TextDecoder().decode(buf) : new Uint8Array(buf);
}
const bytesB64u = u8 => { let b = ''; for (let i = 0; i < u8.length; i += 0x8000) b += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const b64uBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function seenAll() {
  if (!('caches' in window)) return {};
  try { const c = await caches.open(SEEN), out = {}; for (const r of await c.keys()) { const m = r.url.match(/ridgeline\.seen\/([-\d]+_[-\d]+)\.json$/); if (m) out[m[1]] = await (await c.match(r)).json(); } return out; } catch { return {}; }
}
async function moveLink() {
  const settings = {}; for (const k of MOVE_KEYS) { const v = store.get(k, undefined); if (v !== undefined) settings[k] = v; }
  const recording = store.get('recording', null);
  const tries = [{wps, tracks, recording, settings, perms, seen: await seenAll()}, {wps, tracks, recording, settings, perms}, {wps, tracks: [], recording: null, settings, perms}];
  const canZ = 'CompressionStream' in window;
  for (const d of tries) {
    const json = JSON.stringify(d);
    const link = canZ ? NEW_HOME + '#move=' + bytesB64u(await gz(json)) : NEW_HOME + '#import=' + b64u(json);
    if (link.length < 1500000 || d === tries[tries.length - 1]) return {link, full: d === tries[0], noTracks: d === tries[2]};
  }
}
async function goMove() {
  toast('Packing your pins and settings…');
  const {link, noTracks} = await moveLink();
  if (noTracks) toast('Too many tracks to carry over: export them as GPX first');
  store.set('movedAt', Date.now());
  location.href = link;
}
// iPhone keeps every home-screen app's storage apart (and apart from Safari), so a link can land
// in the wrong place. Copy & paste crosses between them, so that is the main way to move.
const moveCode = () => moveLink().then(r => 'Scrapeline move code (paste it in the app: Pins, then Paste my stuff)\n' + r.link.split('#')[1]);
function showCode(text) {
  showInfo(`<h2>Copy this code</h2><p>Your phone would not let the app copy it. Press and hold in the box, tap <b>Select All</b>, then <b>Copy</b>.</p><textarea id="mvCode" readonly rows="5" style="width:100%">${esc(text)}</textarea>`);
  const t = $('mvCode'); t.focus(); t.select();
}
async function copyMove() {
  const textP = moveCode();
  try {
    if (window.ClipboardItem && navigator.clipboard?.write) await navigator.clipboard.write([new ClipboardItem({'text/plain': textP.then(t => new Blob([t], {type: 'text/plain'}))})]);
    else await navigator.clipboard.writeText(await textP);
  } catch { return showCode(await textP); }
  store.set('movedAt', Date.now());
  showInfo(`<span class="tag wp">Copied</span><h2>Now paste it in the new app</h2><ol class="steps"><li>Open <b>scrapeline.github.io</b> in Safari and add it to your home screen (Share, then Add to Home Screen), if you have not yet.</li><li>Open the <b>Scrapeline</b> app from your home screen.</li><li>Tap <b>Pins</b>, then <b>Paste my stuff</b>.</li></ol><p class="note">Keep this one until you see your pins in the other one.</p>`);
}
if (isOldHome) {
  $('moveBtn').hidden = false;
  $('moveBtn').textContent = 'Copy my stuff for the new app';
  $('moveBtn').onclick = copyMove;
  // tell everyone once per visit (less often after they have moved)
  const moved = store.get('movedAt', 0);
  if (!location.hash && Date.now() - moved > 7 * 864e5) setTimeout(() => {
    if (!$('info').hidden) return;
    showInfo(`<span class="tag wp">New address</span><h2>Scrapeline has moved</h2><p>The app now lives at <b>scrapeline.github.io</b>. Bring your pins, tracks, settings and looked-up landowners with you:</p><ol class="steps"><li>Tap <b>Copy my stuff</b>.</li><li>Open the new Scrapeline app (add it to your home screen first).</li><li>Tap <b>Pins</b>, then <b>Paste my stuff</b>.</li></ol><p class="note">This address keeps working for now, so nothing is lost.</p><div class="btnrow"><button class="primary" id="mvYes">Copy my stuff</button><button id="mvLink">Open by link</button><button id="mvNo">Later</button></div>`);
    $('mvYes').onclick = copyMove;
    $('mvLink').onclick = goMove;
    $('mvNo').onclick = () => { $('info').hidden = true; };
  }, 1500);
} else {
  // also on the new address: move between Safari and the home-screen app, or to a new phone
  $('moveBtn').hidden = false;
  $('moveBtn').onclick = copyMove;
  $('moveBtn').textContent = 'Copy my stuff';
  $('pasteBtn').hidden = false;
  const takeCode = text => { const m = String(text || '').match(/(import|move)=([A-Za-z0-9_-]{20,})/); if (!m) return false; offerImport(m[2], m[1] === 'move'); return true; };
  const pasteBox = () => {
    showInfo(`<h2>Paste your move code</h2><p>Press and hold in the box and tap <b>Paste</b>.</p><textarea id="pasteArea" rows="5" style="width:100%"></textarea><div class="btnrow"><button class="primary" id="pasteGo">Bring it over</button></div>`);
    $('pasteGo').onclick = () => { if (!takeCode($('pasteArea').value)) toast('That is not a move code. Tap Copy my stuff again.'); };
  };
  $('pasteBtn').onclick = async () => {
    try { const t = await navigator.clipboard.readText(); if (takeCode(t)) return; toast('No move code copied yet. Tap Copy my stuff in the other app first.'); }
    catch { pasteBox(); }
  };
}
async function offerImport(code, zipped) {
  let d; try { d = JSON.parse(zipped ? await gz(b64uBytes(code), true) : unb64u(code)); } catch { return toast('That move link did not work'); }
  history.replaceState(null, '', location.pathname + location.search);
  const newW = (d.wps || []).filter(w => isFinite(w.lat) && isFinite(w.lng) && !wps.some(x => x.id === w.id || (Math.abs(x.lat - w.lat) < 1e-6 && Math.abs(x.lng - w.lng) < 1e-6)));
  const newT = (d.tracks || []).filter(t => Array.isArray(t.pts) && !tracks.some(x => x.id === t.id));
  const hasSet = d.settings && Object.keys(d.settings).length, seenN = d.seen ? Object.keys(d.seen).length : 0;
  const newP = (d.perms || []).filter(x => x && x.key && !perms.some(y => y.key === x.key && (y.updated || 0) >= (x.updated || 0)));
  if (!newW.length && !newT.length && !hasSet && !seenN && !newP.length) return toast('Your pins and tracks are already here');
  const bits = [`${newW.length} pin${newW.length === 1 ? '' : 's'}`, `${newT.length} track${newT.length === 1 ? '' : 's'}`];
  if (newP.length) bits.push(`${newP.length} landowner permission${newP.length === 1 ? '' : 's'}`);
  if (hasSet) bits.push('your map settings'); if (seenN) bits.push('landowners you looked up');
  showInfo(`<span class="tag wp">Welcome to Scrapeline</span><h2>Bring your stuff over?</h2><p>${bits.slice(0, -1).join(', ')} and ${bits[bits.length - 1]} from your other app.</p><div class="btnrow"><button class="primary" id="impYes">Add them</button><button id="impNo">Not now</button></div>`);
  $('impNo').onclick = () => { $('info').hidden = true; };
  $('impYes').onclick = async () => {
    wps.push(...newW); saveWps();
    tracks.push(...newT); store.set('tracks', tracks);
    if (newP.length) { perms = perms.filter(y => !newP.some(x => x.key === y.key)).concat(newP); store.set('perms', perms); }
    if (d.recording && !store.get('recording', null)) store.set('recording', d.recording);
    if (hasSet) for (const k of MOVE_KEYS) if (k in d.settings) store.set(k, d.settings[k]);
    if (seenN && 'caches' in window) try { const c = await caches.open(SEEN); for (const [k, v] of Object.entries(d.seen)) await c.put(`https://ridgeline.seen/${k}.json`, new Response(JSON.stringify(v), {headers: {'Content-Type': 'application/json'}})); } catch {}
    $('info').hidden = true; toast(`Added ${newW.length} pins and ${newT.length} tracks`);
    setTimeout(() => location.reload(), 1200);   // reload so the moved settings take effect
  };
}
window.addEventListener('hashchange', checkPinLink);

/* ---------- tracks: record the walk in ---------- */
const TRK_COLORS = ['#3fa9ff', '#ffd23f', '#c77dff', '#2fd3a0', '#ff8fab', '#ffffff'];
let tracks = store.get('tracks', []);
let rec = store.get('recording', null);   // {pts:[[lng,lat,time]], start, paused}
let recWatch = null, wakeLock = null;
const trkDist = pts => { let d = 0; for (let k = 1; k < pts.length; k++) d += distM({lng: pts[k - 1][0], lat: pts[k - 1][1]}, {lng: pts[k][0], lat: pts[k][1]}); return d; };
const miles = m => m < 160 ? Math.round(m * 1.09361) + ' yd' : (m / 1609.34).toFixed(2) + ' mi';
const line = pts => ({type:'Feature', properties:{}, geometry:{type:'LineString', coordinates: pts.map(p => [p[0], p[1]])}});
function drawTracks() {
  map.getSource('tracks')?.setData({type:'FeatureCollection', features: tracks.filter(t => t.visible && t.pts.length > 1).map(t => ({...line(t.pts), properties:{color: t.color}}))});
  map.getSource('rec')?.setData({type:'FeatureCollection', features: rec && rec.pts.length > 1 ? [line(rec.pts)] : []});
  map.getSource('recStart')?.setData({type:'FeatureCollection', features: rec && rec.pts.length ? [{type:'Feature', properties:{}, geometry:{type:'Point', coordinates: rec.pts[0].slice(0, 2)}}] : []});
}
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && rec && !rec.paused) { keepAwake(true); startWatch(); } });
function startWatch() {
  if (recWatch != null || !navigator.geolocation) return;
  recWatch = navigator.geolocation.watchPosition(pos => {
    if (!rec || rec.paused) return;
    const {longitude: lng, latitude: lat, accuracy} = pos.coords;
    if (accuracy > 35) return;                        // skip poor GPS fixes
    const last = rec.pts[rec.pts.length - 1];
    if (last && distM({lng: last[0], lat: last[1]}, {lng, lat}) < 4) return;  // ignore jitter while standing still
    rec.pts.push([+lng.toFixed(6), +lat.toFixed(6), Date.now()]);
    store.set('recording', rec);
    updateMe(pos);
    drawTracks(); renderRec();
  }, err => { if (err.code === 1) toast('Location is blocked. Allow location for this app in Settings to record tracks.'); }, {enableHighAccuracy: true, maximumAge: 0});
}
function stopWatch() { if (recWatch != null) navigator.geolocation.clearWatch(recWatch); recWatch = null; }
function renderRec() {
  const on = !!rec;
  $('recChip').hidden = !on; $('btnTrk').setAttribute('aria-pressed', on);
  $('trkIdle').hidden = on; $('trkLive').hidden = !on;
  if (on) {
    const d = trkDist(rec.pts), t = Date.now() - rec.start;
    const back = rec.pts.length && me ? distM(me, {lng: rec.pts[0][0], lat: rec.pts[0][1]}) : 0;
    $('recChip').textContent = `${rec.paused ? 'Paused' : 'Recording'} · ${miles(d)} · ${dur(t)}`;
    $('recChip').classList.toggle('paused', !!rec.paused);
    $('trkStats').innerHTML = `<div><small>Distance</small><b>${miles(d)}</b></div><div><small>Time</small><b>${dur(t)}</b></div><div><small>Back to start</small><b>${rec.pts.length && me ? miles(back) : '—'}</b></div>`;
    $('trkPause').textContent = rec.paused ? 'Resume' : 'Pause';
    if (!rec.pts.length) $('trkHint').textContent = 'Waiting for a good GPS fix… step outside if it takes a while.';
    else $('trkHint').textContent = 'Keep the app open: the screen stays on while recording. If you lock the phone, recording pauses until you come back.';
  }
  $('trkList').innerHTML = tracks.length ? tracks.slice().reverse().map(t => `<li>
      <span class="tsw" style="background:${t.color}"></span>
      <div><b>${esc(t.name)}</b><small>${new Date(t.created).toLocaleDateString()} · ${miles(t.dist)} · ${dur(t.dur)}</small></div>
      <button type="button" data-show="${esc(t.id)}" aria-pressed="${t.visible}">${t.visible ? 'Hide' : 'Show'}</button>
      <button type="button" data-gpx="${esc(t.id)}">GPX</button>
      <button type="button" class="danger" data-tdel="${esc(t.id)}">Delete</button></li>`).join('')
    : '<li class="note">No saved tracks yet.</li>';
}
$('trkStart').onclick = () => {
  if (!navigator.geolocation) return toast('GPS not available');
  rec = {pts: me && accFix != null && accFix <= 35 ? [[+me.lng.toFixed(6), +me.lat.toFixed(6), Date.now()]] : [], start: Date.now(), paused: false}; store.set('recording', rec);
  keepAwake(true); startWatch(); renderRec(); drawTracks();
  toast('Recording your track');
};
$('trkPause').onclick = () => {
  if (!rec) return; rec.paused = !rec.paused; store.set('recording', rec);
  keepAwake(!rec.paused); renderRec();
};
$('trkStop').onclick = () => {
  if (!rec) return;
  stopWatch(); keepAwake(false);
  if (rec.pts.length > 1) {
    const name = $('trkName').value.trim() || `Walk in ${new Date(rec.start).toLocaleDateString([], {month: 'short', day: 'numeric'})}`;
    tracks.push({id: Date.now().toString(36), name, created: rec.start, pts: rec.pts, dist: trkDist(rec.pts), dur: Date.now() - rec.start, visible: true, color: TRK_COLORS[tracks.length % TRK_COLORS.length]});
    store.set('tracks', tracks); toast(`Saved “${name}”`);
  } else toast('Track too short to save');
  rec = null; store.set('recording', null); $('trkName').value = '';
  drawTracks(); renderRec();
};
$('trkDiscard').onclick = () => {
  if (!rec) return;
  if (!$('trkDiscard').dataset.armed) { $('trkDiscard').dataset.armed = '1'; $('trkDiscard').textContent = 'Tap again to discard'; setTimeout(() => { delete $('trkDiscard').dataset.armed; $('trkDiscard').textContent = 'Discard'; }, 3000); return; }
  delete $('trkDiscard').dataset.armed; $('trkDiscard').textContent = 'Discard';
  stopWatch(); keepAwake(false); rec = null; store.set('recording', null); drawTracks(); renderRec(); toast('Recording discarded');
};
const gpxTrack = t => `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Scrapeline Hunt Map" xmlns="http://www.topografix.com/GPX/1/1">\n<trk><name>${xml(t.name)}</name><trkseg>\n` +
  t.pts.map(p => `<trkpt lat="${p[1]}" lon="${p[0]}"><time>${new Date(p[2]).toISOString()}</time></trkpt>`).join('\n') + '\n</trkseg></trk>\n</gpx>\n';
let tdelArmed = null;
$('trkList').onclick = e => {
  const sh = e.target.closest('[data-show]'), gx = e.target.closest('[data-gpx]'), dl = e.target.closest('[data-tdel]');
  if (sh) {
    const t = tracks.find(x => x.id === sh.dataset.show); t.visible = !t.visible; store.set('tracks', tracks); drawTracks(); renderRec();
    if (t.visible && t.pts.length) { const xs = t.pts.map(p => p[0]), ys = t.pts.map(p => p[1]); map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], {padding: 60, maxZoom: 17}); }
  }
  if (gx) { const t = tracks.find(x => x.id === gx.dataset.gpx); download(t.name.replace(/[^\w -]+/g, '') + '.gpx', gpxTrack(t), 'application/gpx+xml'); }
  if (dl) {
    if (tdelArmed !== dl.dataset.tdel) { tdelArmed = dl.dataset.tdel; dl.textContent = 'Tap again'; setTimeout(() => { tdelArmed = null; renderRec(); }, 3000); return; }
    tdelArmed = null; tracks = tracks.filter(x => x.id !== dl.dataset.tdel); store.set('tracks', tracks); drawTracks(); renderRec(); toast('Track deleted');
  }
};
const openTrk = () => { renderRec(); openPanel('trk'); };
$('btnTrk').onclick = openTrk; $('recChip').onclick = openTrk;
setInterval(() => { if (rec) renderRec(); }, 5000);

// show where I am right away, without waiting for map pictures to finish loading
startLocation();
checkPinLink();
// Android etc.: compass needs no permission. iPhone: it asks the first time you tap GPS.
if (!(typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function')) startCompass();
else if (!store.get('compassAsked', false)) setTimeout(() => toast('Tip: tap GPS once to turn on the direction arrow'), 4000);
/* ---------- installable app ---------- */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});


/* ---------- fishing ---------- */
// NY statewide freshwater seasons, from DEC "Statewide Regulations Effective April 1, 2026".
// open: [month, day] to [month, day] (can wrap past New Year). cr: catch & release (artificial lures only) the rest of the year.
const FISH_REG_YEAR = 2026;
const FISH_SEASONS = [
  {name: 'Trout in streams', open: [[4, 1], [10, 15]], size: 'Any size', limit: '5 (only 2 over 12")', cr: true},
  {name: 'Brown & rainbow trout, splake (lakes & ponds)', all: true, size: 'Any size', limit: '5 (only 2 over 12")'},
  {name: 'Brook trout (lakes & ponds)', open: [[4, 1], [10, 15]], size: 'Any size', limit: '5'},
  {name: 'Lake trout', open: [[4, 1], [10, 15]], size: '21"', limit: '3'},
  {name: 'Landlocked Atlantic salmon', all: true, size: '15"', limit: '3'},
  {name: 'Black bass (largemouth & smallmouth)', open: [[6, 15], [11, 30]], size: '12"', limit: '5', cr: true},
  {name: 'Walleye', open: [[5, 1], [3, 15]], size: '15"', limit: '5'},
  {name: 'Northern pike', open: [[5, 1], [3, 15]], size: '18"', limit: '5'},
  {name: 'Pickerel', open: [[5, 1], [3, 15]], size: '15"', limit: '5'},
  {name: 'Tiger muskellunge', open: [[5, 1], [3, 15]], size: '30"', limit: '1'},
  {name: 'Muskellunge', open: [[6, 1], [11, 30]], size: '40"', limit: '1'},
  {name: 'Yellow perch', all: true, size: 'Any size', limit: '50'},
  {name: 'Crappie', all: true, size: '10"', limit: '25'},
  {name: 'Sunfish (bluegill, pumpkinseed, redbreast)', all: true, size: 'Any size', limit: '25'},
  {name: 'Lake whitefish', all: true, size: 'Any size', limit: '5'}
];
const mdNum = ([m, d]) => m * 100 + d;
function fishStatus(f, when = new Date()) {
  if (f.all) return {state: 'open', text: 'Open all year'};
  const md = (when.getMonth() + 1) * 100 + when.getDate(), a = mdNum(f.open[0]), b = mdNum(f.open[1]);
  const inSeason = a <= b ? md >= a && md <= b : md >= a || md <= b;
  const dt = ([m, d], add = 0) => { const x = new Date(when.getFullYear(), m - 1, d + add); return x; };
  // next date (on or after today) with this month/day
  const next = ([m, d], add = 0) => { let x = dt([m, d], add); if (x < today0()) x = new Date(x.getFullYear() + 1, x.getMonth(), x.getDate()); return x; };
  const fmtD = x => x.toLocaleDateString([], {month: 'short', day: 'numeric'});
  if (inSeason) { const e = next(f.open[1]); return {state: 'open', text: `Open · closes ${fmtD(e)}${daysTo(e) <= 30 ? ` (${daysTo(e)} d)` : ''}`}; }
  const o = next(f.open[0]);
  return {state: f.cr ? 'cr' : 'closed', text: `${f.cr ? 'Catch & release only, artificial lures' : 'Closed'} · opens ${fmtD(o)} (${daysTo(o)} d)`};
}
function renderFish() {
  const st = FISH_SEASONS.map(f => ({f, s: fishStatus(f)}));
  const open = st.filter(x => x.s.state === 'open'), cr = st.filter(x => x.s.state === 'cr'), closed = st.filter(x => x.s.state === 'closed');
  const soon = st.filter(x => x.s.state === 'open' && !x.f.all).map(x => ({x, d: daysTo((() => { const [m, d] = x.f.open[1]; let e = new Date(new Date().getFullYear(), m - 1, d); if (e < today0()) e.setFullYear(e.getFullYear() + 1); return e; })())})).filter(y => y.d <= 21).sort((a, b) => a.d - b.d)[0];
  const ice = [11, 0, 1, 2].includes(new Date().getMonth());
  $('fishTxt').textContent = soon ? `${soon.x.f.name.split(' (')[0]} closes in ${soon.d} d` : ice ? `Ice season · ${open.length} open` : `Fishing · ${open.length} open`;
  if (panels.fish.hidden) return;
  const row = x => `<li><span class="sinfo"><b>${esc(x.f.name)}</b><small>${esc(x.s.text)} · ${x.f.size === 'Any size' ? 'no minimum' : 'min ' + esc(x.f.size)} · limit ${esc(x.f.limit)}</small></span>
    <span class="sbadge ${x.s.state === 'open' ? 'open' : x.s.state === 'cr' ? 'soon' : 'done'}">${x.s.state === 'open' ? 'Open' : x.s.state === 'cr' ? 'C&amp;R' : 'Closed'}</span></li>`;
  $('fishNow').innerHTML = (ice ? `<div class="scard"><b>🧊 Ice fishing</b><span>Allowed on most lakes and ponds; some trout waters ban it (check special regulations). Stay off ice under about 4 inches of solid clear ice, and check it often as you walk.</span></div>` : '') +
    `<h3>Open now</h3><ul class="seasonlist">${open.map(row).join('')}</ul>` +
    (cr.length ? `<h3>Catch &amp; release only right now</h3><ul class="seasonlist">${cr.map(row).join('')}</ul>` : '') +
    (closed.length ? `<h3>Closed right now</h3><ul class="seasonlist">${closed.map(row).join('')}</ul>` : '') +
    `<p class="note">New York statewide rules (DEC, effective April 1, ${FISH_REG_YEAR}). Many waters have special rules that change these, so tap a trout stream on the map for its rules, or check
     <a href="https://dec.ny.gov/things-to-do/freshwater-fishing/regulations" target="_blank" rel="noopener">DEC fishing regulations ↗</a>. Anglers 16 and older need a NY fishing license.</p>`;
}

/* DEC fishing data: the whole state is small, so it's downloaded once and kept on the phone (works with no service) */
const FISH_KEY = 'https://ridgeline.fish/dec-water-v1.json';
let fishData = null, fishLoading = null;
async function fetchAllGeo(layer, fields, extra = '') {
  const out = [];
  for (let off = 0; off < 20000; off += 1000) {
    const j = await (await fetch(`${FISH_SVC}/${layer}/query?where=1%3D1&outFields=${fields}&outSR=4326&geometryPrecision=5&resultOffset=${off}&resultRecordCount=1000${extra}&f=geojson`)).json();
    if (!j.features) throw new Error('fishing data');
    out.push(...j.features.filter(f => f.geometry));
    if (!(j.exceededTransferLimit || j.properties?.exceededTransferLimit) && j.features.length < 1000) break;
  }
  return out;
}
const pointLabel = (k, p) => k === 'launch' ? (p.WATERBODY || 'Boat launch') : k === 'pier' ? (p.NAME || 'Fishing pier') : 'Angler parking';
function drawFish() {
  if (!fishData || !map.getSource('fishStreams')) return;
  map.getSource('fishStreams').setData({type: 'FeatureCollection', features: fishData.streams});
  map.getSource('fishPts').setData({type: 'FeatureCollection', features: fishData.pts.map(f => ({...f, properties: {...f.properties, label: pointLabel(f.properties.kind, f.properties)}}))});
}
function loadFish(force) {
  if (fishLoading && !force) return fishLoading;
  return fishLoading = (async () => {
    if (!fishData) { try { const r = await caches.match(FISH_KEY); if (r) { fishData = await r.json(); drawFish(); } } catch {} }
    if (offline || (fishData && !force && Date.now() - fishData.at < 7 * 864e5)) return;
    try {
      const tag = (fs, kind) => fs.map(f => ({...f, properties: {...f.properties, kind}}));
      const [streams, park, pier, launch] = await Promise.all([
        fetchAllGeo(0, '*', '&maxAllowableOffset=0.00004'),
        fetchAllGeo(3, 'OBJECTID,WATER,AGENCY,COMMENTS'),
        fetchAllGeo(4, 'NAME,FACILITY,DESCRIP,NOTES,ACCESSIBLE'),
        fetchAllGeo(5, 'COUNTY,WATERBODY,TOWN,MAPS,ACCESS_TYP,PARK,INVASIVE,COMMENTS,AGENCY,UNIV_ACCES,WEBLINK')]);
      fishData = {at: Date.now(), streams, pts: [...tag(park, 'park'), ...tag(pier, 'pier'), ...tag(launch, 'launch')]};
      drawFish();
      if ('caches' in window) (await caches.open('ridgeline-fish')).put(FISH_KEY, new Response(JSON.stringify(fishData)));
    } catch { if (!fishData) toast('Couldn’t load fishing spots. They’ll load when you have service.'); }
    finally { fishLoading = null; }
  })();
}

/* USGS stream gauges: live flow, water level and water temperature */
const USGS_IV = 'https://waterservices.usgs.gov/nwis/iv/';
const gauges = new Map(Object.entries(store.get('gauges', {})));   // site -> latest readings (kept for no service)
let gaugeAt = 0, gaugeBox = null;
const cToF = c => Math.round(c * 9 / 5 + 32);
function gaugeLabel(g) {
  return [g.flow != null ? `${Math.round(g.flow).toLocaleString()} cfs` : g.height != null ? `${g.height} ft` : '', g.temp != null ? `${cToF(g.temp)}°F` : ''].filter(Boolean).join(' · ');
}
function drawGauges() {
  map.getSource('gauges')?.setData({type: 'FeatureCollection', features: [...gauges.values()].map(g => ({type: 'Feature', properties: {site: g.site, label: gaugeLabel(g)}, geometry: {type: 'Point', coordinates: [g.lng, g.lat]}}))});
}
async function fetchGauges(force) {
  if (mode !== 'fish' || !prefs.gauges || offline || map.getZoom() < 7.5) return;
  const b = map.getBounds(), w = Math.max(b.getWest(), -80), e = Math.min(b.getEast(), -71.5), so = Math.max(b.getSouth(), 40.4), n = Math.min(b.getNorth(), 45.1);
  if (w >= e || so >= n) return;
  const inside = gaugeBox && w >= gaugeBox[0] && so >= gaugeBox[1] && e <= gaugeBox[2] && n <= gaugeBox[3];
  if (!force && inside && Date.now() - gaugeAt < 15 * 60e3) return;
  // ask for a bit more than the screen so small moves don't need a new request
  const pw = (e - w) * 0.3, ph = (n - so) * 0.3, box = [w - pw, so - ph, e + pw, n + ph].map(v => +v.toFixed(4));
  try {
    const j = await (await fetch(`${USGS_IV}?format=json&bBox=${box.join(',')}&parameterCd=00060,00065,00010&siteStatus=active`)).json();
    for (const ts of j.value?.timeSeries || []) {
      const si = ts.sourceInfo, site = si.siteCode[0].value, v = ts.values?.[0]?.value?.at(-1);
      if (!v || +v.value <= -999999) continue;
      const g = gauges.get(site) || {site, name: si.siteName, lat: si.geoLocation.geogLocation.latitude, lng: si.geoLocation.geogLocation.longitude};
      const code = ts.variable.variableCode[0].value, val = +v.value;
      if (code === '00060') g.flow = val; else if (code === '00065') g.height = val; else if (code === '00010') g.temp = val;
      g.time = v.dateTime; gauges.set(site, g);
    }
    gaugeAt = Date.now(); gaugeBox = box;
    const keep = [...gauges.entries()].slice(-400); store.set('gauges', Object.fromEntries(keep));
    drawGauges();
  } catch {}
}
const title = s => String(s || '').toLowerCase().replace(/\b(ny|nr|blw|abv|usgs)\b|\b\w/g, m => ({ny: 'NY', nr: 'near', blw: 'below', abv: 'above', usgs: 'USGS'}[m] || m.toUpperCase()));
async function showGauge(site) {
  const g = gauges.get(site); if (!g) return;
  setHi(null);
  const base = `<span class="tag fish">Stream gauge · USGS</span><h2>${esc(title(g.name))}</h2>`;
  const render = (trend, norm) => showInfo(base + kv([
    ['Flow', g.flow != null ? `${Math.round(g.flow).toLocaleString()} cubic ft/sec${trend.flow ? ' · ' + trend.flow : ''}` : ''],
    ['Compared to normal', norm],
    ['Water level', g.height != null ? `${g.height} ft${trend.height ? ' · ' + trend.height : ''}` : ''],
    ['Water temp', g.temp != null ? `${cToF(g.temp)}°F (${g.temp}°C)` : ''],
    ['Reading', g.time ? new Date(g.time).toLocaleString([], {weekday: 'short', hour: 'numeric', minute: '2-digit'}) : ''],
    ['From you', me ? distBearing(me, g) : '']
  ]) + `<p class="note">Higher, rising water is often muddy and fast; trout fishing is usually best near or a bit below normal flow.</p>
    <div class="btnrow"><a class="linkbtn" href="https://waterdata.usgs.gov/monitoring-location/${encodeURIComponent(site)}/" target="_blank" rel="noopener">USGS page ↗</a></div>`);
  render({}, offline ? '' : 'Checking…');
  if (offline) return;
  let trend = {}, norm = '';
  try {
    const j = await (await fetch(`${USGS_IV}?format=json&sites=${encodeURIComponent(site)}&parameterCd=00060,00065&period=PT24H`)).json();
    for (const ts of j.value?.timeSeries || []) {
      const vals = ts.values?.[0]?.value || []; if (vals.length < 2) continue;
      const a = +vals[0].value, z = +vals.at(-1).value, ch = a ? (z - a) / Math.abs(a) : 0;
      const word = Math.abs(ch) < 0.05 ? 'steady' : ch > 0 ? 'rising' : 'falling';
      trend[ts.variable.variableCode[0].value === '00060' ? 'flow' : 'height'] = `${word} (24 h)`;
    }
  } catch {}
  if (g.flow != null) {
    try {
      const t = await (await fetch(`https://waterservices.usgs.gov/nwis/stat/?format=rdb&sites=${encodeURIComponent(site)}&statReportType=daily&statTypeCd=median&parameterCd=00060`)).text();
      const now = new Date(), rows = t.split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split('\t'));
      const hdr = rows[0] || [], iM = hdr.indexOf('month_nu'), iD = hdr.indexOf('day_nu'), iV = hdr.indexOf('p50_va');
      const r = rows.find(r => +r[iM] === now.getMonth() + 1 && +r[iD] === now.getDate());
      if (r && +r[iV] > 0) {
        const pct = g.flow / +r[iV];
        norm = `${pct > 1.5 ? 'High' : pct > 1.15 ? 'Above normal' : pct < 0.6 ? 'Low' : pct < 0.85 ? 'Below normal' : 'About normal'} · usually about ${Math.round(+r[iV]).toLocaleString()} cfs today (${Math.round(pct * 100)}%)`;
      }
    } catch {}
  }
  if (!$('info').hidden && $('infoBody').innerHTML.includes(esc(title(g.name)))) render(trend, norm);
}

function streamHtml(p) {
  const stock = p.TOTALTROUT ? `${Number(p.TOTALTROUT).toLocaleString()} ${String(p.STOCKEDSPECIES || 'trout').replace(/,\s*$/, '').toLowerCase()}${p.SCHEDULE ? ' · ' + p.SCHEDULE : ''}` : '';
  const cat = {'Wild-Premier': 'Wild trout (premier)', 'Wild-Quality': 'Wild trout (quality)', 'Stocked': 'Stocked', 'Stocked-Extended': 'Stocked (extended)'}[p.MGMTCAT] || p.MGMTCAT;
  return `<span class="tag fish">Trout stream</span><h2>${esc(p.WATER || 'Trout stream')}</h2>` + kv([
    ['Type', cat], ['Section', p.DESCRIPTION], ['Length', p.LENGTH_MILES ? (+p.LENGTH_MILES).toFixed(1) + ' mi' : ''],
    ['Keep fish', p.HARVESTREG], ['Catch & release', p.CRREG], ['Restrictions', p.RESTRICTIONS],
    ['Stocked (spring)', stock], ['Special rules', p.SPEREGAREA === 'Y' ? 'Yes, check DEC special regulations for this section' : '']
  ]) + (p.COMMENTS ? `<p class="note">${esc(p.COMMENTS)}</p>` : '') +
  `<div class="btnrow"><a class="linkbtn" href="https://dec.ny.gov/things-to-do/freshwater-fishing/regulations/inland-trout-stream-regulations" target="_blank" rel="noopener">Trout stream rules ↗</a></div>`;
}
function pointHtml(p) {
  if (p.kind === 'launch') return `<span class="tag fish">Boat launch</span><h2>${esc(p.WATERBODY || 'Boat launch')}</h2>` + kv([
    ['Launch', p.ACCESS_TYP], ['Town', [p.TOWN, p.COUNTY && p.COUNTY + ' County'].filter(Boolean).join(', ')], ['Parking', p.PARK ? p.PARK + ' spots' : ''],
    ['Run by', p.AGENCY], ['Accessible', p.UNIV_ACCES === 'Y' ? 'Yes' : ''], ['Invasive species', p.INVASIVE], ['Notes', p.COMMENTS]]) +
    `<div class="btnrow">${p.MAPS ? `<a class="linkbtn" href="${esc(p.MAPS)}" target="_blank" rel="noopener">Directions ↗</a>` : ''}${/^https:/.test(p.WEBLINK || '') ? `<a class="linkbtn" href="${esc(p.WEBLINK)}" target="_blank" rel="noopener">DEC page ↗</a>` : ''}</div>`;
  if (p.kind === 'pier') return `<span class="tag fish">Fishing pier</span><h2>${esc(p.NAME || 'Fishing pier')}</h2>` + kv([['Where', p.FACILITY], ['About', p.DESCRIP], ['Notes', p.NOTES], ['Accessible', p.ACCESSIBLE === 'Y' ? 'Yes' : '']]);
  return `<span class="tag fish">Angler parking</span><h2>${esc(p.WATER || 'Angler parking')}</h2>` + kv([['Run by', p.AGENCY], ['Notes', p.COMMENTS]]) +
    `<p class="note">Parking for public fishing access on this stream.</p>`;
}
function fishClick(e) {
  const pad = 12, box = [[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]];
  const lyr = ['ice-pt', 'gauge-pt', 'fish-pts', 'water-pt', 'fish-stream'].filter(l => map.getLayer(l) && map.getLayoutProperty(l, 'visibility') !== 'none');
  if (!lyr.length) return false;
  const hits = map.queryRenderedFeatures(box, {layers: lyr});
  const g = hits.find(h => h.layer.id === 'gauge-pt'), pt = hits.find(h => h.layer.id === 'fish-pts'), st = hits.find(h => h.layer.id === 'fish-stream');
  const ll = e.lngLat, foot = () => `<div class="btnrow"><button class="primary" id="pinHere">Drop pin here</button><button id="ownerHere">Who owns this land?</button></div>`;
  const wire = () => { $('pinHere').onclick = () => { $('info').hidden = true; editWaypoint(null, ll); }; $('ownerHere').onclick = () => identify(e); };
  if (g) { showGauge(g.properties.site); return true; }
  const ip = hits.find(h => h.layer.id === 'ice-pt');
  if (ip) { showIce(ip.properties.w, ip.properties.p); return true; }
  const wt = hits.find(h => h.layer.id === 'water-pt');
  if (wt) { showWater(wt.properties.id); return true; }
  if (pt) { setHi(null); showInfo(pointHtml(pt.properties) + foot()); wire(); return true; }
  if (st) {
    const full = fishData?.streams.find(f => f.properties.OBJECTID === st.properties.OBJECTID);
    setHi(full ? full.geometry : st.geometry);
    showInfo(streamHtml(st.properties) + foot()); wire(); return true;
  }
  return false;
}

/* map icons for launches, piers, parking and gauges (drawn here, so nothing extra to download) */
function addFishIcons() {
  const icon = (id, bg, d, fillShape) => {
    if (map.hasImage(id)) return;
    const S = 48, cv = document.createElement('canvas'); cv.width = cv.height = S; const g = cv.getContext('2d');
    g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 3, 0, 7); g.fillStyle = bg; g.fill(); g.lineWidth = 4; g.strokeStyle = '#fff'; g.stroke();
    g.save(); g.translate(S / 2 - 15, S / 2 - 15); g.scale(30 / 24, 30 / 24);
    const p = new Path2D(d); g.lineWidth = 2.4; g.lineCap = g.lineJoin = 'round'; g.strokeStyle = '#fff';
    if (fillShape) { g.fillStyle = '#fff'; g.fill(p); } else g.stroke(p);
    g.restore();
    map.addImage(id, g.getImageData(0, 0, S, S), {pixelRatio: 2});
  };
  icon('fi-launch', '#1565c0', 'M4 15h16l-3 4H7ZM12 15V5l5 7h-5', false);
  icon('fi-pier', '#00897b', 'M4 9h16M7 9v10M12 9v10M17 9v10', false);
  icon('fi-park', '#546e7a', 'M9 18V6h4a3 3 0 0 1 0 6H9', false);
  icon('fi-lake', '#00838f', 'M3 12c3-4 8-5 12-2l4-3v10l-4-3c-4 3-9 2-12-2Z', true);
  icon('fi-stock', '#6a1b9a', 'M4 12c3-3.5 7-4 10-1.5l4-2.5v8l-4-2.5c-3 2.5-7 2-10-1.5Z', true);
  icon('fi-ice', '#4fc3f7', 'M9 18V6h4a3 3 0 0 1 0 6H9', false);
  icon('fi-gauge', '#0277bd', 'M4 10c2-2 3-2 5 0s3 2 5 0 3-2 5 0M4 15c2-2 3-2 5 0s3 2 5 0 3-2 5 0', false);
}


/* ---------- lake finder & stocking history (data/lakes.json, data/stocking.json: built from DEC open data by tools/build_fish_data.py) ---------- */
let waters = null, watersLoading = null, iceList = [];
const wnorm = n => String(n || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\b(lake|pond|reservoir|the)\b/g, '').trim();
function loadWaters() {
  if (waters || watersLoading) return watersLoading;
  return watersLoading = Promise.all(['data/lakes.json', 'data/stocking.json', 'data/ice.json'].map(u => fetch(u + '?v=' + APP_VERSION).then(r => r.json())))
    .then(([lk, st, ic]) => {
      const list = lk.l.map((l, i) => ({id: 'l' + i, lake: l, stock: null, n: l.n, lat: l.lat, lng: l.lng}));
      const byName = new Map();
      list.forEach(w => { const k = wnorm(w.n); byName.set(k, [...(byName.get(k) || []), w]); });
      st.w.forEach((s, i) => {
        const near = (byName.get(wnorm(s.n)) || []).find(w => !w.stock && distM(w, s) < 8000);
        if (near) near.stock = s;
        else list.push({id: 's' + i, lake: null, stock: s, n: s.n, lat: s.lat, lng: s.lng});
      });
      // ice fishing: attach to the lake it belongs to (or add the lake)
      iceList = ic.w;
      ic.w.forEach((e, i) => {
        const near = (byName.get(wnorm(e.n)) || []).find(w => distM(w, e) < 15000) || list.find(w => !w.ice && wnorm(w.n) === wnorm(e.n) && distM(w, e) < 15000);
        if (near) near.ice = e; else list.push({id: 'i' + i, lake: null, stock: null, ice: e, n: e.n, lat: e.lat, lng: e.lng});
      });
      waters = list; watersLoading = null; drawWaters(); renderFinder();
    }).catch(() => { watersLoading = null; toast('Couldn’t load the lake list. Try again with service.'); });
}
const showById = id => waters?.find(w => w.id === id);
const lastStock = w => w.stock?.h?.[0]?.[0] || 0;
function drawWaters() {
  if (!waters || !map.getSource('waters')) return;
  map.getSource('iceAccess')?.setData({type: 'FeatureCollection', features: iceList.flatMap((e, wi) => (e.pts || []).map((p, pi) => ({type: 'Feature',
    properties: {w: wi, p: pi, label: e.n}, geometry: {type: 'Point', coordinates: [p.lng, p.lat]}})))});
  map.getSource('waters').setData({type: 'FeatureCollection', features: waters.map(w => ({type: 'Feature',
    properties: {id: w.id, n: w.n, lake: !!w.lake, top: !!w.lake?.top}, geometry: {type: 'Point', coordinates: [w.lng, w.lat]}}))});
}
const plural = (n, s) => `${n.toLocaleString()} ${s}${n === 1 ? '' : 's'}`;
function stockSummary(s) {
  if (!s) return '';
  const byYear = new Map();
  for (const [y, sp, num, size, mo] of s.h) { if (!byYear.has(y)) byYear.set(y, []); byYear.get(y).push({sp, num, size, mo}); }
  const yrs = [...byYear.keys()].sort((a, b) => b - a), now = new Date().getFullYear();
  const recent = yrs.filter(y => y >= now - 5).length;
  const line = r => `${r.num.toLocaleString()} ${esc(r.sp.toLowerCase())}${+r.size ? (+r.size < 1 ? ' (fry)' : ` (${(+r.size).toFixed(1).replace(/\.0$/, '')}")`) : ''}${r.mo ? ', ' + esc(r.mo) : ''}`;
  const plan = s.p?.length ? `<div class="scard open"><b>🐟 Planned this spring (${s.p[0][0]})</b><span>${s.p.map(([y, sp, num, size, mo]) => `${num.toLocaleString()} ${esc(sp.toLowerCase())}${size ? ' · ' + esc(size) : ''}${mo ? ' · ' + esc(mo) : ''}`).join('<br>')}</span></div>` : '';
  return `<h3>Stocking${yrs.length ? ` · stocked ${recent} of the last 5 years` : ''}</h3>${plan}` + (yrs.length ? `<table class="stock"><tbody>${yrs.slice(0, 6).map(y => `<tr><td>${y}</td><td>${byYear.get(y).map(line).join('<br>')}</td></tr>`).join('')}</tbody></table>` : '') +
    (yrs.length > 6 ? `<p class="note">Records go back to ${yrs.at(-1)}.</p>` : '') + (s.q === 3 ? `<p class="note">Map spot is approximate (near ${esc(s.t || 'the town')}).</p>` : '');
}
function showWater(id) {
  const w = showById(id); if (!w) return;
  const l = w.lake || {}, s = w.stock;
  setHi(null);
  const depth = [l.md ? `average ${l.md} ft` : '', l.xd ? `deepest ${l.xd} ft` : ''].filter(Boolean).join(', ');
  if (w.ice && !w.lake && !s) {   // an ice-fishing water with no other details
    showInfo(`<span class="tag fish">Ice fishing</span><h2>${esc(w.n)}</h2>` + kv([['Where', [w.ice.t, w.ice.c && w.ice.c + ' County'].filter(Boolean).join(', ')], ['From you', me ? distBearing(me, w) : '']]) +
      depthNote(w) + (w.ice.spt ? `<div class="spchips">${w.ice.spt.split(/,\s*/).filter(Boolean).map(x => `<span>${esc(x.trim())}</span>`).join('')}</div>` : '') + iceSection(w.ice) +
      `<div class="btnrow">${w.ice.map ? `<a class="linkbtn" href="${esc(w.ice.map)}" target="_blank" rel="noopener">Depth map ↗</a>` : ''}</div>` + reportLinks(w.n));
    iceForWater(w); wireDepth(w);
    return;
  }
  showInfo(`<span class="tag fish">${w.lake ? (/pond/i.test(w.n) ? 'Pond' : /river|creek|kill|brook/i.test(w.n) ? 'Stream' : 'Lake') : s?.k === 's' ? 'Stocked stream' : 'Stocked water'}</span><h2>${esc(w.n)}</h2>` +
    (l.top?.length ? `<p class="topw">⭐ DEC top water for ${esc(l.top.join(', ').toLowerCase())}</p>` : '') +
    kv([['Where', [l.t || s?.t, (l.c || s?.c) && (l.c || s?.c) + ' County'].filter(Boolean).join(', ')], ['Size', l.ac ? Math.round(l.ac).toLocaleString() + ' acres' : ''], ['Depth', depth],
        ['Ice fishing', l.ice === 'yes' ? 'Allowed' : l.ice === 'no' ? 'Not allowed' : ''], ['Special rules', l.reg ? 'Yes, check DEC special regulations' : ''], ['From you', me ? distBearing(me, w) : '']]) +
    (l.sp?.length ? `<div class="spchips">${l.sp.map(x => `<span>${esc(x)}</span>`).join('')}</div>` : '') +
    (l.tip ? `<p class="note">${esc(l.tip)}</p>` : '') + (l.mgmt ? `<p class="note">${esc(l.mgmt)}</p>` : '') +
    (l.acc ? `<details><summary>Access</summary><p class="note">${esc(l.acc)}</p></details>` : '') +
    depthNote(w) + (w.ice ? iceSection(w.ice) : l.ice === 'yes' && !isStream(w.n) && iceSeason() ? '<div id="iceEst"><p class="note">Working out an ice estimate…</p></div>' : '') + stockSummary(s) +
    `<div class="btnrow">${l.map || w.ice?.map ? `<a class="linkbtn" href="${esc(l.map || w.ice.map)}" target="_blank" rel="noopener">Depth map ↗</a>` : ''}${l.u ? `<a class="linkbtn" href="${esc(l.u)}" target="_blank" rel="noopener">DEC page ↗</a>` : ''}</div>
     ${reportLinks(w.n)}<div class="btnrow"><button class="primary" id="pinHere">Drop pin here</button></div>`);
  if (w.ice || (l.ice === 'yes' && !isStream(w.n))) iceForWater(w);
  wireDepth(w);
  $('pinHere').onclick = () => { $('info').hidden = true; editWaypoint(null, {lng: w.lng, lat: w.lat}); };
}

const mapsSearch = (q, near) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q + (near ? ', ' + near : '') + ', NY')}`;
const mapsTo = p => `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`;
function iceSection(e) {
  if (!e) return '';
  const pts = e.pts || [];
  return `${iceSeason() ? '<div id="iceEst"><p class="note">Working out an ice estimate…</p></div>' : ''}<div class="scard ice"><b>🧊 Ice fishing allowed</b><span>${e.acc ? 'Access: ' + esc(e.acc) : ''}</span>
    ${pts.length ? `<span>${plural(pts.length, 'public parking spot')} marked on the map (blue P).</span>` : `<span>No parking lot is mapped for this lake.</span>
      ${e.acc ? `<a class="linkbtn" href="${mapsSearch(e.acc.split(/[;·]/)[0], e.t || e.n)}" target="_blank" rel="noopener">Find this access in Maps ↗</a>` : ''}`}</div>`;
}
function showIce(wi, pi) {
  const e = iceList[wi], p = e?.pts?.[pi]; if (!p) return;
  setHi(null);
  const w = waters?.find(x => x.ice === e);
  showInfo(`<span class="tag ice">Ice fishing access</span><h2>${esc(e.n)}</h2>` + kv([
    ['Parking', p.k === 'launch' ? `Boat launch (${p.nm.toLowerCase()})` : p.nm], ['Spots', p.sp ? p.sp + ' cars' : ''], ['Run by', p.by], ['Notes', p.note],
    ['DEC access note', e.acc], ['From you', me ? distBearing(me, p) : '']]) +
    (iceSeason() ? '<div id="iceEst"><p class="note">Working out an ice estimate…</p></div>' : '') +
    `<p class="note">⚠️ Not every lot is plowed in winter. Check ice yourself: stay off anything under about 4 inches of solid clear ice.</p>
    <div class="btnrow"><a class="linkbtn" href="${mapsTo(p)}" target="_blank" rel="noopener">Directions ↗</a>${w ? '<button id="iceLake">Lake info</button>' : ''}<button id="icePin">Drop pin here</button></div>`);
  if (w) $('iceLake').onclick = () => showWater(w.id);
  if (iceSeason()) iceForWater(w || {lat: p.lat, lng: p.lng, n: e.n, lake: null});
  $('infoBody').insertAdjacentHTML('beforeend', reportLinks(e.n));
  $('icePin').onclick = () => { $('info').hidden = true; editWaypoint(null, {lng: p.lng, lat: p.lat}); };
}

// finder
const finder = Object.assign({sp: [], top: false, stocked: false, ice: false, map: false, miles: 25}, store.get('finder', {}));
function renderFinder() {
  if (panels.finder.hidden) return;
  if (!waters) { $('finderList').innerHTML = '<p class="note">Loading lakes…</p>'; loadWaters(); return; }
  const allSp = ['Walleye', 'Largemouth bass', 'Smallmouth bass', 'Northern pike', 'Yellow perch', 'Black crappie', 'Sunfish & bluegill', 'Chain pickerel', 'Tiger muskellunge', 'Muskellunge',
    'Brook trout', 'Brown trout', 'Rainbow trout', 'Lake trout', 'Landlocked salmon', 'Splake', 'Bullhead', 'Rock bass', 'Channel catfish', 'Lake whitefish', 'Rainbow smelt', 'Cisco'];
  const shown = finderMore ? allSp : allSp.filter((x, i) => i < 10 || finder.sp.includes(x));
  $('finderSp').innerHTML = shown.map(x => `<button type="button" data-sp="${esc(x)}" aria-pressed="${finder.sp.includes(x)}">${esc(x)}</button>`).join('') +
    `<button type="button" class="more" data-more="1">${finderMore ? 'Fewer' : 'More fish…'}</button>`;
  ['top', 'stocked', 'ice', 'map'].forEach(k => $('ff_' + k).checked = finder[k]);
  $('finderMiles').value = finder.miles;
  const from = me || map.getCenter(), now = new Date().getFullYear();
  const spOf = w => new Set([...(w.lake?.sp || []), ...(w.stock?.h || []).filter(h => h[0] >= now - 5).map(h => stockName(h[1]))]);
  const res = waters.map(w => ({w, d: distM(from, w) / 1609.34})).filter(({w, d}) => {
    if (d > finder.miles) return false;
    if (finder.sp.length && !finder.sp.some(x => spOf(w).has(x))) return false;
    if (finder.top && !(w.lake?.top && (!finder.sp.length || w.lake.top.some(x => finder.sp.includes(x))))) return false;
    if (finder.stocked && !(lastStock(w) >= now - 3)) return false;
    if (finder.ice && !(w.ice || w.lake?.ice === 'yes')) return false;
    if (finder.map && !w.lake?.map) return false;
    return true;
  }).sort((a, b) => a.d - b.d).slice(0, 80);
  $('finderList').innerHTML = `<p class="note">${res.length === 80 ? '80+' : res.length} spot${res.length === 1 ? '' : 's'} within ${finder.miles} mi of ${me ? 'you' : 'the map center'}</p>` +
    `<ul class="seasonlist">${res.map(({w, d}) => {
      const l = w.lake || {}, st = lastStock(w);
      const bits = [l.ac ? Math.round(l.ac).toLocaleString() + ' ac' : '', l.md ? `avg ${l.md} ft` : '', st ? `stocked ${st}` : '', w.ice?.pts?.length ? `ice OK · ${w.ice.pts.length} parking` : (w.ice || l.ice === 'yes') ? 'ice OK' : ''].filter(Boolean).join(' · ');
      const sp = (finder.sp.length ? [...spOf(w)].filter(x => finder.sp.includes(x)) : (l.sp || [])).slice(0, 5).join(', ');
      const star = l.top && (!finder.sp.length || l.top.some(x => finder.sp.includes(x)));
      return `<li data-w="${w.id}"><span class="sinfo"><b>${star ? '⭐ ' : ''}${esc(w.n)}</b><small>${esc([bits, sp].filter(Boolean).join(' · '))}</small></span><span class="sbadge">${d < 10 ? d.toFixed(1) : Math.round(d)} mi</span></li>`;
    }).join('')}</ul>` + (res.length ? '' : '<p class="note">Nothing matches. Try more miles or fewer filters.</p>') +
    `<p class="note">From DEC lake pages, DEC “top waters” lists and stocking records (2011 on). Waters DEC hasn’t written up won’t show species, so a stocked pond may only show its stocked fish.</p>`;
}
const stockName = sp => ({'Brown Trout': 'Brown trout', 'Rainbow Trout': 'Rainbow trout', 'Brook Trout': 'Brook trout', 'Lake Trout': 'Lake trout', 'Walleye': 'Walleye', 'Tiger Muskellunge': 'Tiger muskellunge',
  'Muskellunge': 'Muskellunge', 'Splake': 'Splake', 'Landlocked Atlantic Salmon': 'Landlocked salmon', 'Atlantic Salmon': 'Landlocked salmon', 'Steelhead': 'Rainbow trout', 'Lake Sturgeon': 'Lake sturgeon'}[sp] || sp);
$('finderBtn').onclick = () => { openPanel('finder'); renderFinder(); };

/* ---------- fishing reports: ice estimate, water, stocking, DEC news ---------- */
// Ice thickness ESTIMATE from air temperature (freezing degree-days, Stefan's formula as used by the US Army
// Cold Regions lab): thickness (in) ≈ a × √(°F-days below 32 since the lake froze). Not a measurement.
const iceWx = store.get('iceWx', {});
async function iceTemps(lat, lng) {
  const key = `${(Math.round(lat * 4) / 4).toFixed(2)},${(Math.round(lng * 4) / 4).toFixed(2)}`, c = iceWx[key];
  if (c && (offline || Date.now() - c.at < 6 * 3600e3)) return c;
  if (offline) return null;
  try {
    const q = new URLSearchParams({latitude: lat.toFixed(2), longitude: lng.toFixed(2), daily: 'temperature_2m_mean,snowfall_sum',
      temperature_unit: 'fahrenheit', precipitation_unit: 'inch', timezone: 'auto', past_days: '92', forecast_days: '1'});
    const j = await (await fetch(`https://api.open-meteo.com/v1/forecast?${q}`)).json();
    if (!j.daily?.time) throw 0;
    const today = j.daily.time.at(-1);   // forecast_days=1 → last day is today (partial); use full days only
    const d = {at: Date.now(), t: j.daily.time.slice(0, -1), m: j.daily.temperature_2m_mean.slice(0, -1), sn: j.daily.snowfall_sum.slice(0, -1), today};
    for (const k of Object.keys(iceWx)) if (Date.now() - iceWx[k].at > 3 * 864e5) delete iceWx[k];
    iceWx[key] = d; store.set('iceWx', iceWx);
    return d;
  } catch { return c || null; }
}
function iceEstimate(d, big) {
  if (!d) return null;
  const need = big ? 160 : 60;   // cold (°F-days) open water needs before it skins over; big, deep lakes take longer
  let cold = 0, ice = 0, frozeOn = null, thaw = 0;
  d.m.forEach((t, k) => {
    if (t == null) return;
    cold = Math.max(0, cold + 32 - t);
    if (!frozeOn && cold >= need) { frozeOn = d.t[k]; ice = 0; }
    if (frozeOn) {
      ice = Math.max(0, ice + 32 - t);
      if (ice === 0 && cold < need / 3) frozeOn = null;   // a long thaw opened it back up
    }
  });
  const last7 = d.m.slice(-7), warm = last7.filter(t => t > 34).length;
  const snow14 = d.sn.slice(-14).reduce((a, b) => a + (b || 0), 0);
  const lo = (snow14 > 6 ? 0.4 : 0.5) * Math.sqrt(ice), hi = (snow14 > 6 ? 0.6 : 0.75) * Math.sqrt(ice);
  return {frozen: !!frozeOn, frozeOn, lo, hi, warm, snow14, cold: Math.round(cold), mean7: last7.length ? last7.reduce((a, b) => a + b, 0) / last7.length : null};
}
const bigLake = l => (l?.ac || 0) > 1000 || (l?.xd || 0) > 40;
function iceEstHtml(e, name) {
  if (!e) return '';
  const r = v => Math.max(0, Math.round(v));
  let head, cls;
  if (!e.frozen) { head = `Probably not frozen over yet${name ? '' : ' on most lakes'}`; cls = 'slow'; }
  else if (e.hi < 2) { head = 'Skim ice at most: stay off'; cls = 'slow'; }
  else { head = `Estimated ${r(e.lo)}–${r(e.hi)} in of ice`; cls = e.lo >= 4 && !e.warm ? 'good' : 'slow'; }
  const sub = !e.frozen ? 'Not enough cold weather yet for lakes like this to lock up.'
    : e.lo < 4 ? 'Under 4 in of solid ice isn’t safe to walk on.' : e.lo < 8 ? 'Walking ice if it checks out. Not for ATVs or sleds.' : 'Thick enough for walking if it checks out. Machines need more.';
  return `<div class="scard wxout ${cls}"><b>🧊 ${head}${e.frozen && e.frozeOn ? ` <small>(froze about ${new Date(e.frozeOn + 'T12:00').toLocaleDateString([], {month: 'short', day: 'numeric'})})</small>` : ''}</b><span>${sub}</span>
    ${e.warm ? `<span>⚠️ ${e.warm} warm day${e.warm > 1 ? 's' : ''} this week: ice gets weaker, soft and slushy even when it stays thick.</span>` : ''}
    ${e.snow14 > 6 ? `<span>❄️ ${e.snow14.toFixed(0)} in of snow in 2 weeks: snow insulates and slows ice growth, and hides bad spots.</span>` : ''}
    <small>An estimate from air temperature only, not a measurement. Springs, inlets, current and pressure cracks make thin spots. Drill and check it yourself.</small></div>`;
}
const reportLinks = name => `<div class="btnrow"><a class="linkbtn" href="https://www.facebook.com/search/posts/?q=${encodeURIComponent(name + ' ice')}" target="_blank" rel="noopener">Shop &amp; angler posts (Facebook) ↗</a>
  <a class="linkbtn" href="https://www.google.com/search?tbs=qdr:m&q=${encodeURIComponent('"' + name + '" ice fishing report')}" target="_blank" rel="noopener">Reports this month (web) ↗</a></div>`;
async function iceForWater(w) {
  const el = $('iceEst'); if (!el) return;
  const e = iceEstimate(await iceTemps(w.lat, w.lng), bigLake(w.lake));
  if ($('iceEst') === el) el.innerHTML = e ? iceEstHtml(e, w.n) : '<p class="note">Ice estimate needs service once.</p>';
}
const iceSeason = () => { const m = new Date().getMonth(); return m >= 10 || m <= 3; };   // Nov–Apr
const isStream = n => /river|creek|kill|brook|stream/i.test(n || '');

let news = null;
async function loadNews() {
  if (news) return news;
  try { news = await (await fetch('data/news.json?d=' + new Date().toISOString().slice(0, 10))).json(); } catch { news = null; }
  return news;
}
async function nearGauges(c) {
  let list = [...gauges.values()].map(g => ({g, d: distM(c, g)})).filter(x => x.d < 32000);
  if (list.length < 2 && !offline) {
    try {
      const box = [c.lng - 0.35, c.lat - 0.25, c.lng + 0.35, c.lat + 0.25].map(v => +v.toFixed(3));
      const j = await (await fetch(`${USGS_IV}?format=json&bBox=${box.join(',')}&parameterCd=00060,00065,00010&siteStatus=active`)).json();
      for (const ts of j.value?.timeSeries || []) {
        const si = ts.sourceInfo, site = si.siteCode[0].value, v = ts.values?.[0]?.value?.at(-1);
        if (!v || +v.value <= -999999) continue;
        const g = gauges.get(site) || {site, name: si.siteName, lat: si.geoLocation.geogLocation.latitude, lng: si.geoLocation.geogLocation.longitude};
        const code = ts.variable.variableCode[0].value, val = +v.value;
        if (code === '00060') g.flow = val; else if (code === '00065') g.height = val; else if (code === '00010') g.temp = val;
        g.time = v.dateTime; gauges.set(site, g);
      }
      list = [...gauges.values()].map(g => ({g, d: distM(c, g)})).filter(x => x.d < 32000);
    } catch {}
  }
  return list.sort((a, b) => a.d - b.d).slice(0, 5);
}
async function renderReports() {
  if (panels.reports.hidden) return;
  const c = me || map.getCenter(), where = me ? 'you' : 'the map center', body = $('repBody');
  const parts = {ice: '', water: '<p class="note">Checking gauges…</p>', stock: '<p class="note">Loading…</p>', news: '<p class="note">Loading…</p>'};
  const draw = () => {
    if (panels.reports.hidden) return;
    const pi = wx ? pressureInfo() : null, ol = pi ? outlook(pi) : null;
    body.innerHTML = `<p class="note">For ${where}. Tap a lake on the map for its own ice estimate and report links.</p>` +
      (iceSeason() ? `<h3>Ice (estimate)</h3>${parts.ice || '<p class="note">Working it out…</p>'}` : '') +
      (ol ? `<h3>Pressure</h3><div class="scard wxout ${ol[0]}" id="repWx"><b>${pi.now.toFixed(2)} inHg, ${pi.trend}</b><span>${esc(ol[1])}</span></div>` : '') +
      `<h3>Rivers &amp; streams</h3>${parts.water}<h3>Recently stocked nearby</h3>${parts.stock}<h3>DEC fishing news</h3>${parts.news}`;
    $('repWx') && ($('repWx').onclick = () => { openPanel('wx'); renderWx(); fetchWx(); });
    body.querySelectorAll('[data-g]').forEach(el => el.onclick = () => showGauge(el.dataset.g));
    body.querySelectorAll('[data-w]').forEach(el => el.onclick = () => { const w = showById(el.dataset.w); if (w) { map.flyTo({center: [w.lng, w.lat], zoom: Math.max(map.getZoom(), 13)}); showWater(w.id); } });
  };
  draw();
  if (iceSeason()) iceTemps(c.lat, c.lng).then(d => {
    if (!d) { parts.ice = '<p class="note">Needs service once to work out.</p>'; return draw(); }
    const sm = iceEstimate(d, false), bg = iceEstimate(d, true);
    parts.ice = `<p class="note">Small &amp; shallow lakes and ponds</p>${iceEstHtml(sm)}<p class="note">Big, deep lakes (Saratoga, Sacandaga, Lake George)</p>${iceEstHtml(bg)}`;
    draw();
  });
  nearGauges(c).then(list => {
    parts.water = list.length ? `<ul class="seasonlist">${list.map(({g, d}) => `<li data-g="${esc(g.site)}"><span class="sinfo"><b>${esc(title(g.name))}</b><small>${esc(gaugeLabel(g) || 'no reading')}</small></span><span class="sbadge">${Math.round(d / 1609.34)} mi</span></li>`).join('')}</ul>`
      : `<p class="note">${offline ? 'Needs service.' : 'No stream gauges within 20 miles.'}</p>`;
    draw();
  });
  const stockPart = () => {
    if (!waters) return;
    const y = new Date().getFullYear(), rows = [];
    for (const w of waters) {
      if (!w.stock) continue;
      const d = distM(c, w) / 1609.34; if (d > 25) continue;
      const h = w.stock.h.filter(r => r[0] >= y - 1); if (!h.length && !w.stock.p?.length) continue;
      rows.push({w, d, yr: h[0]?.[0] || 0, h, p: w.stock.p});
    }
    rows.sort((a, b) => b.yr - a.yr || a.d - b.d);
    parts.stock = rows.length ? `<ul class="seasonlist">${rows.slice(0, 8).map(({w, d, h, p}) => {
      const latest = h.filter(r => r[0] === h[0]?.[0]);
      const by = new Map();   // one line per kind of fish: total, and which months
      for (const r of latest) { const k = r[1].toLowerCase() + (+r[3] && +r[3] < 1 ? ' fry' : ''), o = by.get(k) || {n: 0, mo: new Set()}; o.n += r[2]; if (r[4]) o.mo.add(r[4]); by.set(k, o); }
      const big = n => n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + ' million' : n.toLocaleString();
      const txt = latest.length ? `${latest[0][0]}: ` + [...by].map(([k, o]) => `${big(o.n)} ${k}${o.mo.size ? ' (' + [...o.mo].join(', ') + ')' : ''}`).join('; ') : `Planned: ${p.map(r => r[1].toLowerCase()).join(', ')}`;
      return `<li data-w="${w.id}"><span class="sinfo"><b>${esc(w.n)}</b><small>${esc(txt)}</small></span><span class="sbadge">${d < 10 ? d.toFixed(1) : Math.round(d)} mi</span></li>`;
    }).join('')}</ul><p class="note">DEC stocking records. This year’s numbers show up once DEC posts them.</p>` : '<p class="note">Nothing stocked within 25 miles in the last two years.</p>';
    draw();
  };
  if (waters) stockPart(); else loadWaters()?.then(stockPart);
  loadNews().then(n => {
    if (!n?.news?.length) { parts.news = `<p class="note">${offline ? 'Needs service.' : 'Couldn’t load DEC news.'}</p>`; return draw(); }
    const fmt = d => new Date(d + 'T12:00').toLocaleDateString([], {month: 'short', day: 'numeric', year: d.slice(0, 4) == new Date().getFullYear() ? undefined : 'numeric'});
    parts.news = n.news.slice(0, 10).map(x => `<details class="news"><summary><b>${esc(x.title)}</b><small>${fmt(x.iso)}${x.local ? ' · <span class="tag fish">Our region</span>' : ''}</small></summary>
      <p class="note">${esc(x.summary || '')}</p><a class="linkbtn" href="${esc(x.url)}" target="_blank" rel="noopener">Read on DEC ↗</a></details>`).join('') +
      `<p class="note">From DEC press releases about fishing, checked daily (last ${new Date(n.updated).toLocaleDateString([], {month: 'short', day: 'numeric'})}). DEC doesn’t post a weekly fishing report for Saratoga or Washington County.</p>`;
    draw();
  });
}
$('repBtn').onclick = () => { openPanel('reports'); renderReports(); };
$('repRefresh').onclick = () => { news = null; for (const k in iceWx) iceWx[k].at = 0; renderReports(); };

let finderMore = false;
$('finderSp').onclick = e => { if (e.target.closest('[data-more]')) { finderMore = !finderMore; return renderFinder(); }
  const b = e.target.closest('button[data-sp]'); if (!b) return; const x = b.dataset.sp;
  finder.sp = finder.sp.includes(x) ? finder.sp.filter(y => y !== x) : [...finder.sp, x]; store.set('finder', finder); renderFinder(); };
['top', 'stocked', 'ice', 'map'].forEach(k => $('ff_' + k).onchange = e => { finder[k] = e.target.checked; store.set('finder', finder); renderFinder(); });
$('finderMiles').onchange = e => { finder.miles = +e.target.value; store.set('finder', finder); renderFinder(); };
$('finderList').onclick = e => { const li = e.target.closest('li[data-w]'); if (!li) return; const w = showById(li.dataset.w); if (!w) return;
  if (matchMedia('(max-width:600px)').matches) panels.finder.hidden = true;
  map.flyTo({center: [w.lng, w.lat], zoom: Math.max(map.getZoom(), 13)}); showWater(w.id); };


/* ---------- weather & barometric pressure (Open-Meteo, free, no key) ---------- */
const WX_CODES = {0: ['☀️', 'Clear'], 1: ['🌤️', 'Mostly clear'], 2: ['⛅', 'Partly cloudy'], 3: ['☁️', 'Cloudy'], 45: ['🌫️', 'Fog'], 48: ['🌫️', 'Freezing fog'],
  51: ['🌦️', 'Light drizzle'], 53: ['🌦️', 'Drizzle'], 55: ['🌧️', 'Heavy drizzle'], 56: ['🌧️', 'Freezing drizzle'], 57: ['🌧️', 'Freezing drizzle'],
  61: ['🌦️', 'Light rain'], 63: ['🌧️', 'Rain'], 65: ['🌧️', 'Heavy rain'], 66: ['🌧️', 'Freezing rain'], 67: ['🌧️', 'Freezing rain'],
  71: ['🌨️', 'Light snow'], 73: ['🌨️', 'Snow'], 75: ['❄️', 'Heavy snow'], 77: ['🌨️', 'Snow grains'], 80: ['🌦️', 'Rain showers'], 81: ['🌧️', 'Rain showers'], 82: ['⛈️', 'Heavy showers'],
  85: ['🌨️', 'Snow showers'], 86: ['❄️', 'Heavy snow showers'], 95: ['⛈️', 'Thunderstorm'], 96: ['⛈️', 'Thunderstorm, hail'], 99: ['⛈️', 'Thunderstorm, hail']};
const wxc = c => WX_CODES[c] || ['🌡️', ''];
const inHg = hpa => hpa * 0.02953;
let wx = store.get('wx', null);   // last forecast (kept for no service)
async function fetchWx(force) {
  const c = map.getCenter();
  if (!force && wx && !wx.saved && Date.now() - wx.at < 15 * 60e3 && distM(wx.where, c) < 10000) return renderWx();
  if (offline && !wx) { $('wxBody').innerHTML = '<p class="note">No service, and no saved weather yet.</p>'; return; }
  if (offline) { wx.saved = true; return renderWx(); }
  try {
    const q = new URLSearchParams({latitude: c.lat.toFixed(3), longitude: c.lng.toFixed(3),
      current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m',
      hourly: 'temperature_2m,precipitation_probability,weather_code,pressure_msl,wind_speed_10m,wind_direction_10m',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,snowfall_sum',
      temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch', timezone: 'auto', past_days: '1', forecast_days: '7'});
    const j = await (await fetch(`https://api.open-meteo.com/v1/forecast?${q}`)).json();
    if (!j.current || !j.hourly) throw new Error(j.reason || 'no data');
    wx = {at: Date.now(), where: {lng: c.lng, lat: c.lat}, cur: j.current, h: j.hourly, d: j.daily, off: j.utc_offset_seconds};
    store.set('wx', wx);
  } catch {
    if (wx) wx.saved = true;
    else { $('wxTxt').textContent = 'Weather'; $('wxBody').innerHTML = '<p class="note">Couldn\'t load the weather. Check your signal, then tap Refresh.</p>'; return; }
  }
  renderWx();
}
// hourly times come back in the place's local time ("2026-12-08T15:00"); turn them into real moments
const wxTime = t => new Date(Date.parse(t + 'Z') - (wx?.off || 0) * 1000);
function pressureInfo() {
  const h = wx.h, now = Date.now();
  const times = h.time.map(t => +wxTime(t));
  let i = times.findIndex(t => t > now) - 1; if (i < 0) i = times.length - 1;
  const p = h.pressure_msl.map(inHg), at = k => p[Math.max(0, Math.min(p.length - 1, k))];
  const d3 = at(i) - at(i - 3), d24 = at(i) - at(i - 24), n12 = at(i + 12) - at(i);
  const word = d => Math.abs(d) < 0.02 ? 'steady' : d > 0 ? (d > 0.06 ? 'rising fast' : 'rising') : (d < -0.06 ? 'falling fast' : 'falling');
  return {i, p, times, now: at(i), d3, d24, n12, trend: word(d3), next: word(n12 / 4 * 3)};
}
function outlook(pi) {
  const fish = mode === 'fish', frontPassed = pi.d24 < -0.1 && pi.d3 > 0.02, falling = pi.d3 <= -0.02, rising = pi.d3 >= 0.02;
  const coming = pi.n12 <= -0.08;
  if (fish) {
    if (falling || coming) return ['good', 'Falling pressure ahead of weather: fish often feed harder before a front. A good time to be out.'];
    if (frontPassed || (rising && pi.now > 30.2)) return ['slow', 'High, rising pressure after a front: the bite often slows. Fish slower and deeper, with smaller baits.'];
    if (rising) return ['ok', 'Rising pressure: the bite often picks back up as the weather settles.'];
    return ['ok', 'Steady pressure: fish are usually on their normal patterns.'];
  }
  if (frontPassed) return ['good', 'A front just passed and pressure is climbing: one of the best times for deer movement, especially if it got colder.'];
  if (falling || coming) return ['good', 'Pressure is dropping ahead of a front: deer often feed before the weather turns.'];
  if (rising) return ['ok', 'Rising pressure: deer movement usually picks up as the weather clears.'];
  return ['ok', 'Steady pressure: expect normal movement around dawn and dusk.'];
}
function moonPhase(d = new Date()) {
  const syn = 29.530588853, age = (((d - Date.UTC(2000, 0, 6, 18, 14)) / 864e5) % syn + syn) % syn;
  const illum = (1 - Math.cos(2 * Math.PI * age / syn)) / 2;
  const names = [['🌑', 'New moon'], ['🌒', 'Waxing crescent'], ['🌓', 'First quarter'], ['🌔', 'Waxing gibbous'], ['🌕', 'Full moon'], ['🌖', 'Waning gibbous'], ['🌗', 'Last quarter'], ['🌘', 'Waning crescent']];
  const [ic, nm] = names[Math.round(age / syn * 8) % 8];
  const toFull = ((syn / 2 - age) % syn + syn) % syn, toNew = syn - age;
  return {ic, nm, pct: Math.round(illum * 100), toFull: Math.round(toFull), toNew: Math.round(toNew)};
}
function pressureChart(pi) {
  // one line: the last 24 hours (solid) and the forecast (dashed), with a "now" line; tap or hover to read a value
  const from = Math.max(0, pi.i - 24), to = Math.min(pi.p.length - 1, pi.i + 48);
  const xs = [], W = 320, H = 130, L = 6, R = 40, T = 10, B = 22;
  const ps = pi.p.slice(from, to + 1), lo = Math.min(...ps) - 0.03, hi = Math.max(...ps) + 0.03;
  const x = k => L + (k - from) / (to - from) * (W - L - R), y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  const path = (a, b) => pi.p.slice(a, b + 1).map((v, k) => `${k ? 'L' : 'M'}${x(a + k).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const ticks = [lo + 0.03, (lo + hi) / 2, hi - 0.03];
  const days = [];
  for (let k = from; k <= to; k++) { const d = new Date(pi.times[k]); if (d.getHours() === 0 && k > from) days.push(`<line x1="${x(k)}" x2="${x(k)}" y1="${T}" y2="${H - B}" class="wxgrid"/><text x="${x(k) + 3}" y="${H - 8}" class="wxax">${d.toLocaleDateString([], {weekday: 'short'})}</text>`); }
  return `<svg class="wxchart" viewBox="0 0 ${W} ${H}" data-from="${from}" data-to="${to}" role="img" aria-label="Barometric pressure, last 24 hours and next 48 hours">
    ${ticks.map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="wxgrid"/><text x="${W - R + 4}" y="${y(v) + 4}" class="wxax">${v.toFixed(2)}</text>`).join('')}
    ${days.join('')}
    <path d="${path(from, pi.i)}" class="wxline"/><path d="${path(pi.i, to)}" class="wxline fc"/>
    <line x1="${x(pi.i)}" x2="${x(pi.i)}" y1="${T}" y2="${H - B}" class="wxnow"/><text x="${x(pi.i)}" y="${H - 8}" class="wxax now" text-anchor="middle">Now</text>
    <circle cx="${x(pi.i)}" cy="${y(pi.now)}" r="4.5" class="wxdot"/>
    <g class="wxhover" visibility="hidden"><line y1="${T}" y2="${H - B}" class="wxcross"/><circle r="4" class="wxdot"/></g>
  </svg><div class="wxtip" id="wxTip">Tap the chart to read the pressure at any hour</div>`;
}
function wireChart(pi) {
  const svg = document.querySelector('#wxBody .wxchart'); if (!svg) return;
  const from = +svg.dataset.from, to = +svg.dataset.to, W = 320, L = 6, R = 40, T = 10, B = 22, H = 130;
  const ps = pi.p.slice(from, to + 1), lo = Math.min(...ps) - 0.03, hi = Math.max(...ps) + 0.03;
  const g = svg.querySelector('.wxhover');
  const show = ev => {
    const r = svg.getBoundingClientRect(), px = (ev.clientX - r.left) / r.width * W;
    const k = Math.max(from, Math.min(to, Math.round(from + (px - L) / (W - L - R) * (to - from))));
    const cx = L + (k - from) / (to - from) * (W - L - R), cy = T + (hi - pi.p[k]) / (hi - lo) * (H - T - B);
    g.setAttribute('visibility', 'visible'); g.querySelector('line').setAttribute('x1', cx); g.querySelector('line').setAttribute('x2', cx);
    g.querySelector('circle').setAttribute('cx', cx); g.querySelector('circle').setAttribute('cy', cy);
    const t = new Date(pi.times[k]);
    $('wxTip').textContent = `${t.toLocaleString([], {weekday: 'short', hour: 'numeric'})} · ${pi.p[k].toFixed(2)} inHg${k > pi.i ? ' (forecast)' : ''}`;
  };
  svg.addEventListener('pointermove', show); svg.addEventListener('pointerdown', show);
}
function renderWx() {
  if (!wx) { $('wxTxt').textContent = 'Weather…'; return; }
  const c = wx.cur, [ic, desc] = wxc(c.weather_code), pi = pressureInfo();
  const arrowCh = pi.trend.startsWith('rising') ? '↑' : pi.trend.startsWith('falling') ? '↓' : '→';
  $('wxTxt').textContent = `${ic} ${Math.round(c.temperature_2m)}° · ${pi.now.toFixed(2)} ${arrowCh}${wx.saved ? ' (saved)' : ''}`;
  if (panels.wx.hidden) return;
  const [tone, tip] = outlook(pi), moon = moonPhase();
  const sign = d => (d >= 0 ? '+' : '−') + Math.abs(d).toFixed(2);
  const hrs = [];
  for (let k = pi.i + 1; k <= pi.i + 24 && k < wx.h.time.length; k += 2) {
    const t = wxTime(wx.h.time[k]);
    hrs.push(`<li><span>${t.toLocaleTimeString([], {hour: 'numeric'})}</span><span>${wxc(wx.h.weather_code[k])[0]}</span><b>${Math.round(wx.h.temperature_2m[k])}°</b><small>${wx.h.precipitation_probability[k] ?? 0}%</small><small>${inHg(wx.h.pressure_msl[k]).toFixed(2)}</small></li>`);
  }
  const days = (wx.d?.time || []).map((t, k) => {
    const d = new Date(t + 'T12:00'); if (d < today0() && k === 0) return '';
    const snow = wx.d.snowfall_sum?.[k], rain = wx.d.precipitation_sum?.[k];
    return `<tr><td>${daysTo(d) === 0 ? 'Today' : d.toLocaleDateString([], {weekday: 'short'})}</td><td>${wxc(wx.d.weather_code[k])[0]} ${esc(wxc(wx.d.weather_code[k])[1])}</td><td><b>${Math.round(wx.d.temperature_2m_max[k])}°</b> / ${Math.round(wx.d.temperature_2m_min[k])}°</td><td>${wx.d.precipitation_probability_max[k] ?? 0}%${snow >= 0.1 ? ` · ${snow.toFixed(1)}" snow` : rain >= 0.05 ? ` · ${rain.toFixed(2)}"` : ''}</td></tr>`;
  }).join('');
  $('wxBody').innerHTML = `<div class="wxnowrow"><span class="wxic">${ic}</span><div><b>${Math.round(c.temperature_2m)}°F</b><small>${esc(desc)} · feels like ${Math.round(c.apparent_temperature)}° · humidity ${c.relative_humidity_2m}%</small>
      <small>Wind ${dirOf(c.wind_direction_10m)} ${Math.round(c.wind_speed_10m)} mph, gusts ${Math.round(c.wind_gusts_10m)}</small></div></div>
    <h3>Barometric pressure</h3>
    <div class="sgrid three"><div><small>Now</small><b>${pi.now.toFixed(2)}</b><small>inHg</small></div><div><small>Last 3 hours</small><b>${sign(pi.d3)}</b><small>${pi.trend}</small></div><div><small>Last 24 hours</small><b>${sign(pi.d24)}</b><small>next 12 h: ${pi.next}</small></div></div>
    ${pressureChart(pi)}
    <div class="scard wxout ${tone}"><b>${mode === 'fish' ? '🎣 Fishing outlook' : '🦌 Deer movement outlook'}</b><span>${esc(tip)}</span><small>A rule of thumb from pressure only, not a promise.</small></div>
    <h3>Next 24 hours</h3><p class="note">Each box: temperature, chance of rain or snow, pressure (inHg).</p><ul class="wxhours">${hrs.join('')}</ul>
    <h3>7 days</h3><table class="wxdays"><tbody>${days}</tbody></table>
    <h3>Moon</h3><div class="scard"><b>${moon.ic} ${moon.nm} · ${moon.pct}% lit</b><span>${moon.toFull <= 15 && moon.pct < 97 ? `Full moon in ${moon.toFull} days` : `New moon in ${moon.toNew} days`}</span></div>
    <p class="note">${wx.saved ? `Saved ${new Date(wx.at).toLocaleString([], {weekday: 'short', hour: 'numeric', minute: '2-digit'})} (no service). ` : ''}For the map center. Weather: Open-Meteo.</p>`;
  wireChart(pi);
}
$('wxBtn').onclick = () => { openPanel('wx'); renderWx(); fetchWx(); };
$('wxRefresh').onclick = () => fetchWx(true);
map.on('moveend', () => { if (wx && distM(wx.where, map.getCenter()) > 10000) fetchWx(); });
setInterval(() => fetchWx(), 15 * 60e3);

/* ---------- lake depth maps: DEC contour maps fitted to the real shoreline (tools/build_depth.py) ---------- */
let depthIdx = null, depthLoading = null;
const depthShown = new Set();
function loadDepth() {
  if (depthIdx || depthLoading) return depthLoading;
  return depthLoading = fetch('data/depth.json?v=' + APP_VERSION).then(r => r.json()).then(j => { depthIdx = j.maps || []; depthLoading = null; syncDepth(); })
    .catch(() => { depthLoading = null; });
}
const depthUrl = d => new URL('data/depth/' + d.f + '?v=' + APP_VERSION, location.href).href;
const bCenter = d => ({lng: (d.b[0] + d.b[2]) / 2, lat: (d.b[1] + d.b[3]) / 2});
function syncDepth() {
  if (!map.style || !map.style._loaded) return;
  const want = new Set();
  if (mode === 'fish' && prefs.depth && curBase() === 'topo' && map.getZoom() >= 10) {
    if (!depthIdx) { loadDepth(); return; }
    const b = map.getBounds(), c = map.getCenter();
    depthIdx.filter(d => d.b[0] < b.getEast() && d.b[2] > b.getWest() && d.b[1] < b.getNorth() && d.b[3] > b.getSouth())
      .sort((x, y) => distM(c, bCenter(x)) - distM(c, bCenter(y))).slice(0, 12).forEach(d => want.add(d.f));
  }
  for (const f of [...depthShown]) if (!want.has(f)) { const id = 'dm-' + f; if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id); depthShown.delete(f); }
  const before = ['fish-access', 'fish-stream-case', 'water-pt'].find(l => map.getLayer(l));
  for (const d of depthIdx || []) {
    if (!want.has(d.f) || depthShown.has(d.f)) continue;
    const id = 'dm-' + d.f, [w, s, e, n] = d.b;
    map.addSource(id, {type: 'image', url: depthUrl(d), coordinates: [[w, n], [e, n], [e, s], [w, s]]});
    map.addLayer({id, type: 'raster', source: id, paint: {'raster-opacity': 0.9, 'raster-brightness-max': 0.12, 'raster-fade-duration': 0, 'raster-resampling': 'linear'}}, before);  // white lines drawn dark on the topo
    depthShown.add(d.f);
  }
}
const inB = (w, d, pad = 0) => w.lng > d.b[0] - pad && w.lng < d.b[2] + pad && w.lat > d.b[1] - pad && w.lat < d.b[3] + pad;
const depthFor = w => depthIdx?.find(d => wnorm(d.n) === wnorm(w.n) && inB(w, d, 0.01))
  || depthIdx?.find(d => inB(w, d) && wnorm(d.n).split(' ')[0] === wnorm(w.n).split(' ')[0]);
function depthNote(w) {
  if (!depthIdx) { const p = loadDepth(); if (p) p.then(() => { const s = $('depthSlot'); if (s && depthFor(w)) { s.outerHTML = depthNote(w); wireDepth(w); } }); return '<div id="depthSlot"></div>'; }
  const d = depthFor(w); if (!d) return '';
  return `<div class="scard"><b>📏 Depth map on the map</b><span>DEC’s depth contours for ${esc(d.n)}, fitted to the real shoreline. Shows on the Topo map; zoom in on the lake to see the lines and depths.</span>
    <small>Hand-drawn by DEC, so lines can be off by a boat length or more. For finding fish, not for navigation.</small>
    <div class="btnrow"><button type="button" id="depthGo">Show depth map</button><a class="linkbtn" href="${esc(d.src)}" target="_blank" rel="noopener">DEC original (PDF) ↗</a></div></div>`;
}
function wireDepth(w) {
  const d = depthFor(w), b = $('depthGo'); if (!d || !b) return;
  b.onclick = () => { $('info').hidden = true; if (!prefs.depth || prefs.fbase !== 'topo') { prefs.depth = true; prefs.fbase = 'topo'; $('ovDepth').checked = true; syncBaseRadio(); applyLayers(); } map.fitBounds([[d.b[0], d.b[1]], [d.b[2], d.b[3]]], {padding: 30, maxZoom: 15}); };
}
map.on('moveend', syncDepth);
$('ovDepth').checked = prefs.depth; $('ovDepth').onchange = e => { prefs.depth = e.target.checked; applyLayers(); };

/* Hunt / Fish switch */
function setMode(m, quiet) {
  $('results').hidden = true;
  mode = m === 'fish' ? 'fish' : 'hunt'; store.set('mode', mode);
  if (mode === 'fish') setTimeout(loadDepth);
  syncBaseRadio();
  document.body.classList.toggle('fish', mode === 'fish');
  document.querySelectorAll('#modeSw button').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === mode));
  if (panels.season && mode === 'fish') panels.season.hidden = true;
  if (panels.fish && mode === 'hunt') panels.fish.hidden = true;
  drawMarkers();
  if (map.style && map.style._loaded) { applyLayers(); updateCones(); if (mode === 'hunt') loadPub(); if (mode === 'fish') { addFishIcons(); loadFish(); loadWaters(); fetchGauges(); drawGauges(); } }
  renderSun(); renderFish(); if (wx) renderWx();
  if (!quiet) toast(mode === 'fish' ? 'Fish mode · trout streams, launches, stream gauges' : 'Hunt mode');
}
$('modeSw').onclick = e => { const b = e.target.closest('button[data-mode]'); if (b && b.dataset.mode !== mode) setMode(b.dataset.mode); };
$('fishBtn').onclick = () => { openPanel('fish'); renderFish(); };
[['ovIce', 'ice'], ['ovWaters', 'waters'], ['ovTrout', 'trout'], ['ovFacc', 'facc'], ['ovFpts', 'fpts'], ['ovGauges', 'gauges']].forEach(([id, k]) => {
  $(id).checked = prefs[k]; $(id).onchange = e => { prefs[k] = e.target.checked; applyLayers(); if (k === 'gauges') fetchGauges(true); };
});
map.on('moveend', () => fetchGauges());
setInterval(() => fetchGauges(true), 15 * 60e3);
setInterval(renderFish, 30 * 60e3);
document.body.classList.toggle('fish', mode === 'fish');
document.querySelectorAll('#modeSw button').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === mode));
renderFish();

/* ---------- start ---------- */
/* ---------- hunting party: see each other on the map ----------
   Each phone sends its spot to a free public relay (ntfy.sh) on a topic made from the party code.
   Everything is encrypted on the phone first (AES-GCM, key made from the code), so the relay only
   passes along scrambled text. The relay allows about 250 messages a day per internet connection,
   so a spot goes out only after moving 25 m (at most every 20 s), plus a check-in every 5 minutes. */
const PARTY_RELAY = 'https://ntfy.sh/';
const B32 = 'abcdefghijkmnpqrstuvwxyz23456789';
let party = store.get('party', null);   // {code, name, paused}
let partyId = store.get('partyId', '');
if (!partyId) { partyId = [...crypto.getRandomValues(new Uint8Array(8))].map(x => B32[x & 31]).join(''); store.set('partyId', partyId); }
const partyMembers = new Map();   // id -> {n, c, a, ts, m, mts}
const partySeen = new Set();
// chat: everyone's messages (typed or quick), kept on this phone for the current party
let partyChat = store.get('partyChat', {code: '', items: []}), partyUnread = 0;
function chatAdd(it) {
  if (!party) return;
  if (partyChat.code !== party.code) partyChat = {code: party.code, items: []};
  if (partyChat.items.some(x => x.k === it.k)) return;
  partyChat.items.push(it); partyChat.items.sort((a, b) => a.ts - b.ts);
  if (partyChat.items.length > 150) partyChat.items.splice(0, partyChat.items.length - 150);
  store.set('partyChat', partyChat);
  if (!it.me && !it.sys && panels.party.hidden && Date.now() - it.ts < 10 * 60e3) partyUnread++;
  renderChat(); drawParty();
}
function renderChat() {
  const box = $('partyChat'); if (!box) return;
  const items = party && partyChat.code === party.code ? partyChat.items : [];
  const tm = ts => new Date(ts).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
  box.innerHTML = items.length ? items.map(x => x.sys ? `<p class="csys">${esc(x.text)} · ${tm(x.ts)}</p>`
    : `<div class="cmsg${x.me ? ' mine' : ''}${x.q ? ' waiting' : ''}"><small><b style="color:${x.me ? '#ffb27a' : x.col}">${esc(x.me ? 'You' : x.from)}</b> · ${tm(x.ts)}${x.late ? ' · arrived late' : ''}</small><span>${esc(x.text)}</span>` +
      (x.q ? `<small class="cwait">⏳ Waiting for signal, sends by itself${x.tx ? ' · also sent as a text' : ''}</small>${x.tx ? '' : `<button class="ctext" data-text="${esc(x.k)}">Send as text instead</button>`}` : '') + `</div>`).join('')
    : '<p class="csys">No messages yet. Say hi to your party.</p>';
  box.scrollTop = box.scrollHeight;
}
// Feel and hear a message. iPhone web apps can't use the vibrate command; flipping a hidden switch gives a
// small tap you can feel on iPhones with iOS 18 or newer. A short two-note sound plays as well.
const hapticSw = (() => { const l = document.createElement('label'); l.setAttribute('aria-hidden', 'true');
  l.style.cssText = 'position:fixed;left:-200px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none';
  const i = document.createElement('input'); i.type = 'checkbox'; i.setAttribute('switch', ''); i.tabIndex = -1; l.appendChild(i); document.body.appendChild(l); return l; })();
function buzz(times = 1) {
  if (navigator.vibrate) { navigator.vibrate(times > 1 ? [180, 120, 180] : 120); return; }
  for (let k = 0; k < times; k++) setTimeout(() => { try { hapticSw.click(); } catch {} }, k * 160);
}
let audioCtx = null;
const unlockAudio = () => { try { audioCtx ||= new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx.state === 'suspended') audioCtx.resume(); } catch {} };
document.addEventListener('pointerdown', unlockAudio, {passive: true});
function chime() {
  if (!audioCtx || audioCtx.state !== 'running') return;
  const t0 = audioCtx.currentTime;
  [[880, 0], [1175, 0.14]].forEach(([f, d]) => { const o = audioCtx.createOscillator(), g = audioCtx.createGain(); o.frequency.value = f; o.type = 'sine';
    g.gain.setValueAtTime(0.0001, t0 + d); g.gain.exponentialRampToValueAtTime(0.25, t0 + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.18);
    o.connect(g).connect(audioCtx.destination); o.start(t0 + d); o.stop(t0 + d + 0.2); });
}
const partyAlerts = () => store.get('partySound', true);
let partyKey = null, partyTopic = '', partyES = null, partyLast = {c: null, ts: 0}, partyStatus = '', partyReady = null;
const partyCodeFmt = c => c.match(/.{1,5}/g).join('-');
const partyCodeClean = t => { const m = String(t || '').match(/party=([a-z0-9-]+)/i); const c = (m ? m[1] : String(t || '')).toLowerCase().replace(/[^a-z0-9]/g, '');
  return c.length === 20 && [...c].every(ch => B32.includes(ch)) ? c : null; };
const b64 = u8 => btoa(String.fromCharCode(...u8)), unb64 = t => Uint8Array.from(atob(t), ch => ch.charCodeAt(0));
async function partySetup(code) {
  const enc = new TextEncoder();
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode('scrapeline-party-topic:' + code)));
  partyTopic = 'slp' + [...h.slice(0, 12)].map(x => x.toString(16).padStart(2, '0')).join('');
  partyKey = await crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode('scrapeline-party-key:' + code)), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function partySeal(o) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, partyKey, new TextEncoder().encode(JSON.stringify(o))));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12); return b64(out);
}
async function partyOpen(t) {
  try { const u = unb64(t); return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name: 'AES-GCM', iv: u.slice(0, 12)}, partyKey, u.slice(12)))); }
  catch { return null; }   // not ours, or damaged
}
async function partySend(o) {
  if (!party || offline || navigator.onLine === false) return false;
  const name = party.name, topic = partyTopic;   // kept, so a goodbye still goes out after leaving
  await partyReady; if (!partyKey) return false;
  try {
    const r = await fetch(PARTY_RELAY + topic, {method: 'POST', body: await partySeal({...o, i: partyId, n: name, ts: Date.now(), ...(party?.ph ? {p: party.ph} : {})})});
    if (r.status === 429) { partyStatus = 'The free relay has hit its daily limit on this connection, so your spot is paused. It resets within a day; switching between Wi‑Fi and cell data may help.'; renderParty(); return false; }
    if (!r.ok) throw new Error(r.status);
    if (partyStatus && !/^Reconnect|^No service/.test(partyStatus)) { partyStatus = ''; renderParty(); }
    return true;
  } catch { partyStatus = "Couldn't reach the party relay. Will try again."; renderParty(); return false; }
}
function partyTick(force) {
  if (!party || party.paused || !me || document.hidden) return;
  const now = Date.now(), moved = partyLast.c ? distM(partyLast.c, me) : Infinity;
  if (!force && now - partyLast.ts < 20e3) return;
  if (!force && moved < 25 && now - partyLast.ts < 5 * 60e3) return;
  partyLast = {c: {...me}, ts: now};
  partySend({t: 'pos', c: [+me.lng.toFixed(6), +me.lat.toFixed(6)], a: Math.round(accFix || 0)});
}
function partyGot(o, relayId, relayTime) {
  if (!o || !o.i || partySeen.has(relayId)) return; partySeen.add(relayId);
  if (o.i === partyId) return;
  const ts = relayTime ? relayTime * 1000 : o.ts, fresh = Date.now() - ts < 10 * 60e3;
  const m = partyMembers.get(o.i) || {n: o.n, ts: 0};
  m.n = String(o.n || 'Hunter').slice(0, 20);
  if (typeof o.p === 'string') m.ph = o.p.replace(/[^\d+]/g, '').slice(0, 16);
  if (o.t === 'bye') { partyMembers.delete(o.i); chatAdd({k: relayId, sys: 1, text: `${m.n} left the party`, ts}); if (fresh) toast(`${m.n} left the party`); drawParty(); renderParty(); return; }
  if (o.t === 'pos' && Array.isArray(o.c) && ts >= (m.ts || 0)) { m.c = o.c; m.a = o.a; m.ts = ts; }
  if (o.t === 'msg') {
    const text = String(o.m || '').slice(0, 300); m.m = text.slice(0, 60); m.mts = ts;
    chatAdd({k: relayId, from: m.n, col: partyColor(o.i), text, ts: o.mts && o.mts < ts ? o.mts : ts, late: o.mts && ts - o.mts > 120e3 ? 1 : 0});
    if (fresh) { if (panels.party.hidden) toast(`💬 ${m.n}: ${m.m}`, 6000); if (partyAlerts()) { buzz(2); chime(); } }
  }
  if (o.t === 'hi' && !o.q) { if (!partyMembers.has(o.i)) chatAdd({k: relayId, sys: 1, text: `${m.n} joined the party`, ts}); if (fresh && !partyMembers.has(o.i)) toast(`${m.n} joined the party`); if (fresh && Date.now() - partyLast.ts > 60e3) partyTick(true); }
  m.seen = Math.max(m.seen || 0, ts);
  partyMembers.set(o.i, m); drawParty(); renderParty();
}
function partyListen() {
  partyES?.close(); partyES = null;
  if (!party || !partyTopic || offline) return;
  // after a gap, ask only for what came in since the last message we got (small on a weak signal)
  const last = store.get('partyLast', null), since = last && last.code === party.code && last.id ? last.id : '12h';
  const es = partyES = new EventSource(`${PARTY_RELAY}${partyTopic}/sse?since=${since}`);
  partyHeard = Date.now();
  const on = async ev => { partyHeard = Date.now(); let d; try { d = JSON.parse(ev.data); } catch { return; } if (d.event && d.event !== 'message') return; if (!d.message) return;
    partyGot(await partyOpen(d.message), d.id, d.time); if (party) store.set('partyLast', {code: party.code, id: d.id}); };
  es.onmessage = on; es.addEventListener('keepalive', () => { partyHeard = Date.now(); });
  es.onopen = () => { partyHeard = Date.now(); if (/^Reconnect|^No service/.test(partyStatus)) { partyStatus = ''; renderParty(); } partyFlush(); };
  es.onerror = () => { partyStatus = navigator.onLine ? 'Reconnecting to the party…' : 'No service. Your party will catch up when you have signal.'; renderParty(); };
}
let partyHeard = 0;
// a stream that silently died on a weak signal is restarted
setInterval(() => { if (party && !offline && !document.hidden && partyES && Date.now() - partyHeard > 120e3) partyListen(); }, 30e3);
async function partyEnter(code, name, isNew) {
  party = {code, name, paused: false, ph: store.get('partyPhone', '')}; store.set('party', party); store.set('partyName', name);
  partyMembers.clear(); partySeen.clear(); partyLast = {c: null, ts: 0};
  if (partyChat.code !== code) { partyChat = {code, items: []}; store.set('partyChat', partyChat); } partyUnread = 0;
  partyReady = partySetup(code); await partyReady;
  partyListen(); startLocation();
  partySend({t: 'hi'}); setTimeout(() => partyTick(true), 1500);
  renderParty(); drawParty();
  toast(isNew ? 'Party started. Tap Send invite to add your buddies.' : 'Joined the party');
}
function partyLeave() {
  if (!party) return;
  partySend({t: 'bye'}).finally(() => { partyES?.close(); partyES = null; });
  party = null; store.set('party', null); partyMembers.clear(); drawParty(); renderParty(); toast('You left the party');
}
const ago = ts => { const m = Math.round((Date.now() - ts) / 60e3); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`; };
const PARTY_COLORS = ['#ff5252', '#ff8a65', '#ba68c8', '#81c784', '#f06292', '#ffd54f', '#4db6ac', '#9575cd'];
const partyColor = id => PARTY_COLORS[[...id].reduce((a, ch) => a + ch.charCodeAt(0), 0) % PARTY_COLORS.length];
// Rebuilt with the data already in it on every change: updating this source in place didn't reliably redraw.
function partyLayer(fc) {
  if (!(map.style && map.style._loaded)) return false;
  ['party-label', 'party-dot', 'party-acc'].forEach(l => map.getLayer(l) && map.removeLayer(l));
  ['partyPts', 'partyTxt'].forEach(id => map.getSource(id) && map.removeSource(id));
  if (!fc.features.length) return true;
  // names on their own source: if the map lettering can't load, only the names go missing, never the dots
  map.addSource('partyPts', {type: 'geojson', data: fc}); map.addSource('partyTxt', {type: 'geojson', data: fc});
  map.addLayer({id: 'party-acc', type: 'circle', source: 'partyPts', paint: {'circle-color': ['get', 'col'], 'circle-opacity': 0.12,
    'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 10, ['/', ['get', 'a'], 150], 20, ['*', ['get', 'a'], 6]]}});
  map.addLayer({id: 'party-dot', type: 'circle', source: 'partyPts', paint: {'circle-radius': 9, 'circle-color': ['case', ['get', 'stale'], '#8a8f94', ['get', 'col']],
    'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3}});
  map.addLayer({id: 'party-label', type: 'symbol', source: 'partyTxt', layout: {'text-field': ['concat', ['get', 'n'], ['case', ['==', ['get', 'age'], ''], '', ['concat', '\n', ['get', 'age']]]],
    'text-font': ['Open Sans Semibold'], 'text-size': 13, 'text-offset': [0, 1.3], 'text-anchor': 'top', 'text-allow-overlap': true},
    paint: {'text-color': '#ffffff', 'text-halo-color': '#0b120e', 'text-halo-width': 1.6}});
  return true;
}
function drawParty() {
  const n = [...partyMembers.values()].filter(m => m.c && Date.now() - m.ts < 6 * 3600e3).length;
  const b = $('partyBadge'); b.classList.toggle('unread', !!partyUnread);
  b.hidden = !party || !(n || partyUnread); b.textContent = partyUnread || n;
  $('btnParty').setAttribute('aria-pressed', !!party);
  const feats = party ? [...partyMembers.entries()].filter(([, m]) => m.c && Date.now() - m.ts < 6 * 3600e3).map(([id, m]) => ({type: 'Feature', geometry: {type: 'Point', coordinates: m.c},
    properties: {id, n: m.n, age: Date.now() - m.ts < 90e3 ? '' : ago(m.ts), stale: Date.now() - m.ts > 10 * 60e3, col: partyColor(id), a: Math.min(m.a || 0, 300)}})) : [];
  const fc = {type: 'FeatureCollection', features: feats}, key = JSON.stringify(feats);
  if (key === drawParty.last && map.getSource('partyPts')) return;   // nothing changed
  if (partyLayer(fc)) drawParty.last = key;
}
function partyAt(pt) {
  if (!party || !map.getLayer('party-dot')) return null;
  const f = map.queryRenderedFeatures([[pt.x - 16, pt.y - 16], [pt.x + 16, pt.y + 16]], {layers: ['party-dot']})[0];
  return f ? {id: f.properties.id, ...partyMembers.get(f.properties.id)} : null;
}
function showPartyMember(m) {
  if (!m || !m.c) return;
  const ll = {lng: m.c[0], lat: m.c[1]};
  setHi(null);
  showInfo(`<span class="tag" style="background:${partyColor(m.id)};color:#08131a">Hunting party</span><h2>${esc(m.n)}</h2>` + kv([
    ['Last spot', ago(m.ts) + (Date.now() - m.ts > 10 * 60e3 ? ' (their app may be closed)' : '')], ['From you', me ? distBearing(me, ll) : 'Turn on GPS to see'],
    ['GPS accuracy', m.a ? `about ${Math.round(m.a * 1.09361)} yd` : ''], ['Last message', m.m ? `${m.m} · ${ago(m.mts)}` : ''], ['Coordinates', fmt(ll.lat, ll.lng)]
  ]) + `<div class="btnrow"><button class="primary" id="pmPin">Drop pin here</button><button id="pmCopy">Copy coordinates</button></div>`);
  $('pmPin').onclick = () => { $('info').hidden = true; editWaypoint(null, ll); };
  $('pmCopy').onclick = () => navigator.clipboard.writeText(fmt(ll.lat, ll.lng)).then(() => toast('Copied'), () => toast(fmt(ll.lat, ll.lng)));
}
function renderParty() {
  const inP = !!party;
  $('partyOut').hidden = inP; $('partyIn').hidden = !inP;
  if (!inP) { $('partyName').value ||= store.get('partyName', ''); drawParty(); return; }
  $('partyCodeTxt').textContent = partyCodeFmt(party.code);
  $('partyShare').checked = !party.paused;
  renderChat();
  const list = [...partyMembers.entries()].filter(([, m]) => m.c || m.m).sort((a, b) => (b[1].seen || 0) - (a[1].seen || 0));
  $('partyStat').textContent = partyStatus || (list.length ? `${list.length} other ${list.length === 1 ? 'hunter' : 'hunters'} in your party.` : 'Nobody else yet. Send the invite to your buddies.');
  $('partyList').innerHTML = `<li data-me="1"><span class="pdot" style="background:#2f8cff"></span><span><b>${esc(party.name)} (you)</b><small>${party.paused ? 'Not sharing your location' : !me ? 'Waiting for GPS…' : 'Sharing your spot'}</small></span></li>` +
    list.map(([id, m]) => `<li data-id="${esc(id)}"><span class="pdot" style="background:${Date.now() - m.ts > 10 * 60e3 ? '#8a8f94' : partyColor(id)}"></span><span><b>${esc(m.n)}</b><small>${m.c ? (me ? distBearing(me, {lng: m.c[0], lat: m.c[1]}) + ' · ' : '') + ago(m.ts) : 'no spot yet'}${m.m ? ` · “${esc(m.m)}”` : ''}</small></span></li>`).join('');
  drawParty();
}
async function partyInviteText() {
  const link = `https://scrapeline.github.io/#party=${partyCodeFmt(party.code)}`;
  return `Join my hunting party on Scrapeline so we can see each other on the map.\n\nIn the Scrapeline app: tap Party, then Paste invite (copy this whole message first).\nParty code: ${partyCodeFmt(party.code)}\n\nNo app yet? Open ${link}`;
}
$('btnParty').onclick = () => { partyUnread = 0; renderParty(); openPanel('party'); renderChat(); };
$('partyStart').onclick = () => {
  const name = $('partyName').value.trim(); if (!name) { $('partyName').focus(); return toast('Type your name first'); }
  partyEnter([...crypto.getRandomValues(new Uint8Array(20))].map(x => B32[x & 31]).join(''), name, true);
};
$('partyJoin').onclick = () => {
  const code = partyCodeClean($('partyCodeIn').value); if (!code) return toast("That code doesn't look right. It's 20 letters and numbers.");
  const name = $('partyName').value.trim(); if (!name) { $('partyName').focus(); return toast('Type your name first'); }
  partyEnter(code, name, false);
};
$('partyPaste').onclick = async () => {
  let t = ''; try { t = await navigator.clipboard.readText(); } catch {}
  const code = partyCodeClean(t);
  if (!code) { $('partyCodeIn').focus(); return toast(t ? "Couldn't find a party code in what you copied" : 'Paste the invite into the code box'); }
  $('partyCodeIn').value = partyCodeFmt(code);
  if ($('partyName').value.trim()) partyEnter(code, $('partyName').value.trim(), false); else { $('partyName').focus(); toast('Now type your name and tap Join'); }
};
$('partyInvite').onclick = async () => {
  const text = await partyInviteText();
  if (navigator.share) { try { await navigator.share({text}); return; } catch (e) { if (e.name === 'AbortError') return; } }
  navigator.clipboard.writeText(text).then(() => toast('Invite copied. Paste it in a text to your buddies.'), () => toast(partyCodeFmt(party.code)));
};
$('partyCopy').onclick = async () => navigator.clipboard.writeText(await partyInviteText()).then(() => toast('Invite copied. Paste it in a text to your buddies.'), () => toast(partyCodeFmt(party.code)));
$('partyShare').onchange = e => { party.paused = !e.target.checked; store.set('party', party); if (!party.paused) partyTick(true); renderParty(); };
$('partyLeave').onclick = () => { if ($('partyLeave').dataset.sure) { delete $('partyLeave').dataset.sure; $('partyLeave').textContent = 'Leave party'; partyLeave(); }
  else { $('partyLeave').dataset.sure = 1; $('partyLeave').textContent = 'Tap again to leave'; setTimeout(() => { delete $('partyLeave').dataset.sure; $('partyLeave').textContent = 'Leave party'; }, 4000); } };
// No signal: the message waits on this phone (q) and goes out by itself when there's signal again.
async function partySay(text) {
  text = String(text || '').trim().slice(0, 300); if (!text || !party) return;
  const it = {k: 'me' + Date.now(), me: 1, text, ts: Date.now(), q: 1};
  chatAdd(it); buzz();
  partyFlush();
}
let partyFlushing = false, partyFlushAgain = false;
async function partyFlush() {
  if (!party) return;
  if (partyFlushing) { partyFlushAgain = true; return; }   // a message typed while sending goes right after
  partyFlushing = true; partyFlushAgain = false;
  try {
    for (const it of partyChat.items.filter(x => x.me && x.q)) {
      if (!await partySend({t: 'msg', m: it.text, mts: it.ts})) break;   // still no signal: try again later, in order
      it.q = 0; store.set('partyChat', partyChat); renderChat();
    }
  } finally { partyFlushing = false; store.set('partyChat', partyChat); renderChat(); if (partyFlushAgain) partyFlush(); }
}
setInterval(() => { if (party && partyChat.items.some(x => x.me && x.q)) partyFlush(); }, 20e3);
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function textParty(body) {
  const nums = [...partyMembers.values()].map(m => m.ph).filter(Boolean);
  const b = encodeURIComponent(body);
  location.href = isIOS ? (nums.length > 1 ? `sms:/open?addresses=${nums.join(',')}&body=${b}` : `sms:${nums[0] || ''}&body=${b}`) : `sms:${nums.join(',')}?body=${b}`;
}
$('partyMsgs').onclick = e => { const b = e.target.closest('button[data-m]'); if (b) partySay(b.dataset.m); };
$('partyForm').onsubmit = e => { e.preventDefault(); const t = $('partyText').value; if (!t.trim()) return; $('partyText').value = ''; partySay(t); };
$('partyChat').onclick = e => {
  const t = e.target.closest('[data-text]'); if (!t) return;
  const it = partyChat.items.find(x => x.k === t.dataset.text); if (!it) return;
  it.tx = 1; store.set('partyChat', partyChat); renderChat();
  textParty(`${it.text} - ${party.name} (Scrapeline)`);
};
$('partyPhone').value = party?.ph || store.get('partyPhone', '');
$('partyPhone').onchange = e => {
  const ph = e.target.value.replace(/[^\d+]/g, '').slice(0, 16); e.target.value = ph; store.set('partyPhone', ph);
  if (party) { party.ph = ph; store.set('party', party); partySend({t: 'hi', q: 1}); }   // tell the party the new number
};
$('partySound').checked = partyAlerts();
$('partySound').onchange = e => { store.set('partySound', e.target.checked); if (e.target.checked) { unlockAudio(); buzz(); setTimeout(chime, 50); } };
$('partyList').onclick = e => {
  const li = e.target.closest('li[data-id]'); if (!li) return; const m = partyMembers.get(li.dataset.id); if (!m?.c) return;
  if (matchMedia('(max-width:600px)').matches) panels.party.hidden = true;
  map.flyTo({center: m.c, zoom: Math.max(map.getZoom(), 15)}); showPartyMember({id: li.dataset.id, ...m});
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !party) return;
  if (!partyES || partyES.readyState === 2) partyListen();
  partyTick(true); partyFlush();
});
window.addEventListener('online', () => { if (party) { partyListen(); partyTick(true); partyFlush(); } });
setInterval(() => { if (party) { partyTick(); drawParty(); if (!panels.party.hidden) renderParty(); } }, 60e3);
function partyFromLink() {
  const code = partyCodeClean(location.hash.startsWith('#party=') ? location.hash : ''); if (!code) return;
  history.replaceState(null, '', location.pathname + location.search);
  renderParty(); openPanel('party'); panels.party.hidden = false;
  if (party && party.code === code) return toast("You're already in this party");
  if (party) return toast('Leave your current party first, then paste the new invite');
  $('partyCodeIn').value = partyCodeFmt(code);
  setTimeout(() => toast('Type your name and tap Join to join the party', 5000), 3500);   // after the startup tips
}
window.addEventListener('hashchange', partyFromLink);

// Start as soon as the map's layers exist. The full 'load' event waits for every imagery
// picture, which can take minutes on one bar of signal and held up the property lines.
let started = false;
function startup() {
  if (started || !(map.style && map.style._loaded && map.getSource('arcParcels'))) return; started = true;
  setupParcels(); drawMarkers(); renderStatus(); fetchWind(true); fetchWx(true);
  drawTracks(); renderRec(); drawPerms(); permReminder();
  addPubIcons(); drawPub(); loadPubLots(); loadPub();
  if (party) { partyReady = partySetup(party.code).then(() => { partyListen(); startLocation(); setTimeout(() => partyTick(true), 3000); }); }
  drawParty(); partyFromLink();
  if (rec && !rec.paused) { keepAwake(true); startWatch(); toast('Still recording your track'); }
  loadSavedParcels().then(() => { renderOff(); if (offline) setOffline(true); });
  countyReady = Promise.all(COUNTY_SERVICES.map(discoverCounty));
  if (store.get('3d', false)) set3d(true);
  if (mode === 'fish') setMode('fish', true);
  // a county server that was down at startup gets tried again every 2 minutes
  setInterval(() => COUNTY_SERVICES.forEach((c, i) => { if (!c.mode && /not reachable/.test(c.status) && !offline) discoverCounty(c, i); }), 120e3);
  if (!pcfg.src) toast('Tip: open Layers to connect parcel owner data');
}
map.on('style.load', startup);
map.on('styledata', startup);
// pins get smaller as you zoom out (full size from zoom 14 in, about half size at county view)
const pinSize = () => document.documentElement.style.setProperty('--pin', Math.max(0.45, Math.min(1, 0.45 + (map.getZoom() - 9) * 0.11)).toFixed(2));
map.on('zoom', pinSize); pinSize();
map.on('mousemove', e => { if (map.getLayer('wp-pin') && !adding && !measuring) map.getCanvas().style.cursor = pinAt(e.point) ? 'pointer' : ''; });
map.on('load', startup);
startup();
setTimeout(startup, 500);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { $('dlg').hidden = true; $('results').hidden = true; setAdding(false); if (measuring) setMeasuring(false); Object.values(panels).forEach(p => p.hidden = true); }
});
}
