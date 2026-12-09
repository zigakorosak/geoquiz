// Regenerates public/data/slovenia-*.json — every settlement (naselje) in
// Slovenia with its population, the 212 municipalities (občine) and the
// 12 statistical regions, plus one topology holding the municipality and
// region shapes.
//
// Run with: node scripts/generate-slovenia-data.mjs
//
// Sources (downloaded on the first run and kept in
// node_modules/.cache/slovenia/; delete that folder to refetch):
// - SURS SiStat 05C5003S: population of every settlement on 1 January of
//   the latest year, keyed by its 6-digit code (municipality + settlement).
//   SiStat H232S: which settlements are officially urban (mestna naselja).
// - GeoNames SI dump (CC BY 4.0): settlement points. GURS's own settlement
//   register isn't reachable without registration, so each settlement is
//   matched to a GeoNames place by name *inside its municipality's
//   polygon* (names repeat across the country: 20-odd "Brezje").
// - Wikidata (CC0) "human settlement" items in Slovenia: the fallback
//   point for the few settlements GeoNames lacks or spells differently.
// - Eurostat GISCO LAU 2024 (municipalities, 1:1M) and NUTS 2024 level 3
//   (the 12 statistical regions). © EuroGeographics for the
//   administrative boundaries. Regions are *merged from* the
//   municipalities rather than drawn from NUTS's own shapes, so region and
//   municipality borders share their arcs exactly; NUTS only decides which
//   region each municipality is in.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { topology } from "topojson-server";
import { merge, feature, quantize } from "topojson-client";
import { presimplify, simplify, quantile } from "topojson-simplify";
import { geoContains, geoCentroid, geoDistance, geoArea } from "d3-geo";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const outDir = path.join(root, "public", "data");
const cacheDir = path.join(root, "node_modules", ".cache", "slovenia");
mkdirSync(cacheDir, { recursive: true });

const UA = { "User-Agent": "geoquiz-data-script/1.0 (zigakorosak.com/geoquiz)" };

async function cached(name, fetcher) {
  const file = path.join(cacheDir, name);
  if (!existsSync(file)) {
    console.log(`Downloading ${name}…`);
    writeFileSync(file, await fetcher());
  }
  return readFileSync(file, "utf8");
}

async function get(url, init) {
  const r = await fetch(url, { ...init, headers: { ...UA, ...init?.headers } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r;
}

// --- SURS ---------------------------------------------------------------

const PX = "https://pxweb.stat.si/SiStatData/api/v1/sl/Data";
const pxMeta = JSON.parse(await cached("05C5003S-meta.json", async () => (await get(`${PX}/05C5003S.px`)).text()));
const YEAR = pxMeta.variables.find((v) => v.code === "LETO").values.at(-1);
const popStat = JSON.parse(
  await cached(`05C5003S-${YEAR}.json`, async () =>
    (
      await get(`${PX}/05C5003S.px`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: [
            { code: "OBČINA/NASELJE", selection: { filter: "all", values: ["*"] } },
            { code: "LETO", selection: { filter: "item", values: [YEAR] } },
            { code: "MERITVE", selection: { filter: "item", values: ["0"] } },
          ],
          response: { format: "json-stat2" },
        }),
      })
    ).text()
  )
);
const urbanMeta = JSON.parse(await cached("H232S-meta.json", async () => (await get(`${PX}/H232S.px`)).text()));
const URBAN = new Set(urbanMeta.variables[0].values.filter((v) => v !== "TOT"));

// --- GeoNames -------------------------------------------------------------

const geonamesTxt = await cached("SI.txt", async () => {
  const zip = path.join(cacheDir, "SI.zip");
  writeFileSync(zip, Buffer.from(await (await get("https://download.geonames.org/export/dump/SI.zip")).arrayBuffer()));
  return execFileSync("unzip", ["-p", zip, "SI.txt"], { maxBuffer: 1 << 28 });
});
const geonames = geonamesTxt
  .trim()
  .split("\n")
  .map((l) => l.split("\t"))
  .filter((r) => r[6] === "P")
  // `primary`: the place's own name. Its alternate names sometimes list a
  // neighbouring village too (Gornji Lakoš's point carries "Dolnji
  // Lakoš"), so a match on the own name wins over one on an alternate.
  .map((r) => ({ names: [r[1], ...(r[3] ? r[3].split(",") : [])], primary: 1, lat: +r[4], lon: +r[5], src: "geonames" }));

// --- Wikidata -------------------------------------------------------------

const wikidata = JSON.parse(
  await cached("wikidata.json", async () => {
    const q = `SELECT ?sl ?en ?c WHERE { ?i wdt:P17 wd:Q215; wdt:P31 wd:Q486972; wdt:P625 ?c.
      OPTIONAL { ?i rdfs:label ?sl FILTER(LANG(?sl)="sl") } OPTIONAL { ?i rdfs:label ?en FILTER(LANG(?en)="en") } }`;
    return (
      await get(`https://query.wikidata.org/sparql?query=${encodeURIComponent(q)}`, {
        headers: { Accept: "application/sparql-results+json" },
      })
    ).text();
  })
)
  .results.bindings.map((b) => {
    const m = b.c.value.match(/Point\(([-\d.]+) ([-\d.]+)\)/);
    return m && { names: [b.sl?.value, b.en?.value].filter(Boolean), primary: 2, lon: +m[1], lat: +m[2], src: "wikidata" };
  })
  .filter(Boolean);

// --- GISCO ----------------------------------------------------------------

const GISCO = "https://gisco-services.ec.europa.eu/distribution/v2";
const onlySI = async (url) => {
  const all = await (await get(url)).json();
  return JSON.stringify({ type: "FeatureCollection", features: all.features.filter((f) => f.properties.CNTR_CODE === "SI") });
};
const lau = JSON.parse(await cached("lau-si.geojson", () => onlySI(`${GISCO}/lau/geojson/LAU_RG_01M_2024_4326.geojson`)));
const nuts = JSON.parse(await cached("nuts3-si.geojson", () => onlySI(`${GISCO}/nuts/geojson/NUTS_RG_01M_2024_4326_LEVL_3.geojson`)));

// --- Names -----------------------------------------------------------------

const norm = (s) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// SURS stores long settlement names abbreviated ("Lenart v Slov.
// goricah"). The full forms, for display; both are accepted when typed.
// "Sv." and "Št." stay: they're how those names are normally written.
const EXPANSIONS = [
  [/\bSlov\. ?[Gg]or(icah|\.)/, "Slovenskih goricah"],
  [/\bpri Slov\. Bistrici\b/, "pri Slovenski Bistrici"],
  [/\bnad Slov\. Bistrico\b/, "nad Slovensko Bistrico"],
  [/\bSlov\. Konjicah\b/, "Slovenskih Konjicah"],
  [/\bVel\. Laščah\b/, "Velikih Laščah"],
  [/\bVel\. ?Gabru\b/, "Velikem Gabru"],
  [/\bV\. Loki\b/, "Veliki Loki"],
  [/\bVel\. Nedelji\b/, "Veliki Nedelji"],
  [/\bDol\. Toplicah\b/, "Dolenjskih Toplicah"],
  [/\bna Dol\.$/, "na Dolenjskem"],
  [/\bpri Šentj\.$/, "pri Šentjerneju"],
  [/\bpri Treb\.$/, "pri Trebnjem"],
  [/\bpri Šentlovren\.$/, "pri Šentlovrencu"],
  [/\bPolh\. Grad(cu|\.)$/, "Polhovem Gradcu"],
  [/\bSavinj\. Dolini\b/, "Savinjski dolini"],
  [/\bp\. R\. [Nn]a K\./, "pri Ravnah na Koroškem"],
  [/\bpri sv\. Florijanu\b/, "pri Sv. Florijanu"],
];
const expand = (name) => EXPANSIONS.reduce((n, [re, full]) => n.replace(re, full), name);

// --- Municipalities and regions -------------------------------------------

const SURS_MUNI_NAMES = Object.fromEntries(
  Object.entries(popStat.dimension["OBČINA/NASELJE"].category.label)
    .filter(([code]) => code.length === 3)
    .map(([code, label]) => [code, label.slice(4)])
);

// Region names as SURS writes them (NUTS has the same, in title case).
const regions = nuts.features
  .map((f) => ({ id: f.properties.NUTS_ID, name: f.properties.NAME_LATN, f }))
  .sort((a, b) => a.id.localeCompare(b.id));

const municipalities = lau.features.map((f) => {
  const id = f.properties.GISCO_ID.slice(3);
  // Which region: the one containing the municipality's centroid, or (an
  // odd-shaped municipality whose centroid falls outside it) its first
  // outer-ring vertex's nearest region.
  let c = geoCentroid(f);
  if (!geoContains(f, c)) c = (f.geometry.type === "Polygon" ? f.geometry.coordinates : f.geometry.coordinates[0])[0][0];
  const region = regions.find((r) => geoContains(r.f, c));
  if (!region) throw new Error(`Municipality ${id} not in any region`);
  if (!SURS_MUNI_NAMES[id]) throw new Error(`Municipality ${id} not in SURS`);
  // Bilingual ones are "Koper/Capodistria": the Slovene name shows, the
  // whole is accepted when typed.
  const [sl, ...other] = f.properties.LAU_NAME.split("/");
  const name = expand(sl);
  const aliases = [...new Set([f.properties.LAU_NAME, sl, ...other])].filter((a) => a !== name);
  return { id, name, aliases, region: region.name, f };
});

const muniById = new Map(municipalities.map((m) => [m.id, m]));
if (municipalities.length !== 212) throw new Error(`Expected 212 municipalities, got ${municipalities.length}`);

// --- Settlements -----------------------------------------------------------

const cat = popStat.dimension["OBČINA/NASELJE"].category;
const raw = Object.keys(cat.index)
  .filter((code) => code.length === 6)
  .map((code) => {
    const label = cat.label[code].slice(7);
    const part = / - del$/.test(label); // a settlement split between municipalities
    const base = label.replace(/ - del$/, "");
    const [sl, ...other] = base.split("/"); // bilingual: "Koper/Capodistria"
    return {
      code,
      muni: code.slice(0, 3),
      part,
      surs: base,
      name: expand(sl.trim()),
      other: other.map((s) => s.trim()).filter((s) => s && s !== sl),
      population: popStat.value[cat.index[code]],
    };
  });

// Reunite split settlements ("Grobelno - del" in Šentjur and in Šmarje
// pri Jelšah) into one, with the population summed and the municipality
// of the larger part.
const settlements = [];
const partsByName = new Map();
for (const s of raw) {
  if (!s.part) {
    settlements.push({ ...s, parts: [s] });
    continue;
  }
  const key = norm(s.name);
  if (!partsByName.has(key)) {
    const merged = { ...s, parts: [] };
    partsByName.set(key, merged);
    settlements.push(merged);
  }
  partsByName.get(key).parts.push(s);
}
for (const s of settlements) {
  if (s.parts.length < 2) continue;
  s.parts.sort((a, b) => (b.population ?? 0) - (a.population ?? 0));
  s.code = s.parts.map((p) => p.code).sort()[0];
  s.muni = s.parts[0].muni;
  s.population = s.parts.reduce((n, p) => n + (p.population ?? 0), 0);
}

// Name index over both point sources.
const index = new Map();
for (const p of [...geonames, ...wikidata]) {
  for (const n of new Set(p.names.map(norm))) {
    if (!index.has(n)) index.set(n, []);
    index.get(n).push(p);
  }
}
// "Slov." → any word starting "slov": for names neither source spells
// the way SURS abbreviates them.
const prefixPattern = (name) =>
  new RegExp(
    "^" +
      name
        .split(/\s+/)
        .map((w) => (w.endsWith(".") ? norm(w) + "[a-z]*" : norm(w)))
        .join(" ") +
      "$"
  );

// km from a point to a municipality: 0 inside, else to its nearest vertex
// (GISCO's 1:1M borders are generalised by a few hundred metres, so a
// village right on a border can fall just outside its own municipality).
function kmOutside(m, p) {
  if (geoContains(m.f, [p.lon, p.lat])) return 0;
  let best = Infinity;
  const polys = m.f.geometry.type === "Polygon" ? [m.f.geometry.coordinates] : m.f.geometry.coordinates;
  for (const poly of polys) for (const [lon, lat] of poly[0]) best = Math.min(best, geoDistance([lon, lat], [p.lon, p.lat]) * 6371);
  return best;
}

const NEAR_KM = 2;
// Whether `name` (normalised) is one of p's own names, not an alternate.
const isPrimary = (p, names) => p.names.slice(0, p.primary).some((n) => names.includes(norm(n)));
for (const s of settlements) {
  const munis = s.parts.map((p) => muniById.get(p.muni));
  // Wikidata labels split settlements as SURS does: "Čeče - del".
  const names = [s.name, s.surs, ...s.other, ...s.parts.map((p) => `${p.surs} - del`)].map(norm);
  let cands = [...new Set(names.flatMap((n) => index.get(n) ?? []))];
  if (!cands.some((p) => munis.some((m) => kmOutside(m, p) <= NEAR_KM)) && /\./.test(s.surs)) {
    const re = prefixPattern(s.surs);
    cands = [...geonames, ...wikidata].filter((p) => p.names.some((n) => re.test(norm(n))));
  }
  s.candidates = cands
    .map((p) => ({ p, d: Math.min(...munis.map((m) => kmOutside(m, p))), own: isPrimary(p, names) }))
    .filter((c) => c.d <= NEAR_KM)
    // Inside first, then a match on the place's own name, then GeoNames
    // before Wikidata.
    .sort((a, b) => (a.d > 0) - (b.d > 0) || b.own - a.own || (a.p.src === "geonames" ? -1 : 1) - (b.p.src === "geonames" ? -1 : 1) || a.d - b.d);
}
// Settlements with a population figure; SURS has none (no row) for a few
// abolished or merged ones.
const counted = settlements.filter((s) => s.population != null);
// Assign points, best matches first: a settlement matched on its own name
// claims its point before one that only found it under an alternate name,
// which then takes its next candidate instead of sharing.
const taken = new Map(); // point -> settlement
const unresolved = [];
const order = counted.slice().sort((a, b) => (b.candidates[0]?.own ?? 0) - (a.candidates[0]?.own ?? 0));
for (const s of order) {
  const pick = s.candidates.find((c) => !taken.has(c.p));
  if (!pick) {
    unresolved.push(s);
    continue;
  }
  s.point = pick.p;
  taken.set(pick.p, s);
}

// Settlements neither source has a point for: drop them (and say so)
// rather than guess a location. Expected to be a handful of business
// zones and tiny new settlements.
if (unresolved.length) {
  console.log(`No point for ${unresolved.length} settlements (dropped):`);
  for (const s of unresolved) console.log(`  ${s.code} ${s.surs} (${muniById.get(s.muni).name}), pop. ${s.population}`);
}
if (unresolved.length > 40) throw new Error("Too many unresolved settlements — did a source change?");

// Display names: unique across the whole country, so a "where is …"
// question always names one place. A name that repeats gets its
// municipality in brackets: "Brezje (Novo mesto)" — except the one the
// municipality is named after, which keeps the plain name ("Jesenice",
// not "Jesenice (Jesenice)"; the village is "Jesenice (Brežice)"). The
// bare name stays accepted when typed.
const resolved = counted.filter((s) => s.point);
const nameCount = new Map();
for (const s of resolved) nameCount.set(s.name, (nameCount.get(s.name) ?? 0) + 1);
const isNamesake = (s) => muniById.get(s.muni).name === s.name;
const towns = resolved
  .map((s) => {
    const m = muniById.get(s.muni);
    const name = nameCount.get(s.name) === 1 || isNamesake(s) ? s.name : `${s.name} (${m.name})`;
    return {
      id: `t${s.code}`,
      name,
      aliases: [...new Set([s.name, s.surs, ...s.other])].filter((a) => a !== name),
      population: s.population ?? 0,
      urban: s.parts.some((p) => URBAN.has(p.code)),
      latlng: [Math.round(s.point.lat * 1e5) / 1e5, Math.round(s.point.lon * 1e5) / 1e5],
      municipality: m.name,
      region: m.region,
      // The map shape a town belongs to: frames the map and decides
      // what's muted (see game.js).
      featureId: m.id,
    };
  })
  .sort((a, b) => b.population - a.population || a.name.localeCompare(b.name, "sl"));

// Settlements on the very same point: GeoNames gives some neighbouring
// villages ("Zgornje"/"Spodnje Danje") one shared, rounded point. Logged
// for review; the pin is still within a km or two of both.
const byPoint = new Map();
for (const t of towns) {
  const k = t.latlng.join();
  if (byPoint.has(k)) console.log(`Warning: ${t.name} and ${byPoint.get(k)} share a point`);
  else byPoint.set(k, t.name);
}

// Duplicate display names would make a name question ambiguous.
const seen = new Set();
for (const t of towns) {
  if (seen.has(t.name)) throw new Error(`Duplicate town name ${t.name}`);
  seen.add(t.name);
}

// --- Topology -------------------------------------------------------------

// Regions merged from their municipalities (merge() returns plain
// GeoJSON), then one topology of both: identical coordinates become
// shared arcs, so region and municipality borders stay identical.
const muniTopo = topology({
  m: {
    type: "FeatureCollection",
    features: municipalities.map((m) => ({ type: "Feature", properties: { region: m.region }, geometry: m.f.geometry })),
  },
});
let topo = topology({
  municipalities: {
    type: "FeatureCollection",
    features: municipalities.map((m) => ({ type: "Feature", id: m.id, geometry: m.f.geometry })),
  },
  regions: {
    type: "FeatureCollection",
    features: regions.map((r) => ({
      type: "Feature",
      id: r.id,
      geometry: merge(muniTopo, muniTopo.objects.m.geometries.filter((g) => g.properties.region === r.name)),
    })),
  },
});
topo = presimplify(topo);
topo = simplify(topo, quantile(topo, 0.5));
topo = quantize(topo, 1e5);
for (const o of Object.values(topo.objects)) for (const g of o.geometries) delete g.properties;

// Sanity: every shape has area; every town inside (or right by) its own
// municipality on the simplified map.
const muniShapes = new Map(feature(topo, topo.objects.municipalities).features.map((f) => [f.id, f]));
for (const f of [...muniShapes.values(), ...feature(topo, topo.objects.regions).features]) {
  if (!(geoArea(f) > 0 && geoArea(f) < 1)) throw new Error(`Shape ${f.id} has a broken area`);
}

const muniPop = new Map();
for (const t of towns) muniPop.set(t.featureId, (muniPop.get(t.featureId) ?? 0) + t.population);
const muniItems = municipalities
  .map((m) => ({ id: m.id, name: m.name, ...(m.aliases.length ? { aliases: m.aliases } : {}), region: m.region, population: muniPop.get(m.id) ?? 0 }))
  .sort((a, b) => a.name.localeCompare(b.name, "sl"));
const regionItems = regions.map((r) => ({
  id: r.id,
  name: r.name,
  population: towns.filter((t) => t.region === r.name).reduce((n, t) => n + t.population, 0),
  municipalities: municipalities.filter((m) => m.region === r.name).length,
}));
if (regions.length !== 12) throw new Error("Expected 12 regions");

// Towns as rows, not objects (6,000 of them: ~300 KB instead of ~1 MB —
// the host doesn't compress JSON). datasets.js's `parse` expands them.
const muniIndex = Object.fromEntries(municipalities.map((m) => [m.id, [m.name, m.region]]));
const townRows = towns.map((t) => [t.id.slice(1), t.name, t.population, ...t.latlng, t.urban ? 1 : 0, ...(t.aliases.length ? [t.aliases] : [])]);
writeFileSync(
  path.join(outDir, "slovenia-towns.json"),
  `{"year":${YEAR},"municipalities":${JSON.stringify(muniIndex)},\n"towns":[\n` +
    townRows.map((r) => JSON.stringify(r)).join(",\n") +
    "\n]}\n"
);
writeFileSync(path.join(outDir, "slovenia-municipalities.json"), JSON.stringify(muniItems, null, 1) + "\n");
writeFileSync(path.join(outDir, "slovenia-regions.json"), JSON.stringify(regionItems, null, 1) + "\n");
writeFileSync(path.join(outDir, "slovenia-topology.json"), JSON.stringify(topo));

const total = towns.reduce((n, t) => n + t.population, 0);
console.log(`Population on 1 January ${YEAR}: ${total} in ${towns.length} settlements (${towns.filter((t) => t.urban).length} urban)`);
console.log("Regions:", regionItems.map((r) => `${r.name} ${r.municipalities}`).join(", "));
