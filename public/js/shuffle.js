// Audio Central: Shuffle.
//
// Plays songs in a random order, wherever "Play on" is set to: an album's or a
// playlist's songs (their Shuffle buttons), or every song in what the Albums tab is
// showing (the shuffle button beside the layout buttons): all albums, a genre, artist,
// decade or collection, favourites, or search results. A shuffle plays at most
// SHUFFLE_LIMIT songs, picked at random, so a big library stays quick to send to
// other devices.

const SHUFFLE_LIMIT = 500;

// A random order (Fisher–Yates), leaving the list itself as it was.
function shuffled(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Plays the songs in a random order. A playlist's songs keep "Playing from" it.
function shuffleSongs(tracks, playlistId = null) {
  if (!tracks.length) return;
  const queue = shuffled(tracks).slice(0, SHUFFLE_LIMIT);
  // Each song's row, where it's drawn (an album draws its songs when first opened).
  const view = playlistId && playlistState.views.get(playlistId);
  const rows = queue.map(track => {
    if (view) return view.rows[view.tracks.indexOf(track)];
    const entry = songsByPath.get(track.path);
    return entry?.rows[entry.index];
  });
  playAll(queue, rows, playlistId, { queue: true });
}

// ---- Albums and playlists: a Shuffle button with their tools ----

function shuffleButton(name, tracks, playlistId = null) {
  const btn = el('button', 'section-btn shuffle-btn');
  btn.type = 'button';
  btn.innerHTML = `${ICONS.shuffle}<span>Shuffle</span>`;
  btn.setAttribute('aria-label', `Shuffle ${name}`);
  btn.title = `Play ${name} in a random order`;
  btn.addEventListener('click', () => shuffleSongs(typeof tracks === 'function' ? tracks() : tracks, playlistId));
  return btn;
}

// ---- What the Albums tab is showing ----

const shuffleShownBtn = document.getElementById('shuffle-shown');
shuffleShownBtn.insertAdjacentHTML('afterbegin', ICONS.shuffle);

// The albums showing now: a group's (or favourites'), a search's results, or all of
// them. A list of collections means the albums that are in one.
function shownAlbums() {
  let albums = browse.albums.filter(a => !a.details.classList.contains('search-miss') && !a.details.classList.contains('group-miss'));
  if (browse.mode === 'collection' && !browse.group) albums = albums.filter(a => collectionsOf(a.album.folder).length);
  return albums.map(a => a.album);
}

// What the button would shuffle, in words: "all albums", "Rock", "favourites"...
function shownName() {
  if (browse.group) return browse.group.name;
  if (browse.query) return `the results for “${browse.query}”`;
  if (browse.mode === 'favourites') return 'your favourites';
  if (browse.mode === 'collection') return 'every collection';
  if (browse.mode === 'storage') return 'the storage bin';
  return 'all albums';
}

function updateShuffleShown() {
  const albums = shownAlbums();
  shuffleShownBtn.hidden = currentTab !== 'albums';
  shuffleShownBtn.disabled = !albums.length;
  const label = `Shuffle ${shownName()}`;
  shuffleShownBtn.title = albums.length ? label : 'Nothing to shuffle';
  shuffleShownBtn.setAttribute('aria-label', label);
}

shuffleShownBtn.addEventListener('click', () => shuffleSongs(shownAlbums().flatMap(album => album.tracks)));
