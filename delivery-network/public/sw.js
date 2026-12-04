/* Minimal service worker: caches the app shell only. API responses are NEVER cached (live logistics data,
   authorisation-sensitive). Authoritative state always comes from the server; offline actions are not queued here. */
const SHELL = "savour-shell-v1";
self.addEventListener("install", (e) => { self.skipWaiting(); e.waitUntil(caches.open(SHELL).then((c) => c.addAll(["/icon.svg", "/manifest.webmanifest"]))); });
self.addEventListener("activate", (e) => { e.waitUntil(self.clients.claim()); });
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.pathname.startsWith("/api/")) return;
  if (url.pathname === "/icon.svg" || url.pathname === "/manifest.webmanifest") {
    e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
  }
});
