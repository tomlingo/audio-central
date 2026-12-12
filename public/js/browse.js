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
  // groups, then one group's albums), or the 'favourites' or 'storage' (the bin).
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

  // Albums: by their own details, or because one of their songs matches.
  let shown = 0;
  const songHits = [];
  const someTermIn = text => terms.some(term => text.includes(term));
  const artistHits = new Map();
  for (const a of browse.albums) {
    const songMatches = searching
      ? a.songTitles.map((title, i) => someTermIn(title) && matches(a.songTexts[i]))
      : [];
    const hit = !searching || matches(a.text);
    a.details.classList.toggle('search-miss', !hit);
    // Only the storage bin itself finds what's in it.
    if (inStorage(a.album) !== (browse.mode === 'storage')) continue;
    if (hit) shown++;
    songMatches.forEach((m, i) => { if (m) songHits.push({ album: a.album, index: i }); });
    if (searching && matches(a.artist)) {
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
    if (searching && hit) {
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
  else if (browse.group || browse.mode === 'favourites' || browse.mode === 'storage') {
    shown = browse.albums.filter(a => !a.details.classList.contains('search-miss') && !a.details.classList.contains('group-miss')).length;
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
  updateShuffleShown();   // what the shuffle button plays follows what's showing
}

// ---- Browsing by artist, genre or decade ----

const GROUP_NAMES = { artist: 'Artists', genre: 'Genres', decade: 'Decades', collection: 'Collections' };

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
  // Collections sort by name; the id keeps two with similar names apart. An album
  // in no collection isn't listed under any.
  if (mode === 'collection') {
    return collectionsOf(album.folder).map(c => ({ key: `${sortName(c.name)}|${c.id}`, name: c.name }));
  }
  return [];
}

// Shows the group list, or one group's albums. Returns how many groups are
// listed (or null when the albums themselves are showing).
function applyGroups() {
  const favourites = browse.mode === 'favourites';
  const byGroups = Boolean(GROUP_NAMES[browse.mode]);
  const listing = byGroups && !browse.group;
  // The carousel layout browses in levels, starting from a carousel of choices.
  const atRoot = isCarouselLayout() && browse.atRoot && !browse.query;
  for (const chip of browse.chips) chip.setAttribute('aria-pressed', String(chip.dataset.mode === browse.mode));
  for (const a of browse.albums) {
    const outside = inStorage(a.album) !== (browse.mode === 'storage') || (favourites
      ? !isFavourite(albumKey(a.album))
      : byGroups && browse.group && !groupsOf(a.album, browse.mode).some(g => g.key === browse.group.key));
    a.details.classList.toggle('group-miss', Boolean(outside));
    // An open album that's now filtered out closes, so its songs don't linger
    // below albums it isn't among.
    if (a.details.open && (outside || a.details.classList.contains('search-miss'))) {
      setItemOpen(a.details, false, { animate: false });
    }
  }
  libraryEl.hidden = listing || atRoot;
  // The albums aren't showing (the carousel's choices, or a list of groups): an open
  // album closes too, so its songs don't show under the wrong level.
  if (libraryEl.hidden) {
    for (const open of libraryEl.querySelectorAll(':scope > details.album[open]')) setItemOpen(open, false, { animate: false });
  }
  browse.crumb.hidden = !(byGroups && browse.group);
  if (byGroups && browse.group) {
    browse.back.textContent = `‹ ${GROUP_NAMES[browse.mode]}`;
    browse.groupTitle.textContent = browse.group.name;
  }
  renderTrail();
  const levels = isCarouselLayout() && !browse.query;
  let groupsShown = null;
  // The group list is drawn to show it, or to peek above a group's albums.
  if (listing && !atRoot) groupsShown = renderGroupList();
  else if (levels && byGroups && browse.group) {
    renderGroupList();
    const at = [...browse.groupList.querySelectorAll('.carousel-card')].findIndex(r => r.dataset.key === browse.group.key);
    browse.groupList._focus = Math.max(0, at);
  }
  // The choices are drawn to show them, or to peek above the next level.
  if (levels) renderRoot();
  showLevels();
  const level = atRoot ? 'root' : `${browse.mode}|${browse.group?.key ?? ''}`;
  enterLevel(level, atRoot ? tree.root : listing ? browse.groupList : libraryEl);
  return atRoot ? tree.root.querySelectorAll('.carousel-card').length : groupsShown;
}

// Which levels show: the current one in full, and (in the carousel layout) the one
// above it as a small peek, cropped, above it. Tapping the peek goes back up. An
// open album's own carousel is the peek above its songs (see .carousel-up).
function showLevels() {
  const levels = isCarouselLayout() && !browse.query;
  const byGroups = Boolean(GROUP_NAMES[browse.mode]);
  const atRoot = levels && browse.atRoot;
  const listing = byGroups && !browse.group && !atRoot;
  // An album that's closing counts as closed, so its parent comes back alongside.
  const albumOpen = Boolean(libraryEl.querySelector(':scope > details.album[open]:not(.closing)'));
  const peekRoot = levels && !browse.atRoot && !browse.group && !albumOpen;
  const peekGroups = levels && byGroups && Boolean(browse.group) && !albumOpen;
  setLevelShown(tree.root, atRoot || peekRoot, peekRoot);
  setLevelShown(browse.groupList, listing || peekGroups, peekGroups);
  for (const peek of [tree.root, browse.groupList]) {
    if (peek.classList.contains('carousel-peek')) {
      peek.title = 'Back';
      peek.setAttribute('aria-label', 'Back');
    } else {
      peek.removeAttribute('title');
      peek.removeAttribute('aria-label');
    }
  }
}

// Shows or hides a level, full or as a peek. A peek appearing or going away slides
// open or shut (instead of popping in and pushing the level below down at once).
function setLevelShown(level, shown, peek) {
  const wasShown = !level.hidden;
  const wasPeek = level.classList.contains('carousel-peek');
  const animate = motionAllowed() && isCarouselLayout();
  if (!shown && wasShown && wasPeek && animate) {
    if (level.classList.contains('peek-leave')) return;   // already on its way
    level.classList.remove('peek-enter');
    level.classList.add('peek-leave');
    level.addEventListener('animationend', () => {
      if (!level.classList.contains('peek-leave')) return;   // shown again meanwhile
      level.classList.remove('peek-leave');
      level.hidden = true;
      level.classList.remove('carousel-peek');
    }, { once: true });
    return;
  }
  level.classList.remove('peek-leave');
  level.hidden = !shown;
  level.classList.toggle('carousel-peek', peek);
  if (shown && peek && !wasShown && animate) {
    level.classList.remove('peek-enter');
    void level.offsetWidth;
    level.classList.add('peek-enter');
    level.addEventListener('animationend', () => level.classList.remove('peek-enter'), { once: true });
  }
}

// Tapping a peeking level goes back to it. (Only real taps and clicks: the open
// album's panel plays the album by clicking its play button, which is in the peek.)
document.addEventListener('click', event => {
  if (!event.isTrusted) return;
  const peek = event.target.closest('.carousel-peek, .layout-carousel .carousel-up');
  if (!peek) return;
  event.preventDefault();
  event.stopPropagation();
  goBackTo(peek);
}, true);

function goBackTo(peek) {
  const open = peek.querySelector(':scope > details.album[open]');
  if (open) {
    setItemOpen(open, false);   // an album's own carousel, above its songs
    return;
  }
  const albumOpen = libraryEl.querySelector(':scope > details.album[open]');
  if (albumOpen) setItemOpen(albumOpen, false);
  if (peek === tree.root) browse.atRoot = true;
  browse.group = null;
  applySearch();
}

// ---- Carousel layout: browsing in levels ----
// The top level is a carousel of choices (all albums, artists, genres, decades,
// favourites, the storage bin). Choosing one brings up the next level (a carousel of artists, say),
// then an artist's albums, then an album's songs. The levels passed collapse into a
// trail at the top (Browse › Artists › Black Sabbath), and tapping one goes back.

const tree = {
  root: document.getElementById('browse-root'),
  trail: document.getElementById('carousel-trail'),
  level: null,       // which level is showing, to notice moving to another
  crumbs: 0,
};
browse.atRoot = true;
const LEVEL_NAMES = { all: 'All albums', artist: 'Artists', genre: 'Genres', decade: 'Decades', collection: 'Collections', favourites: 'Favourites', storage: 'Storage bin' };

// A new level rises into place.
function enterLevel(level, container) {
  const moved = isCarouselLayout() && tree.level !== null && tree.level !== level;
  tree.level = level;
  if (!moved || !motionAllowed()) return;
  container.classList.remove('carousel-enter');
  void container.offsetWidth;
  container.classList.add('carousel-enter');
  container.addEventListener('animationend', () => container.classList.remove('carousel-enter'), { once: true });
}

// The choices, each with a mosaic of covers and how many there are.
function renderRoot() {
  const albums = sortedAlbums().filter(a => !inStorage(a.album));
  const stored = storedAlbums();
  const groupCount = mode => new Set(albums.flatMap(a => groupsOf(a.album, mode).map(g => g.key))).size;
  // Each choice shows up to four covers, preferring ones no earlier choice shows, so
  // the choices don't all start with the same (alphabetically first) album.
  const used = new Set();
  const pick = candidates => {
    const unique = [...new Set(candidates.filter(Boolean))];
    const chosen = [...unique.filter(src => !used.has(src)), ...unique.filter(src => used.has(src))].slice(0, 4);
    chosen.forEach(src => used.add(src));
    return chosen;
  };
  // Covers from different groups first: each group's first album, then each group's
  // second... Albums in no group (no collection, say) aren't counted.
  const groupArt = mode => {
    const byGroup = new Map();
    for (const a of albums) {
      for (const g of groupsOf(a.album, mode)) {
        if (!byGroup.has(g.key)) byGroup.set(g.key, []);
        byGroup.get(g.key).push(a.album.art);
      }
    }
    const lists = [...byGroup.values()];
    const longest = Math.max(0, ...lists.map(l => l.length));
    const interleaved = [];
    for (let i = 0; i < longest; i++) for (const l of lists) if (l[i]) interleaved.push(l[i]);
    return pick(interleaved);
  };
  // All albums: covers spread across the whole library, not just the first few.
  const spread = list => [0, 1, 2, 3].map(i => list[Math.floor((i * list.length) / 4)]).concat(list);
  const favourites = albums.filter(a => isFavourite(albumKey(a.album)));
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const choices = [
    { mode: 'all', sub: count(albums.length, 'album', 'albums'), art: pick(spread(albums.map(a => a.album.art).filter(Boolean))) },
    { mode: 'artist', sub: count(groupCount('artist'), 'artist', 'artists'), art: groupArt('artist') },
    { mode: 'genre', sub: count(groupCount('genre'), 'genre', 'genres'), art: groupArt('genre') },
    { mode: 'decade', sub: count(groupCount('decade'), 'decade', 'decades'), art: groupArt('decade') },
    { mode: 'collection', sub: count(groupCount('collection'), 'collection', 'collections'), art: groupArt('collection') },
    { mode: 'favourites', sub: count(favourites.length, 'album', 'albums'), art: pick(favourites.map(a => a.album.art)) },
    ...(stored.length ? [{ mode: 'storage', sub: count(stored.length, 'album', 'albums'), art: pick(stored.map(a => a.album.art)) }] : []),
  ];
  tree.root.replaceChildren(...choices.map(choice => {
    const card = el('button', 'group-row carousel-card root-card');
    card.type = 'button';
    const mosaic = el('div', `cover group-cover root-mosaic${choice.art.length < 4 ? ' single' : ''}`);
    for (const src of choice.art.length < 4 ? choice.art.slice(0, 1) : choice.art) {
      const img = el('img');
      img.alt = '';
      img.loading = 'lazy';
      img.src = src;
      mosaic.append(img);
    }
    if (!choice.art.length) mosaic.classList.add('no-art');
    const text = el('span', 'group-text');
    text.append(el('span', 'group-name', LEVEL_NAMES[choice.mode]), el('span', 'group-count', choice.sub));
    card.append(mosaic, text);
    card.addEventListener('click', () => setBrowseMode(choice.mode));
    return card;
  }));
  // On the choice made (when peeking), or last time.
  if (tree.root._focus === undefined || !browse.atRoot) tree.root._focus = Math.max(0, choices.findIndex(c => c.mode === browse.mode));
}

// Browse › Artists › Black Sabbath › Vol 4: each earlier step goes back to it.
function renderTrail() {
  const show = isCarouselLayout() && !browse.query && !browse.atRoot;
  tree.trail.hidden = !show;
  if (!show) {
    tree.crumbs = 0;
    return;
  }
  const open = libraryEl.querySelector(':scope > details.album[open]');
  const closeAlbum = () => { if (open) setItemOpen(open, false); };
  const steps = [{ label: 'Browse', go: () => { closeAlbum(); browse.group = null; browse.atRoot = true; applySearch(); } }];
  steps.push({ label: LEVEL_NAMES[browse.mode], go: () => { closeAlbum(); browse.group = null; applySearch(); } });
  if (browse.group) steps.push({ label: browse.group.name, go: closeAlbum });
  if (open) steps.push({ label: open.querySelector('.album-title')?.textContent ?? '' });
  const parts = [];
  steps.forEach((step, i) => {
    const last = i === steps.length - 1;
    if (i) parts.push(el('span', 'trail-sep', '›'));
    const crumb = last ? el('span', 'trail-crumb current', step.label) : el('button', 'trail-crumb', step.label);
    if (!last) {
      crumb.type = 'button';
      crumb.addEventListener('click', step.go);
    } else {
      crumb.setAttribute('aria-current', 'location');
    }
    // The step just taken rises into the trail.
    if (last && steps.length > tree.crumbs && tree.crumbs && motionAllowed()) crumb.classList.add('trail-new');
    parts.push(crumb);
  });
  tree.crumbs = steps.length;
  tree.trail.replaceChildren(...parts);
}

// Opening or closing an album changes the trail.
libraryEl.addEventListener('toggle', () => {
  if (!isCarouselLayout()) return;
  renderTrail();
  showLevels();
  layoutAllCarousels();
}, true);

// The list of groups, from the albums that can be shown (search), each with a
// cover and its number of albums.
function renderGroupList() {
  const terms = searchText(browse.query).split(/\s+/).filter(Boolean);
  const groups = new Map();
  for (const a of sortedAlbums()) {
    if (inStorage(a.album)) continue;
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
  // Each group's cover is the first of its albums whose cover no earlier card shows
  // (an album tagged Metal, Pop and Rock would otherwise be the cover of all three).
  const usedCovers = new Set();
  const rows = named.sort(order).map(g => {
    const row = el('button', 'group-row carousel-card');
    row.type = 'button';
    row.dataset.key = g.key;
    const covers = g.albums.map(a => a.art).filter(Boolean);
    const cover = covers.find(src => !usedCovers.has(src)) ?? covers[0];
    if (cover) usedCovers.add(cover);
    row.append(coverImage(cover, 'group-cover'));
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
  browse.atRoot = false;
  browse.group = group;
  applySearch();
  // Show the group's albums from the top. In the carousel the levels stay in place,
  // so it only scrolls if you'd scrolled down past the start of the section.
  const section = browse.chips[0].closest('section');
  if (!isCarouselLayout() || section.getBoundingClientRect().top < 0) section.scrollIntoView({ block: 'start' });
}

function setBrowseMode(mode) {
  browse.mode = mode;
  browse.atRoot = false;
  browse.group = null;
  // The page never opens on the storage bin: it's for what's out of the way.
  if (mode !== 'storage') storageSet(localStorage, 'browseMode', mode);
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
  browse.atRoot = false;
  if (details.classList.contains('search-miss')) {
    browse.input.value = '';
    browse.query = '';
  }
  if (inStorage(a.album)) {
    browse.mode = 'storage';
    browse.group = null;
  } else if (browse.mode === 'storage') {
    browse.mode = 'all';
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
    const row = el('button', 'group-row carousel-card');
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
    const row = el('button', 'group-row carousel-card');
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

// The carousel has no search: it browses in levels, and typing jumps along the
// level showing instead (see keys.js).
function openSearch() {
  if (isCarouselLayout()) return;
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
// "/" opens the search (on a computer, not in the carousel), unless typing somewhere already.
document.addEventListener('keydown', event => {
  if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || isCarouselLayout()) return;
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
  if (!document.documentElement.classList.contains('mobile-ui') || currentTab !== 'albums' || browse.query || isCarouselLayout()) return null;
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
