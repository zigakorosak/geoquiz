// Offline support (registered from main.js, production builds only).
//
// Four kinds of file:
// - The page: network-first with a short timeout (bad signal shouldn't
//   mean a blank screen), so an online launch always gets the latest
//   deploy; offline it comes from the cache. Every fresh copy re-caches
//   the hashed assets it uses and drops the ones it no longer does.
// - Vite's hashed assets (assets/*): cache-first — a changed file gets a
//   new name, so a cached one is never stale.
// - data/*.json: same names across deploys but regenerated with the code
//   (a new field in countries.json ships with the JS that reads it), so
//   network-first like the page, never stale while online. All of them
//   are precached at install (~1.5 MB) so every map works offline from the
//   first visit.
// - data/flags/, data/emblems/ (~14 MB of PNGs, rarely change): cached the
//   first time they're shown, then stale-while-revalidate. Not precached —
//   offline, flag/emblem rounds show the images seen before.

// Bump to refresh STATIC (cached once, at install).
const VERSION = "v1";
const APP_CACHE = `geoquiz-app-${VERSION}`;
const DATA_CACHE = `geoquiz-data-${VERSION}`;
const NETWORK_TIMEOUT = 3000;

const url = (path) => new URL(path, self.location).href;
const PAGE = url("./");
const STATIC = ["favicon.svg", "manifest.webmanifest", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png"].map(url);
const DATA_JSON = ["countries.json", "world-50m.json", "us-states.json", "us-states-topology.json", "china.json", "china-topology.json",
  "slovenia-towns.json", "slovenia-municipalities.json", "slovenia-regions.json", "slovenia-topology.json"]
  .map((f) => url(`data/${f}`));

// Script and stylesheet URLs in the built index.html.
const assetsIn = (html) =>
  [...html.matchAll(/(?:src|href)="([^"]*\/assets\/[^"]+)"/g)].map((m) => new URL(m[1], PAGE).href);

async function cachePage(res) {
  const cache = await caches.open(APP_CACHE);
  const assets = assetsIn(await res.clone().text());
  // Assets before the page: if one fails (e.g. a visit mid-deploy, new
  // page up but its JS not yet), the old page and its assets stay cached
  // together instead of a page whose scripts were never stored.
  await cache.addAll(assets);
  await cache.put(PAGE, res);
  const keep = new Set([PAGE, ...STATIC, ...assets]);
  for (const req of await cache.keys()) if (!keep.has(req.url)) await cache.delete(req);
}

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const res = await fetch(PAGE, { cache: "no-cache" });
    if (!res.ok) throw new Error(`page: HTTP ${res.status}`);
    await (await caches.open(APP_CACHE)).addAll(STATIC);
    await cachePage(res);
    await (await caches.open(DATA_CACHE)).addAll(DATA_JSON.map((u) => new Request(u, { cache: "no-cache" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith("geoquiz-") && key !== APP_CACHE && key !== DATA_CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

// Network first, falling back to the cache after NETWORK_TIMEOUT, when
// offline, or on an HTTP error (a 503 from the host shouldn't beat a good
// cached copy). A late network answer still refreshes the cache via `store`.
async function networkFirst(e, cacheKey, store) {
  const network = fetch(e.request, { cache: "no-cache" });
  e.waitUntil(network.then((res) => res.ok && store(res.clone())).catch(() => {}));
  const timeout = new Promise((resolve) => setTimeout(resolve, NETWORK_TIMEOUT));
  let res;
  try {
    res = await Promise.race([network, timeout]);
  } catch {
    // Offline: fall through to the cache.
  }
  if (res?.ok) return res;
  return (await caches.match(cacheKey)) ?? res ?? network;
}

async function staleWhileRevalidate(e) {
  const cache = await caches.open(DATA_CACHE);
  const hit = await cache.match(e.request);
  const network = fetch(e.request).then((res) => {
    if (res.ok) return cache.put(e.request, res.clone()).then(() => res);
    return res;
  });
  e.waitUntil(network.catch(() => {}));
  return hit ?? network;
}

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET" || !request.url.startsWith(self.location.origin)) return;
  const path = request.url.slice(url("./").length).split(/[?#]/)[0];

  // Only the app page itself: opening e.g. data/countries.json in a tab
  // must not be cached as the page.
  if (request.mode === "navigate" && (path === "" || path === "index.html")) {
    e.respondWith(networkFirst(e, PAGE, cachePage));
  } else if (/^data\/[^/]+\.json$/.test(path)) {
    const key = url(path);
    e.respondWith(networkFirst(e, key, async (res) => (await caches.open(DATA_CACHE)).put(key, res)));
  } else if (/^data\/(flags|emblems)\//.test(path)) {
    e.respondWith(staleWhileRevalidate(e));
  } else {
    e.respondWith(caches.match(request).then((hit) => hit ?? fetch(request)));
  }
});
