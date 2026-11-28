// Audio Central: retired service worker.
//
// Versions up to 0.2.0 used a service worker to keep a copy of the app and the
// songs downloaded on phones. Audio Central now plays over the home network only, so
// this replacement clears everything the old one kept, removes itself, and reloads
// any open pages so they load straight from the server again. The page itself (see
// forgetOfflineCopies in main.js) no longer registers a service worker.

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) await caches.delete(key);
    await self.registration.unregister();
    for (const client of await self.clients.matchAll({ type: 'window' })) client.navigate(client.url);
  })());
});
