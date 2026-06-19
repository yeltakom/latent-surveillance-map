/* ══════════════════════════════════════════════════════════════════
   LATENT SURVEILLANCE MAP · Urban Surveillance Bureau
   Live cell-tower cartography from OpenCellID, rendered as a heat map.

   Data flow:  map viewport ──▶ OpenCellID /cell/getInArea (paginated)
               ──▶ dedup + persist (localStorage) ──▶ heat + nodes + readout
   ══════════════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  /* ── CONFIG ─────────────────────────────────────────────────────── */
  const CFG = {
    api: "https://opencellid.org/cell/getInArea",
    geocode: "https://nominatim.openstreetmap.org/search",
    // TOP project space, Schillerpromenade 4, 12049 Berlin — the Bureau's home.
    home: { lat: 52.4793, lon: 13.4279, zoom: 13 },
    pageSize: 50,             // OpenCellID hard max per request
    depths: [1, 2, 4, 8],     // pages per tile (× pageSize cells)
    dailyQuota: 1000,         // free-tier cell-credits / 24h
    maxStore: 15000,          // cells kept in localStorage
    maxTileArea: 3.5e6,       // OpenCellID rejects BBOX > 4,000,000 m² (code 3) — stay under
    scanCapManual: 400, scanCapAuto: 150,   // max cells fetched per scan (≈ credits)
    reqCapManual: 18,  reqCapAuto: 5,        // max requests per scan
    maxTilesManual: 24, maxTilesAuto: 6,     // viewport sub-tiles fetched per scan
    heat: {
      radius: 20, blur: 18, minOpacity: 0.22, max: 3.4, maxZoom: 17,
      gradient: { 0.0: "rgba(20,18,60,0)", 0.25: "#241a5e",
                  0.45: "#7b2a86", 0.62: "#c0267e",
                  0.80: "#ff6b35", 0.92: "#ffb000", 1.0: "#fff2c8" }
    },
    radios: ["GSM", "UMTS", "LTE", "NR", "CDMA"],
    // a little flavour for the dossier popup (partial)
    operators: {
      "262-1": "Telekom", "262-2": "Vodafone", "262-3": "O2 / Telefónica",
      "262-6": "Telekom", "262-7": "O2", "262-8": "O2",
      "234-10": "O2 (UK)", "234-15": "Vodafone (UK)", "310-260": "T-Mobile (US)",
      "286-1": "Turkcell", "286-2": "Vodafone (TR)", "286-3": "Türk Telekom"
    }
  };
  const LS = { key: "usb.key", cells: "usb.cells.v1", quota: "usb.quota.v1" };

  /* ── STATE ──────────────────────────────────────────────────────── */
  const S = {
    map: null, heat: null, nodes: null,
    cells: new Map(),               // id -> {lat,lon,radio,mcc,mnc,lac,cid,range,samples}
    scans: [],                      // LatLngBounds already fetched this session
    key: localStorage.getItem(LS.key) || "",
    depthIdx: 2,                    // -> CFG.depths[2] = 4 pages
    auto: true, showHeat: true, showNodes: true,
    quota: readQuota(),
    abort: null, scanTimer: null, busy: false
  };

  /* ── BOOT ───────────────────────────────────────────────────────── */
  document.addEventListener("DOMContentLoaded", init);

  function init() {
    buildMap();
    restoreCells();
    buildTicker();
    wireUI();
    refreshKeyState();
    render();
    // recover map sizing after late layout (responsive panels, slow fonts, etc.)
    setTimeout(() => { S.map.invalidateSize(); ensureHeat(); render(); }, 250);

    // Dense / exhibition mode: ?data=berlin loads a pre-baked data/berlin.json
    const ds = new URLSearchParams(location.search).get("data");
    if (ds) { loadDataset(ds); return; }

    setStatus(S.key ? "AUTHORISED · MOVE MAP OR SCAN SECTOR"
                    : "INSERT ACCESS KEY TO BEGIN SURVEILLANCE", S.key ? "live" : "idle");
    // first automatic sweep if we already hold a key
    if (S.key) scheduleScan(400);
  }

  /* ── DENSE DATASET (baked by tools/bake.mjs) ────────────────────── */
  async function loadDataset(name) {
    const safe = String(name).replace(/[^a-z0-9_-]/gi, "");
    setStatus(`LOADING DATASET · ${safe.toUpperCase()}…`, "work");
    try {
      const res = await fetch(`data/${safe}.json`);
      if (!res.ok) throw new Error("not found");
      const arr = await res.json();                  // [[lat,lon,radioCode,range,samples],…]
      let lat0 = 90, lat1 = -90, lon0 = 180, lon1 = -180;
      arr.forEach((a, i) => {
        const lat = +a[0], lon = +a[1];
        if (!isFinite(lat) || !isFinite(lon)) return;
        S.cells.set(`baked-${i}`, {
          lat, lon, radio: RNAME[a[2]] || "GSM",
          mcc: "—", mnc: "—", lac: "—", cid: i, range: a[3] || 0, samples: a[4] || 0
        });
        lat0 = Math.min(lat0, lat); lat1 = Math.max(lat1, lat);
        lon0 = Math.min(lon0, lon); lon1 = Math.max(lon1, lon);
      });
      if (S.cells.size) S.map.fitBounds([[lat0, lon0], [lat1, lon1]], { padding: [40, 40] });
      render();
      setStatus(`DATASET LOADED · ${S.cells.size.toLocaleString()} TRANSMITTERS · STATIC`, "live");
    } catch (e) {
      setStatus(`DATASET data/${safe}.json NOT FOUND`, "err");
    }
  }

  /* ── MAP ────────────────────────────────────────────────────────── */
  function buildMap() {
    S.map = L.map("map", {
      center: [CFG.home.lat, CFG.home.lon], zoom: CFG.home.zoom,
      zoomControl: true, attributionControl: true, worldCopyJump: true,
      minZoom: 2, maxZoom: 19, zoomSnap: 0.5
    });

    L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}{r}.png", {
      subdomains: "abcd", maxZoom: 20,
      attribution: '&copy; <a href="https://openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a> · transmitters <a href="https://opencellid.org">OpenCellID</a>'
    }).addTo(S.map);

    // street labels float ABOVE the heat for legibility
    S.map.createPane("labels");
    S.map.getPane("labels").style.zIndex = 650;
    S.map.getPane("labels").style.pointerEvents = "none";
    L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}{r}.png", {
      subdomains: "abcd", maxZoom: 20, pane: "labels", opacity: 0.55
    }).addTo(S.map);

    // Heat is added lazily. Leaflet.heat sizes its canvas to map.getSize() and
    // calls getImageData() on add — which throws if the map is 0×0 (a not-yet
    // laid-out or background tab). ensureHeat() attaches it once dimensions exist.
    S.heat = L.heatLayer([], CFG.heat);
    S.nodes = L.layerGroup().addTo(S.map);

    S.map.on("move", syncReadoutLight);
    S.map.on("moveend zoomend", () => { render(); if (S.auto) scheduleScan(700); });
    S.map.on("resize", () => { ensureHeat(); render(); });
    S.map.whenReady(() => { S.map.invalidateSize(); ensureHeat(); render(); });
  }

  function ensureHeat() {
    if (!S.heat) return;
    const sz = S.map.getSize();
    if (sz.x > 0 && sz.y > 0 && !S.map.hasLayer(S.heat)) {
      try { S.heat.addTo(S.map); } catch (e) {}
    }
  }
  function safeHeat(pts) {
    if (!S.heat) return;
    const sz = S.map.getSize();
    if (sz.x <= 0 || sz.y <= 0) return;   // 0-wide canvas -> getImageData() throws
    try { S.heat.setLatLngs(pts); } catch (e) {}
  }

  /* ── OPENCELLID FETCH ───────────────────────────────────────────── */
  function bboxOf(b) {           // -> "latmin,lonmin,latmax,lonmax"
    return [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()]
      .map((n) => n.toFixed(4)).join(",");
  }

  function areaM2(b) {           // rough metric area of a lat/lon box
    const mLat = ((b.getSouth() + b.getNorth()) / 2) * Math.PI / 180;
    const dy = (b.getNorth() - b.getSouth()) * 111320;
    const dx = (b.getEast() - b.getWest()) * 111320 * Math.cos(mLat);
    return Math.abs(dy * dx);
  }

  // Split a viewport into ≤ maxTileArea boxes, ordered centre-out, capped.
  function tileBounds(b, maxTiles) {
    if (areaM2(b) <= CFG.maxTileArea) return [b];
    const s = b.getSouth(), n = b.getNorth(), w = b.getWest(), e = b.getEast();
    const mLat = ((s + n) / 2) * Math.PI / 180;
    const side = Math.sqrt(CFG.maxTileArea);            // ≈ 1870 m
    const dLat = side / 111320;
    const dLon = side / (111320 * Math.cos(mLat) || 1);
    const rows = Math.max(1, Math.ceil((n - s) / dLat));
    const cols = Math.max(1, Math.ceil((e - w) / dLon));
    const cLat = (s + n) / 2, cLon = (w + e) / 2, tiles = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const ts = s + r * dLat, tn = Math.min(n, ts + dLat);
      const tw = w + c * dLon, te = Math.min(e, tw + dLon);
      const bb = L.latLngBounds([ts, tw], [tn, te]);
      const cc = bb.getCenter();
      tiles.push({ bb, d: (cc.lat - cLat) ** 2 + (cc.lng - cLon) ** 2 });
    }
    tiles.sort((a, b) => a.d - b.d);
    return tiles.slice(0, maxTiles).map((t) => t.bb);
  }

  function scheduleScan(delay) {
    clearTimeout(S.scanTimer);
    S.scanTimer = setTimeout(() => scan(false), delay);
  }

  async function scan(force) {
    if (!S.key) { setStatus("ACCESS DENIED · NO CREDENTIAL", "err"); return; }
    if (quotaLeft() <= 0) { setStatus("SURVEILLANCE QUOTA EXHAUSTED · RESETS 00:00 LOCAL", "err"); return; }

    const view = S.map.getBounds();
    if (!force && alreadyScanned(view)) return;
    if (S.busy && S.abort) S.abort.abort();

    S.busy = true;
    S.abort = new AbortController();
    const cellCap = Math.min(quotaLeft(), force ? CFG.scanCapManual : CFG.scanCapAuto);
    const reqCap = force ? CFG.reqCapManual : CFG.reqCapAuto;
    const tiles = tileBounds(view, force ? CFG.maxTilesManual : CFG.maxTilesAuto);
    const pages = CFG.depths[S.depthIdx];
    // Wide view → 1 page/tile (breadth, even coverage, cheaper). A single
    // zoomed-in sector → full depth, so dense areas read every transmitter.
    const pagesPerTile = tiles.length > 1 ? 1 : pages;

    let added = 0, fetched = 0, reqs = 0, ti = 0, err = null;
    setStatus(`SCANNING ${tiles.length} TILE${tiles.length > 1 ? "S" : ""}…`, "work");

    try {
      outer:
      for (const tb of tiles) {
        ti++;
        for (let page = 0; page < pagesPerTile; page++) {
          if (fetched >= cellCap || reqs >= reqCap || quotaLeft() <= 0) break outer;
          const url = `${CFG.api}?key=${encodeURIComponent(S.key)}` +
            `&BBOX=${bboxOf(tb)}&format=json&limit=${CFG.pageSize}&offset=${page * CFG.pageSize}`;
          const res = await fetch(url, { signal: S.abort.signal });
          const data = await res.json().catch(() => ({}));
          reqs++;
          if (data && data.error) {
            if (data.code === 3) break;          // tile still too big — skip it
            err = data; break outer;
          }
          const list = (data && data.cells) || [];
          fetched += list.length;
          spendQuota(Math.max(1, list.length));  // a request returns ≤50 cells; ≥1 credit
          for (const c of list) if (ingest(c)) added++;
          if (list.length < CFG.pageSize) break; // tile exhausted
        }
        render();
        if (tiles.length > 1)
          setStatus(`SCANNING · TILE ${ti}/${tiles.length} · ${S.cells.size} TOTAL`, "work");
      }
    } catch (e) {
      if (e.name !== "AbortError") err = { message: "TRANSMISSION LOST" };
    }

    S.busy = false;
    if (err) { reportErr(err); persistCells(); return; }

    S.scans.push(view);
    if (S.scans.length > 80) S.scans.shift();
    persistCells();
    render();

    const region = fetched === 0
      ? "NO TRANSMITTERS ON RECORD IN THIS SECTOR · TRY ZOOMING IN"
      : `LOCATED ${added} NEW · ${fetched} SAMPLED · ${S.cells.size} TOTAL`;
    setStatus(region, quotaLeft() <= 0 ? "err" : "live");
  }

  function ingest(c) {
    const lat = +c.lat, lon = +c.lon;
    if (!isFinite(lat) || !isFinite(lon) || (lat === 0 && lon === 0)) return false;
    const id = `${c.mcc}-${c.mnc}-${c.lac}-${c.cellid}`;
    if (S.cells.has(id)) return false;
    S.cells.set(id, {
      lat, lon, radio: c.radio || "GSM",
      mcc: c.mcc, mnc: c.mnc, lac: c.lac, cid: c.cellid,
      range: c.range || 0, samples: c.samples || 0
    });
    return true;
  }

  function alreadyScanned(b) {
    return S.scans.some((s) => s.contains(b));   // current view inside a past sweep
  }

  function reportErr(err) {
    const map = {
      2: "ACCESS DENIED · CREDENTIAL NOT RECOGNISED",
      3: "SECTOR TOO BROAD · ZOOM IN TO SCAN",
      4: "ACCESS DENIED · KEY DISABLED",
      5: "MALFORMED REQUEST",
      6: "CHANNEL CONGESTED · RETRY SHORTLY",
      7: "SURVEILLANCE QUOTA EXHAUSTED · 1000 / 24H"
    };
    if (err.code === 7) { S.quota.used = CFG.dailyQuota; writeQuota(); render(); }
    if (err.code === 2 || err.code === 4) markKey(false);
    setStatus(map[err.code] || (err.message || "SIGNAL ERROR").toUpperCase(), "err");
  }

  /* ── QUOTA ──────────────────────────────────────────────────────── */
  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }
  function readQuota() {
    let q = { date: todayKey(), used: 0 };
    try { const r = JSON.parse(localStorage.getItem(LS.quota)); if (r && r.date) q = r; } catch (e) {}
    if (q.date !== todayKey()) q = { date: todayKey(), used: 0 };
    return q;
  }
  function writeQuota() { try { localStorage.setItem(LS.quota, JSON.stringify(S.quota)); } catch (e) {} }
  function spendQuota(n) { S.quota.used += n; writeQuota(); }
  function quotaLeft() {
    if (S.quota.date !== todayKey()) S.quota = { date: todayKey(), used: 0 };
    return Math.max(0, CFG.dailyQuota - S.quota.used);
  }

  /* ── PERSISTENCE ────────────────────────────────────────────────── */
  const RCODE = { GSM: 0, UMTS: 1, LTE: 2, NR: 3, CDMA: 4, "": 0 };
  const RNAME = ["GSM", "UMTS", "LTE", "NR", "CDMA"];
  let persistTimer = null;
  function persistCells() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      const arr = [];
      for (const c of S.cells.values()) {
        arr.push([+c.lat.toFixed(5), +c.lon.toFixed(5), RCODE[c.radio] || 0,
                  c.mcc, c.mnc, c.lac, c.cid, c.range, c.samples]);
        if (arr.length >= CFG.maxStore) break;
      }
      try { localStorage.setItem(LS.cells, JSON.stringify(arr)); } catch (e) {}
    }, 600);
  }
  function restoreCells() {
    let arr = [];
    try { arr = JSON.parse(localStorage.getItem(LS.cells)) || []; } catch (e) {}
    for (const a of arr) {
      const id = `${a[3]}-${a[4]}-${a[5]}-${a[6]}`;
      S.cells.set(id, { lat: a[0], lon: a[1], radio: RNAME[a[2]] || "GSM",
        mcc: a[3], mnc: a[4], lac: a[5], cid: a[6], range: a[7], samples: a[8] });
    }
  }

  /* ── RENDER ─────────────────────────────────────────────────────── */
  function render() {
    const b = S.map.getBounds().pad(0.15);
    const pts = [], inView = [];
    const tally = { GSM: 0, UMTS: 0, LTE: 0, NR: 0, CDMA: 0 };

    for (const c of S.cells.values()) {
      if (!b.contains([c.lat, c.lon])) continue;
      inView.push(c);
      const w = 0.55 + Math.min(0.45, (c.samples || 0) / 60);
      pts.push([c.lat, c.lon, w]);
      tally[c.radio] = (tally[c.radio] || 0) + 1;
      if (pts.length >= 12000) break;
    }

    if (S.showHeat) { ensureHeat(); safeHeat(pts); } else safeHeat([]);
    paintNodes(inView);
    paintReadout(inView.length, tally);
    syncReadoutLight();
    paintTicker();
  }

  function paintNodes(inView) {
    S.nodes.clearLayers();
    if (!S.showNodes || S.map.getZoom() < 13) return;
    let n = 0;
    for (const c of inView) {
      if (n++ > 1500) break;
      L.circleMarker([c.lat, c.lon], {
        renderer: nodeRenderer(), className: "node",
        radius: 2.6, weight: 1, opacity: 0.9, fillOpacity: 0.18
      }).on("click", () => openDossier(c)).addTo(S.nodes);
    }
  }
  let _renderer = null;
  function nodeRenderer() { return _renderer || (_renderer = L.canvas({ padding: 0.5 })); }

  function openDossier(c) {
    const op = CFG.operators[`${c.mcc}-${c.mnc}`] || "UNKNOWN OPERATOR";
    const html =
      `<div class="dossier"><h4>TRANSMITTER · DOSSIER</h4>` +
      row("OPERATOR", op) + row("RADIO", c.radio) +
      row("MCC / MNC", `${c.mcc} / ${c.mnc}`) +
      row("LAC", c.lac) + row("CELL ID", c.cid) +
      row("RANGE", `${c.range} m`) + row("SAMPLES", c.samples) +
      row("LAT / LON", `${c.lat.toFixed(4)}, ${c.lon.toFixed(4)}`) + `</div>`;
    L.popup({ className: "dossier-popup", maxWidth: 260 })
      .setLatLng([c.lat, c.lon]).setContent(html).openOn(S.map);
  }
  function row(k, v) { return `<div class="d-row"><span class="dk">${k}</span><span>${v}</span></div>`; }

  function paintReadout(viewCount, tally) {
    txt("roCount", S.cells.size.toLocaleString());
    txt("roView", viewCount.toLocaleString());
    const total = CFG.radios.reduce((s, r) => s + (tally[r] || 0), 0) || 1;
    const wrap = document.getElementById("radioBars");
    wrap.innerHTML = CFG.radios.map((r) => {
      const v = tally[r] || 0, pct = Math.round((v / total) * 100);
      return `<div class="rb" data-r="${r}"><span class="rb-name">${r}</span>` +
        `<span class="rb-track"><span class="rb-fill" style="width:${pct}%"></span></span>` +
        `<span class="rb-val">${v}</span></div>`;
    }).join("");
    const used = S.quota.used, left = quotaLeft();
    txt("roQuota", `${used} / ${CFG.dailyQuota}`);
    const fill = document.getElementById("quotaFill");
    fill.style.width = Math.min(100, (used / CFG.dailyQuota) * 100) + "%";
    fill.style.background = left <= 0 ? "var(--red)" : left < 150 ? "var(--amber)" : "var(--amber)";
  }

  function syncReadoutLight() {
    const c = S.map.getCenter();
    txt("roLat", c.lat.toFixed(5)); txt("roLon", c.lng.toFixed(5));
    txt("roZoom", S.map.getZoom().toFixed(1));
  }

  /* ── TICKER ─────────────────────────────────────────────────────── */
  function buildTicker() { paintTicker(); }
  function paintTicker() {
    const seg =
      `<span class="t-mark">◉</span><span>URBAN SURVEILLANCE BUREAU</span>` +
      `<span class="t-mark">/</span><span>LATENT SURVEILLANCE MAP</span>` +
      `<span class="t-mark">/</span><span class="t-live">TRANSMITTERS LOCATED <em>${S.cells.size.toLocaleString()}</em></span>` +
      `<span class="t-mark">/</span><span>SOURCE OPENCELLID</span>` +
      `<span class="t-mark">/</span><span>THE INFRASTRUCTURE OF DIGITAL EXTRACTION, MADE VISIBLE</span>` +
      `<span class="t-mark">/</span><span>A SEQUENCE OF WORK IN PROGRESS</span><span class="t-mark">/</span>`;
    const track = document.getElementById("tickerTrack");
    if (track) track.innerHTML = seg + seg;   // duplicated for seamless -50% loop
  }

  /* ── GEOCODE SEARCH ─────────────────────────────────────────────── */
  async function locate(q) {
    if (!q.trim()) return;
    setStatus("LOCATING…", "work");
    try {
      const url = `${CFG.geocode}?format=jsonv2&limit=1&q=${encodeURIComponent(q)}`;
      const res = await fetch(url, { headers: { "Accept": "application/json" } });
      const arr = await res.json();
      if (!arr.length) { setStatus("LOCATION NOT FOUND", "err"); return; }
      const { lat, lon } = arr[0];
      S.map.flyTo([+lat, +lon], 13, { duration: 1.1 });
      S.map.once("moveend", () => scan(true));
    } catch (e) { setStatus("GEOCODER UNREACHABLE", "err"); }
  }

  /* ── UI WIRING ──────────────────────────────────────────────────── */
  function wireUI() {
    // search
    document.getElementById("searchForm").addEventListener("submit", (e) => {
      e.preventDefault(); locate(document.getElementById("searchInput").value);
    });
    // scan / auto
    document.getElementById("scanBtn").addEventListener("click", () => scan(true));
    toggleBtn("autoBtn", S.auto, (on) => { S.auto = on;
      setStatus(on ? "AUTO-SCAN ENGAGED" : "AUTO-SCAN HELD", "idle"); });
    // layers
    toggleBtn("heatBtn", S.showHeat, (on) => { S.showHeat = on; render(); });
    toggleBtn("dotBtn", S.showNodes, (on) => { S.showNodes = on; render(); });
    // depth cycle
    const depthBtn = document.getElementById("depthBtn");
    depthBtn.addEventListener("click", () => {
      S.depthIdx = (S.depthIdx + 1) % CFG.depths.length;
      depthBtn.textContent = `DEPTH ×${CFG.depths[S.depthIdx]}`;
    });
    depthBtn.textContent = `DEPTH ×${CFG.depths[S.depthIdx]}`;
    // key
    document.getElementById("keyInput").value = S.key;
    document.getElementById("keySave").addEventListener("click", saveKey);
    document.getElementById("keyInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); saveKey(); }
    });
    document.getElementById("keyClear").addEventListener("click", () => {
      S.key = ""; localStorage.removeItem(LS.key);
      document.getElementById("keyInput").value = ""; refreshKeyState();
      setStatus("CREDENTIAL CLEARED", "idle");
    });
    // nav / about
    document.querySelectorAll("#nav a[data-act]").forEach((a) =>
      a.addEventListener("click", (e) => {
        const act = a.getAttribute("data-act");
        if (act === "about") { e.preventDefault(); openAbout(true); }
        if (act === "map") { e.preventDefault(); openAbout(false); }
      }));
    document.getElementById("aboutClose").addEventListener("click", () => openAbout(false));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") openAbout(false); });
  }

  function toggleBtn(id, init, cb) {
    const el = document.getElementById(id);
    el.dataset.on = init ? "1" : "0";
    el.addEventListener("click", () => {
      const on = el.dataset.on !== "1";
      el.dataset.on = on ? "1" : "0"; cb(on);
    });
  }
  function saveKey() {
    const v = document.getElementById("keyInput").value.trim();
    if (!v) return;
    S.key = v; localStorage.setItem(LS.key, v); refreshKeyState();
    document.getElementById("keyWrap").open = false;
    setStatus("CREDENTIAL ACCEPTED · SCANNING…", "live");
    scan(true);
  }
  function markKey(ok) {
    const el = document.getElementById("keyState");
    el.textContent = ok ? "— ACTIVE" : "— REJECTED";
    el.className = "key-state" + (ok ? " ok" : "");
  }
  function refreshKeyState() {
    const has = !!S.key;
    const el = document.getElementById("keyState");
    el.textContent = has ? "— ACTIVE" : "— NOT SET";
    el.className = "key-state" + (has ? " ok" : "");
  }
  function openAbout(open) {
    document.getElementById("about").classList.toggle("open", open);
    document.getElementById("about").setAttribute("aria-hidden", String(!open));
  }

  /* ── STATUS + helpers ───────────────────────────────────────────── */
  function setStatus(msg, kind) {
    txt("statusMsg", msg);
    const dot = document.getElementById("statusDot");
    dot.className = "s-dot" + (kind && kind !== "idle" ? " " + kind : "");
  }
  function txt(id, v) { const el = document.getElementById(id); if (el) el.textContent = v; }

  /* ── DEMO (preview the render without spending credits) ─────────────
     Console only — e.g.  USB.demo(800)  — clearly SIMULATED, not stored. */
  function demo(n) {
    n = n || 600;
    const c = S.map.getCenter(), pts = [];
    for (let i = 0; i < n; i++) {
      // clustered gaussian-ish scatter around centre
      const r = Math.pow(Math.random(), 1.7) * 0.06;
      const a = Math.random() * Math.PI * 2;
      pts.push([c.lat + r * Math.cos(a) * 0.7, c.lng + r * Math.sin(a),
                0.5 + Math.random() * 0.5]);
    }
    ensureHeat(); safeHeat(pts);
    txt("roView", n.toLocaleString());
    setStatus(`SIMULATED PREVIEW · ${n} SYNTHETIC NODES (NOT REAL DATA)`, "work");
  }

  window.USB = { S, scan, demo, locate, render, loadDataset };
})();
