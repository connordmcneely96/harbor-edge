// Harbor's service worker (runway 296 / 649N): the app opens at once and opens with no signal.
// It keeps the app's own files only, one complete set per deploy. It never sees or stores team data: that comes from
// another host and passes straight through. web-theme/apply.mjs fills in the two lines below at deploy time.
const BUILD = "dev";
const FILES = [];
const CACHE = `harbor-${BUILD}`;

self.addEventListener("install", (e) => {
  // All or nothing: a set with a missing file is never used. "reload" skips the browser's own cache.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith("harbor-") && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

// The page asks when it is a good moment to switch (harbor-app/pwa.js).
self.addEventListener("message", (e) => { if (e.data === "switch") self.skipWaiting(); });

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  const path = e.request.mode === "navigate" && /^\/harbor\/?(index\.html)?$/.test(url.pathname) ? "/harbor/" : url.pathname;
  if (!FILES.includes(path)) return;
  e.respondWith(caches.open(CACHE).then((c) => c.match(path)).then((hit) => hit || fetch(e.request)));
});
