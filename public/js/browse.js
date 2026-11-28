// Audio Central: Finding music in a big library: search and sorting.
//
// Search filters the albums (by title, artist or year, or any of their songs) and
// playlists as you type, and lists matching songs above the albums, ready to play.
// Sorting orders the albums by artist, album title, year or when they were added.

const browse = {
  input: document.getElementById('library-search'),
  sort: document.getElementById('library-sort'),
  songs: document.getElementById('search-songs'),
  empty: document.getElementById('search-empty'),
  albums: [],        // [{ album, details }] in the library's own order
  timer: null,
  query: '',
};

// Lower case, without accents, so "beyonce" finds "Beyoncé".
function searchText(text) {
  return String(text ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

// Sort keys: "The Beatles" sorts under B.
const sortName = text => searchText(text).replace(/^the\s+/, '');
const SORTS = {
  artist: (a, b) => sortName(a.album.artist).localeCompare(sortName(b.album.artist)) || sortName(a.album.album).localeCompare(sortName(b.album.album)),
  album: (a, b) => sortName(a.album.album).localeCompare(sortName(b.album.album)) || sortName(a.album.artist).localeCompare(sortName(b.album.artist)),
  year: (a, b) => (b.album.year ?? -1) - (a.album.year ?? -1) || SORTS.artist(a, b),
  added: (a, b) => (b.album.added ?? 0) - (a.album.added ?? 0) || SORTS.artist(a, b),
};

browse.sort.value = SORTS[storageGet(localStorage, 'albumSort')] ? storageGet(localStorage, 'albumSort') : 'artist';

// Called by loadLibrary with each album and its element, before they're shown.
function arrangeLibrary(albums) {
  browse.albums = albums.map(({ album, details }) => ({
    album,
    details,
    // What an album search looks at, and each song's own text.
    text: searchText(`${album.album} ${album.artist} ${album.year ?? ''}`),
    songs: album.tracks.map(t => searchText(`${t.title} ${t.artist}`)),
  }));
  return sortedAlbums().map(a => a.details);
}

function sortedAlbums() {
  return [...browse.albums].sort(SORTS[browse.sort.value] ?? SORTS.artist);
}

browse.sort.addEventListener('change', () => {
  storageSet(localStorage, 'albumSort', browse.sort.value);
  libraryEl.append(...sortedAlbums().map(a => a.details));
  afterLibraryChange();
});

function afterLibraryChange() {
  syncGridPanels();
  if (isCarouselLayout()) layoutAllCarousels();
}

// ---- Search ----

function applySearch() {
  const terms = searchText(browse.query).split(/\s+/).filter(Boolean);
  const matches = text => terms.every(term => text.includes(term));
  const searching = terms.length > 0;
  document.documentElement.classList.toggle('searching', searching);

  // Albums: by their own details, or because one of their songs matches. Offline
  // or with the Downloaded filter on, only downloaded songs count.
  const onlyDownloaded = downloadedOnly();
  const available = track => !onlyDownloaded || isDownloaded(track);
  let shown = 0;
  const songHits = [];
  for (const a of browse.albums) {
    const songMatches = searching ? a.songs.map((text, i) => matches(text) && available(a.album.tracks[i])) : [];
    const hit = !searching || matches(a.text) || songMatches.some(Boolean);
    a.details.classList.toggle('search-miss', !hit);
    if (hit && (!onlyDownloaded || a.album.tracks.some(isDownloaded))) shown++;
    songMatches.forEach((m, i) => { if (m) songHits.push({ album: a.album, index: i }); });
  }

  // Playlists: by name, or a song in them.
  for (const [, view] of playlistState.views) {
    const name = searchText(view.details.querySelector('.album-title')?.textContent);
    const hit = !searching || matches(name) || view.tracks.some(t => matches(searchText(`${t.title} ${t.artist}`)));
    view.details.classList.toggle('search-miss', !hit);
  }

  showSongResults(searching ? songHits : []);
  browse.empty.hidden = !searching || shown > 0 || songHits.length > 0;
  browse.empty.textContent = `Nothing matches “${browse.query.trim()}”.`;
  afterLibraryChange();
}

const MAX_SONG_RESULTS = 50;

function showSongResults(hits) {
  browse.songs.hidden = !hits.length;
  if (!hits.length) {
    browse.songs.replaceChildren();
    return;
  }
  const list = el('ol', 'tracks search-song-list');
  for (const { album, index } of hits.slice(0, MAX_SONG_RESULTS)) {
    const track = album.tracks[index];
    const entry = songsByPath.get(track.path);
    const li = el('li');
    const btn = el('button', 'play-btn', '▶');
    btn.type = 'button';
    btn.dataset.title = track.title;
    btn.setAttribute('aria-label', `Play ${track.title}`);
    btn.addEventListener('click', () => onPlayClick(entry.tracks, entry.rows, entry.index));
    const title = el('span', 'track-title', track.title);
    title.append(el('span', 'track-sub', [track.artist, album.album].filter(Boolean).join(' · ')));
    li.append(btn, title, el('span', 'track-time', formatTime(track.duration)), addToPlaylistButton(track, album.album));
    li.classList.toggle('downloaded', isDownloaded(track));
    list.append(li);
  }
  const heading = el('h2', 'search-heading', hits.length > MAX_SONG_RESULTS
    ? `Songs · first ${MAX_SONG_RESULTS} of ${hits.length}`
    : `Songs · ${hits.length}`);
  browse.songs.replaceChildren(heading, list, el('h2', 'search-heading', 'Albums'));
}

browse.input.addEventListener('input', () => {
  clearTimeout(browse.timer);
  browse.timer = setTimeout(() => {
    browse.query = browse.input.value;
    applySearch();
  }, 120);
});
// Esc clears the search.
browse.input.addEventListener('keydown', event => {
  if (event.key === 'Escape' && browse.input.value) {
    event.preventDefault();
    browse.input.value = '';
    browse.query = '';
    applySearch();
  }
});
