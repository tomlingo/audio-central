// Audio Central: Finding music in a big library: search, sorting, and browsing by
// artist, genre or decade.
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
  // Browsing: 'all' albums, or by 'artist', 'genre' or 'decade' (a list of
  // groups, then one group's albums).
  chips: [...document.querySelectorAll('#browse-chips button')],
  crumb: document.getElementById('group-crumb'),
  back: document.getElementById('group-back'),
  groupTitle: document.getElementById('group-title'),
  groupList: document.getElementById('group-list'),
  mode: 'all',
  group: null,       // { key, name } of the open group
  listScroll: 0,     // where the group list was scrolled, to go back there
  // While searching (browsing all albums): 'all', 'albums', 'artists', 'songs' or
  // 'playlists'.
  scopeBar: document.getElementById('search-scope'),
  scopeChips: [...document.querySelectorAll('#search-scope button')],
  scope: 'all',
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
    // An album is found by its title (its artist is found under Artists, its
    // songs under Songs).
    text: searchText(album.album),
    artist: searchText(album.artist),
    // Songs are found by their title. Their artist counts only when it isn't the
    // album's (a guest on a mix), and the album's details can narrow it down
    // ("sabbath snowblind"), so an artist's name doesn't list all their songs.
    songTitles: album.tracks.map(t => searchText(
      sortName(t.artist) !== sortName(album.artist) ? `${t.title} ${t.artist}` : t.title)),
    songTexts: album.tracks.map(t => searchText(`${t.title} ${t.artist} ${album.album} ${album.artist}`)),
  }));
  return sortedAlbums().map(a => a.details);
}

function sortedAlbums() {
  return [...browse.albums].sort(SORTS[browse.sort.value] ?? SORTS.artist);
}

// The menu's label says how albums are sorted (on phones it's only an icon).
function labelSort() {
  const label = `Albums sorted by ${browse.sort.selectedOptions[0]?.textContent.replace(/^Sort: /, '').toLowerCase()}`;
  browse.sort.title = label;
  browse.sort.setAttribute('aria-label', label);
}
labelSort();

browse.sort.addEventListener('change', () => {
  storageSet(localStorage, 'albumSort', browse.sort.value);
  labelSort();
  libraryEl.append(...sortedAlbums().map(a => a.details));
  afterLibraryChange();
});

function afterLibraryChange() {
  syncGridPanels();
  if (isCarouselLayout()) layoutAllCarousels();
  updateAzBar();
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
  const someTermIn = text => terms.some(term => text.includes(term));
  const artistHits = new Map();
  for (const a of browse.albums) {
    const songMatches = searching
      ? a.songTitles.map((title, i) => someTermIn(title) && matches(a.songTexts[i]) && available(a.album.tracks[i]))
      : [];
    const hit = !searching || matches(a.text);
    a.details.classList.toggle('search-miss', !hit);
    if (hit && (!onlyDownloaded || a.album.tracks.some(isDownloaded))) shown++;
    songMatches.forEach((m, i) => { if (m) songHits.push({ album: a.album, index: i }); });
    if (searching && matches(a.artist) && (!onlyDownloaded || a.album.tracks.some(isDownloaded))) {
      const key = sortName(a.album.artist);
      if (!artistHits.has(key)) artistHits.set(key, { key, name: a.album.artist, albums: [] });
      artistHits.get(key).albums.push(a.album);
    }
  }
  // Albums scrolled through in order; artists alphabetically.
  const artists = [...artistHits.values()].sort((x, y) => x.key.localeCompare(y.key));

  // Playlists: by their name.
  const playlistHits = [];
  for (const [id, view] of playlistState.views) {
    const name = view.details.querySelector('.album-title')?.textContent ?? '';
    const hit = !searching || matches(searchText(name));
    view.details.classList.toggle('search-miss', !hit);
    if (searching && hit && (!onlyDownloaded || view.tracks.some(isDownloaded))) {
      playlistHits.push({ id, name, view });
    }
  }
  playlistHits.sort((x, y) => sortName(x.name).localeCompare(sortName(y.name)));

  // Kinds of results: only when searching all albums (not a group list or a group).
  const scoped = searching && (browse.mode === 'all' || browse.mode === 'favourites');
  if (!searching) browse.scope = 'all';
  browse.scopeBar.hidden = !scoped;
  // The result kinds take the place of the browse chips while searching.
  document.getElementById('browse-bar').hidden = scoped;
  for (const chip of browse.scopeChips) chip.setAttribute('aria-pressed', String(chip.dataset.scope === browse.scope));
  const scope = scoped ? browse.scope : 'albums';
  renderSearchResults(scoped ? { scope, songHits, artists, playlists: playlistHits, albumsShown: shown } : null);

  const groupsShown = applyGroups();
  if (scoped && scope !== 'all' && scope !== 'albums') libraryEl.hidden = true;
  if (groupsShown !== null) shown = groupsShown;
  else if (browse.group || browse.mode === 'favourites') {
    shown = browse.albums.filter(a => !a.details.classList.contains('search-miss') && !a.details.classList.contains('group-miss') &&
      (!onlyDownloaded || a.album.tracks.some(isDownloaded))).length;
  }
  const found = scope === 'songs' ? songHits.length
    : scope === 'artists' ? artists.length
      : scope === 'playlists' ? playlistHits.length
        : scope === 'all' ? shown + songHits.length + artists.length + playlistHits.length
          : shown;
  browse.empty.hidden = !searching || found > 0;
  browse.empty.textContent = `Nothing matches “${browse.query.trim()}”.`;
  if (browse.mode === 'favourites' && !searching && !shown) {
    browse.empty.hidden = false;
    browse.empty.textContent = 'No favourite albums yet. Tap ☆ on an album to add it.';
  }
  afterLibraryChange();
}

// ---- Browsing by artist, genre or decade ----

const GROUP_NAMES = { artist: 'Artists', genre: 'Genres', decade: 'Decades' };

// The groups an album belongs to (an album can have several genres).
function groupsOf(album, mode) {
  if (mode === 'artist') return [{ key: sortName(album.artist), name: album.artist }];
  if (mode === 'genre') {
    return album.genres?.length
      ? album.genres.map(g => ({ key: searchText(g), name: g }))
      : [{ key: '~none', name: 'No genre' }];
  }
  if (mode === 'decade') {
    const decade = album.year ? Math.floor(album.year / 10) * 10 : null;
    return decade ? [{ key: String(decade), name: `${decade}s` }] : [{ key: '~none', name: 'No year' }];
  }
  return [];
}

// Shows the group list, or one group's albums. Returns how many groups are
// listed (or null when the albums themselves are showing).
function applyGroups() {
  const favourites = browse.mode === 'favourites';
  const byGroups = Boolean(GROUP_NAMES[browse.mode]);
  const listing = byGroups && !browse.group;
  for (const chip of browse.chips) chip.setAttribute('aria-pressed', String(chip.dataset.mode === browse.mode));
  for (const a of browse.albums) {
    const outside = favourites
      ? !isFavourite(albumKey(a.album))
      : byGroups && browse.group && !groupsOf(a.album, browse.mode).some(g => g.key === browse.group.key);
    a.details.classList.toggle('group-miss', Boolean(outside));
  }
  libraryEl.hidden = listing;
  browse.groupList.hidden = !listing;
  browse.crumb.hidden = !(byGroups && browse.group);
  if (byGroups && browse.group) {
    browse.back.textContent = `‹ ${GROUP_NAMES[browse.mode]}`;
    browse.groupTitle.textContent = browse.group.name;
  }
  return listing ? renderGroupList() : null;
}

// The list of groups, from the albums that can be shown (search, offline, the
// Downloaded filter), each with a cover and its number of albums.
function renderGroupList() {
  const onlyDownloaded = downloadedOnly();
  const terms = searchText(browse.query).split(/\s+/).filter(Boolean);
  const groups = new Map();
  for (const a of sortedAlbums()) {
    if (onlyDownloaded && !a.album.tracks.some(isDownloaded)) continue;
    for (const g of groupsOf(a.album, browse.mode)) {
      if (!groups.has(g.key)) groups.set(g.key, { ...g, albums: [] });
      groups.get(g.key).albums.push(a.album);
    }
  }
  const order = browse.mode === 'decade'
    ? (x, y) => (y.key === '~none') - (x.key === '~none') || Number(y.key) - Number(x.key)
    : (x, y) => (x.key === '~none') - (y.key === '~none') || x.key.localeCompare(y.key);
  // Searching a list of groups looks at their names ("hi" finds Hippie Death Cult).
  const named = [...groups.values()].filter(g => terms.every(term => searchText(g.name).includes(term)));
  const rows = named.sort(order).map(g => {
    const row = el('button', 'group-row');
    row.type = 'button';
    row.dataset.key = g.key;
    row.append(coverImage(g.albums.find(a => a.art)?.art, 'group-cover'));
    const text = el('span', 'group-text');
    text.append(el('span', 'group-name', g.name), el('span', 'group-count', `${g.albums.length} ${g.albums.length === 1 ? 'album' : 'albums'}`));
    row.append(text);
    row.addEventListener('click', () => openGroup({ key: g.key, name: g.name }));
    return row;
  });
  browse.groupList.replaceChildren(...rows);
  return rows.length;
}

function openGroup(group) {
  browse.listScroll = window.scrollY;
  browse.group = group;
  applySearch();
  browse.chips[0].closest('section').scrollIntoView({ block: 'start' });
}

function setBrowseMode(mode) {
  browse.mode = mode;
  browse.group = null;
  storageSet(localStorage, 'browseMode', mode);
  applySearch();
}

for (const chip of browse.chips) chip.addEventListener('click', () => setBrowseMode(chip.dataset.mode));
browse.back.addEventListener('click', () => {
  browse.group = null;
  applySearch();
  window.scrollTo(0, browse.listScroll);
});
if (GROUP_NAMES[storageGet(localStorage, 'browseMode')] || storageGet(localStorage, 'browseMode') === 'favourites') {
  browse.mode = storageGet(localStorage, 'browseMode');
}

// Makes an album visible (for "show the playing song"): clears a search that hides
// it, and opens its group when browsing by groups.
function revealAlbum(details) {
  const a = browse.albums.find(x => x.details === details);
  if (!a) return;
  if (details.classList.contains('search-miss')) {
    browse.input.value = '';
    browse.query = '';
  }
  if (browse.mode === 'favourites' && !isFavourite(albumKey(a.album))) browse.mode = 'all';
  if (GROUP_NAMES[browse.mode]) {
    const groups = groupsOf(a.album, browse.mode);
    if (!browse.group || !groups.some(g => g.key === browse.group.key)) browse.group = groups[0];
  }
  applySearch();
}

// How many of each kind "All" shows before its "See all".
const PREVIEW = { artists: 4, songs: 8, playlists: 4 };
const MAX_SONG_RESULTS = 200;

// The artist and song sections above the albums while searching.
function renderSearchResults(results) {
  const parts = [];
  if (results) {
    const { scope, songHits, artists, playlists, albumsShown } = results;
    const section = (title, items, limit, moreScope, makeList) => {
      if (!items.length) return;
      parts.push(el('h2', 'search-heading', `${title} · ${items.length}`));
      parts.push(makeList(items.slice(0, limit)));
      if (items.length > limit && moreScope) {
        const more = el('button', 'section-btn search-more', `See all ${items.length} ${title.toLowerCase()}`);
        more.type = 'button';
        more.addEventListener('click', () => setSearchScope(moreScope));
        parts.push(more);
      }
    };
    if (scope === 'all' || scope === 'artists') {
      section('Artists', artists, scope === 'all' ? PREVIEW.artists : Infinity, scope === 'all' && 'artists', artistResultList);
    }
    if (scope === 'all' || scope === 'songs') {
      section('Songs', songHits, scope === 'all' ? PREVIEW.songs : MAX_SONG_RESULTS, scope === 'all' && 'songs', songResultList);
    }
    if (scope === 'all' || scope === 'playlists') {
      section('Playlists', playlists, scope === 'all' ? PREVIEW.playlists : Infinity, scope === 'all' && 'playlists', playlistResultList);
    }
    if (scope === 'all' && albumsShown && parts.length) parts.push(el('h2', 'search-heading', `Albums · ${albumsShown}`));
  }
  browse.songs.replaceChildren(...parts);
  browse.songs.hidden = !parts.length;
}

function artistResultList(artists) {
  const list = el('div', 'group-list search-artists');
  for (const a of artists) {
    const row = el('button', 'group-row');
    row.type = 'button';
    row.append(coverImage(a.albums.find(x => x.art)?.art, 'group-cover'));
    const text = el('span', 'group-text');
    text.append(el('span', 'group-name', a.name), el('span', 'group-count', `${a.albums.length} ${a.albums.length === 1 ? 'album' : 'albums'}`));
    row.append(text);
    // Opens the artist's albums (leaving the search).
    row.addEventListener('click', () => {
      browse.input.value = '';
      browse.query = '';
      browse.mode = 'artist';
      storageSet(localStorage, 'browseMode', 'artist');
      openGroup({ key: a.key, name: a.name });
    });
    list.append(row);
  }
  return list;
}

function playlistResultList(playlists) {
  const list = el('div', 'group-list search-artists');
  for (const p of playlists) {
    const row = el('button', 'group-row');
    row.type = 'button';
    row.append(coverImage(p.view.details.dataset.art, 'group-cover'));
    const text = el('span', 'group-text');
    text.append(el('span', 'group-name', p.name), el('span', 'group-count', songCount(p.view.tracks.length)));
    row.append(text);
    // Opens the playlist on the Playlists tab (leaving the search).
    row.addEventListener('click', () => {
      browse.input.value = '';
      browse.query = '';
      applySearch();
      setTab('playlists');
      openOnly(p.view.details, { animate: false });
      p.view.details.scrollIntoView({ block: 'start' });
    });
    list.append(row);
  }
  return list;
}

function songResultList(hits) {
  const list = el('ol', 'tracks search-song-list');
  for (const { album, index } of hits) {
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
  return list;
}

function setSearchScope(scope) {
  browse.scope = scope;
  applySearch();
  browse.scopeBar.scrollIntoView({ block: 'nearest' });
}
for (const chip of browse.scopeChips) chip.addEventListener('click', () => setSearchScope(chip.dataset.scope));

browse.input.addEventListener('input', () => {
  clearTimeout(browse.timer);
  browse.timer = setTimeout(() => {
    browse.query = browse.input.value;
    applySearch();
  }, 120);
});
// Esc clears the search, and closes it when it's already empty.
browse.input.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  if (browse.input.value) {
    browse.input.value = '';
    browse.query = '';
    applySearch();
  } else {
    closeSearch();
  }
});

// ---- The search box, opened from the button in the header ----

const findBar = document.getElementById('find-bar');
const openSearchBtn = document.getElementById('open-search');

function openSearch() {
  if (currentTab === 'home') setTab('albums');
  findBar.hidden = false;
  openSearchBtn.setAttribute('aria-expanded', 'true');
  openSearchBtn.classList.add('active');
  browse.input.focus();
}

// Closing clears the search.
function closeSearch() {
  findBar.hidden = true;
  openSearchBtn.setAttribute('aria-expanded', 'false');
  openSearchBtn.classList.remove('active');
  clearTimeout(browse.timer);
  if (browse.input.value || browse.query) {
    browse.input.value = '';
    browse.query = '';
    applySearch();
  }
}

openSearchBtn.addEventListener('click', () => (findBar.hidden ? openSearch() : closeSearch()));
document.getElementById('close-search').addEventListener('click', closeSearch);
// "/" opens the search (on a computer), unless typing somewhere already.
document.addEventListener('keydown', event => {
  if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  openSearch();
});

// ---- A–Z bar (phones) ----
// A strip of letters down the right edge: tap or slide along it to jump to that
// letter in a long list of artists, genres or albums sorted by name.

const az = {
  bar: document.getElementById('az-bar'),
  bubble: document.getElementById('az-bubble'),
  letters: [...'#ABCDEFGHIJKLMNOPQRSTUVWXYZ'],
  last: null,
  bubbleTimer: null,
};
const MIN_ITEMS_FOR_AZ = 20;

az.bar.replaceChildren(...az.letters.map(letter => {
  const span = el('span', 'az-letter', letter);
  span.dataset.letter = letter;
  return span;
}));

const letterOf = text => {
  const first = sortName(text).charAt(0).toUpperCase();
  return /[A-Z]/.test(first) ? first : '#';
};

// What the bar jumps through right now: [{ letter, el }], or null when it doesn't
// apply (computers, playlists, searching, sorting by year or date, decades...).
function azItems() {
  if (!document.documentElement.classList.contains('mobile-ui') || currentTab !== 'albums' || browse.query) return null;
  if (!browse.groupList.hidden) {
    if (browse.mode === 'decade') return null;
    return [...browse.groupList.children].map(row => ({ letter: letterOf(row.querySelector('.group-name').textContent), el: row }));
  }
  const by = browse.sort.value;
  if (by !== 'artist' && by !== 'album') return null;
  return sortedAlbums()
    .filter(a => a.details.getClientRects().length)
    .map(a => ({ letter: letterOf(by === 'artist' ? a.album.artist : a.album.album), el: a.details }));
}

function updateAzBar() {
  const items = azItems();
  az.bar.hidden = !items || items.length < MIN_ITEMS_FOR_AZ;
  if (az.bar.hidden) return;
  const present = new Set(items.map(i => i.letter));
  for (const span of az.bar.children) span.classList.toggle('empty', !present.has(span.dataset.letter));
}

// Jumps to the first item at or after the letter.
function azJump(letter) {
  const items = azItems();
  if (!items?.length) return;
  const at = az.letters.indexOf(letter);
  const target = items.find(i => az.letters.indexOf(i.letter) >= at) ?? items.at(-1);
  target.el.scrollIntoView({ block: 'start' });
  az.bubble.textContent = letter;
  az.bubble.hidden = false;
  clearTimeout(az.bubbleTimer);
  az.bubbleTimer = setTimeout(() => { az.bubble.hidden = true; }, 700);
}

function azLetterAt(clientY) {
  const box = az.bar.getBoundingClientRect();
  const i = Math.floor(((clientY - box.top) / box.height) * az.letters.length);
  return az.letters[Math.max(0, Math.min(az.letters.length - 1, i))];
}

az.bar.addEventListener('pointerdown', event => {
  event.preventDefault();
  az.bar.setPointerCapture?.(event.pointerId);
  az.bar.classList.add('active');
  az.last = azLetterAt(event.clientY);
  azJump(az.last);
});
az.bar.addEventListener('pointermove', event => {
  if (!az.bar.classList.contains('active')) return;
  const letter = azLetterAt(event.clientY);
  if (letter !== az.last) {
    az.last = letter;
    azJump(letter);
  }
});
for (const name of ['pointerup', 'pointercancel']) {
  az.bar.addEventListener(name, () => az.bar.classList.remove('active'));
}
mobileQuery.addEventListener('change', updateAzBar);
