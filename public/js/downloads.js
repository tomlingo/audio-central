// Audio Central: Downloads, for listening with no connection to the server.
//
// Songs are saved in this browser's storage (the 'downloads' cache) under their
// normal address, and the service worker (sw.js) plays them from there. Apple
// Lossless songs are saved as their AAC copy.
// Downloads are for phones (computers and tablets stay at home), and only on the
// secure address, https with Audio Central's certificate: browsers don't allow
// offline storage on the plain address.

const DOWNLOADS_CACHE = 'downloads';
const isPhone = guessDeviceKind() === 'phone';
const downloads = {
  supported: isPhone && location.protocol === 'https:' && 'serviceWorker' in navigator && 'caches' in window,
  saved: new Set(),          // addresses of songs kept on this device
  jobs: new Map(),           // album or playlist key -> { done, total } while downloading
  queue: Promise.resolve(),  // one album or playlist at a time
};

if (downloads.supported) {
  navigator.serviceWorker.register('/sw.js').catch(err => console.warn(`Offline support unavailable: ${err.message}`));
}

const songKey = track => new URL(track.url, location.href).href;
const isDownloaded = track => downloads.saved.has(songKey(track));

// What's already on this device (called at start-up).
async function loadDownloads() {
  if (!downloads.supported) return;
  try {
    const cache = await caches.open(DOWNLOADS_CACHE);
    downloads.saved = new Set((await cache.keys()).map(req => req.url));
  } catch {
    // Storage unavailable (e.g. a private window): nothing is downloaded.
  }
  refreshDownloads();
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
    remove.hidden = !have || Boolean(job);
    if (job) main.textContent = job.total ? `Downloading ${job.done + 1} of ${job.total}…` : 'Waiting to download…';
    else if (all) main.textContent = 'Downloaded';
    else if (have) main.textContent = `Download ${list.length - have} more`;
    else main.textContent = 'Download';
    main.title = all ? 'Kept on this device for listening offline' : 'Keep these songs on this device to listen offline';
  };
  main.addEventListener('click', () => downloadTracks(key, tracks(), art, name));
  remove.addEventListener('click', () => removeDownloads(tracks(), name));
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
      if (art) {
        const res = await fetch(art).catch(() => null);
        if (res?.ok) await cache.put(new URL(art, location.href).href, res);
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

async function removeDownloads(tracks, name) {
  try {
    const cache = await caches.open(DOWNLOADS_CACHE);
    for (const track of tracks) {
      await cache.delete(songKey(track));
      downloads.saved.delete(songKey(track));
    }
    showToast(`Removed the download of ${name}`);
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
    if (!offline.on || isDownloaded(tracks[i])) return i;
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
  for (const { tracks, rows, index } of songsByPath.values()) {
    if (isDownloaded(tracks[index])) albumHas.add(rows[index]?.closest('details.album'));
  }
  for (const a of albums) a.classList.toggle('has-downloads', albumHas.has(a));
  const listsWith = new Set();
  for (const view of playlistState.views.values()) {
    if (view.tracks.some(isDownloaded)) listsWith.add(view.details);
  }
  for (const l of lists) l.classList.toggle('has-downloads', listsWith.has(l));

  const albumCount = albums.filter(a => albumHas.has(a)).length;
  if (offline.on) {
    setTabCount('albums', albumCount, 'Albums with songs downloaded on this device');
    setTabCount('playlists', lists.filter(l => listsWith.has(l)).length, 'Playlists with songs downloaded on this device');
  } else {
    setTabCount('albums', albums.length, `${albums.length} albums · ${songsByPath.size} songs`);
    setTabCount('playlists', playlistState.lists.length);
  }
  offline.note.hidden = !offline.on;
  offline.note.textContent = !downloads.supported
    ? 'Can’t reach Audio Central.'
    : albumCount
      ? 'Can’t reach Audio Central: showing music downloaded on this device.'
      : 'Can’t reach Audio Central, and nothing is downloaded on this device yet. Download albums or playlists at home to listen anywhere.';
}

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
    settingsMessage(`Removed ${songCount(downloadsUi.songs)} from this device.`);
  } catch (err) {
    settingsMessage(`Couldn't remove downloads: ${err.message}`, true);
  }
  refreshDownloads();
  showDownloadsSummary();
});
