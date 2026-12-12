// Audio Central: The storage bin, for albums worth keeping but not seeing.
//
// "Dump into storage bin", in an open album's menu, hides it from everything that lists
// or picks albums: browsing, search, Home, collections and shuffle. Its files stay
// where they are, and playlists with its songs still play them. Browsing the bin (a
// chip, and a choice at the carousel's top level, while there's something in it) shows
// what's there, to play or to take out again. The list is kept on the server and
// shared by every device.

const storageBin = { folders: new Set() };
const storageChip = document.querySelector('#browse-chips button[data-mode="storage"]');

const inStorage = album => storageBin.folders.has(album.folder);

// The library's albums ([{ album, details }]) that aren't in the bin, and those that are.
const listedAlbums = () => browse.albums.filter(a => !inStorage(a.album));
const storedAlbums = () => browse.albums.filter(a => inStorage(a.album));

async function loadStorage() {
  try {
    setStorage((await (await fetchQuick('/api/storage')).json()).albums);
  } catch {
    // Can't reach the server: nothing is known to be in the bin.
  }
}

// What's in the bin now (changed from this or any other device).
function setStorage(folders) {
  storageBin.folders = new Set(Array.isArray(folders) ? folders : []);
  if (!browse.albums.length) return;   // the library is still loading
  showStorage();
  applySearch();
  renderHome();
}

// The chip and the Albums tab's count. An empty bin has nothing to browse.
function showStorage() {
  const stored = storedAlbums().length;
  storageChip.hidden = !stored;
  if (!stored && browse.mode === 'storage') browse.mode = 'all';
  const listed = listedAlbums();
  const songs = listed.reduce((n, a) => n + a.album.tracks.length, 0);
  setTabCount('albums', listed.length, `${listed.length} albums · ${songs} songs${stored ? ` · ${stored} in the storage bin` : ''}`);
}

// Puts an album in the bin, or takes it out (from its menu).
async function moveToStorage(album, into) {
  try {
    setStorage((await postJson('/api/storage', { folder: album.folder, in: into })).albums);
    showToast(into
      ? `${album.album} is in the storage bin. Find it under Albums › Storage bin.`
      : `${album.album} is back with your albums`);
  } catch (err) {
    showToast(`Couldn't move ${album.album}: ${err.message}`, { error: true });
  }
}
