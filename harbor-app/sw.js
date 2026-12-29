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

// Alerts (runway 300). The words come encrypted from Harbor's own Worker. A push must always show something.
self.addEventListener("push", (e) => {
  let d = {}; try { d = e.data?.json() ?? {}; } catch { /* an odd message still gets a plain alert */ }
  e.waitUntil(self.registration.showNotification(d.title || "Harbor", {
    body: d.body || "Something needs you.", icon: "/harbor/icon-192.png", badge: "/harbor/icon-badge.png",
    tag: d.title || "harbor", renotify: true, requireInteraction: !!d.urgent, data: { url: d.url || null },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  let to = new URL("/harbor/", self.location.origin);
  try { const u = new URL(e.notification.data?.url ?? ""); if (u.origin === self.location.origin) to = u; } catch { /* no address: the Bridge */ }
  const at = /^\/[^/]+\/s\/([\w-]{1,80})(?:\/t\/([\w-]{1,80}))?\/?$/.exec(to.pathname); // a Space or a thread has a screen of ours (303)
  if (at) to = new URL(at[2] ? `/harbor/#/chat/${at[1]}/${at[2]}` : `/harbor/#/space/${at[1]}`, self.location.origin);
  if (!to.pathname.startsWith("/harbor/")) to = new URL(`/harbor/#/r${to.pathname}`, self.location.origin); // a Rowboat page opens inside Harbor
  if (to.hash === "#/r/") to.hash = "";
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).find((c) => new URL(c.url).pathname.startsWith("/harbor/"));
    if (!open) return self.clients.openWindow(to.href);
    await open.focus(); open.postMessage({ go: to.hash || "#/bridge" });
  })());
});
