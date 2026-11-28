// Audio Central: Drawing albums, the now-playing highlight, cover colours.

// ---- Rendering ----

// Label with the album's format, e.g. "MP3 · 320 kbps" or "FLAC · 16-bit / 44.1 kHz".
function formatBadge(format) {
  const badge = el('span', `format-badge ${format.lossless ? 'lossless' : 'lossy'}`, format.label);
  badge.title = format.lossless
    ? (format.hiRes ? 'Lossless, hi-res (beyond CD quality)' : 'Lossless (CD quality)')
    : 'Lossy (compressed)';
  return badge;
}

// Album cover, with a music-note placeholder if the album has none.
function coverImage(src, className) {
  const wrap = el('div', `cover ${className}`);
  const img = el('img');
  img.alt = '';
  img.loading = 'lazy';
  img.addEventListener('error', () => wrap.classList.add('no-art'));
  img.addEventListener('load', () => wrap.classList.remove('no-art'));
  if (src) img.src = src; else wrap.classList.add('no-art');
  wrap.append(img);
  return wrap;
}

// Cover of whatever is playing, in the player bar.
// Tapping the cover in the player bar opens the album or playlist that is playing
// (if it is closed), scrolls to the song and flashes it.
function showPlayingSong() {
  const { source } = activeRow();
  if (!source) return;
  setTab(source.closest('#playlists') ? 'playlists' : 'albums');
  revealAlbum(source);
  openOnly(source, { animate: false });
  const { row } = activeRow();   // drawn now, if it wasn't
  const goTo = row ?? source;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  goTo.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
  if (row) {
    row.classList.remove('flash');
    void row.offsetWidth;   // restart the animation if it is already running
    row.classList.add('flash');
    row.addEventListener('animationend', () => row.classList.remove('flash'), { once: true });
  }
}
nowPlayingArt.addEventListener('click', openFullPlayerFromBar);

// The cover on the bottom bar opens the full-screen player. (In the full-screen
// player the cover is just for looking at.)
function openFullPlayerFromBar() {
  if (!isFullPlayerOpen()) setFullPlayer(true);
}

// The song title on the bottom bar shows the song in its album or playlist,
// like "Playing from … ›" in the full-screen player.
function jumpToPlayingSong() {
  if (!isFullPlayerOpen()) showPlayingSong();
}

// Clicking the title, or Enter / Space on it, while there's a song to show.
nowPlayingEl.addEventListener('click', () => {
  if (nowPlayingEl.classList.contains('jump')) jumpToPlayingSong();
});
nowPlayingEl.addEventListener('keydown', event => {
  if (!nowPlayingEl.classList.contains('jump')) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    jumpToPlayingSong();
  }
});

// Make the title act as a button only when there is a song to jump to.
function updateTitleJump() {
  const canJump = Boolean(activeRow().source);
  const label = 'Show the playing song';
  nowPlayingArt.title = 'Open the full-screen player';
  nowPlayingArt.setAttribute('aria-label', 'Open the full-screen player');
  nowPlayingEl.classList.toggle('jump', canJump);
  if (canJump) {
    nowPlayingEl.setAttribute('role', 'button');
    nowPlayingEl.tabIndex = 0;
    nowPlayingEl.title = label;
  } else {
    nowPlayingEl.removeAttribute('role');
    nowPlayingEl.removeAttribute('tabindex');
    nowPlayingEl.removeAttribute('title');
  }
}

function updateNowPlayingArt() {
  updateFullPlayerMeta();
  const path = target === 'client' ? player.tracks[player.index]?.path : targetState()?.track?.path;
  const src = path ? songsByPath.get(path)?.art : null;
  if (!src) {
    nowPlayingArt.hidden = true;
    nowPlayingArt.dataset.src = '';
    return;
  }
  nowPlayingArt.hidden = false;
  if (nowPlayingArt.dataset.src !== src) {
    nowPlayingArt.dataset.src = src;
    nowPlayingArt.classList.remove('no-art');
    nowPlayingArt.querySelector('img').src = src;
  }
}

// A round button showing one of the ICONS. Used in album and playlist headers,
// so clicking it must not also open or close the album.
function iconButton(className, icon, label, onClick) {
  const btn = el('button', `icon-btn ${className}`);
  btn.type = 'button';
  btn.innerHTML = ICONS[icon];
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    onClick();
  });
  return btn;
}

// The big play button that starts an album or playlist from its first song.
function playAllButton(name, onClick) {
  return iconButton('play-all-btn', 'play', `Play all of ${name}`, onClick);
}

function renderAlbum(album) {
  const details = el('details', 'album');
  details.dataset.folder = album.folder;
  if (album.art) details.dataset.art = album.art;
  const summary = el('summary');
  summary.append(coverImage(album.art, 'album-cover'));
  const heading = el('div', 'album-heading');
  heading.append(el('div', 'album-title', album.album));
  const meta = [album.artist, album.year, `${album.tracks.length} ${album.tracks.length === 1 ? 'song' : 'songs'}`].filter(Boolean).join(' · ');
  const metaRow = el('div', 'album-meta');
  metaRow.append(el('span', null, meta));
  if (album.format) metaRow.append(formatBadge(album.format));
  heading.append(metaRow);
  summary.append(heading);

  const rows = [];
  const actions = el('div', 'album-actions');
  actions.append(
    starButton(`album:${album.folder}`, album.album),
    playAllButton(album.album, () => playAll(album.tracks, rows)),
  );

  if (album.tracks.some(t => t.transcode)) {
    const note = el('div', 'transcode-note', 'Streams as AAC');
    note.title = 'Browsers can’t play Apple Lossless, so these songs are converted to AAC 256 kbps ' +
      'the first time they play in a browser. Playing on the host uses the original files.';
    heading.append(note);   // sits under the format label
  }
  summary.append(actions);
  details.append(summary);

  // Shown once the album is open: add every song to a playlist.
  const tools = el('div', 'album-tools');
  const addAlbum = el('button', 'section-btn add-album-btn', '+ Add album to playlist');
  addAlbum.type = 'button';
  addAlbum.addEventListener('click', () => {
    openAddDialog(album.tracks.map(t => trackSnapshot(t, album.album)), `${album.album} — ${album.artist}`);
  });
  tools.append(
    downloadControl({ key: `album:${album.folder}`, tracks: () => album.tracks, art: album.art, name: album.album }),
    editAlbumButton(album),
    addAlbum,
  );
  details.append(tools);

  // Every song is known straight away (to play it, find it, show what's playing),
  // but its row is only drawn when the album is first opened: with thousands of
  // albums, drawing every song up front makes the page slow to open.
  album.tracks.forEach((track, index) => {
    songsByPath.set(track.path, { tracks: album.tracks, rows, index, art: album.art, album: album.album, details });
  });
  details._drawSongs = () => drawAlbumSongs(album, details, rows);
  details.addEventListener('toggle', () => {
    if (details.open) drawSongs(details);
  });
  return details;
}

// Draws an album's song rows, the first time it's opened.
function drawSongs(details) {
  const draw = details._drawSongs;
  if (!draw) return;
  details._drawSongs = null;
  draw();
  updateButtons();   // the playing song's row, if it's in this album
}

function drawAlbumSongs(album, details, rows) {
  const discs = new Set(album.tracks.map(t => t.disc ?? 1));
  let currentDisc = null;
  let list = null;

  album.tracks.forEach((track, index) => {
    const disc = track.disc ?? 1;
    if (!list || disc !== currentDisc) {
      currentDisc = disc;
      if (discs.size > 1) details.append(el('div', 'disc-label', `Disc ${disc}`));
      list = el('ol', 'tracks');
      details.append(list);
    }
    const li = el('li');
    const btn = el('button', 'play-btn', '▶');
    btn.type = 'button';
    btn.dataset.title = track.title;
    btn.setAttribute('aria-label', `Play ${track.title}`);
    btn.addEventListener('click', () => onPlayClick(album.tracks, rows, index));

    li.append(btn);
    li.append(el('span', 'track-no', track.track ?? ''));
    li.append(el('span', 'track-title', track.title));
    if (track.transcode) {
      const badge = el('span');
      cache.badges.set(track.path, badge);
      li.append(badge);
      setStatus(track.path, cache.status.get(track.path) ?? 'needed');
    }
    li.append(el('span', 'track-time', formatTime(track.duration)));
    li.append(addToPlaylistButton(track, album.album));
    li.classList.toggle('downloaded', isDownloaded(track));
    list.append(li);
    rows.push(li);
  });
}

async function loadLibrary() {
  try {
    const res = await fetch('/api/library');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);

    const songTotal = data.albums.reduce((n, a) => n + a.tracks.length, 0);
    summaryEl.textContent = '';
    summaryEl.hidden = true;
    setTabCount('albums', data.albums.length, `${data.albums.length} albums · ${songTotal} songs`);
    // In the chosen order, with the current search applied.
    libraryEl.replaceChildren(...arrangeLibrary(data.albums.map(album => ({ album, details: renderAlbum(album) }))));

    for (const track of data.albums.flatMap(a => a.tracks)) {
      if (track.transcode) setStatus(track.path, track.cacheStatus || 'needed');
    }
    if (playlistState.loaded) renderPlaylists();
    applySearch();
    updateButtons();
    refreshDownloads();
  } catch (err) {
    summaryEl.textContent = `Could not load library: ${err.message}`;
    summaryEl.className = 'error';
    summaryEl.hidden = false;
  }
}

// ---- Cover colours ----
// The now-playing highlight takes the main colour of the album cover. Black, white
// and grey don't count, so a mostly black cover with some red gives red. Covers with
// no real colour keep the plain white highlight.

const accentCache = new Map();   // cover URL -> Promise of [r, g, b] or null

function coverAccent(src) {
  if (!src) return Promise.resolve(null);
  if (!accentCache.has(src)) {
    accentCache.set(src, new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        try {
          resolve(mainColour(img));
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = src;
    }));
  }
  return accentCache.get(src);
}

// The most common colourful hue in the image, as the average of its pixels.
function mainColour(img) {
  const size = 32;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size).data;

  const buckets = new Map();   // hue band -> { weight, count, r, g, b }
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
    if (a < 128) continue;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const saturation = max ? (max - min) / max : 0;
    const value = max / 255;
    if (saturation < 0.3 || value < 0.18) continue;   // grey, black or white
    const hue = rgbHue(r, g, b, max, min);
    const band = Math.round(hue / 15) % 24;
    const bucket = buckets.get(band) ?? { weight: 0, count: 0, r: 0, g: 0, b: 0 };
    bucket.weight += 0.5 + saturation * value;   // vivid pixels count a little more
    bucket.count++;
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
    buckets.set(band, bucket);
  }

  let best = null;
  for (const bucket of buckets.values()) {
    if (!best || bucket.weight > best.weight) best = bucket;
  }
  // A few stray pixels aren't a colour: need at least about 1% of the cover.
  if (!best || best.count < (size * size) / 100) return null;
  return readableAccent(best.r / best.count, best.g / best.count, best.b / best.count);
}

function rgbHue(r, g, b, max, min) {
  const d = max - min;
  if (!d) return 0;
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

// Keep the hue but make it bright and strong enough to glow on the dark page.
function readableAccent(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  let l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = rgbHue(r, g, b, max, min) / 360;
  }
  s = Math.max(s, 0.5);
  l = Math.min(Math.max(l, 0.5), 0.68);
  const hueToRgb = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hueToRgb(p, q, h + 1 / 3), hueToRgb(p, q, h), hueToRgb(p, q, h - 1 / 3)].map(v => Math.round(v * 255));
}

// Colour the highlighted album or playlist once its cover colour is known.
function applyAccent(details) {
  if (!details || details.dataset.accentFor === details.dataset.art) return;
  const src = details.dataset.art;
  details.dataset.accentFor = src ?? '';
  coverAccent(src).then(rgb => {
    if (details.dataset.accentFor !== (src ?? '')) return;   // cover changed meanwhile
    if (!rgb) {
      details.style.removeProperty('--accent-rgb');
      details.style.removeProperty('--accent-text');
      return;
    }
    const [r, g, b] = rgb;
    details.style.setProperty('--accent-rgb', `${r} ${g} ${b}`);
    // Dark text on light colours, white text on darker ones.
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    details.style.setProperty('--accent-text', luminance > 150 ? '#111' : '#fff');
  });
}
