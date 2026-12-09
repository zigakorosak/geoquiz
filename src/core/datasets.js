// Dataset registry: each entry pairs a data file (quizzable items) with a
// map topology and declares which attributes (from attributes.js) apply to
// its items. Adding a new dataset means adding one entry here plus its
// data files — no other module needs to change.
//
// Item/topology JSON is fetched lazily (not bundled) so picking a mode in
// the wizard stays instant even as datasets grow.

export const datasetMeta = {
  countries: {
    key: "countries",
    label: "World Countries",
    itemsUrl: `${import.meta.env?.BASE_URL ?? "/"}data/countries.json`,
    topologyUrl: `${import.meta.env?.BASE_URL ?? "/"}data/world-50m.json`,
    topologyObject: "countries",
    attributeKeys: ["name", "location", "capital", "flag", "emblem", "currency", "language", "region"],
    supportsRegionFilter: true,
    supportsSovereigntyFilter: true,
    // Country-id pairs whose *shared* border (not their whole outline —
    // WorldMap uses topojson's mesh() to extract just the arc the two
    // actually share) renders dashed, to flag a disputed frontier rather
    // than draw it like a normal international border. Serbia (ccn3
    // "688") / Kosovo ("UNK") is the only one in this dataset so far;
    // world-countries' own record for Serbia lists "UNK" in its
    // `borders`, confirming they're topologically adjacent.
    dashedBorders: [["688", "UNK"]],
  },
  "us-states": {
    key: "us-states",
    label: "US States",
    itemsUrl: `${import.meta.env?.BASE_URL ?? "/"}data/us-states.json`,
    topologyUrl: `${import.meta.env?.BASE_URL ?? "/"}data/us-states-topology.json`,
    topologyObject: "states",
    attributeKeys: ["name", "location", "capital"],
    // Real lon/lat drawn through d3's Albers USA (Alaska/Hawaii insets) —
    // see WorldMap.js's PROJECTIONS map and generate-us-states-data.mjs.
    // (It used to ship pre-projected with an "identity" projection, which
    // ruled out pin modes and the capital marker.)
    projection: "albersUsa",
    // Not picked from the subject step like other datasets — reached via
    // the region step's America branch instead (regions.js), which is
    // also why there's nothing left to filter by once you're here: no
    // further region breakdown, and "sovereignty" isn't a concept that
    // applies to US states.
    supportsRegionFilter: false,
    supportsSovereigntyFilter: false,
  },
  china: {
    key: "china",
    label: "China (provinces)",
    itemsUrl: `${import.meta.env?.BASE_URL ?? "/"}data/china.json`,
    topologyUrl: `${import.meta.env?.BASE_URL ?? "/"}data/china-topology.json`,
    topologyObject: "provinces",
    attributeKeys: ["name", "location", "capital"],
    // Real lon/lat drawn through an equal-area conic centred on China (see
    // WorldMap.js's PROJECTIONS) — so unlike us-states, pin modes work.
    projection: "china",
    // Reached via the region step's Asia branch (regions.js), exactly like
    // US States under America: nothing further to filter by once here.
    supportsRegionFilter: false,
    supportsSovereigntyFilter: false,
  },
  // Slovenia (scripts/generate-slovenia-data.mjs): every settlement, the
  // 212 municipalities and the 12 statistical regions, all on one
  // topology (municipality and region shapes). Picked from the Slovenia
  // subject (subjects.js), not the region step.
  "si-towns": {
    key: "si-towns",
    label: "Slovenian towns",
    itemsUrl: `${import.meta.env?.BASE_URL ?? "/"}data/slovenia-towns.json`,
    topologyUrl: `${import.meta.env?.BASE_URL ?? "/"}data/slovenia-topology.json`,
    // Towns are points, so the map shows municipalities; each town's
    // `featureId` is its municipality's, which is what frames the map and
    // decides what's muted (game.js). No shape per item, so no answering
    // by clicking one (gameWizard.js's availableAnswerKinds).
    topologyObject: "municipalities",
    pointItems: true,
    attributeKeys: ["name", "point", "municipality", "region"],
    projection: "slovenia",
    // The statistical regions, from slovenianRegions (regions.js).
    supportsRegionFilter: true,
    regionsKey: "slovenia",
    supportsSovereigntyFilter: false,
    // A population range step and a round count (ui/populationStep.js):
    // 6,000 settlements is no single game.
    populationFilter: true,
    // How close a dropped pin has to be to count (inputs.js). The whole
    // country is ~250 km across; 5 km tells Kranj from Škofja Loka.
    pinRadiusKm: 5,
    // The file is rows, not objects (the host doesn't compress JSON, and
    // 6,000 objects with repeated keys are ~1 MB).
    parse: ({ year, municipalities, towns }) =>
      towns.map(([code, name, population, lat, lon, urban, aliases]) => {
        const [municipality, region] = municipalities[code.slice(0, 3)];
        return {
          id: `t${code}`,
          name,
          aliases: aliases ?? [],
          population,
          populationYear: year,
          urban: urban === 1,
          latlng: [lat, lon],
          municipality,
          region,
          featureId: code.slice(0, 3),
        };
      }),
    // Shown under the result.
    describe: (t) =>
      `${t.name}: ${t.population.toLocaleString("en")} people (${t.populationYear}) · ` +
      `${t.urban ? "official town · " : ""}${t.municipality} municipality · ${t.region}`,
  },
  "si-municipalities": {
    key: "si-municipalities",
    label: "Slovenian municipalities",
    itemsUrl: `${import.meta.env?.BASE_URL ?? "/"}data/slovenia-municipalities.json`,
    topologyUrl: `${import.meta.env?.BASE_URL ?? "/"}data/slovenia-topology.json`,
    topologyObject: "municipalities",
    attributeKeys: ["name", "location", "region"],
    projection: "slovenia",
    supportsRegionFilter: true,
    regionsKey: "slovenia",
    supportsSovereigntyFilter: false,
    describe: (m) => `${m.name}: ${m.population.toLocaleString("en")} people · ${m.region}`,
  },
  "si-regions": {
    key: "si-regions",
    label: "Slovenian regions",
    itemsUrl: `${import.meta.env?.BASE_URL ?? "/"}data/slovenia-regions.json`,
    topologyUrl: `${import.meta.env?.BASE_URL ?? "/"}data/slovenia-topology.json`,
    topologyObject: "regions",
    attributeKeys: ["name", "location"],
    projection: "slovenia",
    supportsRegionFilter: false,
    supportsSovereigntyFilter: false,
    describe: (r) => `${r.name}: ${r.population.toLocaleString("en")} people · ${r.municipalities} municipalities`,
  },
};

// Items and topology are cached (and fetched) *separately*, because they
// have very different weights and very different consumers: the items file
// is small (~100KB for countries) and the wizard needs it early to show
// region/sovereignty item counts, while the topology is the heavy part
// (~750KB for the 50m world map) and nothing needs it until the game
// screen actually mounts a map. Splitting them means picking through the
// wizard never waits on — or even requests — the big file; it starts
// downloading on the final "Loading…" screen right before gameplay.
//
// Both caches hold *promises*, not results, so concurrent callers share
// one in-flight fetch. A failed fetch is evicted so a retry (e.g. going
// back and re-entering after a network blip) actually re-attempts instead
// of replaying the cached rejection forever.
const itemsCache = new Map();
const topologyCache = new Map();

// Check r.ok before parsing: a 404 typically returns an HTML error page,
// and letting that hit r.json() surfaces as a cryptic JSON parse error
// instead of saying which file failed to load.
const fetchJson = (url) =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error(`Failed to load ${url}: HTTP ${r.status}`);
    return r.json();
  });

function cachedFetch(cache, key, url, parse) {
  if (!cache.has(key)) {
    const promise = parse ? fetchJson(url).then(parse) : fetchJson(url);
    promise.catch(() => {
      if (cache.get(key) === promise) cache.delete(key);
    });
    cache.set(key, promise);
  }
  return cache.get(key);
}

// The lightweight half: just the quizzable items. What the wizard's
// region/sovereignty steps await for their counts.
export function loadItems(key) {
  const meta = datasetMeta[key];
  if (!meta) return Promise.reject(new Error(`Unknown dataset: ${key}`));
  return cachedFetch(itemsCache, key, meta.itemsUrl, meta.parse);
}

// The heavyweight half: the map topology. Only awaited where a map is
// actually about to render (startGame, map explore).
export function loadTopology(key) {
  const meta = datasetMeta[key];
  if (!meta) return Promise.reject(new Error(`Unknown dataset: ${key}`));
  // Keyed by URL: the three Slovenia datasets share one topology.
  return cachedFetch(topologyCache, meta.topologyUrl, meta.topologyUrl);
}

export async function loadDataset(key) {
  const meta = datasetMeta[key];
  if (!meta) throw new Error(`Unknown dataset: ${key}`);
  const [items, topology] = await Promise.all([loadItems(key), loadTopology(key)]);
  return { ...meta, items, topology };
}
