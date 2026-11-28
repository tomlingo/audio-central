// Audio Central: Home, favourites, and what's been played.
//
// Favourites (the ☆ on albums and playlists) and what's been played are the whole
// household's, kept on the server. Home shows shelves of them: recently played,
// recently added, favourites, and albums to rediscover.

const activity = { favourites: [], played: {}, loaded: false };
const homeUi = {
  shelves: document.getElementById('home-shelves'),
  rediscover: null,   // the order albums are suggested in, picked once per visit
};
const PLAYED_AFTER_SECONDS = 30;
const REDISCOVER_AFTER_DAYS = 90;
const SHELF_SIZE = 20;

async function loadActivity() {
  try {
    setActivity(await (await fetchQuick('/api/activity')).json());
  } catch {
    // Offline: the saved copy (from the service worker) or nothing.
  }
}

// New favourites or plays (from this or any other device).
function setActivity(state) {
  activity.favourites = Array.isArray(state?.favourites) ? state.favourites : [];
  activity.played = state?.played && typeof state.played === 'object' ? state.played : {};
  activity.loaded = true;
  refreshStars();
  if (browse.mode === 'favourites') applySearch();
  renderHome();
}

const albumKey = album => `album:${album.folder}`;
const isFavourite = key => activity.favourites.includes(key);

// ---- The ☆ on albums and playlists ----

function starButton(key, name) {
  const btn = iconButton('star-btn', 'star', name, () => toggleFavourite(key, name));
  btn.dataset.key = key;
  btn.dataset.name = name;
  labelStar(btn);
  return btn;
}

function labelStar(btn) {
  const on = isFavourite(btn.dataset.key);
  btn.classList.toggle('on', on);
  btn.innerHTML = ICONS[on ? 'starOn' : 'star'];
  const label = on ? `Remove ${btn.dataset.name} from favourites` : `Add ${btn.dataset.name} to favourites`;
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.setAttribute('aria-pressed', String(on));
}

function refreshStars() {
  for (const btn of document.querySelectorAll('.star-btn')) labelStar(btn);
}

async function toggleFavourite(key, name) {
  const on = !isFavourite(key);
  // Shown straight away; the server's answer (or a failure) settles it.
  setActivity({ played: activity.played, favourites: on ? [key, ...activity.favourites] : activity.favourites.filter(k => k !== key) });
  try {
    setActivity(await postJson('/api/activity/favourite', { key, on }));
    showToast(on ? `Added ${name} to favourites` : `Removed ${name} from favourites`);
  } catch (err) {
    showToast(`Couldn't change favourites: ${err.message}`, { error: true });
    loadActivity();
  }
}

// ---- Counting plays ----
// A song counts as played once 30 seconds of it have played on this device (the
// device that plays it counts it; the server counts the host's speakers).

let countedSong = null;
function countPlay() {
  const track = player.tracks[player.index];
  if (!track) return;
  if (audio.currentTime < 5 && countedSong === track.path) countedSong = null;   // started again
  if (audio.currentTime < PLAYED_AFTER_SECONDS || countedSong === track.path) return;
  countedSong = track.path;
  const folder = songsByPath.get(track.path)?.details?.dataset.folder;
  const key = player.playlistId ? `playlist:${player.playlistId}` : folder != null ? `album:${folder}` : null;
  if (key && !offline.on) postJson('/api/activity/played', { key }).catch(() => {});
}

// ---- Home ----

// An album or playlist on a shelf, or null if it's gone (or can't play here now).
function homeItem(key) {
  if (key.startsWith('album:')) {
    const a = browse.albums.find(x => albumKey(x.album) === key);
    if (!a || (downloadedOnly() && !a.album.tracks.some(isDownloaded))) return null;
    const entry = songsByPath.get(a.album.tracks[0]?.path);
    return {
      key, kind: 'album', name: a.album.album, sub: a.album.artist, art: a.album.art, details: a.details,
      play: () => playAll(a.album.tracks, entry?.rows ?? []),
    };
  }
  const id = key.slice('playlist:'.length);
  const view = playlistState.views.get(id);
  if (!view || !view.tracks.length || (downloadedOnly() && !view.tracks.some(isDownloaded))) return null;
  return {
    key, kind: 'playlist', name: view.details.querySelector('.album-title')?.textContent ?? '', sub: `Playlist · ${songCount(view.tracks.length)}`,
    art: view.details.dataset.art, details: view.details,
    play: () => playAll(view.tracks, view.rows, id),
  };
}

function renderHome() {
  if (!homeUi.shelves || !browse.albums.length) return;
  const now = Date.now();
  const items = keys => keys.map(homeItem).filter(Boolean);

  const recent = items(Object.entries(activity.played).sort((a, b) => b[1].at - a[1].at).map(([key]) => key)).slice(0, SHELF_SIZE);
  const added = items([...browse.albums].sort((a, b) => (b.album.added ?? 0) - (a.album.added ?? 0)).map(a => albumKey(a.album))).slice(0, SHELF_SIZE);
  const favourites = items(activity.favourites);
  // Albums not played for a while (or ever), in an order picked once per visit.
  if (!homeUi.rediscover || homeUi.rediscover.length !== browse.albums.length) {
    homeUi.rediscover = browse.albums.map(a => albumKey(a.album)).sort(() => Math.random() - 0.5);
  }
  const forgotten = key => (now - (activity.played[key]?.at ?? 0)) > REDISCOVER_AFTER_DAYS * 86400000;
  const rediscover = items(homeUi.rediscover.filter(forgotten)).slice(0, 12);

  // Each shelf keeps its place when it's drawn again (a play or star elsewhere).
  const focus = new Map([...homeUi.shelves.querySelectorAll('.shelf-row')].map(r => [r.dataset.shelf, r._focus]));
  homeUi.shelves.replaceChildren(
    shelf('Recently played', recent, 'Albums and playlists you play show up here.'),
    shelf('Recently added', added, 'Nothing added yet.'),
    shelf('Favourites', favourites, 'Tap ☆ on an album or playlist to keep it here.'),
    shelf('Rediscover', rediscover, 'You’ve played everything lately. Impressive.'),
  );
  for (const row of homeUi.shelves.querySelectorAll('.shelf-row')) row._focus = focus.get(row.dataset.shelf);
  if (isCarouselLayout()) layoutAllCarousels();
}

function shelf(title, items, emptyText) {
  const section = el('section', 'shelf');
  section.append(el('h2', 'shelf-title', title));
  if (!items.length) {
    section.append(el('p', 'shelf-empty', emptyText));
    return section;
  }
  const row = el('div', 'shelf-row mini-carousel');
  row.dataset.shelf = title;
  row.append(...items.map(homeCard));
  section.append(row);
  return section;
}

function homeCard(item) {
  const card = el('div', 'home-card carousel-card');
  const open = el('button', 'home-card-open');
  open.type = 'button';
  open.append(coverImage(item.art, 'home-cover'), el('span', 'home-card-title', item.name), el('span', 'home-card-sub', item.sub));
  open.addEventListener('click', () => openFromHome(item));
  card.append(open, iconButton('play-all-btn home-play', 'play', `Play ${item.name}`, item.play));
  return card;
}

// Opens the album or playlist in its own tab.
function openFromHome(item) {
  setTab(item.kind === 'album' ? 'albums' : 'playlists');
  if (item.kind === 'album') revealAlbum(item.details);
  openOnly(item.details, { animate: false });
  item.details.scrollIntoView({ block: 'start' });
}
