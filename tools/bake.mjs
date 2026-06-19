#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════
   bake.mjs — turn an OpenCellID CSV export into a compact, static
   dataset for the Latent Surveillance Map (dense / exhibition mode).

   OpenCellID cell CSV columns:
     radio,mcc,net,area,cell,unit,lon,lat,range,samples,changeable,
     created,updated,averageSignalStrength

   Output: data/<name>.json  =  [[lat, lon, radioCode, range, samples], …]
     radioCode: GSM 0 · UMTS 1 · LTE 2 · NR 3 · CDMA 4

   Usage:
     node tools/bake.mjs --in 262.csv.gz \
          --bbox 52.40,13.30,52.58,13.55 \
          --out data/berlin.json [--mcc 262] [--radio LTE]

   No dependencies — Node ≥ 16. Reads .csv or gzipped .csv.gz, streamed.
   ══════════════════════════════════════════════════════════════════ */
import fs from "node:fs";
import zlib from "node:zlib";
import readline from "node:readline";

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : def;
}

const inPath = arg("in");
const outPath = arg("out", "data/baked.json");
const bbox = arg("bbox");
const onlyMcc = arg("mcc");
const onlyRadio = arg("radio");

if (!inPath || !bbox) {
  console.error("usage: node tools/bake.mjs --in <csv|csv.gz> --bbox latmin,lonmin,latmax,lonmax --out data/<name>.json [--mcc N] [--radio GSM|UMTS|LTE|NR|CDMA]");
  process.exit(1);
}

const [latmin, lonmin, latmax, lonmax] = bbox.split(",").map(Number);
const RCODE = { GSM: 0, UMTS: 1, LTE: 2, NR: 3, CDMA: 4 };

const raw = fs.createReadStream(inPath);
const stream = inPath.endsWith(".gz") ? raw.pipe(zlib.createGunzip()) : raw;
const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

const out = [];
let seen = 0, kept = 0, first = true;

rl.on("line", (line) => {
  if (first) { first = false; if (/^radio,/i.test(line)) return; } // skip header
  if (!line) return;
  seen++;
  const f = line.split(",");
  if (f.length < 10) return;

  const radio = f[0];
  const mcc = f[1];
  const lon = +f[6], lat = +f[7];
  const range = +f[8] || 0, samples = +f[9] || 0;

  if (!isFinite(lat) || !isFinite(lon)) return;
  if (lat < latmin || lat > latmax || lon < lonmin || lon > lonmax) return;
  if (onlyMcc && mcc !== onlyMcc) return;
  if (onlyRadio && radio !== onlyRadio) return;

  out.push([+lat.toFixed(5), +lon.toFixed(5), RCODE[radio] ?? 0, range, samples]);
  kept++;
});

rl.on("close", () => {
  fs.mkdirSync(outPath.replace(/\/[^/]+$/, ""), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(out));
  const mb = (fs.statSync(outPath).size / 1e6).toFixed(2);
  console.log(`scanned ${seen.toLocaleString()} rows · kept ${kept.toLocaleString()} towers`);
  console.log(`wrote ${outPath} (${mb} MB)`);
  console.log(`view with:  ?data=${outPath.replace(/^data\//, "").replace(/\.json$/, "")}`);
});
