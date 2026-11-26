const summaryEl = document.getElementById('summary');
const libraryEl = document.getElementById('library');
const audio = document.getElementById('audio');
const nowPlayingEl = document.getElementById('now-playing');
const modeButtons = document.querySelectorAll('.mode-switch button');
const host = {
  controls: document.getElementById('host-controls'),
  toggle: document.getElementById('host-toggle'),
  time: document.getElementById('host-time'),
  duration: document.getElementById('host-duration'),
  seek: document.getElementById('host-seek'),
  volume: document.getElementById('host-volume'),
  stop: document.getElementById('host-stop'),
  state: null,         // last state from the server
  pollTimer: null,
  seeking: false,      // user is dragging the position slider
};

// Where music plays: 'client' (this browser) or 'host' (the server's speakers).
// Remembered per browser.
let mode = 'client';
try {
  if (localStorage.getItem('playMode') === 'host') mode = 'host';
} catch {
  // Storage unavailable: start on this device.
}

// What the browser is playing: the album's track list, the position in it, and each track's row.
const player = { tracks: [], rows: [], index: -1 };

// Every song's row, by path, so host playback can highlight the right one.
const rowsByPath = new Map();
// Every song's album cover URL, by path, for the player bar.
const artByPath = new Map();
const nowPlayingArt = coverImageForPlayer();

function coverImageForPlayer() {
  const wrap = document.getElementById('now-playing-art');
  const img = wrap.querySelector('img');
  img.addEventListener('error', () => wrap.classList.add('no-art'));
  img.addEventListener('load', () => wrap.classList.remove('no-art'));
  return wrap;
}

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
  const s = Math.floor(seconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

async function postJson(url, body = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// ---- Conversion cache status ----

function setStatus(path, status) {
  cache.status.set(path, status);
  const badge = cache.badges.get(path);
  if (badge) {
    badge.className = `cache-badge ${status}`;
    badge.textContent = STATUS_LABELS[status];
    badge.title = {
      needed: 'Apple Lossless: converted to FLAC the first time you play it in the browser',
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

// ---- Play buttons (shared by both modes) ----

// The row that is playing right now, and whether it is actually playing (vs paused).
function activeRow() {
  if (mode === 'host') {
    const s = host.state;
    const entry = s?.track && rowsByPath.get(s.track.path);
    return { row: entry ? entry.rows[entry.index] : null, isPlaying: Boolean(s?.playing) };
  }
  return { row: player.rows[player.index], isPlaying: !audio.paused };
}

function updateButtons() {
  updateNowPlayingArt();
  document.querySelectorAll('.tracks li.playing').forEach(li => li.classList.remove('playing'));
  document.querySelectorAll('.play-btn').forEach(btn => {
    btn.textContent = '▶';
    btn.setAttribute('aria-label', `Play ${btn.dataset.title}`);
  });
  const { row, isPlaying } = activeRow();
  if (!row) return;
  row.classList.add('playing');
  if (isPlaying) {
    const btn = row.querySelector('.play-btn');
    btn.textContent = '❚❚';
    btn.setAttribute('aria-label', `Pause ${btn.dataset.title}`);
  }
}

function onPlayClick(tracks, rows, index) {
  if (mode === 'host') hostPlayClick(tracks, index);
  else clientPlayClick(tracks, rows, index);
}

// ---- Playing in this browser ----

function clientPlayTrack(tracks, rows, index) {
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

function clientPlayClick(tracks, rows, index) {
  const isCurrent = player.rows === rows && player.index === index;
  if (isCurrent) {
    if (audio.paused) audio.play(); else audio.pause();
  } else {
    clientPlayTrack(tracks, rows, index);
  }
}

function clientStop() {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  player.tracks = [];
  player.rows = [];
  player.index = -1;
}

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
    clientPlayTrack(player.tracks, player.rows, player.index + 1);
  } else {
    player.index = -1;
    updateButtons();
    nowPlayingEl.textContent = 'Nothing playing';
    document.title = 'Audio Central';
  }
});
audio.addEventListener('error', () => {
  const track = player.tracks[player.index];
  if (!track) return;
  nowPlayingEl.textContent = `Can't play "${track.title}"`;
  if (track.transcode) setStatus(track.path, 'needed');
});

// ---- Playing on the host ----

async function hostCall(action, body) {
  try {
    showHostState(await postJson(`/api/host/${action}`, body));
  } catch (err) {
    nowPlayingEl.textContent = `Host: ${err.message}`;
  }
}

function hostPlayClick(tracks, index) {
  const s = host.state;
  if (s?.track?.path === tracks[index].path) {
    hostCall(s.playing ? 'pause' : 'resume');
  } else {
    const queue = tracks.map(t => ({ path: t.path, title: t.title, artist: t.artist, duration: t.duration }));
    hostCall('play', { queue, index });
  }
}

function showHostState(s) {
  host.state = s;
  if (mode !== 'host') return;

  if (s.error) {
    nowPlayingEl.textContent = s.error;
  } else if (s.track) {
    nowPlayingEl.textContent = `${s.track.title} — ${s.track.artist} (on host${s.paused ? ', paused' : ''})`;
  } else {
    nowPlayingEl.textContent = 'Nothing playing on host';
  }
  document.title = s.track ? `${s.track.title} · Audio Central` : 'Audio Central';

  host.toggle.textContent = s.playing ? '❚❚' : '▶';
  host.toggle.setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
  host.toggle.disabled = !s.track;
  host.stop.disabled = !s.track;
  host.seek.disabled = !s.track;

  const duration = s.track?.duration || 0;
  host.seek.max = Math.floor(duration);
  if (!host.seeking) {
    host.seek.value = Math.floor(s.position);
    host.time.textContent = formatTime(s.position) || '0:00';
  }
  host.duration.textContent = formatTime(duration) || '0:00';
  if (document.activeElement !== host.volume) host.volume.value = s.volume;

  updateButtons();
}

async function pollHost() {
  try {
    const res = await fetch('/api/host/state');
    showHostState(await res.json());
  } catch {
    // Server unreachable; try again next tick.
  }
}

function startHostPolling() {
  if (host.pollTimer) return;
  pollHost();
  host.pollTimer = setInterval(pollHost, 1000);
}

function stopHostPolling() {
  clearInterval(host.pollTimer);
  host.pollTimer = null;
}

host.toggle.addEventListener('click', () => hostCall(host.state?.playing ? 'pause' : 'resume'));
host.stop.addEventListener('click', () => hostCall('stop'));
host.seek.addEventListener('input', () => {
  host.seeking = true;
  host.time.textContent = formatTime(Number(host.seek.value)) || '0:00';
});
host.seek.addEventListener('change', async () => {
  await hostCall('seek', { position: Number(host.seek.value) });
  host.seeking = false;
});
host.volume.addEventListener('change', () => hostCall('volume', { volume: Number(host.volume.value) }));

// ---- Switching between this device and the host ----

// Switching moves playback: whatever is playing in the other place stops.
function setMode(newMode, { stopOther = true } = {}) {
  if (newMode === 'host' && host.state && !host.state.available) return;
  const changed = newMode !== mode;
  mode = newMode;
  try {
    localStorage.setItem('playMode', mode);
  } catch {
    // Not remembered; fine.
  }

  modeButtons.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode)));
  audio.hidden = mode === 'host';
  host.controls.hidden = mode !== 'host';

  if (mode === 'host') {
    if (changed && stopOther) clientStop();
    startHostPolling();
  } else {
    stopHostPolling();
    if (changed && stopOther && host.state?.track) postJson('/api/host/stop').catch(() => {});
    const track = player.tracks[player.index];
    nowPlayingEl.textContent = track ? `${track.title} — ${track.artist}` : 'Nothing playing';
    document.title = track ? `${track.title} · Audio Central` : 'Audio Central';
  }
  updateButtons();
}

modeButtons.forEach(btn => btn.addEventListener('click', () => setMode(btn.dataset.mode)));

// ---- Rendering ----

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
function updateNowPlayingArt() {
  const path = mode === 'host' ? host.state?.track?.path : player.tracks[player.index]?.path;
  const src = path ? artByPath.get(path) : null;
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

function renderAlbum(album) {
  const details = el('details', 'album');
  const summary = el('summary');
  summary.append(coverImage(album.art, 'album-cover'));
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
    rowsByPath.set(track.path, { rows, index });
    artByPath.set(track.path, album.art);
  });
  return details;
}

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
    updateButtons();
  } catch (err) {
    summaryEl.textContent = `Could not load library: ${err.message}`;
    summaryEl.className = 'error';
  }
}

// Find out whether the host can play music, then apply the remembered mode.
async function initMode() {
  try {
    const s = await (await fetch('/api/host/state')).json();
    host.state = s;
    const hostBtn = document.querySelector('.mode-switch button[data-mode="host"]');
    if (!s.available) {
      hostBtn.disabled = true;
      hostBtn.title = 'ffplay is not installed on the host';
      if (mode === 'host') mode = 'client';
    }
  } catch {
    // Server unreachable; the library load will report it.
  }
  setMode(mode, { stopOther: false });
}

initMode();
loadLibrary();
