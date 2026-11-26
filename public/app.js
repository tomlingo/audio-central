const summaryEl = document.getElementById('summary');
const libraryEl = document.getElementById('library');
const audio = document.getElementById('audio');
const nowPlayingEl = document.getElementById('now-playing');

// What is playing: the album's track list, the position in it, and each track's row.
const player = { tracks: [], rows: [], index: -1 };

// Conversion cache: status per song path, the badge showing it, and per-album remove buttons.
const cache = {
  status: new Map(),   // path -> 'needed' | 'converting' | 'cached'
  badges: new Map(),   // path -> badge element
  albums: [],          // { tracks, button }
  pollTimer: null,
};

const STATUS_LABELS = {
  needed: 'Not converted',
  converting: 'Converting…',
  cached: 'Cached',
};

function formatTime(seconds) {
  if (!seconds) return '';
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(res.statusText);
  return res.json();
}

// ---- Conversion cache status ----

function setStatus(path, status) {
  cache.status.set(path, status);
  const badge = cache.badges.get(path);
  if (badge) {
    badge.className = `cache-badge ${status}`;
    badge.textContent = STATUS_LABELS[status];
    badge.title = {
      needed: 'Apple Lossless: converted to FLAC the first time you play it',
      converting: 'Converting to FLAC…',
      cached: 'Converted copy is cached',
    }[status];
  }
  updateRemoveButtons();
}

function updateRemoveButtons() {
  for (const album of cache.albums) {
    const cachedCount = album.tracks.filter(t => cache.status.get(t.path) === 'cached').length;
    album.button.hidden = cachedCount === 0;
    album.button.textContent = `Remove from cache (${cachedCount})`;
  }
}

// While anything is converting, check on it every second.
function pollWhileConverting() {
  if (cache.pollTimer) return;
  cache.pollTimer = setInterval(async () => {
    const converting = [...cache.status].filter(([, s]) => s === 'converting').map(([p]) => p);
    if (!converting.length) {
      clearInterval(cache.pollTimer);
      cache.pollTimer = null;
      return;
    }
    try {
      const { statuses } = await postJson('/api/cache/status', { paths: converting });
      for (const [p, s] of Object.entries(statuses)) setStatus(p, s);
    } catch {
      // Try again next tick.
    }
  }, 1000);
}

async function removeAlbumFromCache(album) {
  const paths = album.tracks.filter(t => cache.status.get(t.path) === 'cached').map(t => t.path);
  album.button.disabled = true;
  try {
    const result = await postJson('/api/cache/remove', { paths });
    for (const [p, s] of Object.entries(result.statuses)) setStatus(p, s);
    if (result.failed.length) {
      alert(`Couldn't remove ${result.failed.length} cached song(s). If one is playing, stop it and try again.`);
    }
  } catch (err) {
    alert(`Couldn't remove from cache: ${err.message}`);
  } finally {
    album.button.disabled = false;
  }
}

// ---- Playback ----

function currentRow() {
  return player.rows[player.index];
}

function updateButtons() {
  document.querySelectorAll('.tracks li.playing').forEach(li => li.classList.remove('playing'));
  document.querySelectorAll('.play-btn').forEach(btn => {
    btn.textContent = '▶';
    btn.setAttribute('aria-label', `Play ${btn.dataset.title}`);
  });
  const row = currentRow();
  if (!row) return;
  row.classList.add('playing');
  const btn = row.querySelector('.play-btn');
  if (!audio.paused) {
    btn.textContent = '❚❚';
    btn.setAttribute('aria-label', `Pause ${btn.dataset.title}`);
  }
}

function playTrack(tracks, rows, index) {
  player.tracks = tracks;
  player.rows = rows;
  player.index = index;
  const track = tracks[index];

  if (track.transcode && cache.status.get(track.path) !== 'cached') {
    setStatus(track.path, 'converting');
    pollWhileConverting();
    nowPlayingEl.textContent = `Converting ${track.title}…`;
  } else {
    nowPlayingEl.textContent = `${track.title} — ${track.artist}`;
  }

  audio.src = track.url;
  audio.play().catch(() => {});
  document.title = `${track.title} · Audio Central`;
}

function onPlayClick(tracks, rows, index) {
  const isCurrent = player.rows === rows && player.index === index;
  if (isCurrent) {
    if (audio.paused) audio.play(); else audio.pause();
  } else {
    playTrack(tracks, rows, index);
  }
}

// ---- Rendering ----

function renderAlbum(album) {
  const details = el('details', 'album');
  const summary = el('summary');
  const heading = el('div', 'album-heading');
  heading.append(el('div', 'album-title', album.album));
  const meta = [album.artist, album.year, `${album.tracks.length} ${album.tracks.length === 1 ? 'song' : 'songs'}`].filter(Boolean).join(' · ');
  heading.append(el('div', 'album-meta', meta));
  summary.append(heading);

  if (album.tracks.some(t => t.transcode)) {
    const removeBtn = el('button', 'remove-cache-btn');
    removeBtn.type = 'button';
    removeBtn.hidden = true;
    const entry = { tracks: album.tracks, button: removeBtn };
    removeBtn.addEventListener('click', event => {
      event.preventDefault();   // don't open/close the album
      event.stopPropagation();
      removeAlbumFromCache(entry);
    });
    cache.albums.push(entry);
    summary.append(removeBtn);
  }
  details.append(summary);

  const discs = new Set(album.tracks.map(t => t.disc ?? 1));
  const rows = [];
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
    }
    li.append(el('span', 'track-time', formatTime(track.duration)));
    list.append(li);
    rows.push(li);
  });
  return details;
}

// Keep buttons in sync with the player, and move on to the next song in the album.
audio.addEventListener('play', updateButtons);
audio.addEventListener('pause', updateButtons);
audio.addEventListener('playing', () => {
  const track = player.tracks[player.index];
  if (!track) return;
  nowPlayingEl.textContent = `${track.title} — ${track.artist}`;
  if (track.transcode) setStatus(track.path, 'cached');
});
audio.addEventListener('ended', () => {
  if (player.index + 1 < player.tracks.length) {
    playTrack(player.tracks, player.rows, player.index + 1);
  } else {
    player.index = -1;
    updateButtons();
    document.title = 'Audio Central';
  }
});
audio.addEventListener('error', () => {
  const track = player.tracks[player.index];
  if (!track) return;
  nowPlayingEl.textContent = `Can't play "${track.title}"`;
  if (track.transcode) setStatus(track.path, 'needed');
});

async function loadLibrary() {
  try {
    const res = await fetch('/api/library');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);

    const songCount = data.albums.reduce((n, a) => n + a.tracks.length, 0);
    summaryEl.textContent = `${data.albums.length} albums · ${songCount} songs in ${data.root}`;
    libraryEl.replaceChildren(...data.albums.map(renderAlbum));

    for (const track of data.albums.flatMap(a => a.tracks)) {
      if (track.transcode) setStatus(track.path, track.cacheStatus || 'needed');
    }
    pollWhileConverting();
  } catch (err) {
    summaryEl.textContent = `Could not load library: ${err.message}`;
    summaryEl.className = 'error';
  }
}

loadLibrary();
