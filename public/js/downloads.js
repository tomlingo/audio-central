// Audio Central: Downloads, for listening with no connection to the server.
//
// Songs are saved in this browser's storage (the 'downloads' cache) under their
// normal address, and the service worker (sw.js) plays them from there. Apple
// Lossless songs are saved as their AAC copy.
// Downloads are for phones (computers and tablets stay at home), and only on the
// secure address, https with Audio Central's certificate: browsers don't allow
// offline storage on the plain address. (localhost counts too: a phone never uses
// it, but it lets Audio Central be tried out on the computer it runs on.)
//
// A song in both an album and a playlist is stored once, so a record of what was
// downloaded (which albums and playlists, with their songs and cover) is kept with
// the songs: removing one download keeps whatever another still needs.

const DOWNLOADS_CACHE = 'downloads';
const INDEX_URL = new URL('/downloads-index.json', location.href).href;
const isPhone = guessDeviceKind() === 'phone';
const downloads = {
  supported: isPhone && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname)) &&
    'serviceWorker' in navigator && 'caches' in window,
  saved: new Set(),          // addresses of songs (and covers) kept on this device
  collections: new Map(),    // 'album:<folder>' or 'playlist:<id>' -> { name, art, songs: [addresses] }
  hasIndex: false,           // the record exists (older downloads are adopted into it once)
  adopting: false,
  jobs: new Map(),           // album or playlist key -> { done, total } while downloading
  queue: Promise.resolve(),  // one album or playlist at a time
  // Phones at home can show only what's downloaded, as when offline.
  filter: downloadsFilterSaved(),
};

function downloadsFilterSaved() {
  return storageGet(localStorage, 'onlyDownloaded') === '1';
}

if (downloads.supported) {
  navigator.serviceWorker.register('/sw.js').catch(err => console.warn(`Offline support unavailable: ${err.message}`));
}

const songKey = track => new URL(track.url, location.href).href;
const coverKey = art => (art ? new URL(art, location.href).href : null);
const isDownloaded = track => downloads.saved.has(songKey(track));

// What's already on this device (called at start-up).
async function loadDownloads() {
  if (!downloads.supported) {
    downloads.filter = false;
    applyDownloadsFilter();
    return;
  }
  try {
    const cache = await caches.open(DOWNLOADS_CACHE);
    downloads.saved = new Set((await cache.keys()).map(req => req.url).filter(url => url !== INDEX_URL));
    const index = await cache.match(INDEX_URL);
    if (index) {
      downloads.collections = new Map(Object.entries((await index.json()).collections ?? {}));
      downloads.hasIndex = true;
    }
  } catch {
    // Storage unavailable (e.g. a private window): nothing is downloaded.
  }
  applyDownloadsFilter();
  refreshDownloads();
}

async function saveDownloadsIndex() {
  const cache = await caches.open(DOWNLOADS_CACHE);
  const body = JSON.stringify({ collections: Object.fromEntries(downloads.collections) });
  await cache.put(INDEX_URL, new Response(body, { headers: { 'Content-Type': 'application/json' } }));
  downloads.hasIndex = true;
}

// Downloads made before the record existed: once the library and playlists are
// drawn, count every album and playlist that is fully downloaded as downloaded,
// and clear away covers that nothing uses any more.
async function adoptOlderDownloads() {
  if (downloads.hasIndex || downloads.adopting || !playlistState.loaded || !songsByPath.size) return;
  downloads.adopting = true;
  try {
    const seen = new Set();
    for (const { tracks, details } of songsByPath.values()) {
      if (seen.has(tracks)) continue;
      seen.add(tracks);
      if (details && tracks.length && tracks.every(isDownloaded)) {
        downloads.collections.set(`album:${details.dataset.folder}`, {
          name: details.querySelector('.album-title')?.textContent ?? '',
          art: coverKey(details.dataset.art),
          songs: tracks.map(songKey),
        });
      }
    }
    for (const [id, view] of playlistState.views) {
      if (view.tracks.length && view.tracks.every(isDownloaded)) {
        downloads.collections.set(`playlist:${id}`, {
          name: view.details.querySelector('.album-title')?.textContent ?? '',
          art: coverKey(view.details.dataset.art),
          songs: view.tracks.map(songKey),
        });
      }
    }
    await removeUnusedCovers();
    await saveDownloadsIndex();
  } catch {
    // Try again next time.
  } finally {
    downloads.adopting = false;
  }
  refreshDownloads();
}

// Covers kept for downloads that have since been removed.
async function removeUnusedCovers() {
  const used = new Set([...downloads.collections.values()].map(c => c.art).filter(Boolean));
  const cache = await caches.open(DOWNLOADS_CACHE);
  for (const req of await cache.keys()) {
    if (new URL(req.url).pathname === '/api/art' && !used.has(req.url)) {
      await cache.delete(req);
      downloads.saved.delete(req.url);
    }
  }
}

// The Download button for an album or playlist, with "Remove download" beside it.
// Nothing where downloads aren't available.
//   key: unique per album or playlist; tracks: () => its playable songs.
function downloadControl({ key, tracks, art, name }) {
  if (!downloads.supported) return document.createComment('no downloads on this device');
  const wrap = el('span', 'download-control');
  const main = el('button', 'section-btn download-btn');
  main.type = 'button';
  const remove = el('button', 'section-btn download-remove', 'Remove download');
  remove.type = 'button';
  wrap.append(main, remove);

  wrap._update = () => {
    const list = tracks();
    const have = list.filter(isDownloaded).length;
    const job = downloads.jobs.get(key);
    const all = list.length > 0 && have === list.length;
    main.disabled = Boolean(job) || all || !list.length;
    main.classList.toggle('done', all && !job);
    remove.hidden = !downloads.collections.has(key) || Boolean(job);
    if (job) main.textContent = job.total ? `Downloading ${job.done + 1} of ${job.total}…` : 'Waiting to download…';
    else if (all) main.textContent = 'Downloaded';
    else if (have) main.textContent = `Download ${list.length - have} more`;
    else main.textContent = 'Download';
    main.title = all ? 'Kept on this device for listening offline' : 'Keep these songs on this device to listen offline';
  };
  main.addEventListener('click', () => downloadTracks(key, tracks(), art, name));
  remove.addEventListener('click', () => removeDownloads(key, tracks(), name));
  wrap._update();
  return wrap;
}

function downloadTracks(key, tracks, art, name) {
  if (downloads.jobs.has(key)) return;
  const todo = tracks.filter(t => !isDownloaded(t));
  if (!todo.length) return;
  downloads.jobs.set(key, { done: 0, total: 0 });   // waiting its turn
  refreshDownloads();
  downloads.queue = downloads.queue.then(async () => {
    const job = { done: 0, total: todo.length };
    downloads.jobs.set(key, job);
    refreshDownloads();
    // Ask the browser not to clear these when space runs low (iPhones may still).
    navigator.storage?.persist?.().catch(() => {});
    try {
      const cache = await caches.open(DOWNLOADS_CACHE);
      downloads.collections.set(key, { name, art: coverKey(art), songs: tracks.map(songKey) });
      await saveDownloadsIndex();
      if (art) {
        const res = await fetch(art).catch(() => null);
        if (res?.ok) {
          await cache.put(coverKey(art), res);
          downloads.saved.add(coverKey(art));
        }
      }
      for (const track of todo) {
        let res;
        try {
          res = await fetch(track.url.replace(/^\/(music|stream)\//, '/api/download/'));
        } catch {
          throw new Error('lost the connection to Audio Central');
        }
        if (!res.ok) throw new Error(`couldn’t get “${track.title}”`);
        await cache.put(songKey(track), res);
        downloads.saved.add(songKey(track));
        job.done++;
        refreshDownloads();
      }
      showToast(`Downloaded ${name}`);
    } catch (err) {
      const full = err.name === 'QuotaExceededError';
      showToast(`Download stopped: ${full ? 'this device is out of space' : err.message}`, { error: true });
    } finally {
      downloads.jobs.delete(key);
      refreshDownloads();
    }
  });
}

// Removes an album's or playlist's download, keeping songs and covers that another
// download still needs.
async function removeDownloads(key, tracks, name) {
  try {
    const removed = downloads.collections.get(key);
    downloads.collections.delete(key);
    const neededSongs = new Set();
    for (const c of downloads.collections.values()) c.songs.forEach(s => neededSongs.add(s));
    const cache = await caches.open(DOWNLOADS_CACHE);
    let kept = 0;
    for (const song of new Set([...(removed?.songs ?? []), ...tracks.map(songKey)])) {
      if (neededSongs.has(song)) {
        if (downloads.saved.has(song)) kept++;
        continue;
      }
      await cache.delete(song);
      downloads.saved.delete(song);
    }
    await removeUnusedCovers();
    await saveDownloadsIndex();
    showToast(kept
      ? `Removed the download of ${name}. ${songCount(kept)} kept for your other downloads.`
      : `Removed the download of ${name}`);
  } catch (err) {
    showToast(`Couldn't remove the download: ${err.message}`, { error: true });
  }
  refreshDownloads();
}

// Redraw every Download button and the marks on downloaded songs.
function refreshDownloads() {
  for (const control of document.querySelectorAll('.download-control')) control._update?.();
  for (const { tracks, rows, index } of songsByPath.values()) {
    rows[index]?.classList.toggle('downloaded', isDownloaded(tracks[index]));
  }
  for (const view of playlistState.views.values()) {
    view.tracks.forEach((track, i) => view.rows[i]?.classList.toggle('downloaded', isDownloaded(track)));
  }
  markOfflineContent();
  renderHome();
  if (downloads.supported && !downloads.hasIndex) adoptOlderDownloads();
}

// ---- Offline mode ----
// When the server can't be reached (away from home), only music downloaded on this
// device is shown and played, and it plays here.

const offline = {
  on: false,
  checking: false,
  badge: document.getElementById('offline-badge'),
  note: document.getElementById('offline-note'),
};

// Offline, only downloaded songs can play: the first playable song from `from`,
// going forward (step 1) or back (-1), or -1 if there is none.
function playableIndex(tracks, from, step) {
  for (let i = from; i >= 0 && i < tracks.length; i += step) {
    if (!downloadedOnly() || isDownloaded(tracks[i])) return i;
  }
  return -1;
}

function setOffline(on) {
  if (offline.on === on) return;
  offline.on = on;
  document.documentElement.classList.toggle('offline', on);
  offline.badge.hidden = !on;
  if (on && target !== 'client') setTarget('client', { stopOther: false });
  refreshDownloads();
  if (outputUi.dialog.open) renderOutputList();
  renderTargets();
  updateButtons();
  // Albums appear or disappear: lay the grid or carousel out again.
  syncGridPanels();
  if (isCarouselLayout()) layoutAllCarousels();
  // Back online: the library and playlists may have changed meanwhile.
  if (!on) {
    refreshLibrary();
    loadPlaylists();
  }
}

// Can the server be reached? (A quick request, at most one at a time.)
async function checkServer() {
  if (offline.checking) return;
  offline.checking = true;
  try {
    await fetchQuick('/api/host/state');
    setOffline(false);
  } catch {
    setOffline(true);
  } finally {
    offline.checking = false;
  }
}
window.addEventListener('offline', () => setOffline(true));
window.addEventListener('online', () => checkServer());

// Offline: which albums and playlists have something to play, the tab counts, and
// a note when there's nothing downloaded.
function markOfflineContent() {
  const albums = [...libraryEl.querySelectorAll('details.album')];
  const lists = [...playlistsEl.querySelectorAll('details.album')];
  const albumHas = new Set();
  for (const { tracks, index, details } of songsByPath.values()) {
    if (isDownloaded(tracks[index])) albumHas.add(details);
  }
  for (const a of albums) a.classList.toggle('has-downloads', albumHas.has(a));
  const listsWith = new Set();
  for (const view of playlistState.views.values()) {
    if (view.tracks.some(isDownloaded)) listsWith.add(view.details);
  }
  for (const l of lists) l.classList.toggle('has-downloads', listsWith.has(l));

  const albumCount = albums.filter(a => albumHas.has(a)).length;
  if (downloadedOnly()) {
    setTabCount('albums', albumCount, 'Albums with songs downloaded on this device');
    setTabCount('playlists', lists.filter(l => listsWith.has(l)).length, 'Playlists with songs downloaded on this device');
  } else {
    setTabCount('albums', albums.length, `${albums.length} albums · ${songsByPath.size} songs`);
    setTabCount('playlists', playlistState.lists.length);
  }
  // The search results and group lists follow what can be shown.
  if (browse.query || browse.mode !== 'all') applySearch();
  if (offline.on) {
    offline.note.hidden = false;
    offline.note.textContent = !downloads.supported
      ? 'Can’t reach Audio Central.'
      : albumCount
        ? 'Can’t reach Audio Central: showing music downloaded on this device.'
        : 'Can’t reach Audio Central, and nothing is downloaded on this device yet. Download albums or playlists at home to listen anywhere.';
  } else {
    offline.note.hidden = !(downloads.filter && !albumCount);
    offline.note.textContent = 'Nothing is downloaded on this phone yet. Open an album or playlist and tap Download.';
  }
}

// ---- "Downloaded" filter: show only what's on this phone ----

const filterBtn = document.getElementById('downloaded-filter');

function downloadedOnly() {
  return offline.on || downloads.filter;
}

function applyDownloadsFilter() {
  filterBtn.hidden = !downloads.supported;
  filterBtn.setAttribute('aria-pressed', String(downloads.filter));
  document.documentElement.classList.toggle('only-downloaded', downloads.filter);
}

filterBtn.addEventListener('click', () => {
  downloads.filter = !downloads.filter;
  storageSet(localStorage, 'onlyDownloaded', downloads.filter ? '1' : '0');
  applyDownloadsFilter();
  refreshDownloads();
  updateButtons();
  syncGridPanels();
  if (isCarouselLayout()) layoutAllCarousels();
});

// ---- Settings: what's downloaded, and removing it all ----

const downloadsUi = {
  section: document.getElementById('downloads-settings'),
  row: document.getElementById('downloads-row'),
  summary: document.getElementById('downloads-summary'),
  clear: document.getElementById('downloads-clear'),
  setupLink: document.getElementById('secure-setup-link'),
  songs: 0,
  bytes: 0,
};

async function showDownloadsSummary() {
  // Computers and tablets don't download; a phone on the plain address gets the setup link.
  downloadsUi.section.hidden = !isPhone;
  downloadsUi.setupLink.hidden = downloads.supported;
  downloadsUi.row.hidden = !downloads.supported;
  if (!downloads.supported) return;
  downloadsUi.clear.disabled = true;
  downloadsUi.summary.textContent = 'Checking…';
  try {
    const cache = await caches.open(DOWNLOADS_CACHE);
    let bytes = 0;
    let songs = 0;
    for (const req of await cache.keys()) {
      const res = await cache.match(req);
      bytes += Number(res.headers.get('Content-Length')) || (await res.blob()).size;
      if (/^\/(music|stream)\//.test(new URL(req.url).pathname)) songs++;
    }
    downloadsUi.songs = songs;
    downloadsUi.bytes = bytes;
    const albums = libraryEl.querySelectorAll('details.album.has-downloads').length;
    let text = songs
      ? `${songCount(songs)}${albums ? ` from ${albums} ${albums === 1 ? 'album' : 'albums'}` : ''} · ${formatBytes(bytes)}`
      : 'Nothing downloaded on this device';
    const { quota, usage } = await navigator.storage?.estimate?.() ?? {};
    if (quota && usage != null) text += ` · about ${formatBytes(Math.max(0, quota - usage))} more fits`;
    downloadsUi.summary.textContent = text;
    downloadsUi.clear.disabled = songs === 0;
  } catch (err) {
    downloadsUi.summary.textContent = `Couldn't check: ${err.message}`;
  }
}

downloadsUi.clear.addEventListener('click', async () => {
  const ok = await confirmAction({
    title: 'Remove all downloads?',
    text: `This removes ${songCount(downloadsUi.songs)} (${formatBytes(downloadsUi.bytes)}) from this device. ` +
      'They stay in your library on Audio Central and can be downloaded again at home.',
    ok: 'Remove all',
  });
  if (!ok) return;
  try {
    await caches.delete(DOWNLOADS_CACHE);
    downloads.saved.clear();
    downloads.collections.clear();
    downloads.hasIndex = true;   // nothing to adopt
    settingsMessage(`Removed ${songCount(downloadsUi.songs)} from this device.`);
  } catch (err) {
    settingsMessage(`Couldn't remove downloads: ${err.message}`, true);
  }
  refreshDownloads();
  showDownloadsSummary();
});
