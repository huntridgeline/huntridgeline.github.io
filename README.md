# Scrapeline Hunt Map

A free, browser-based hunting map: satellite/topo base maps, public land, private parcel lines with owner names, tree-stand waypoints, and a 3D terrain mode.

## Run it
No build step. Serve the folder with any static web server:

    cd huntmap
    python3 -m http.server 8000     # then open http://localhost:8000

Host it for your phone on GitHub Pages, Netlify or Cloudflare Pages (drag-and-drop the folder). GPS needs https.

## New York setup (default)
- **Owner names:** the app starts with the free NYS Tax Parcels layer from NYS ITS Geospatial Services. It only covers
  counties that let the state share their parcels publicly, which is about 30+ counties, including Albany, Broome, Cayuga,
  Chautauqua, Cortland, Erie, Genesee, Greene, Hamilton, Lewis, Livingston and Montgomery. Turn on
  **NY counties with owner data** to see which counties are covered. For a county that isn't, use Regrid or that county's own GIS parcel layer.
- **State land:** the NYS DEC Lands layer (State Forests, Wildlife Management Areas, Forest Preserve, Unique Areas) is on top of PAD-US.
- **Saratoga and Washington counties** connect straight to each county's own parcel server for property lines, owner names and owner search.
  buttons that open the county's free parcel map and property-records site so you can look up the owner. For owner names
  drawn right on the map, use a Regrid token.
- The map opens on Saratoga and Washington counties.

## Features
- **Base maps:** Hybrid (satellite + roads/labels), Satellite, Topo (Esri).
- **Public land:** USGS PAD-US (federal, state, local) via the USFS server. Tap the map to see the land name, manager, and public access.
- **Private parcels and owners:** pick a source under Layers → Parcel data source:
  - **Regrid:** nationwide coverage with owner names. Needs a Regrid API token (trial or paid) from regrid.com.
  - **County or state ArcGIS layer:** free. Many counties and states publish parcels as an ArcGIS REST
    `.../FeatureServer/0` or `.../MapServer/0` URL. Paste the URL; the owner field is detected automatically.
    Parcels draw at zoom 14 and closer.
- **Waypoints:** tree stand, ground blind, trail cam, feeder/plot, bedding, scrape/rub, harvest, parking, other.
  Drag a pin to move it. Export or import GPX (works with Garmin) and GeoJSON. Pins are saved in this browser.
- **3D:** terrain on/off with a 1–3× exaggeration slider. Add hillshade and contour lines (in feet) to read ridges, saddles, and draws.
- Tap anywhere to see elevation, plus distance and bearing from your GPS position.

## Notes
- Pins are stored in the browser's localStorage. Export a GPX as a backup.
- Check parcel and public-land data against your state's official hunting maps before you hunt. Boundaries can be off by several yards.
