// Audio Central: Downloads, for listening with no connection to the server.
//
// Songs are saved in this browser's storage (the 'downloads' cache) under their
// normal address, and the service worker (sw.js) plays them from there. Apple
// Lossless songs are saved as their AAC copy. This needs the secure address
// (https), or localhost on the host itself: browsers allow it nowhere else.

const DOWNLOADS_CACHE = 'downloads';
const downloads = {
  supported: window.isSecureContext && 'serviceWorker' in navigator && 'caches' in window,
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
//   key: unique per album or playlist; tracks: () => its playable songs.
function downloadControl({ key, tracks, art, name }) {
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
  main.addEventListener('click', () => {
    if (downloads.supported) downloadTracks(key, tracks(), art, name);
    else explainSecureAddress();
  });
  remove.addEventListener('click', () => removeDownloads(tracks(), name));
  wrap._update();
  return wrap;
}

// On the plain address downloads can't work: offer to set this device up.
async function explainSecureAddress() {
  const ok = await confirmAction({
    title: 'Set up downloads?',
    text: 'Keeping songs on this device needs Audio Central’s secure address. It takes a couple of minutes, once per device.',
    ok: 'Set up',
  });
  if (ok) location.href = '/setup';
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
}
