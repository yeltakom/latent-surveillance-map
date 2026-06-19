# Latent Surveillance Map

**Urban Surveillance Bureau — a sequence of work in progress**

A live cartography of the cellular infrastructure that surrounds us. Every dot is a
base station — an antenna that knows, at minimum, that you are near. The map reads
the open [OpenCellID](https://opencellid.org) database of cell towers and renders it
as a heat map over a dark city.

Part of **Hide & Seek**, developed by Yelta Köm with the support of the Forecast
Platform and mentorship of Evgeny Morozov.

> The Bureau makes visible the infrastructures of digital extraction concealed within
> the topography of the city.

---

## Quick start

It's a static site — no build step, no server.

```bash
# from the project folder
python3 -m http.server 8000
# open http://localhost:8000
```

Then paste an **OpenCellID API key** into the control deck (bottom-left → `ACCESS KEY`).
Move the map or press **SCAN SECTOR** and transmitters light up.

### Getting a key (free)

1. Register at **<https://opencellid.org/register.php>**.
2. Copy your API access token.
3. Paste it into the map's `ACCESS KEY` field. It is stored only in your browser
   (`localStorage`) — it never leaves the device and is not committed anywhere.

> Free tier ≈ **1000 cell-credits / 24h** (each returned tower counts as one). The map
> tracks this with the on-screen **QUOTA** meter, caches everything it has already seen,
> and accumulates coverage over time so you don't re-spend credits on the same streets.

---

## Controls

| Control | What it does |
|---|---|
| **LOCATE** | Geocode a city/address (OpenStreetMap Nominatim) and fly there. |
| **SCAN SECTOR** | Fetch transmitters in the current viewport (paginated). |
| **AUTO** | Auto-scan new areas as you pan/zoom (respects the quota + cache). |
| **HEAT / NODES** | Toggle the heat field and the individual clickable transmitter nodes. |
| **DEPTH ×N** | Pages fetched per scan (50 towers each). Higher = denser, more credits. |
| Click a node | Opens its **dossier**: operator, radio, MCC/MNC/LAC/Cell-ID, range, samples. |

Console helper: `USB.demo(800)` paints synthetic nodes so you can preview the look
without spending credits. It is clearly labelled **SIMULATED** and is never stored.

---

## How it works

```
viewport ──▶ GET opencellid.org/cell/getInArea?BBOX=…&format=json   (paginated, 50/req)
         ──▶ dedup by mcc-mnc-lac-cellid ──▶ persist to localStorage
         ──▶ Leaflet.heat field  +  canvas nodes  +  live readout
```

OpenCellID serves `Access-Control-Allow-Origin: *`, so the browser talks to it directly —
no backend or proxy required. Base map tiles are CARTO *dark matter*; geocoding is
Nominatim. All three are free and CORS-friendly.

- `index.html` — page shell, ticker, HUD, about panel
- `assets/style.css` — the brutalist surveillance HUD
- `assets/app.js` — map, fetching, caching, quota, rendering

---

## Dense / exhibition mode (optional)

For an installation you'll want a thick, instant heat map of one city — without the
daily quota. Bake a static dataset once from an OpenCellID CSV export:

1. Download your region's CSV from OpenCellID
   (**Downloads → by MCC**, requires your key). Germany = MCC `262`.
2. Filter it to a bounding box and emit a compact file:

```bash
node tools/bake.mjs --in 262.csv.gz --bbox 52.40,13.30,52.58,13.55 --out data/berlin.json
```

3. The map auto-loads `data/<name>.json` if you point it there. The baked file holds
   only `[lat, lon, radioCode, range, samples]` per tower, so a whole city is a few MB.

`bake.mjs` reads `.csv` or gzipped `.csv.gz` and needs only Node (no dependencies).

---

## Deploy to GitHub Pages

```bash
git add -A && git commit -m "Latent Surveillance Map"
git push -u origin main
# then: repo ▸ Settings ▸ Pages ▸ Deploy from branch ▸ main / root
```

It will be live at `https://<user>.github.io/<repo>/`.

---

## Data, ethics, credits

Coverage is **crowd-sourced and incomplete by design** — absence on this map is not
absence in the world. The point is not a perfect census; it is to make a normally
invisible infrastructure legible, and to sit with what that legibility implies.

**Data sources & applications:** OpenCellID, Google Street View, RunwayML, StyleGAN.
**Base map:** © OpenStreetMap contributors, © CARTO.

Developed by **Yelta Köm** with the support of Forecast Platform and mentorship of
Evgeny Morozov. Thanks to Joana Moll, PostRational, and the Forecast team.
Original Urban Surveillance Bureau site — graphic design: İpek Erdöl, web development:
Candaş Erdener, editing: Viola Castellano.

Share links on urban data sovereignty: **contact@urban-surveillance.com**
