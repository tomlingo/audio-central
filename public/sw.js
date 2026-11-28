// Audio Central's service worker: lets the app open and play downloaded songs with
// no connection to the server (for example away from home).
//
// - The app's own files, the library and playlists: fetched fresh when the server
//   can be reached, otherwise the last copy is used.
// - Songs: a downloaded song is played from this device's storage (with seeking);
//   any other song comes from the server as usual.
// - Covers of downloaded albums are kept with the songs.
// Downloads are made by the page (js/downloads.js) into the 'downloads' cache,
// under each song's normal address.

const APP_CACHE = 'app-v2';   // new icons
const DATA_CACHE = 'data-v1';
const DOWNLOADS = 'downloads';   // the user's songs: never cleared by an update

const APP_FILES = [
  '/',
  '/style.css',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/favicon.svg',
  '/icons/apple-touch-icon.png',
  ...['core', 'cache', 'downloads', 'playback', 'remote', 'device-picker', 'full-player',
    'connection', 'cd', 'settings', 'library', 'playlists', 'browse', 'home', 'covers', 'edit-album', 'layouts', 'grid-panel', 'keys', 'welcome', 'main']
    .map(name => `/js/${name}.js`),
];
// Lists the app can show offline (from the last time it was online).
const DATA_PATHS = new Set(['/api/library', '/api/playlists', '/api/activity']);
// How long to wait for the server before using the saved copy. Away from home
// (on mobile data) requests to it may hang rather than fail.
const NETWORK_WAIT_MS = 2500;
// Once the server hasn't answered, use saved copies straight away for a while
// (still asking the server in the background, which ends this when it answers).
const UNREACHABLE_MS = 20000;
let unreachableUntil = 0;
const serverUnreachable = () => Date.now() < unreachableUntil;
function noteServer(answered) {
  unreachableUntil = answered ? 0 : Date.now() + UNREACHABLE_MS;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_CACHE);
    // One missing file shouldn't stop the rest from being saved.
    await Promise.allSettled(APP_FILES.map(url => cache.add(url)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keep = new Set([APP_CACHE, DATA_CACHE, DOWNLOADS]);
    for (const name of await caches.keys()) {
      if (!keep.has(name)) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const p = url.pathname;

  if (p.startsWith('/music/') || p.startsWith('/stream/')) {
    event.respondWith(songResponse(req));
  } else if (p === '/api/art') {
    event.respondWith(coverResponse(req));
  } else if (DATA_PATHS.has(p)) {
    event.respondWith(networkFirst(req, DATA_CACHE));
  } else if (req.mode === 'navigate' && (p === '/' || p === '/index.html')) {
    event.respondWith(networkFirst(new Request('/'), APP_CACHE, req));
  } else if (APP_FILES.includes(p)) {
    event.respondWith(networkFirst(req, APP_CACHE));
  }
  // Everything else (live updates, changes, setup) goes to the server as usual.
});

// Fresh from the server when it answers in time; the saved copy otherwise.
// (A slow answer still updates the saved copy for next time.)
async function networkFirst(key, cacheName, req = key) {
  const cache = await caches.open(cacheName);
  const saved = await cache.match(key, { ignoreSearch: cacheName === APP_CACHE });
  const fromNetwork = fetch(req).then(res => {
    noteServer(true);
    if (res.ok) cache.put(key, res.clone()).catch(() => {});
    return res;
  }, err => {
    noteServer(false);
    throw err;
  });
  if (!saved) return fromNetwork;
  fromNetwork.catch(() => {});
  if (serverUnreachable()) return saved;
  const res = await raceServer(fromNetwork);
  return res?.ok ? res : saved;
}

// The server's answer, or null if it fails or takes too long (which marks it
// unreachable for a while).
async function raceServer(fromNetwork) {
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => { noteServer(false); resolve(null); }, NETWORK_WAIT_MS);
  });
  try {
    return await Promise.race([fromNetwork, timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Covers: from the server, or the copy kept with downloaded songs.
async function coverResponse(req) {
  const downloads = await caches.open(DOWNLOADS);
  const saved = await downloads.match(req);
  if (!saved) return fetch(req);
  if (serverUnreachable()) return saved;
  const fromNetwork = fetch(req).then(res => { noteServer(true); return res; }, err => { noteServer(false); throw err; });
  fromNetwork.catch(() => {});
  const res = await raceServer(fromNetwork);
  return res?.ok ? res : saved;
}

// A downloaded song from storage, otherwise from the server.
async function songResponse(req) {
  const downloads = await caches.open(DOWNLOADS);
  const saved = await downloads.match(req.url, { ignoreSearch: true });
  if (!saved) return fetch(req);
  return rangeResponse(saved, req.headers.get('Range'));
}

// Players ask for parts of a song ("Range" requests) to start quickly and to seek;
// Safari on iPhone won't play at all without them.
async function rangeResponse(saved, range) {
  const blob = await saved.blob();
  const type = saved.headers.get('Content-Type') || blob.type || 'audio/mpeg';
  const size = blob.size;
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes' };
  const match = /^bytes=(\d*)-(\d*)$/.exec((range || '').trim());
  if (!match || (match[1] === '' && match[2] === '')) {
    return new Response(blob, { status: 200, headers: { ...headers, 'Content-Length': String(size) } });
  }
  let start, end;
  if (match[1] === '') {          // the last N bytes
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
  }
  return new Response(blob.slice(start, end + 1, type), {
    status: 206,
    headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) },
  });
}
