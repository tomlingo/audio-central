const summaryEl = document.getElementById('summary');
const libraryEl = document.getElementById('library');
const audio = document.getElementById('audio');
const nowPlayingEl = document.getElementById('now-playing');
const tapBanner = document.getElementById('tap-banner');

// Icons for the play/pause button in the player bar.
const ICONS = {
  play: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M6.8 5.6v12.8a1 1 0 0 0 1.53.85l10.2-6.4a1 1 0 0 0 0-1.7L8.33 4.75A1 1 0 0 0 6.8 5.6Z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>',
};

// Controls in the player bar for music playing somewhere else (the host or another device).
const remote = {
  controls: document.getElementById('host-controls'),
  toggle: document.getElementById('host-toggle'),
  time: document.getElementById('host-time'),
  duration: document.getElementById('host-duration'),
  seek: document.getElementById('host-seek'),
  volume: document.getElementById('host-volume'),
  stop: document.getElementById('host-stop'),
  prev: document.getElementById('skip-prev'),
  next: document.getElementById('skip-next'),
  hostState: null,     // last state from the host player
  hostAvailable: true,
  clockTimer: null,   // moves the host's clock along between its updates
  seeking: false,      // user is dragging the position slider
};

function storageGet(store, key) {
  try { return store.getItem(key); } catch { return null; }
}
function storageSet(store, key, value) {
  try { store.setItem(key, value); } catch { /* not remembered; fine */ }
}

function randomId() {
  return Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 8)).join('');
}

// phone, tablet or computer, for the device picker's icons.
function guessDeviceKind() {
  const ua = navigator.userAgent;
  const tablet = /iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua)) ||
    (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (tablet) return 'tablet';
  return /iPhone|Android|Mobile/i.test(ua) ? 'phone' : 'computer';
}

function guessDeviceName() {
  const ua = navigator.userAgent;
  const kind = { phone: 'Phone', tablet: 'Tablet', computer: 'Computer' }[guessDeviceKind()];
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return browser ? `${kind} · ${browser}` : kind;
}

// This page, as a device others can play to. The id is per tab; the name is per browser.
const me = {
  id: storageGet(sessionStorage, 'deviceId') || randomId(),
  name: storageGet(localStorage, 'deviceName') || guessDeviceName(),
  kind: guessDeviceKind(),
  // Whether other devices may play here: 'always', 'ask' or 'never' (set in Settings).
  remotePolicy: ['always', 'ask', 'never'].includes(storageGet(localStorage, 'remotePlay'))
    ? storageGet(localStorage, 'remotePlay') : 'ask',
  // Open the full-screen player when another device starts music here.
  remoteFullScreen: storageGet(localStorage, 'remoteFullScreen') === 'on',
  trusted: new Set(),  // devices allowed (when asking) until this page reloads
  notice: null,        // { text, until }: a message shown on the device that sent a command
  needsTap: false,     // the browser blocked playback until someone touches this page
};
storageSet(sessionStorage, 'deviceId', me.id);

// Other open pages: id -> name, and id -> their latest playback state.
const devices = new Map();
const deviceStates = new Map();
const deviceKinds = new Map();   // id -> phone | tablet | computer

// Where music plays: 'client' (this page), 'host' (the server's speakers) or
// 'device:<id>' (another open page). Remembered per browser; another device is
// remembered by name, since its id changes when its page is reopened.
let target = 'client';
let pendingDeviceName = null;
{
  const saved = storageGet(localStorage, 'playTarget');
  if (saved === 'host') target = 'host';
  if (saved === 'device') pendingDeviceName = storageGet(localStorage, 'playTargetName');
}

const isDeviceTarget = t => t.startsWith('device:');
const deviceIdOf = t => t.slice('device:'.length);

// What this page is playing: the album's track list, the position in it, and each track's row.
// What this page is playing. playlistId is set when the songs come from a playlist.
const player = { tracks: [], rows: [], index: -1, playlistId: null };

// Every song's album entry by path: { tracks, rows, index, art }.
const songsByPath = new Map();
const nowPlayingArt = coverImageForPlayer();

function coverImageForPlayer() {
  const wrap = document.getElementById('now-playing-art');
  const img = wrap.querySelector('img');
  img.addEventListener('error', () => wrap.classList.add('no-art'));
  img.addEventListener('load', () => wrap.classList.remove('no-art'));
  return wrap;
}

// Conversion cache: status per song path and the badge showing it.
const cache = {
  status: new Map(),   // path -> 'needed' | 'converting' | 'cached'
  badges: new Map(),   // path -> badge element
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
  const was = cache.status.get(path);
  cache.status.set(path, status);
  if (was === 'converting' && status === 'cached') switchToCachedCopy(path);
  const badge = cache.badges.get(path);
  if (badge) {
    badge.className = `cache-badge ${status}`;
    badge.textContent = STATUS_LABELS[status];
    badge.title = {
      needed: 'Apple Lossless: converted to AAC 256 kbps the first time you play it in the browser',
      converting: 'Converting to AAC… (it plays meanwhile, but seeking waits until it is done)',
      cached: 'Converted copy is cached',
    }[status];
  }
}

// A song that started while converting plays from a live stream that can't seek.
// Once its cached copy is ready, carry on from the same spot using that instead.
function switchToCachedCopy(path) {
  const track = player.tracks[player.index];
  if (!track || track.path !== path || !audio.getAttribute('src')) return;
  const position = audio.currentTime;
  const wasPlaying = !audio.paused;
  // The player doesn't preload, so the new copy loads when play() is called (now,
  // or when a paused listener presses play) and then jumps to the old spot.
  audio.addEventListener('loadedmetadata', () => { audio.currentTime = position; }, { once: true });
  audio.src = track.url;
  if (wasPlaying) tryPlay();
}

// While anything is converting, check on it every second.
// The server says when a conversion starts and ends ('cache-status' events). After
// the connection to it drops and comes back, check anything still shown as
// converting, in case it finished meanwhile.
async function checkConverting() {
  const converting = [...cache.status].filter(([, s]) => s === 'converting').map(([p]) => p);
  if (!converting.length) return;
  try {
    const { statuses } = await postJson('/api/cache/status', { paths: converting });
    for (const [p, s] of Object.entries(statuses)) setStatus(p, s);
  } catch {
    // The next event or reconnect will catch up.
  }
}

// ---- Play buttons (shared by every target) ----

// Playback state of the current target when it isn't this page.
function targetState() {
  if (target === 'host') return hostStateNow();
  if (isDeviceTarget(target)) return deviceStates.get(deviceIdOf(target)) || null;
  return null;
}

function targetName() {
  if (target === 'host') return 'Host';
  if (isDeviceTarget(target)) return devices.get(deviceIdOf(target)) || 'other device';
  return 'This device';
}

// The row that is playing right now, and whether it is actually playing (vs paused).
// What is playing on the current target: its song row, and the album or playlist
// it is playing from (a playlist when it was started from one, else the song's album).
// The album a song row belongs to. In the grid view an open album's rows sit in the
// panel under its row, not inside the album itself.
function albumOfRow(row) {
  return row?.closest('details.album') ?? row?.closest('.grid-detail')?._details ?? null;
}

function activeRow() {
  if (target === 'client') {
    const row = player.rows[player.index] ?? null;
    const view = player.playlistId && playlistState.views.get(player.playlistId);
    return { row, source: view ? view.details : albumOfRow(row), isPlaying: !audio.paused };
  }
  const s = targetState();
  const path = s?.track?.path;
  const view = path && s.playlist && playlistState.views.get(s.playlist);
  const index = view ? view.tracks.findIndex(t => t.path === path) : -1;
  if (index >= 0) return { row: view.rows[index], source: view.details, isPlaying: Boolean(s.playing) };
  const entry = path && songsByPath.get(path);
  const row = entry ? entry.rows[entry.index] : null;
  return { row, source: albumOfRow(row), isPlaying: Boolean(s?.playing) };
}

function updateButtons() {
  updateNowPlayingArt();
  updateTitleJump();
  updateSkipButtons();
  document.querySelectorAll('.tracks li.playing').forEach(li => li.classList.remove('playing'));
  document.querySelectorAll('details.album.now-playing').forEach(d => d.classList.remove('now-playing'));
  document.querySelectorAll('.play-btn').forEach(btn => {
    btn.textContent = '▶';
    btn.setAttribute('aria-label', `Play ${btn.dataset.title}`);
  });
  const { row, source, isPlaying } = activeRow();
  source?.classList.add('now-playing');
  applyAccent(source);
  if (!row) return;
  row.classList.add('playing');
  if (isPlaying) {
    const btn = row.querySelector('.play-btn');
    btn.textContent = '❚❚';
    btn.setAttribute('aria-label', `Pause ${btn.dataset.title}`);
  }
}

function onPlayClick(tracks, rows, index, playlistId = null) {
  // A new song (not pause/resume of the current one) opens the full-screen player on phones.
  const isCurrent = target === 'client'
    ? player.rows === rows && player.index === index
    : targetState()?.track?.path === tracks[index].path;
  if (!isCurrent) openFullPlayerSoon();
  if (target === 'client') clientPlayClick(tracks, rows, index, playlistId);
  else remotePlayClick(tracks, index, playlistId);
}

// ---- Playing on this page ----

// Browsers block sound on a page nobody has touched yet. When a song is started
// from another device, ask for a tap here.
function tryPlay() {
  audio.play().then(() => {
    me.needsTap = false;
    tapBanner.hidden = true;
  }).catch(err => {
    if (err.name === 'NotAllowedError') {
      me.needsTap = true;
      tapBanner.hidden = false;
    }
    reportState();
  });
}

function clientPlayTrack(tracks, rows, index, playlistId = null) {
  player.tracks = tracks;
  player.rows = rows;
  player.index = index;
  player.playlistId = playlistId;
  const track = tracks[index];

  if (track.transcode && cache.status.get(track.path) !== 'cached') {
    setStatus(track.path, 'converting');
    if (target === 'client') nowPlayingEl.textContent = `Converting ${track.title}…`;
  } else if (target === 'client') {
    nowPlayingEl.textContent = `${track.title} — ${track.artist}`;
  }

  audio.src = track.url;
  tryPlay();
  document.title = `${track.title} · Audio Central`;
  reportState();
}

function clientPlayClick(tracks, rows, index, playlistId = null) {
  const isCurrent = player.rows === rows && player.index === index;
  if (isCurrent) {
    if (audio.paused) tryPlay(); else audio.pause();
  } else {
    clientPlayTrack(tracks, rows, index, playlistId);
  }
}

function clientNext() {
  if (player.index + 1 < player.tracks.length) {
    clientPlayTrack(player.tracks, player.rows, player.index + 1, player.playlistId);
  } else {
    clientStop();
  }
}

// Back to the previous song, or to the start of this one if it has been
// playing for more than a few seconds (like most music players).
function clientPrevious() {
  if (!player.tracks.length) return;
  const index = audio.currentTime <= 3 && player.index > 0 ? player.index - 1 : player.index;
  clientPlayTrack(player.tracks, player.rows, index, player.playlistId);
}

function clientStop() {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  player.tracks = [];
  player.rows = [];
  player.index = -1;
  player.playlistId = null;
  me.needsTap = false;
  tapBanner.hidden = true;
  if (target === 'client') nowPlayingEl.textContent = 'Nothing playing';
  document.title = 'Audio Central';
  updateButtons();
  reportState();
}

audio.addEventListener('play', updateButtons);
audio.addEventListener('pause', () => {
  updateButtons();
  reportState();
});
audio.addEventListener('playing', () => {
  const track = player.tracks[player.index];
  if (!track) return;
  if (target === 'client') nowPlayingEl.textContent = `${track.title} — ${track.artist}`;
  reportState();
});
audio.addEventListener('ended', clientNext);
audio.addEventListener('error', () => {
  const track = player.tracks[player.index];
  if (!track || !audio.getAttribute('src')) return;
  if (target === 'client') nowPlayingEl.textContent = `Can't play "${track.title}"`;
  if (track.transcode) setStatus(track.path, 'needed');
  reportState();
});
audio.addEventListener('seeked', () => reportState());
audio.addEventListener('volumechange', () => reportState());

// While playing, tell other devices where we are about once a second.
let lastTimeReport = 0;
audio.addEventListener('timeupdate', () => {
  if (Date.now() - lastTimeReport >= 1000) reportState();
});

tapBanner.addEventListener('click', tryPlay);

// Browsers only let a page start sound after it has been touched. On the first touch
// or key press, play a moment of silence: from then on this page can start music by
// itself, so other devices can play here without anyone tapping it.
const SILENCE = 'data:audio/wav;base64,UklGRiwAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQgAAAAAAAAAAAAAAA==';
let audioUnlocked = false;
function unlockAudio() {
  if (audioUnlocked) return;
  audioUnlocked = true;
  if (audio.getAttribute('src')) return;   // already playing something real
  audio.src = SILENCE;
  audio.play().catch(() => {}).finally(() => {
    if (audio.getAttribute('src') !== SILENCE) return;   // real music started meanwhile
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  });
}
for (const type of ['pointerdown', 'touchend', 'keydown']) {
  document.addEventListener(type, unlockAudio, { capture: true, passive: true });
}

// ---- Being played to from another device ----

function localState() {
  const track = player.tracks[player.index];
  return {
    track: track ? {
      path: track.path,
      title: track.title,
      artist: track.artist,
      duration: Number.isFinite(audio.duration) ? audio.duration : track.duration,
    } : null,
    index: player.index,
    queueLength: player.tracks.length,
    playlist: player.playlistId,
    playing: Boolean(track) && !audio.paused,
    paused: Boolean(track) && audio.paused,
    position: audio.currentTime || 0,
    volume: Math.round(audio.volume * 100),
    error: me.needsTap ? `${me.name} needs a tap on its screen to start playing`
      : me.notice && Date.now() < me.notice.until ? me.notice.text : null,
    accepts: me.remotePolicy,
    volumeFixed: volumeIsFixed(),
  };
}

let reportTimer = null;
function reportState() {
  if (reportTimer) return;
  reportTimer = setTimeout(() => {
    reportTimer = null;
    lastTimeReport = Date.now();
    postJson(`/api/devices/${me.id}/state`, { state: localState() }).catch(() => {});
  }, 100);
}

// A message for the device that sent a command (shown in its player bar).
function setNotice(text, ms = 8000) {
  me.notice = { text, until: Date.now() + ms };
  reportState();
  setTimeout(reportState, ms + 100);
}

// Commands from other devices pass through this device's "Other devices playing
// here" setting first.
function handleCommand(cmd) {
  const from = cmd.from ?? {};
  if (me.remotePolicy === 'never') {
    setNotice(`${me.name} doesn't let other devices play there`);
    return;
  }
  if (me.remotePolicy === 'ask' && !me.trusted.has(from.id)) {
    if (cmd.action === 'play') askToPlay(cmd);
    else setNotice(`${me.name} hasn't allowed ${from.name || 'this device'} to control it`);
    return;
  }
  runCommand(cmd);
}

const askUi = {
  dialog: document.getElementById('remote-ask'),
  text: document.getElementById('remote-ask-text'),
  pending: null,
  timer: null,
};

function askToPlay(cmd) {
  askUi.pending = cmd;
  const song = libraryTrack(cmd.path);
  const what = song ? `“${[song.title, song.artist].filter(Boolean).join(' — ')}”` : 'music';
  askUi.text.textContent = `${cmd.from?.name || 'Another device'} wants to play ${what} on this device.`;
  askUi.dialog.returnValue = '';
  if (!askUi.dialog.open) askUi.dialog.showModal();
  setNotice(`Waiting for someone to allow it on ${me.name}`, 60000);
  clearTimeout(askUi.timer);
  askUi.timer = setTimeout(() => {   // nobody answered
    if (askUi.dialog.open) askUi.dialog.close('timeout');
  }, 60000);
}

askUi.dialog.addEventListener('close', () => {
  clearTimeout(askUi.timer);
  const cmd = askUi.pending;
  askUi.pending = null;
  if (!cmd) return;
  const answer = askUi.dialog.returnValue;
  if (answer === 'yes') {
    if (cmd.from?.id) me.trusted.add(cmd.from.id);
    me.notice = null;
    runCommand(cmd);   // the tap on Allow also lets the browser start the sound
  } else {
    setNotice(answer === 'timeout' ? `No one answered on ${me.name}` : `${me.name} said not now`);
  }
});

function runCommand(cmd) {
  switch (cmd.action) {
    case 'play': {
      // Show what's playing here, whatever this page was set to play on before.
      const view = cmd.playlist && playlistState.views.get(cmd.playlist);
      const index = view ? view.tracks.findIndex(t => t.path === cmd.path) : -1;
      if (index >= 0) {
        if (target !== 'client') setTarget('client', { stopOther: false });
        clientPlayTrack(view.tracks, view.rows, index, cmd.playlist);
        break;
      }
      const entry = songsByPath.get(cmd.path);
      if (!entry) return;
      if (target !== 'client') setTarget('client', { stopOther: false });
      clientPlayTrack(entry.tracks, entry.rows, entry.index);
      break;
    }
    case 'pause':
      audio.pause();
      break;
    case 'resume':
      if (player.tracks.length) tryPlay();
      break;
    case 'seek':
      if (Number.isFinite(cmd.position)) audio.currentTime = cmd.position;
      break;
    case 'volume':
      if (Number.isFinite(cmd.volume)) audio.volume = Math.max(0, Math.min(1, cmd.volume / 100));
      break;
    case 'next':
      clientNext();
      break;
    case 'previous':
      clientPrevious();
      break;
    case 'stop':
      clientStop();
      break;
  }
  // Music started from another device: show it full screen if this device wants that.
  if (cmd.action === 'play' && me.remoteFullScreen && player.tracks.length) fullPlayer.pending = true;
  reportState();
}

// ---- Controlling the host or another device ----

async function remoteCall(action, args = {}) {
  try {
    if (target === 'host') {
      setHostState(await postJson(`/api/host/${action}`, args));
    } else if (isDeviceTarget(target)) {
      await postJson(`/api/devices/${deviceIdOf(target)}/command`, { action, ...args, from: { id: me.id, name: me.name } });
    }
    showRemoteState();
  } catch (err) {
    nowPlayingEl.textContent = `${targetName()}: ${err.message}`;
  }
}

// Start an album or playlist from its first song on whatever "Play on" is set to.
// Unlike a song's ▶ button, this always starts over rather than pausing.
function playAll(tracks, rows, playlistId = null) {
  if (!tracks.length) return;
  openFullPlayerSoon();
  // In the carousel, playing a whole album or playlist shows it full screen on
  // computers too.
  if (isCarouselLayout()) fullPlayer.pending = true;
  if (target === 'client') clientPlayTrack(tracks, rows, 0, playlistId);
  else remotePlay(tracks, 0, playlistId);
}

function remotePlayClick(tracks, index, playlistId = null) {
  const s = targetState();
  if (s?.track?.path === tracks[index].path) {
    remoteCall(s.playing ? 'pause' : 'resume');
  } else {
    remotePlay(tracks, index, playlistId);
  }
}

// The host gets the whole list of songs. Another device already has the albums
// and playlists on its page, so it only needs to know which one and which song.
function remotePlay(tracks, index, playlistId = null) {
  if (target === 'host') {
    const queue = tracks.map(t => ({ path: t.path, title: t.title, artist: t.artist, duration: t.duration }));
    remoteCall('play', { queue, index, playlist: playlistId });
  } else {
    remoteCall('play', { path: tracks[index].path, playlist: playlistId, index });
  }
}

function showRemoteState() {
  if (target === 'client') return;
  const s = targetState() || {};
  const name = targetName();

  if (s.error) {
    nowPlayingEl.textContent = s.error;
  } else if (s.track) {
    nowPlayingEl.textContent = `${s.track.title} — ${s.track.artist} (on ${name}${s.paused ? ', paused' : ''})`;
  } else {
    nowPlayingEl.textContent = `Nothing playing on ${name}`;
  }
  document.title = s.track ? `${s.track.title} · Audio Central` : 'Audio Central';
  renderControls(s);
  updateButtons();
}

// Fill the player bar from a playback state (this page's own, the host's or another
// device's): play/pause icon, position, length and volume.
function renderControls(s) {
  // The bar is only shown while a song is loaded (playing or paused), or to show a problem.
  const show = Boolean(s.track || s.error);
  setBarVisible(show);
  if (show && fullPlayer.pending && s.track) {
    fullPlayer.pending = false;
    setFullPlayer(true);
  }
  const toggleIcon = s.playing ? 'pause' : 'play';
  if (remote.toggle.dataset.icon !== toggleIcon) {
    remote.toggle.innerHTML = ICONS[toggleIcon];
    remote.toggle.dataset.icon = toggleIcon;
  }
  remote.toggle.setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
  remote.toggle.disabled = !s.track;
  remote.stop.disabled = !s.track;
  remote.seek.disabled = !s.track;

  const duration = s.track?.duration || 0;
  remote.seek.max = Math.floor(duration);
  if (!remote.seeking) {
    remote.seek.value = Math.floor(s.position || 0);
    remote.time.textContent = formatTime(s.position) || '0:00';
  }
  remote.duration.textContent = formatTime(duration) || '0:00';
  if (document.activeElement !== remote.volume && s.volume != null) remote.volume.value = s.volume;
  // Playing somewhere else: phones show a volume slider for it in the full-screen player.
  playerBar.classList.toggle('remote-target', target !== 'client');
  // iPhones and iPads ignore volume set by a web page; say so instead of a slider that snaps back.
  remote.volume.disabled = Boolean(s.volumeFixed);
  const volumeLabel = remote.volume.closest('.host-volume');
  volumeLabel.classList.toggle('fixed', Boolean(s.volumeFixed));
  const note = s.volumeFixed
    ? `Use the volume buttons on ${target === 'client' ? 'this device' : targetName()}`
    : '';
  volumeLabel.title = note;
  const noteEl = document.getElementById('volume-note');
  noteEl.textContent = note;
  noteEl.hidden = !note;
  remote.volume.hidden = Boolean(note);
}

// iPhones and iPads don't let a web page change the volume (audio.volume stays 1).
let elementVolumeFixed = null;
function volumeIsFixed() {
  if (elementVolumeFixed === null) {
    const before = audio.volume;
    audio.volume = before === 1 ? 0.5 : 1;
    elementVolumeFixed = audio.volume === before;
    audio.volume = before;
  }
  return elementVolumeFixed;
}

// Keep the player bar in step with this page's own player.
function renderLocalControls() {
  if (target === 'client') renderControls(localState());
}
for (const name of ['play', 'pause', 'playing', 'timeupdate', 'durationchange', 'loadedmetadata', 'emptied', 'volumechange']) {
  audio.addEventListener(name, renderLocalControls);
}

// The host's playback state arrives as 'host-state' events whenever it changes.
// Between events the position is worked out here, so the clock and slider move
// smoothly without asking the server.
function setHostState(state) {
  remote.hostState = state;
  remote.hostStateAt = performance.now();
}

// The host's state with the position brought up to now.
function hostStateNow() {
  const s = remote.hostState;
  if (!s?.playing || !s.track) return s;
  const position = s.position + (performance.now() - remote.hostStateAt) / 1000;
  return { ...s, position: s.track.duration ? Math.min(position, s.track.duration) : position };
}

// Fetch it once (when choosing the host, or after the connection comes back).
async function pollHost() {
  try {
    setHostState(await (await fetch('/api/host/state')).json());
    if (target === 'host') showRemoteState();
  } catch {
    // Server unreachable; events will catch up when it's back.
  }
}

// While the host is the target and playing, move the clock along locally.
function startHostClock() {
  if (remote.clockTimer) return;
  pollHost();
  remote.clockTimer = setInterval(() => {
    if (target === 'host' && remote.hostState?.playing) renderControls(hostStateNow());
  }, 500);
}

function stopHostClock() {
  clearInterval(remote.clockTimer);
  remote.clockTimer = null;
}

remote.toggle.addEventListener('click', () => {
  if (target !== 'client') return remoteCall(targetState()?.playing ? 'pause' : 'resume');
  if (!player.tracks.length) return;
  if (audio.paused) tryPlay(); else audio.pause();
});
remote.stop.addEventListener('click', () => {
  if (target === 'client') clientStop(); else remoteCall('stop');
});

// ---- Skipping songs (works for every Play on target) ----

// Where the current target is in its list of songs.
function queuePosition() {
  if (target === 'client') {
    return { hasTrack: player.index >= 0 && player.tracks.length > 0, index: player.index, length: player.tracks.length };
  }
  const s = targetState();
  return { hasTrack: Boolean(s?.track), index: s?.index ?? -1, length: s?.queueLength ?? 0 };
}

function updateSkipButtons() {
  const q = queuePosition();
  remote.prev.disabled = !q.hasTrack;
  remote.next.disabled = !q.hasTrack || q.index + 1 >= q.length;
}

function skip(direction) {
  if (direction > 0 && remote.next.disabled) return;
  if (direction < 0 && remote.prev.disabled) return;
  if (target === 'client') {
    if (direction > 0) clientNext(); else clientPrevious();
  } else {
    remoteCall(direction > 0 ? 'next' : 'previous');
  }
}

remote.prev.addEventListener('click', () => skip(-1));
remote.next.addEventListener('click', () => skip(1));

// Headphone buttons, keyboard media keys and the phone's lock screen.
if ('mediaSession' in navigator) {
  try {
    navigator.mediaSession.setActionHandler('previoustrack', () => skip(-1));
    navigator.mediaSession.setActionHandler('nexttrack', () => skip(1));
  } catch {
    // Not supported by this browser.
  }
}
remote.seek.addEventListener('input', () => {
  remote.seeking = true;
  remote.time.textContent = formatTime(Number(remote.seek.value)) || '0:00';
});
remote.seek.addEventListener('change', async () => {
  const position = Number(remote.seek.value);
  if (target === 'client') audio.currentTime = position;
  else await remoteCall('seek', { position });
  remote.seeking = false;
});
// This page's volume follows the slider as it moves; others get one request when it's let go.
remote.volume.addEventListener('input', () => {
  if (target === 'client') audio.volume = Number(remote.volume.value) / 100;
});
remote.volume.addEventListener('change', () => {
  if (target !== 'client') remoteCall('volume', { volume: Number(remote.volume.value) });
});

// The player bar's height changes with the screen; keep the page's last songs above it.
const playerBar = document.querySelector('footer.player');
new ResizeObserver(() => updatePlayerHeight()).observe(playerBar);


// ---- Device picker ("Play on") ----
// One button (in the header, the player bar and the full-screen player) shows where
// music plays. It opens a list of this device, the host and other open pages, each
// with what it's doing right now.

const DEVICE_ICONS = {
  phone: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M8 2.5h8A2.5 2.5 0 0 1 18.5 5v14a2.5 2.5 0 0 1-2.5 2.5H8A2.5 2.5 0 0 1 5.5 19V5A2.5 2.5 0 0 1 8 2.5Zm0 2a.5.5 0 0 0-.5.5v14a.5.5 0 0 0 .5.5h8a.5.5 0 0 0 .5-.5V5a.5.5 0 0 0-.5-.5Zm2.5 13h3a.75.75 0 0 1 0 1.5h-3a.75.75 0 0 1 0-1.5Z"/></svg>',
  tablet: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M6 2.5h12A2.5 2.5 0 0 1 20.5 5v14a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 19V5A2.5 2.5 0 0 1 6 2.5Zm0 2a.5.5 0 0 0-.5.5v14a.5.5 0 0 0 .5.5h12a.5.5 0 0 0 .5-.5V5a.5.5 0 0 0-.5-.5Zm4.5 13h3a.75.75 0 0 1 0 1.5h-3a.75.75 0 0 1 0-1.5Z"/></svg>',
  computer: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M4.5 4h15A2.5 2.5 0 0 1 22 6.5v9a2.5 2.5 0 0 1-2.5 2.5H13v1.5h2.5a1 1 0 0 1 0 2h-7a1 1 0 0 1 0-2H11V18H4.5A2.5 2.5 0 0 1 2 15.5v-9A2.5 2.5 0 0 1 4.5 4Zm0 2a.5.5 0 0 0-.5.5v9a.5.5 0 0 0 .5.5h15a.5.5 0 0 0 .5-.5v-9a.5.5 0 0 0-.5-.5Z"/></svg>',
  host: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M7 2.5h10A2.5 2.5 0 0 1 19.5 5v14a2.5 2.5 0 0 1-2.5 2.5H7A2.5 2.5 0 0 1 4.5 19V5A2.5 2.5 0 0 1 7 2.5Zm0 2a.5.5 0 0 0-.5.5v14a.5.5 0 0 0 .5.5h10a.5.5 0 0 0 .5-.5V5a.5.5 0 0 0-.5-.5ZM12 10a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm0-6.5a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5Z"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M20.3 6.3a1 1 0 0 1 0 1.4l-10 10a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.4l4.3 4.3 9.3-9.3a1 1 0 0 1 1.4 0Z"/></svg>',
};

const outputUi = {
  dialog: document.getElementById('output-dialog'),
  list: document.getElementById('output-list'),
  buttons: [...document.querySelectorAll('.output-btn')],
  anchor: null,
};

// What a device is doing, from a playback state.
function playbackSummary(s) {
  if (!s?.track) return 'Idle';
  const song = [s.track.title, s.track.artist].filter(Boolean).join(' — ');
  return s.playing ? `Playing: ${song}` : `Paused: ${song}`;
}

function hostDisplayName() {
  const name = remote.hostState?.name;
  return name ? `Host · ${name}` : 'Host computer';
}

function outputChoices() {
  const choices = [{
    value: 'client',
    kind: me.kind,
    name: me.name,
    detail: ['This device', playbackSummary(localState())],
  }, {
    value: 'host',
    kind: 'host',
    name: hostDisplayName(),
    detail: remote.hostAvailable
      ? ['Plays through its speakers', playbackSummary(remote.hostState)]
      : ['ffplay isn’t installed on the host'],
    disabled: !remote.hostAvailable,
  }];
  for (const [id, name] of devices) {
    if (id === me.id) continue;
    const state = deviceStates.get(id);
    const choice = { value: `device:${id}`, kind: deviceKinds.get(id) || 'computer', name, detail: [playbackSummary(state)] };
    if (state?.accepts === 'never') {
      choice.detail = ['Doesn’t allow other devices to play there'];
      choice.disabled = true;
    } else if (state?.accepts === 'ask') {
      choice.detail.push('Asks before playing');
    }
    choices.push(choice);
  }
  return choices;
}

function renderOutputList() {
  const items = outputChoices().map(c => {
    const li = el('li');
    const btn = el('button', 'output-row');
    btn.type = 'button';
    btn.disabled = Boolean(c.disabled);
    const selected = c.value === target;
    btn.setAttribute('aria-pressed', String(selected));
    const icon = el('span', 'output-icon');
    icon.innerHTML = DEVICE_ICONS[c.kind] ?? DEVICE_ICONS.computer;
    const text = el('span', 'output-text');
    text.append(el('span', 'output-row-name', c.name));
    for (const line of c.detail) {
      text.append(el('span', `output-row-detail${/^Playing:/.test(line) ? ' is-playing' : ''}`, line));
    }
    const check = el('span', 'output-check');
    if (selected) check.innerHTML = DEVICE_ICONS.check;
    btn.append(icon, text, check);
    btn.addEventListener('click', () => {
      outputUi.dialog.close();
      if (c.value !== target) setTarget(c.value);
    });
    li.append(btn);
    return li;
  });
  outputUi.list.replaceChildren(...items);
}

// The buttons say where music plays now.
function renderTargets() {
  const name = target === 'client' ? 'This device' : target === 'host' ? hostDisplayName() : targetName();
  for (const btn of outputUi.buttons) {
    const label = btn.querySelector('.output-name');
    if (label) label.textContent = name;
    btn.title = `Play on: ${name}`;
    btn.setAttribute('aria-label', `Play on: ${name}. Choose a device`);
    btn.classList.toggle('elsewhere', target !== 'client');
  }
  if (outputUi.dialog.open) renderOutputList();
}

// On phones the list slides up from the bottom; on computers it drops down from the button.
function placeOutputDialog() {
  const d = outputUi.dialog;
  const sheet = mobileQuery.matches;
  d.classList.toggle('sheet', sheet);
  if (sheet || !outputUi.anchor) {
    d.style.left = d.style.top = '';
    return;
  }
  const r = outputUi.anchor.getBoundingClientRect();
  const w = d.offsetWidth;
  const h = d.offsetHeight;
  const left = Math.min(Math.max(8, r.right - w), innerWidth - w - 8);
  let top = r.bottom + 6;
  if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 6);   // open upwards near the bottom
  d.style.left = `${left}px`;
  d.style.top = `${top}px`;
}

async function openOutputPicker(anchor) {
  outputUi.anchor = anchor;
  renderOutputList();
  outputUi.dialog.showModal();
  placeOutputDialog();
  playAnimation(outputUi.dialog, outputUi.dialog.classList.contains('sheet') ? 'sheet-in' : 'drop-in')
    .then(() => outputUi.dialog.classList.remove('sheet-in', 'drop-in'));
  // The host's state is only polled while it's the target; fetch it for the list.
  try {
    setHostState({ ...remote.hostState, ...await (await fetch('/api/host/state')).json() });
    if (outputUi.dialog.open) {
      renderOutputList();
      placeOutputDialog();
    }
    renderTargets();
  } catch {
    // Keep what we have.
  }
}

for (const btn of outputUi.buttons) btn.addEventListener('click', () => openOutputPicker(btn));
// A click on the dim area around the list closes it.
outputUi.dialog.addEventListener('click', event => {
  if (event.target === outputUi.dialog) outputUi.dialog.close();
});
window.addEventListener('resize', () => {
  if (outputUi.dialog.open) placeOutputDialog();
});

// ---- Full-screen player (phones) ----
// Picking a song on a phone opens the player full screen. ⌄ (or the phone's Back)
// shrinks it to the bar at the bottom; ⌃ on the bar opens it again.

const mobileQuery = matchMedia('(max-width: 600px), (pointer: coarse) and (max-width: 1000px)');
const fullPlayer = {
  collapse: document.getElementById('player-collapse'),
  from: document.getElementById('np-from'),
  title: document.getElementById('np-title'),
  fullscreen: document.getElementById('np-fullscreen'),
  backdrop: document.querySelector('.np-backdrop'),
  sub: document.getElementById('np-sub'),
  pending: false,   // open once the chosen song shows up in the player
  pushed: false,    // a history entry was added, so Back closes the player
};
history.scrollRestoration = 'manual';
// A reload while the full-screen player was open leaves its history entry behind.
if (history.state?.fullPlayer) history.replaceState(null, '');

function isFullPlayerOpen() {
  return playerBar.classList.contains('expanded');
}

function updatePlayerHeight() {
  document.documentElement.style.setProperty('--player-height', `${isFullPlayerOpen() ? 0 : playerBar.offsetHeight}px`);
}

// Safari on iPhone ignores overflow: hidden on the page, so the page under the
// full-screen player would still scroll and bounce (and the address bar would
// grow and shrink). Pinning the body in place stops that; its scroll position is
// put back when the player closes.
let lockedScrollY = 0;
function lockPageScroll(lock) {
  const body = document.body.style;
  if (lock) {
    lockedScrollY = window.scrollY;
    Object.assign(body, { position: 'fixed', top: `-${lockedScrollY}px`, left: '0', right: '0', width: '100%' });
  } else if (body.position === 'fixed') {
    Object.assign(body, { position: '', top: '', left: '', right: '', width: '' });
    window.scrollTo(0, lockedScrollY);
  }
}

// ---- Motion ----
// Panels slide in from the bottom and back down when they go away. With "reduce
// motion" turned on in the system settings they simply appear and disappear.

function motionAllowed() {
  return !matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Adds an animation class and resolves when that animation ends (or straight away
// when motion is reduced). The fallback timer covers an animation that never runs,
// e.g. in a hidden tab.
function playAnimation(el, className, maxMs = 600) {
  if (!motionAllowed()) return Promise.resolve();
  return new Promise(resolve => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      el.removeEventListener('animationend', onEnd);
      resolve();
    };
    const onEnd = event => { if (event.target === el) finish(); };
    el.classList.remove(className);
    void el.offsetWidth;   // restart if it was already running
    el.classList.add(className);
    el.addEventListener('animationend', onEnd);
    setTimeout(finish, maxMs);
  });
}

// The bar at the bottom slides up when a song is loaded and down when it ends.
let barWanted = false;
function setBarVisible(show) {
  barWanted = show;
  const bar = playerBar;
  if (show) {
    if (bar.classList.contains('bar-leaving')) bar.classList.remove('bar-leaving');
    if (bar.hidden) {
      bar.hidden = false;
      updatePlayerHeight();
      playAnimation(bar, 'bar-entering').then(() => bar.classList.remove('bar-entering'));
    }
    return;
  }
  if (bar.hidden || bar.classList.contains('bar-leaving')) return;
  if (isFullPlayerOpen()) {
    // Let the full-screen player slide away first, then hide the bar.
    setFullPlayer(false).then(() => { if (!barWanted) hideBarNow(); });
    return;
  }
  bar.classList.add('bar-leaving');
  playAnimation(bar, 'bar-leaving').then(() => {
    if (!barWanted && bar.classList.contains('bar-leaving')) hideBarNow();
  });
}

function hideBarNow() {
  playerBar.classList.remove('bar-leaving', 'bar-entering');
  playerBar.hidden = true;
  updatePlayerHeight();
}

// Opens or closes the full-screen player. Returns a promise that resolves once it
// has finished sliding away (or straight away when opening).
let fullPlayerClosing = null;
function setFullPlayer(open) {
  open = open && !playerBar.hidden;
  const closing = playerBar.classList.contains('fp-closing');
  const isOpen = isFullPlayerOpen() && !closing;
  if (isOpen === open) return fullPlayerClosing ?? Promise.resolve();

  if (open) {
    if (closing) {
      playerBar.classList.remove('fp-closing');   // changed our mind half way
    } else {
      playerBar.classList.add('expanded');
      document.documentElement.classList.add('full-player-open');
      lockPageScroll(true);
    }
    nowPlayingArt.tabIndex = -1;   // the cover is only a picture in full screen
    if (!fullPlayer.pushed) {
      history.pushState({ fullPlayer: true }, '');
      fullPlayer.pushed = true;
    }
    fullPlayer.collapse.focus({ preventScroll: true });
    updatePlayerHeight();
    playAnimation(playerBar, 'fp-opening').then(() => playerBar.classList.remove('fp-opening'));
    fullPlayerClosing = null;
    return Promise.resolve();
  }

  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  if (fullPlayer.pushed) {
    fullPlayer.pushed = false;
    if (history.state?.fullPlayer) history.back();
  }
  playerBar.classList.remove('fp-opening');
  playerBar.classList.add('fp-closing');
  fullPlayerClosing = playAnimation(playerBar, 'fp-closing').then(() => {
    if (!playerBar.classList.contains('fp-closing')) return;   // reopened meanwhile
    playerBar.classList.remove('fp-closing', 'expanded');
    document.documentElement.classList.remove('full-player-open');
    lockPageScroll(false);
    nowPlayingArt.tabIndex = 0;
    fullPlayerClosing = null;
    updatePlayerHeight();
    // The bar comes back up from the bottom.
    if (!playerBar.hidden && barWanted) {
      playAnimation(playerBar, 'bar-entering').then(() => playerBar.classList.remove('bar-entering'));
    }
  });
  return fullPlayerClosing;
}

// Called when a new song is picked from this page.
function openFullPlayerSoon() {
  if (mobileQuery.matches) fullPlayer.pending = true;
}

function applyMobileUi() {
  document.documentElement.classList.toggle('mobile-ui', mobileQuery.matches);
  // "Fill the screen" is for computers (phones are already edge to edge).
  fullPlayer.fullscreen.hidden = mobileQuery.matches || !document.fullscreenEnabled;
}
mobileQuery.addEventListener('change', applyMobileUi);
applyMobileUi();

window.addEventListener('popstate', () => {
  if (!isFullPlayerOpen()) return;
  fullPlayer.pushed = false;   // the entry is already gone
  setFullPlayer(false);
});
// Keyboard in the full-screen player: Space plays/pauses, ← → skip songs, Esc closes.
document.addEventListener('keydown', event => {
  if (!isFullPlayerOpen() || event.ctrlKey || event.metaKey || event.altKey) return;
  const tag = event.target.tagName;
  const onControl = tag === 'INPUT' || tag === 'BUTTON' || tag === 'TEXTAREA' || tag === 'SELECT';
  if (event.key === 'Escape') {
    if (!document.fullscreenElement) setFullPlayer(false);   // Esc leaves browser full screen first
  } else if (event.key === ' ' && !onControl) {
    event.preventDefault();
    if (!remote.toggle.disabled) remote.toggle.click();
  } else if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && tag !== 'INPUT') {
    event.preventDefault();
    skip(event.key === 'ArrowRight' ? 1 : -1);
  }
});

// ⛶ fills the whole monitor (hides the browser's tabs and address bar).
fullPlayer.fullscreen.addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else document.documentElement.requestFullscreen().catch(() => {});
});
document.addEventListener('fullscreenchange', () => {
  const on = Boolean(document.fullscreenElement);
  fullPlayer.fullscreen.innerHTML = on ? '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M9 4a1 1 0 0 1 1 1v3.5A1.5 1.5 0 0 1 8.5 10H5a1 1 0 0 1 0-2h3V5a1 1 0 0 1 1-1Zm6 0a1 1 0 0 1 1 1v3h3a1 1 0 0 1 0 2h-3.5A1.5 1.5 0 0 1 14 8.5V5a1 1 0 0 1 1-1ZM4 15a1 1 0 0 1 1-1h3.5a1.5 1.5 0 0 1 1.5 1.5V19a1 1 0 0 1-2 0v-3H5a1 1 0 0 1-1-1Zm10 .5a1.5 1.5 0 0 1 1.5-1.5H19a1 1 0 0 1 0 2h-3v3a1 1 0 0 1-2 0v-3.5Z"/></svg>' : '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9a1 1 0 0 1 0 2H6v3a1 1 0 0 1-2 0Zm11-5h3.5A1.5 1.5 0 0 1 20 5.5V9a1 1 0 0 1-2 0V6h-3a1 1 0 0 1 0-2ZM5 14a1 1 0 0 1 1 1v3h3a1 1 0 0 1 0 2H5.5A1.5 1.5 0 0 1 4 18.5V15a1 1 0 0 1 1-1Zm14 0a1 1 0 0 1 1 1v3.5a1.5 1.5 0 0 1-1.5 1.5H15a1 1 0 0 1 0-2h3v-3a1 1 0 0 1 1-1Z"/></svg>';
  const label = on ? 'Leave full screen' : 'Fill the screen';
  fullPlayer.fullscreen.title = label;
  fullPlayer.fullscreen.setAttribute('aria-label', label);
});
fullPlayer.collapse.addEventListener('click', () => setFullPlayer(false));
// "Playing from …" closes the full-screen player and shows the song in its list.
fullPlayer.from.addEventListener('click', async () => {
  await setFullPlayer(false);
  requestAnimationFrame(() => requestAnimationFrame(showPlayingSong));
});

// Song title, "artist · album" and where it's playing from, for the full-screen view.
function updateFullPlayerMeta() {
  const track = target === 'client' ? player.tracks[player.index] : targetState()?.track;
  const path = track?.path;
  fullPlayer.title.textContent = track?.title ?? '';
  fullPlayer.sub.textContent = [track?.artist, path && songsByPath.get(path)?.album].filter(Boolean).join(' · ');
  const { source } = activeRow();
  const name = source?.querySelector('.album-title')?.textContent;
  fullPlayer.from.textContent = name
    ? `Playing from ${source.classList.contains('playlist') ? 'playlist' : 'album'} · ${name} ›`
    : '';
  fullPlayer.from.hidden = !name;
  const src = path ? songsByPath.get(path)?.art : null;
  const backdrop = src ? `url("${src}")` : '';
  if (fullPlayer.backdrop.style.backgroundImage !== backdrop) fullPlayer.backdrop.style.backgroundImage = backdrop;
  coverAccent(src).then(rgb => {
    if (rgb) playerBar.style.setProperty('--accent-rgb', rgb.join(' '));
    else playerBar.style.removeProperty('--accent-rgb');
  });
}


// ---- Choosing where to play ----

// Moving playback off this page stops it here, and leaving the host stops the host.
// Leaving another device leaves it playing: someone may be listening there.
function setTarget(newTarget, { stopOther = true } = {}) {
  if (newTarget === 'host' && !remote.hostAvailable) return;
  const old = target;
  const changed = newTarget !== old;
  target = newTarget;

  if (isDeviceTarget(target)) {
    storageSet(localStorage, 'playTarget', 'device');
    storageSet(localStorage, 'playTargetName', devices.get(deviceIdOf(target)) || '');
  } else {
    storageSet(localStorage, 'playTarget', target);
  }

  if (target === 'host') startHostClock(); else stopHostClock();

  if (changed && stopOther) {
    if (old === 'client' && player.tracks.length) clientStop();
    if (old === 'host' && remote.hostState?.track) postJson('/api/host/stop').catch(() => {});
  }

  if (target === 'client') {
    const track = player.tracks[player.index];
    nowPlayingEl.textContent = track ? `${track.title} — ${track.artist}` : 'Nothing playing';
    document.title = track ? `${track.title} · Audio Central` : 'Audio Central';
    renderControls(localState());
  } else {
    showRemoteState();
  }
  renderTargets();
  updateButtons();
}


// Rename this device; other devices see the new name right away.
function renameDevice(name) {
  me.name = name;
  storageSet(localStorage, 'deviceName', me.name);
  postJson(`/api/devices/${me.id}/name`, { name: me.name }).catch(() => {});
}

// ---- Live connection to the server ----

function connectEvents() {
  const url = `/api/events?id=${encodeURIComponent(me.id)}&name=${encodeURIComponent(me.name)}&kind=${me.kind}`;
  const events = new EventSource(url);

  // (Re)connected: catch up on anything missed while the connection was down.
  events.addEventListener('hello', () => {
    reportState();
    pollHost();
    checkConverting();
  });
  events.addEventListener('host-state', e => {
    setHostState(JSON.parse(e.data));
    if (target === 'host') showRemoteState();
    if (outputUi.dialog.open) renderOutputList();
  });
  events.addEventListener('cache-status', e => {
    const { path, status } = JSON.parse(e.data);
    if (cache.status.has(path)) setStatus(path, status);
  });

  events.addEventListener('devices', e => {
    devices.clear();
    deviceKinds.clear();
    for (const d of JSON.parse(e.data)) {
      devices.set(d.id, d.name);
      deviceKinds.set(d.id, d.kind);
    }
    for (const id of deviceStates.keys()) if (!devices.has(id)) deviceStates.delete(id);

    // Reconnect to the device chosen last time, matched by name.
    if (pendingDeviceName) {
      const match = [...devices].find(([id, name]) => id !== me.id && name === pendingDeviceName);
      pendingDeviceName = null;
      if (match) {
        setTarget(`device:${match[0]}`, { stopOther: false });
        return;
      }
    }

    if (isDeviceTarget(target) && !devices.has(deviceIdOf(target))) {
      setTarget('client', { stopOther: false });
      nowPlayingEl.textContent = 'That device disconnected; playing on this device';
      return;
    }
    renderTargets();
    showRemoteState();
  });

  events.addEventListener('state', e => {
    const { id, state } = JSON.parse(e.data);
    if (id === me.id) return;
    deviceStates.set(id, state);
    if (target === `device:${id}`) showRemoteState();
    renderTargets();
  });

  events.addEventListener('command', e => handleCommand(JSON.parse(e.data)));

  // The music folder was changed (from any device): start over with the new library.
  events.addEventListener('library-changed', () => reloadLibrary());

  // A CD was ripped: show the new album without interrupting playback.
  events.addEventListener('library-updated', () => refreshLibrary());
  events.addEventListener('playlists-changed', () => loadPlaylists());

  events.addEventListener('cd', e => renderCd(JSON.parse(e.data)));
}

// ---- CD drive on the host ----

const cdUi = {
  panel: document.getElementById('cd-panel'),
  title: document.getElementById('cd-title'),
  detail: document.getElementById('cd-detail'),
  rip: document.getElementById('cd-rip'),
  lookup: document.getElementById('cd-lookup'),
  indicator: document.getElementById('cd-indicator'),
  indicatorText: document.getElementById('cd-indicator-text'),
  close: document.getElementById('cd-close'),
  clientOpen: false,   // on devices other than the host: panel opened from the indicator
  cancel: document.getElementById('cd-cancel'),
  eject: document.getElementById('cd-eject'),
  progress: document.getElementById('cd-progress'),
  tracks: document.getElementById('cd-tracks'),
  trackList: document.getElementById('cd-track-list'),
  state: null,
  discId: null,
};

// How far the rip is overall. Reading the disc is most of the work (about 85%);
// saving the tracks is quick.
function cdOverallPercent(rip) {
  if (!rip) return 0;
  return rip.phase === 'encoding'
    ? 85 + ((rip.track - 1) + rip.percent / 100) / rip.total * 15
    : rip.percent * 0.85;
}

// The host always shows the CD panel. Other devices show a small "Ripping" indicator
// while a rip is running, and open the panel only when it's clicked.
function renderCd(s) {
  // The CD panel sits above the carousel, so it changes how much room the covers have.
  requestAnimationFrame(() => { if (isCarouselLayout()) layoutAllCarousels(); });
  cdUi.state = s;
  const hasDrive = s.supported && s.status !== 'no-drive' && s.status !== 'unsupported';
  const ripping = s.status === 'ripping';

  cdUi.indicator.hidden = isHost || !ripping;
  cdUi.indicatorText.textContent = s.rip ? `Ripping · ${Math.floor(cdOverallPercent(s.rip))}%` : 'Ripping';
  cdUi.indicator.setAttribute('aria-expanded', String(cdUi.clientOpen));
  cdUi.close.hidden = isHost;

  cdUi.panel.hidden = !hasDrive || (!isHost && !cdUi.clientOpen);
  if (cdUi.panel.hidden) return;

  const disc = s.disc;
  const albumLine = disc
    ? `${disc.artist} — ${disc.album}${disc.year ? ` (${disc.year})` : ''}`
    : '';
  const formatLabel = s.formats[s.options.format];

  const titles = {
    empty: `No disc in drive ${s.drive}`,
    reading: 'Reading the disc…',
    'not-audio': 'Not an audio CD',
    ready: albumLine,
    ripping: albumLine,
    done: albumLine || 'Ripping finished',
    error: albumLine || 'CD problem',
  };
  cdUi.title.textContent = titles[s.status] ?? '';

  let detail = s.message;
  if (s.status === 'empty') {
    detail = s.options.autoRip
      ? `Insert an audio CD to rip it automatically to ${formatLabel}`
      : 'Insert an audio CD to rip it into your library';
  } else if (s.status === 'ready') {
    detail = `${disc.tracks.length} tracks · ${formatTime(disc.tracks.reduce((n, t) => n + t.duration, 0))}` +
      (disc.identified ? '' : ' · not found online, so tracks will be named “Track 01” and so on');
  } else if (s.status === 'ripping' && s.rip) {
    detail = s.rip.phase === 'encoding'
      ? `Saving track ${s.rip.track} of ${s.rip.total} as ${formatLabel} · ${s.rip.percent}%`
      : `Reading the disc · ${s.rip.percent}%`;
  }
  cdUi.detail.textContent = detail;
  cdUi.detail.classList.toggle('error', s.status === 'error');

  cdUi.lookup.hidden = s.status !== 'ready' || !disc || disc.identified;
  cdUi.rip.hidden = s.status !== 'ready';
  cdUi.rip.textContent = `Rip to ${formatLabel}`;
  cdUi.cancel.hidden = s.status !== 'ripping';
  cdUi.eject.hidden = !['ready', 'done', 'error', 'not-audio'].includes(s.status);

  cdUi.progress.hidden = s.status !== 'ripping' || !s.rip;
  if (s.rip) cdUi.progress.value = cdOverallPercent(s.rip);

  cdUi.tracks.hidden = !disc;
  if (disc && disc.discId !== cdUi.discId) {
    cdUi.discId = disc.discId;
    cdUi.trackList.replaceChildren(...disc.tracks.map(t => {
      const li = el('li');
      li.append(el('span', 'cd-track-title', t.title + (t.artist ? ` (${t.artist})` : '')));
      li.append(el('span', 'track-time', formatTime(t.duration)));
      return li;
    }));
  }
  if (!disc) cdUi.discId = null;
}

async function cdCall(action, body) {
  try {
    const result = await postJson(`/api/cd/${action}`, body);
    if (result.status) renderCd(result);
  } catch (err) {
    cdUi.detail.textContent = err.message;
    cdUi.detail.classList.add('error');
  }
}

cdUi.rip.addEventListener('click', () => cdCall('rip'));
cdUi.lookup.addEventListener('click', () => cdCall('lookup'));

function setCdPanelOpen(open) {
  cdUi.clientOpen = open;
  if (cdUi.state) renderCd(cdUi.state);
  if (open) cdUi.panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
cdUi.indicator.addEventListener('click', () => setCdPanelOpen(!cdUi.clientOpen));
cdUi.close.addEventListener('click', () => setCdPanelOpen(false));
cdUi.cancel.addEventListener('click', () => cdCall('cancel'));
cdUi.eject.addEventListener('click', () => cdCall('eject'));

// Whether this page is open on the host computer itself (decided by the server).
let isHost = false;

async function loadCd() {
  try {
    isHost = Boolean((await (await fetch('/api/settings')).json()).isHost);
    renderCd(await (await fetch('/api/cd')).json());
  } catch {
    // No CD support; the panel stays hidden.
  }
}

// ---- Settings ----

const settingsUi = {
  dialog: document.getElementById('settings-dialog'),
  form: document.getElementById('settings-form'),
  nameInput: document.getElementById('device-name-input'),
  input: document.getElementById('music-dir'),
  savedMusicDir: '',
  canEdit: false,
  browse: document.getElementById('browse-folders'),
  note: document.getElementById('settings-note'),
  browser: document.getElementById('folder-browser'),
  up: document.getElementById('folder-up'),
  current: document.getElementById('folder-current'),
  list: document.getElementById('folder-list'),
  choose: document.getElementById('folder-choose'),
  message: document.getElementById('settings-message'),
  save: document.getElementById('settings-save'),
  cancel: document.getElementById('settings-cancel'),
  browsePath: '',
  parentPath: null,
};

function settingsMessage(text, isError = false) {
  settingsUi.message.textContent = text;
  settingsUi.message.classList.toggle('error', isError);
}

async function openSettings() {
  settingsMessage('');
  settingsUi.browser.hidden = true;
  settingsUi.nameInput.value = me.name;
  showCdSettings(cdUi.state);
  showCacheSummary();
  for (const radio of document.querySelectorAll('input[name="remote-play"]')) {
    radio.checked = radio.value === me.remotePolicy;
  }
  document.getElementById('remote-fullscreen').checked = me.remoteFullScreen;
  settingsUi.dialog.showModal();
  try {
    const s = await (await fetch('/api/settings')).json();
    settingsUi.savedMusicDir = s.musicDir ?? '';
    settingsUi.canEdit = s.canEdit;
    settingsUi.input.value = s.musicDir ?? '';
    settingsUi.input.placeholder = s.canEdit ? '' : 'Set on the host computer';
    settingsUi.input.disabled = !s.canEdit;
    settingsUi.browse.disabled = !s.canEdit;
    settingsUi.note.textContent = s.canEdit
      ? 'Albums and songs are read from this folder and its subfolders.'
      : 'The music folder can only be changed on the host computer itself (open http://localhost:3000 there).';
  } catch (err) {
    settingsMessage(`Couldn't load settings: ${err.message}`, true);
  }
}

async function showFolder(folderPath) {
  try {
    const res = await fetch(`/api/folders?path=${encodeURIComponent(folderPath)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);

    settingsUi.browsePath = data.path;
    settingsUi.parentPath = data.parent;
    settingsUi.current.textContent = data.path || 'This computer';
    settingsUi.up.disabled = data.parent === null;
    settingsUi.choose.disabled = !data.path;

    const items = data.folders.map(f => {
      const li = el('li');
      const btn = el('button', 'folder-item');
      btn.innerHTML = '<svg class="folder-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h3.6a2 2 0 0 1 1.4.6L12 6h6.5A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z"/></svg>';
      btn.append(el('span', null, f.name));
      btn.type = 'button';
      btn.addEventListener('click', () => showFolder(f.path));
      li.append(btn);
      return li;
    });
    if (!items.length) items.push(el('li', 'folder-empty', 'No subfolders'));
    settingsUi.list.replaceChildren(...items);
    settingsMessage('');
  } catch (err) {
    settingsMessage(err.message, true);
  }
}

// ---- Short messages ----
// A note that appears above the player bar for a few seconds (instead of a pop-up box).

let toastTimer = null;
function showToast(text, { error = false, ms = 6000 } = {}) {
  const toast = document.getElementById('toast');
  toast.textContent = text;
  toast.classList.toggle('error', error);
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, ms);
}

// ---- Converted songs (the AAC cache on the host) ----

const cacheUi = {
  summary: document.getElementById('cache-summary'),
  clear: document.getElementById('cache-clear'),
  info: null,
};

// "Are you sure?" for anything that can't be undone. Resolves to true for OK.
// Cancel has the focus, so pressing Enter by accident does nothing.
const confirmUi = {
  dialog: document.getElementById('confirm-dialog'),
  title: document.getElementById('confirm-title'),
  text: document.getElementById('confirm-text'),
  ok: document.getElementById('confirm-ok'),
};

function confirmAction({ title, text, ok }) {
  confirmUi.title.textContent = title;
  confirmUi.text.textContent = text;
  confirmUi.ok.textContent = ok;
  confirmUi.dialog.returnValue = '';
  confirmUi.dialog.showModal();
  return new Promise(resolve => {
    confirmUi.dialog.addEventListener('close', () => resolve(confirmUi.dialog.returnValue === 'ok'), { once: true });
  });
}

function formatBytes(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.round(bytes / 1e3)} KB`;
}

function songCount(n) {
  return `${n} ${n === 1 ? 'song' : 'songs'}`;
}

async function showCacheSummary() {
  cacheUi.clear.disabled = true;
  try {
    const res = await fetch('/api/cache');
    const info = await res.json();
    if (!res.ok) throw new Error(info.error || res.statusText);
    cacheUi.info = info;
    cacheUi.summary.textContent = info.songs
      ? `${songCount(info.songs)} · ${formatBytes(info.bytes)}`
      : 'Nothing cached';
    cacheUi.clear.disabled = info.songs === 0;
  } catch (err) {
    cacheUi.summary.textContent = `Couldn't check: ${err.message}`;
  }
}

cacheUi.clear.addEventListener('click', async () => {
  const { songs, bytes } = cacheUi.info;
  const ok = await confirmAction({
    title: 'Clear converted songs?',
    text: `This deletes ${songCount(songs)} (${formatBytes(bytes)}) converted to AAC. ` +
      'Your original files are not touched. Songs are converted again the next time they play in a browser.',
    ok: 'Clear',
  });
  if (!ok) return;
  cacheUi.clear.disabled = true;
  cacheUi.summary.textContent = 'Clearing…';
  try {
    const result = await postJson('/api/cache/clear');
    settingsMessage(result.failed
      ? `Cleared ${songCount(result.removed)}. ${songCount(result.failed)} couldn't be deleted; try again later.`
      : `Cleared ${songCount(result.removed)} (${formatBytes(result.bytes)}).`, Boolean(result.failed));
  } catch (err) {
    settingsMessage(`Couldn't clear converted songs: ${err.message}`, true);
  }
  showCacheSummary();
});

document.getElementById('rescan-library').addEventListener('click', async event => {
  const btn = event.currentTarget;
  btn.disabled = true;
  settingsMessage('Rescanning…');
  try {
    const r = await postJson('/api/library/rescan');
    settingsMessage(`${r.changed ? 'Updated' : 'No changes'}: ${r.albums} albums, ${r.songs} songs.`);
  } catch (err) {
    settingsMessage(`Couldn't rescan: ${err.message}`, true);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('open-settings').addEventListener('click', openSettings);
settingsUi.cancel.addEventListener('click', () => settingsUi.dialog.close());
settingsUi.browse.addEventListener('click', () => {
  settingsUi.browser.hidden = !settingsUi.browser.hidden;
  if (!settingsUi.browser.hidden) showFolder(settingsUi.input.value);
});
settingsUi.up.addEventListener('click', () => showFolder(settingsUi.parentPath ?? ''));
settingsUi.choose.addEventListener('click', () => {
  settingsUi.input.value = settingsUi.browsePath;
  settingsUi.browser.hidden = true;
});

settingsUi.form.addEventListener('submit', async event => {
  event.preventDefault();
  const name = settingsUi.nameInput.value.trim().slice(0, 40);
  if (!name) {
    settingsMessage('Give this device a name', true);
    settingsUi.nameInput.focus();
    return;
  }
  const folderChanged = settingsUi.canEdit && settingsUi.input.value.trim() !== settingsUi.savedMusicDir;

  settingsUi.save.disabled = true;
  try {
    // Check the folder first, so a bad folder doesn't half-save the settings.
    let result = null;
    if (folderChanged) {
      settingsMessage('Checking folder…');
      result = await postJson('/api/settings', { musicDir: settingsUi.input.value });
    }
    if (name !== me.name) renameDevice(name);
    const policy = document.querySelector('input[name="remote-play"]:checked')?.value;
    if (policy && policy !== me.remotePolicy) {
      me.remotePolicy = policy;
      storageSet(localStorage, 'remotePlay', policy);
      reportState();   // other devices' pickers update
    }
    me.remoteFullScreen = document.getElementById('remote-fullscreen').checked;
    storageSet(localStorage, 'remoteFullScreen', me.remoteFullScreen ? 'on' : 'off');
    const cdOptions = readCdSettings();
    if (cdOptions) renderCd(await postJson('/api/cd/options', cdOptions));
    settingsUi.dialog.close();
    if (result?.songCount === 0) {
      showToast(`Saved, but no music files were found in ${result.musicDir}.`, { error: true });
    }
    // After a folder change, every open page (this one included) reloads its library.
  } catch (err) {
    settingsMessage(err.message, true);
  } finally {
    settingsUi.save.disabled = false;
  }
});

// CD ripping options in the settings dialog (shown when the host can rip CDs).
const cdSettingsUi = {
  group: document.getElementById('cd-settings'),
  formats: document.querySelectorAll('input[name="cd-format"]'),
  autoRip: document.getElementById('cd-autorip'),
  eject: document.getElementById('cd-eject-done'),
};

function showCdSettings(s) {
  cdSettingsUi.group.hidden = !s?.supported;
  if (!s?.supported) return;
  cdSettingsUi.formats.forEach(r => { r.checked = r.value === s.options.format; });
  cdSettingsUi.autoRip.checked = s.options.autoRip;
  cdSettingsUi.eject.checked = s.options.eject;
}

// The options to save, or null if nothing changed.
function readCdSettings() {
  const s = cdUi.state;
  if (!s?.supported) return null;
  const format = [...cdSettingsUi.formats].find(r => r.checked)?.value ?? s.options.format;
  const options = { format, autoRip: cdSettingsUi.autoRip.checked, eject: cdSettingsUi.eject.checked };
  const changed = Object.entries(options).some(([k, v]) => s.options[k] !== v);
  return changed ? options : null;
}

// Reload the album list but keep playing: re-point the player at the new rows.
async function refreshLibrary() {
  const playingPath = player.tracks[player.index]?.path;
  // Keep the album that's open open after it's drawn again.
  const openFolder = libraryEl.querySelector(':scope > details.album[open]')?.dataset.folder;
  cache.badges.clear();
  songsByPath.clear();
  await loadLibrary();
  if (openFolder !== undefined) {
    const again = [...libraryEl.querySelectorAll(':scope > details.album')].find(d => d.dataset.folder === openFolder);
    if (again) {
      setItemOpen(again, true, { animate: false });
      syncGridPanels();
    }
  }
  // Songs from a playlist are re-pointed when the playlists are drawn again.
  const entry = !player.playlistId && playingPath && songsByPath.get(playingPath);
  if (entry) {
    player.tracks = entry.tracks;
    player.rows = entry.rows;
    player.index = entry.index;
  }
  updateButtons();
}

// Start over with the library from the new music folder.
function reloadLibrary() {
  clientStop();
  cache.status.clear();
  cache.badges.clear();
  songsByPath.clear();
  summaryEl.className = '';
  summaryEl.textContent = 'Loading library…';
  summaryEl.hidden = false;
  libraryEl.replaceChildren();
  if (target === 'host') pollHost();
  loadLibrary();
}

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
  const { row, source } = activeRow();
  if (!source) return;
  setTab(source.closest('#playlists') ? 'playlists' : 'albums');
  openOnly(source, { animate: false });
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
nowPlayingArt.addEventListener('click', jumpToPlayingSong);

// The cover and title on the bottom bar open the full-screen player, which has
// "Playing from … ›" to get back to the song. In the full-screen player they are
// just for looking at.
function jumpToPlayingSong() {
  if (!isFullPlayerOpen()) setFullPlayer(true);
}

// The song title does the same, while a song is loaded.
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
  const track = target === 'client' ? player.tracks[player.index] : targetState()?.track;
  const canJump = Boolean(track);
  const label = 'Open the full-screen player';
  nowPlayingArt.title = label;
  nowPlayingArt.setAttribute('aria-label', label);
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
  actions.append(playAllButton(album.album, () => playAll(album.tracks, rows)));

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
  const addAlbum = el('button', 'section-btn', '+ Add album to playlist');
  addAlbum.type = 'button';
  addAlbum.addEventListener('click', () => {
    openAddDialog(album.tracks.map(t => trackSnapshot(t, album.album)), `${album.album} — ${album.artist}`);
  });
  tools.append(addAlbum);
  details.append(tools);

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
    }
    li.append(el('span', 'track-time', formatTime(track.duration)));
    li.append(addToPlaylistButton(track, album.album));
    list.append(li);
    rows.push(li);
    songsByPath.set(track.path, { tracks: album.tracks, rows, index, art: album.art, album: album.album });
  });
  return details;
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
    libraryEl.replaceChildren(...data.albums.map(renderAlbum));

    for (const track of data.albums.flatMap(a => a.tracks)) {
      if (track.transcode) setStatus(track.path, track.cacheStatus || 'needed');
    }
    if (playlistState.loaded) renderPlaylists();
    syncGridPanels();
    updateButtons();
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

// ---- Playlists ----
// Kept on the host in cache/playlist. Songs are found in the library by path, so a
// playlist plays the same files (and uses the same AAC cache) as the albums.

const playlistsEl = document.getElementById('playlists');
const playlistState = {
  lists: [],            // playlists from the server
  views: new Map(),     // id -> { tracks, rows } as drawn on this page
  open: new Set(),      // ids of playlists the listener has opened
  loaded: false,
};

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// The library's copy of a song (with its play URL), or null if it isn't there.
function libraryTrack(path) {
  const entry = songsByPath.get(path);
  return entry ? entry.tracks[entry.index] : null;
}

// What a playlist stores about a song: enough to show it even if the file goes missing.
function trackSnapshot(track, albumName) {
  return { path: track.path, title: track.title, artist: track.artist, album: albumName ?? songsByPath.get(track.path)?.album ?? '' };
}

async function loadPlaylists() {
  try {
    playlistState.lists = (await api('GET', '/api/playlists')).playlists;
    playlistState.loaded = true;
  } catch (err) {
    playlistsEl.replaceChildren(el('p', 'section-empty error', `Couldn't load playlists: ${err.message}`));
    return;
  }
  renderPlaylists();
  if (addUi.dialog.open) renderAddList();
}

function renderPlaylists() {
  playlistState.views.clear();
  setTabCount('playlists', playlistState.lists.length);
  if (playlistState.lists.length) {
    playlistsEl.replaceChildren(...playlistState.lists.map(renderPlaylist));
  } else {
    playlistsEl.replaceChildren(el('p', 'section-empty', 'No playlists yet. Create one, then use + next to any song to add it.'));
  }
  // Keep playing from the redrawn playlist, so highlighting and skipping still work.
  const view = player.playlistId && playlistState.views.get(player.playlistId);
  const playingPath = player.tracks[player.index]?.path;
  const index = view ? view.tracks.findIndex(t => t.path === playingPath) : -1;
  if (index >= 0) {
    player.tracks = view.tracks;
    player.rows = view.rows;
    player.index = index;
  }
  syncGridPanels();
  updateButtons();
}

function renderPlaylist(list) {
  const details = el('details', 'album playlist');
  details.open = playlistState.open.has(list.id);
  details.addEventListener('toggle', () => {
    if (details.open) playlistState.open.add(list.id); else playlistState.open.delete(list.id);
  });

  // Songs still in the library can play; missing ones are shown but skipped.
  const entries = list.tracks.map(saved => ({ saved, track: libraryTrack(saved.path) }));
  const tracks = entries.filter(e => e.track).map(e => e.track);
  const rows = [];
  playlistState.views.set(list.id, { tracks, rows, details });

  const summary = el('summary');
  const art = tracks.length ? songsByPath.get(tracks[0].path)?.art : null;
  if (art) details.dataset.art = art;
  summary.append(coverImage(art, 'album-cover'));
  const heading = el('div', 'album-heading');
  heading.append(el('div', 'album-title', list.name));
  const total = tracks.reduce((n, t) => n + (t.duration || 0), 0);
  const missing = entries.length - tracks.length;
  const meta = [songCount(list.tracks.length), formatTime(total), missing && `${missing} missing`].filter(Boolean).join(' · ');
  const metaRow = el('div', 'album-meta');
  metaRow.append(el('span', null, meta));
  heading.append(metaRow);
  summary.append(heading);

  const actions = el('div', 'album-actions');
  const playAllBtn = playAllButton(list.name, () => playAll(tracks, rows, list.id));
  playAllBtn.disabled = !tracks.length;
  actions.append(playAllBtn);
  summary.append(actions);
  details.append(summary);

  if (entries.length) {
    const ol = el('ol', 'tracks');
    entries.forEach(({ saved, track }, position) => {
      const li = el('li');
      if (track) {
        const index = rows.length;
        const btn = el('button', 'play-btn', '▶');
        btn.type = 'button';
        btn.dataset.title = track.title;
        btn.setAttribute('aria-label', `Play ${track.title}`);
        btn.addEventListener('click', () => onPlayClick(tracks, rows, index, list.id));
        li.append(btn);
        rows.push(li);
      } else {
        li.classList.add('missing');
        li.title = 'This song is no longer in the music folder';
        li.append(el('span', 'play-btn placeholder', '–'));
      }
      li.append(el('span', 'track-no', position + 1));
      const title = el('span', 'track-title', saved.title || saved.path);
      const sub = [saved.artist, saved.album].filter(Boolean).join(' · ');
      if (sub) title.append(el('span', 'track-sub', sub));
      li.append(title);
      li.append(el('span', 'track-time', formatTime(track?.duration)));
      const remove = el('button', 'row-btn remove-btn', '✕');
      remove.type = 'button';
      remove.title = 'Remove from playlist';
      remove.setAttribute('aria-label', `Remove ${saved.title} from ${list.name}`);
      remove.addEventListener('click', () => removeFromPlaylist(list, position));
      li.append(remove);
      ol.append(li);
    });
    details.append(ol);
  } else {
    details.append(el('p', 'playlist-empty', 'No songs yet. Use + next to any song in an album to add it.'));
  }

  const tools = el('div', 'playlist-tools');
  const rename = el('button', 'section-btn', 'Rename');
  rename.type = 'button';
  rename.addEventListener('click', () => renamePlaylist(list));
  const del = el('button', 'section-btn danger', 'Delete playlist');
  del.type = 'button';
  del.addEventListener('click', () => deletePlaylist(list));
  tools.append(rename, del);
  details.append(tools);
  return details;
}

async function removeFromPlaylist(list, position) {
  const tracks = list.tracks.filter((_, i) => i !== position);
  try {
    await api('PATCH', `/api/playlists/${list.id}`, { tracks });
    await loadPlaylists();
  } catch (err) {
    showToast(`Couldn't remove the song: ${err.message}`, { error: true });
  }
}

async function deletePlaylist(list) {
  const ok = await confirmAction({
    title: 'Delete playlist?',
    text: `“${list.name}” will be deleted. The ${songCount(list.tracks.length)} in it stay in your library.`,
    ok: 'Delete',
  });
  if (!ok) return;
  try {
    await api('DELETE', `/api/playlists/${list.id}`);
    playlistState.open.delete(list.id);
    if (player.playlistId === list.id) player.playlistId = null;
    await loadPlaylists();
  } catch (err) {
    showToast(`Couldn't delete the playlist: ${err.message}`, { error: true });
  }
}

// ---- Naming a playlist (new or rename) ----

const nameUi = {
  dialog: document.getElementById('name-dialog'),
  form: document.getElementById('name-form'),
  title: document.getElementById('name-title'),
  input: document.getElementById('name-input'),
  message: document.getElementById('name-message'),
  save: document.getElementById('name-save'),
  cancel: document.getElementById('name-cancel'),
  onSave: null,
};

// Shows the name dialog. onSave(name) does the work; if it throws, the error is
// shown and the dialog stays open so the name can be fixed.
function askName({ title, value = '', save, onSave }) {
  nameUi.title.textContent = title;
  nameUi.save.textContent = save;
  nameUi.input.value = value;
  nameUi.message.textContent = '';
  nameUi.message.classList.remove('error');
  nameUi.onSave = onSave;
  nameUi.dialog.showModal();
  nameUi.input.select();
}

nameUi.form.addEventListener('submit', async event => {
  event.preventDefault();
  const name = nameUi.input.value.trim();
  if (!name) return;
  nameUi.save.disabled = true;
  try {
    await nameUi.onSave(name);
    nameUi.dialog.close();
  } catch (err) {
    nameUi.message.textContent = err.message;
    nameUi.message.classList.add('error');
  } finally {
    nameUi.save.disabled = false;
  }
});
nameUi.cancel.addEventListener('click', () => nameUi.dialog.close());

function newPlaylist(tracks = []) {
  return new Promise(resolve => {
    askName({
      title: 'New playlist',
      save: 'Create',
      onSave: async name => {
        const playlist = await api('POST', '/api/playlists', { name, tracks });
        for (const d of openItems()) setItemOpen(d, false, { animate: false });
        playlistState.open = new Set([playlist.id]);
        await loadPlaylists();
        resolve(playlist);
      },
    });
    nameUi.dialog.addEventListener('close', () => resolve(null), { once: true });
  });
}

function renamePlaylist(list) {
  askName({
    title: 'Rename playlist',
    value: list.name,
    save: 'Rename',
    onSave: async name => {
      await api('PATCH', `/api/playlists/${list.id}`, { name });
      await loadPlaylists();
    },
  });
}

document.getElementById('new-playlist').addEventListener('click', () => newPlaylist());

// ---- Adding a song to a playlist ----

const addUi = {
  dialog: document.getElementById('add-dialog'),
  song: document.getElementById('add-song'),
  list: document.getElementById('add-list'),
  message: document.getElementById('add-message'),
  newBtn: document.getElementById('add-new'),
  done: document.getElementById('add-done'),
  tracks: [],
  added: new Map(),   // playlist id -> paths added while this box is open (can be undone)
};

function addToPlaylistButton(track, albumName) {
  const btn = el('button', 'row-btn add-btn', '+');
  btn.type = 'button';
  btn.title = 'Add to a playlist';
  btn.setAttribute('aria-label', `Add ${track.title} to a playlist`);
  btn.addEventListener('click', () => {
    openAddDialog([trackSnapshot(track, albumName)], [track.title, track.artist].filter(Boolean).join(' — '));
  });
  return btn;
}

// tracks: the songs to add (one song, or a whole album). label says what they are.
// The closing button says Cancel until something has been added, then Done.
function setAddDone(added) {
  addUi.done.textContent = added ? 'Done' : 'Cancel';
  addUi.done.classList.toggle('primary', added);
}

function openAddDialog(tracks, label) {
  addUi.tracks = tracks;
  addUi.song.textContent = tracks.length > 1 ? `${label} (${songCount(tracks.length)})` : label;
  addUi.added = new Map();
  addUi.message.textContent = '';
  addUi.message.classList.remove('error');
  setAddDone(false);
  renderAddList();
  addUi.dialog.showModal();
}

// One button per playlist; ones that already have the song say so.
function renderAddList() {
  const items = playlistState.lists.map(list => {
    const inList = new Set(list.tracks.map(t => t.path));
    const already = addUi.tracks.filter(t => inList.has(t.path)).length;
    const has = already === addUi.tracks.length;
    // Added while this box is open: tapping again takes those songs back out.
    const undoable = addUi.added.get(list.id)?.length > 0;
    let meta = songCount(list.tracks.length);
    if (undoable) meta = '✓ Added · tap to undo';
    else if (has) meta = addUi.tracks.length > 1 ? '✓ All added' : '✓ Added';
    else if (already) meta = `${already} of ${addUi.tracks.length} already in it`;
    const li = el('li');
    const btn = el('button', `add-choice${has || undoable ? ' added' : ''}${undoable ? ' undoable' : ''}`);
    btn.type = 'button';
    btn.disabled = has && !undoable;
    btn.append(el('span', 'add-choice-name', list.name));
    btn.append(el('span', 'add-choice-meta', meta));
    btn.addEventListener('click', () => (undoable ? undoAdd(list) : addTo(list)));
    li.append(btn);
    return li;
  });
  if (!items.length) items.push(el('li', 'section-empty', 'No playlists yet.'));
  addUi.list.replaceChildren(...items);
}

async function addTo(list) {
  try {
    const { added, addedPaths } = await api('POST', `/api/playlists/${list.id}/tracks`, { tracks: addUi.tracks });
    if (addedPaths?.length) addUi.added.set(list.id, addedPaths);
    addUi.message.textContent = addUi.tracks.length > 1
      ? `Added ${songCount(added)} to ${list.name}.`
      : `Added to ${list.name}.`;
    setAddDone(true);
    addUi.message.classList.remove('error');
    await loadPlaylists();
  } catch (err) {
    addUi.message.textContent = `Couldn't add it: ${err.message}`;
    addUi.message.classList.add('error');
  }
}

// Take back out the songs this box just added to a playlist. Songs that were
// already in the playlist before are left alone.
async function undoAdd(list) {
  const paths = new Set(addUi.added.get(list.id) ?? []);
  const current = playlistState.lists.find(l => l.id === list.id) ?? list;
  try {
    await api('PATCH', `/api/playlists/${list.id}`, { tracks: current.tracks.filter(t => !paths.has(t.path)) });
    addUi.added.delete(list.id);
    addUi.message.textContent = `Removed from ${list.name}.`;
    addUi.message.classList.remove('error');
    setAddDone(addUi.added.size > 0);
    await loadPlaylists();
  } catch (err) {
    addUi.message.textContent = `Couldn't undo: ${err.message}`;
    addUi.message.classList.add('error');
  }
}

addUi.newBtn.addEventListener('click', async () => {
  const playlist = await newPlaylist(addUi.tracks);
  if (playlist) {
    addUi.added.set(playlist.id, playlist.tracks.map(t => t.path));
    renderAddList();
    setAddDone(true);
    addUi.message.textContent = `Added to ${playlist.name}.`;
    addUi.message.classList.remove('error');
  }
});


// ---- Opening albums and playlists ----
// Only one album or playlist is open at a time. Opening grows it smoothly and fades
// its songs in; closing shrinks it back. With reduced motion it just opens or closes.

function openItems() {
  return [...document.querySelectorAll('details.album[open]')];
}

function finishItemAnimation(details) {
  if (!details._anim) return;
  details._anim.cancel();
  details._anim = null;
}

function setItemOpen(details, open, { animate = motionAllowed() } = {}) {
  if (isGridLayout()) {
    if (open) gridOpenItem(details, animate);
    else gridCloseItem(details, animate);
    return;
  }
  finishItemAnimation(details);
  const wasClosing = details.classList.contains('closing');
  if (!animate) {
    details.classList.remove('closing', 'opening');
    details.open = open;
    return;
  }
  if (details.open === open && !wasClosing) return;

  const grid = document.documentElement.classList.contains('layout-grid');
  const cover = details.querySelector('.album-cover');
  const startHeight = details.getBoundingClientRect().height;
  const startCover = cover?.getBoundingClientRect();

  // Measure where it ends up, with the cover already at its final size.
  details.classList.add('measuring');
  details.classList.remove('opening', 'closing');
  if (open) details.open = true;
  else details.classList.add('closing');
  const border = details.offsetHeight - details.clientHeight;
  const endHeight = open
    ? details.getBoundingClientRect().height
    : details.querySelector('summary').getBoundingClientRect().height + border;

  // Put the cover back at its starting size, then let it glide to the new one
  // while the album grows or shrinks.
  if (cover && startCover) {
    cover.style.width = `${startCover.width}px`;
    cover.style.height = `${startCover.height}px`;
  }
  void details.offsetWidth;
  details.classList.remove('measuring');
  details.classList.add(open ? 'opening' : 'closing');
  void details.offsetWidth;
  if (cover) {
    cover.style.width = '';
    cover.style.height = '';
  }

  const anim = details.animate(
    { height: [`${startHeight}px`, `${endHeight}px`] },
    open
      ? { duration: 320, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
      : { duration: 240, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
  );
  details._anim = anim;
  anim.onfinish = () => {
    details._anim = null;
    details.classList.remove('opening', 'closing');
    if (!open) {
      details.open = false;
      // In the grid it turns back into a tile; let that appear gently.
      if (grid) details.animate({ opacity: [0, 1] }, { duration: 200, easing: 'ease-out' });
    }
  };
}

// Open one album or playlist and close any other.
function openOnly(details, options) {
  if (isGridLayout()) {
    setItemOpen(details, true, options);   // closes or swaps the other one itself
    return;
  }
  for (const other of openItems()) {
    if (other !== details) setItemOpen(other, false, options);
  }
  setItemOpen(details, true, options);
}

// Clicking (or Enter / Space on) an album's heading. Buttons inside the heading
// (play, add) stop the click themselves, so they never get here.
document.addEventListener('click', event => {
  const summary = event.target.closest('details.album > summary');
  if (!summary) return;
  event.preventDefault();   // we open and close it ourselves, with animation
  const details = summary.parentElement;
  if (isCarouselLayout()) {
    const container = details.parentElement;
    if (container._dragged) return;   // the end of a drag, not a click
    if (!details.classList.contains('is-center')) {
      focusCarouselOn(details);
      return;
    }
  }
  const isOpen = details.open && !details.classList.contains('closing');
  if (isOpen) setItemOpen(details, false);
  else openOnly(details);
});


// ---- Carousel layout ----
// Albums (and playlists) in a row across the screen: the middle one large and facing
// you, the others turned away to the sides. Move with the ‹ › buttons, the arrow keys,
// a sideways swipe or Shift + mouse wheel, by dragging, or by clicking a side cover.

function carouselContainers() {
  return [libraryEl, document.getElementById('playlists')];
}

function carouselCards(container) {
  return [...container.querySelectorAll(':scope > details.album')];
}

function focusCarouselOn(details) {
  const container = details.parentElement;
  const index = carouselCards(container).indexOf(details);
  if (index >= 0) setCarouselFocus(container, index);
}

function setCarouselFocus(container, index) {
  const count = carouselCards(container).length;
  container._focus = Math.max(0, Math.min(index, count - 1));
  layoutCarousel(container);
}

function moveCarousel(container, steps) {
  if (container.classList.contains('carousel-up')) return;
  setCarouselFocus(container, (container._focus ?? 0) + steps);
}

function layoutAllCarousels() {
  for (const container of carouselContainers()) layoutCarousel(container);
}

function layoutCarousel(container) {
  const cards = carouselCards(container);
  if (!isCarouselLayout()) {
    for (const card of cards) {
      for (const prop of ['--x', '--rot', '--scale', '--depth']) card.style.removeProperty(prop);
      card.style.zIndex = '';
      card.classList.remove('is-center', 'is-far');
    }
    container._nav?.prev.remove();
    container._nav?.next.remove();
    container.removeAttribute('tabindex');
    container.style.removeProperty('--card');
    return;
  }
  if (!cards.length) {   // e.g. no playlists yet: just the message, no buttons
    container._nav?.prev.remove();
    container._nav?.next.remove();
    return;
  }
  ensureCarouselControls(container);
  sizeCarousel(container);
  if (container._focus === undefined) {
    // Start on what's playing, if it's in this carousel.
    const playing = cards.findIndex(card => card.classList.contains('now-playing'));
    container._focus = Math.max(0, playing);
  }
  container._focus = Math.max(0, Math.min(container._focus, cards.length - 1));
  const focus = container._focus;
  const width = cards[0]?.offsetWidth || 220;
  cards.forEach((card, i) => {
    const d = i - focus;
    const distance = Math.abs(d);
    const side = Math.sign(d);
    const x = d === 0 ? 0 : side * (width * 0.7 + (distance - 1) * width * 0.34);
    card.style.setProperty('--x', `${x}px`);
    card.style.setProperty('--rot', `${d === 0 ? 0 : -side * 50}deg`);
    card.style.setProperty('--scale', d === 0 ? '1' : '0.82');
    card.style.setProperty('--depth', d === 0 ? '0px' : `${-80 - distance * 10}px`);
    card.style.zIndex = String(100 - distance);
    card.classList.toggle('is-center', d === 0);
    card.classList.toggle('is-far', distance > 5);
  });
  container._nav.prev.disabled = focus <= 0;
  container._nav.next.disabled = focus >= cards.length - 1;
}

// On computers the covers are as big as the window allows: the height left between
// the top of the carousel and the player bar (with room for the title underneath),
// but no wider than about a third of the window so the neighbours stay in view.
function sizeCarousel(container) {
  if (mobileQuery.matches || container.classList.contains('carousel-up')) {
    if (mobileQuery.matches) container.style.removeProperty('--card');
    return;
  }
  const top = container.getBoundingClientRect().top + window.scrollY;
  const textSpace = 100;     // title, details and the gap above them
  const playerSpace = 80;    // the player bar, whether or not it's showing yet
  const fromHeight = window.innerHeight - top - textSpace - playerSpace;
  const fromWidth = Math.min(window.innerWidth * 0.34, 600);
  const size = Math.round(Math.max(220, Math.min(fromHeight, fromWidth)));
  container.style.setProperty('--card', `${size}px`);
}

function ensureCarouselControls(container) {
  if (!container._nav) {
    const make = (cls, label, icon) => {
      const btn = el('button', `carousel-nav ${cls}`);
      btn.type = 'button';
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.innerHTML = icon;
      return btn;
    };
    const chevron = d => `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
    const prev = make('prev', 'Previous', chevron('M15.2 5.3a1.2 1.2 0 0 1 0 1.7l-5 5 5 5a1.2 1.2 0 1 1-1.7 1.7l-5.85-5.85a1.2 1.2 0 0 1 0-1.7L13.5 5.3a1.2 1.2 0 0 1 1.7 0Z'));
    const next = make('next', 'Next', chevron('M8.8 18.7a1.2 1.2 0 0 1 0-1.7l5-5-5-5a1.2 1.2 0 1 1 1.7-1.7l5.85 5.85a1.2 1.2 0 0 1 0 1.7L10.5 18.7a1.2 1.2 0 0 1-1.7 0Z'));
    prev.addEventListener('click', () => moveCarousel(container, -1));
    next.addEventListener('click', () => moveCarousel(container, 1));
    container._nav = { prev, next };
    wireCarouselGestures(container);
  }
  // Drawing the albums again replaces the container's contents; put the buttons back.
  if (!container._nav.prev.isConnected) container.append(container._nav.prev, container._nav.next);
  container.tabIndex = 0;
}

function wireCarouselGestures(container) {
  // Keys: ← → move, Enter opens the middle one.
  container.addEventListener('keydown', event => {
    if (!isCarouselLayout() || event.target !== container) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      moveCarousel(container, event.key === 'ArrowRight' ? 1 : -1);
    } else if (event.key === 'Enter') {
      const center = container.querySelector(':scope > details.album.is-center');
      if (center) openOnly(center);
    }
  });

  // Sideways scrolling (trackpads) or Shift + mouse wheel.
  let wheel = 0;
  let wheelTimer = null;
  container.addEventListener('wheel', event => {
    if (!isCarouselLayout()) return;
    const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    if (!sideways && !event.shiftKey) return;   // ordinary scrolling still scrolls the page
    event.preventDefault();
    wheel += sideways ? event.deltaX : event.deltaY;
    if (Math.abs(wheel) >= 60) {
      moveCarousel(container, Math.sign(wheel));
      wheel = 0;
    }
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => { wheel = 0; }, 200);
  }, { passive: false });

  // Dragging with the mouse or a finger.
  let start = null;
  container.addEventListener('pointerdown', event => {
    if (!isCarouselLayout() || event.button !== 0 || event.target.closest('button')) return;
    start = { x: event.clientX, focus: container._focus ?? 0 };
    container._dragged = false;
  });
  container.addEventListener('pointermove', event => {
    if (!start) return;
    const width = carouselCards(container)[0]?.offsetWidth || 220;
    const dx = event.clientX - start.x;
    if (Math.abs(dx) > 12) container._dragged = true;
    const steps = Math.round(-dx / (width * 0.45));
    if (container._dragged && start.focus + steps !== container._focus) setCarouselFocus(container, start.focus + steps);
  });
  const end = () => {
    start = null;
    // Let the click that ends a drag see the flag, then clear it.
    setTimeout(() => { container._dragged = false; }, 0);
  };
  container.addEventListener('pointerup', end);
  container.addEventListener('pointercancel', end);
  container.addEventListener('pointerleave', () => { if (start) end(); });
}

// ---- Albums / Playlists tabs ----
// One section at a time. Each device remembers the tab it was on.

const tabButtons = [...document.querySelectorAll('.section-tabs [role="tab"]')];
const tabSections = {
  albums: document.getElementById('albums-section'),
  playlists: document.getElementById('playlists-section'),
};
let currentTab = storageGet(localStorage, 'tab') === 'playlists' ? 'playlists' : 'albums';

function setTab(tab) {
  if (!tabSections[tab]) return;
  currentTab = tab;
  for (const [name, section] of Object.entries(tabSections)) section.hidden = name !== tab;
  for (const btn of tabButtons) {
    const selected = btn.dataset.tab === tab;
    btn.setAttribute('aria-selected', String(selected));
    btn.tabIndex = selected ? 0 : -1;
  }
  storageSet(localStorage, 'tab', tab);
  // Carousel cards are measured, which only works once their tab is showing.
  if (isCarouselLayout()) layoutAllCarousels();
}

function setTabCount(tab, count, title = '') {
  const label = document.getElementById(`${tab}-count`);
  label.textContent = String(count);
  label.closest('button').title = title;
}

for (const btn of tabButtons) {
  btn.addEventListener('click', () => setTab(btn.dataset.tab));
  // Arrow keys move between tabs, like other tab bars.
  btn.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next = tabButtons[(tabButtons.indexOf(btn) + (event.key === 'ArrowRight' ? 1 : -1) + tabButtons.length) % tabButtons.length];
    setTab(next.dataset.tab);
    next.focus();
  });
}
setTab(currentTab);

// ---- Layout: list or grid of tiles ----
// Each device remembers its choice. In the grid, an album or playlist that is opened
// spans the full width to show its songs.

const layoutButtons = [...document.querySelectorAll('#layout-switch button')];

// The carousel needs a wide screen held sideways (computers, or a phone or tablet
// turned on its side). Elsewhere a device that chose it shows the grid instead.
const carouselQuery = matchMedia('(orientation: landscape) and (min-width: 600px)');
let preferredLayout = ['grid', 'carousel'].includes(storageGet(localStorage, 'layout'))
  ? storageGet(localStorage, 'layout') : 'list';

function effectiveLayout() {
  return preferredLayout === 'carousel' && !carouselQuery.matches ? 'grid' : preferredLayout;
}

function applyLayout() {
  const layout = effectiveLayout();
  const html = document.documentElement.classList;
  const before = html.contains('layout-carousel') ? 'carousel' : html.contains('layout-grid') ? 'grid' : 'list';
  if (before !== layout) {
    // Songs go back into their album before the layout changes, then out again.
    for (const details of document.querySelectorAll('details.album')) {
      if (details._panel) detachPanel(details);
    }
  }
  html.toggle('layout-grid', layout === 'grid');
  html.toggle('layout-carousel', layout === 'carousel');
  for (const btn of layoutButtons) {
    if (btn.dataset.layout === 'carousel') btn.hidden = !carouselQuery.matches;
    btn.setAttribute('aria-pressed', String(btn.dataset.layout === layout));
  }
  syncGridPanels();
}

function setLayout(layout) {
  preferredLayout = layout;
  storageSet(localStorage, 'layout', layout);
  applyLayout();
}

for (const btn of layoutButtons) btn.addEventListener('click', () => setLayout(btn.dataset.layout));
carouselQuery.addEventListener('change', applyLayout);
applyLayout();

// An opened tile moves to its own full-width row; keep it in view.

// ---- Grid view: songs open in a panel below the tile's row ----
// The tile stays where it is (highlighted); the panel spans the full width under its
// row, so the tiles below just move down and keep their order. The song rows are
// moved into the panel and back, so playback and highlighting keep working.

// Layouts where an opened album's songs go in a separate panel: the grid (under the
// tile's row) and the carousel (under the carousel, which slides up out of the way).
function isGridLayout() {
  const html = document.documentElement.classList;
  return html.contains('layout-grid') || html.contains('layout-carousel');
}

function isCarouselLayout() {
  return document.documentElement.classList.contains('layout-carousel');
}

function itemContent(details) {
  return [...details.children].filter(child => child.tagName !== 'SUMMARY');
}

function fillPanelHead(panel, details) {
  // The cover (shown in the carousel, where the album's card has slid away).
  const cover = panel.querySelector('.grid-detail-cover');
  const img = cover.querySelector('img');
  const src = details.dataset.art || '';
  if (img.getAttribute('src') !== src) {
    cover.classList.toggle('no-art', !src);
    if (src) img.src = src; else img.removeAttribute('src');
  }
  // The panel's play button mirrors the album's own (which slid away with the carousel).
  const own = details.querySelector('.album-actions .play-all-btn');
  const play = panel.querySelector('.grid-detail-play');
  play.disabled = !own || own.disabled;
  const label = own?.getAttribute('aria-label') ?? 'Play all';
  play.title = label;
  play.setAttribute('aria-label', label);
  panel.querySelector('.grid-detail-title').textContent = details.querySelector('.album-title')?.textContent ?? '';
  panel.querySelector('.grid-detail-meta').textContent = details.querySelector('.album-meta span')?.textContent ?? '';
}

function buildPanel(details) {
  const panel = el('section', 'grid-detail');
  const head = el('div', 'grid-detail-head');
  const cover = coverImage(null, 'grid-detail-cover');
  head.append(cover);
  const text = el('div', 'grid-detail-text');
  text.append(el('div', 'grid-detail-title'), el('div', 'grid-detail-meta'));
  // Play the whole album or playlist (shown in the carousel).
  const play = playAllButton('', () => {
    panel._details?.querySelector('.album-actions .play-all-btn')?.click();
  });
  play.classList.add('grid-detail-play');
  const close = el('button', 'row-btn grid-detail-close', '✕');
  close.type = 'button';
  close.title = 'Close';
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', () => setItemOpen(panel._details, false));
  head.append(text, play, close);
  const body = el('div', 'grid-detail-body');
  panel.append(head, body);
  attachPanel(panel, details);
  return panel;
}

// Put an album's songs (and tools) into the panel.
function attachPanel(panel, details) {
  panel._details = details;
  details._panel = panel;
  fillPanelHead(panel, details);
  panel.querySelector('.grid-detail-body').replaceChildren(...itemContent(details));
}

// Give the songs back to their album and take the panel away.
function detachPanel(details, { remove = true } = {}) {
  const panel = details._panel;
  if (!panel) return null;
  details.append(...panel.querySelector('.grid-detail-body').children);
  details._panel = null;
  panel._details = null;
  if (remove) panel.remove();
  return panel;
}

function gridColumns(container) {
  return getComputedStyle(container).gridTemplateColumns.split(' ').filter(Boolean).length;
}

// The panel goes after the last tile in the selected tile's row.
function placePanel(details) {
  const panel = details._panel;
  if (!panel) return;
  if (isCarouselLayout()) {
    panel._columns = null;
    if (panel.previousElementSibling !== details.parentElement) details.parentElement.after(panel);
    return;
  }
  panel._columns = gridColumns(details.parentElement);
  panel.remove();
  const top = details.offsetTop;
  let last = details;
  for (const tile of details.parentElement.querySelectorAll(':scope > details.album')) {
    if (tile.offsetTop === top) last = tile;
  }
  last.after(panel);
}

function revealPanel(panel) {
  requestAnimationFrame(() => panel.scrollIntoView({ block: 'nearest', behavior: motionAllowed() ? 'smooth' : 'auto' }));
}

function animatePanelIn(panel) {
  if (!motionAllowed()) return;
  const height = panel.getBoundingClientRect().height;
  panel.animate({ height: ['0px', `${height}px`], opacity: [0.4, 1] },
    { duration: 320, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
  panel.querySelector('.grid-detail-body').animate(
    { opacity: [0, 1], transform: ['translateY(-8px)', 'none'] },
    { duration: 320, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
}

function animatePanelOut(panel) {
  if (!motionAllowed()) return Promise.resolve();
  const height = panel.getBoundingClientRect().height;
  const anim = panel.animate({ height: [`${height}px`, '0px'], opacity: [1, 0] },
    { duration: 240, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' });
  return anim.finished.catch(() => {});
}

async function gridCloseItem(details, animate) {
  const panel = details._panel;
  if (!panel) {
    details.open = false;
    return;
  }
  details.classList.add('closing');
  if (isCarouselLayout()) details.parentElement.classList.remove('carousel-up');
  if (animate) await animatePanelOut(panel);
  if (!details.classList.contains('closing')) return;   // reopened meanwhile
  details.classList.remove('closing');
  detachPanel(details);
  details.open = false;
}

function gridOpenItem(details, animate) {
  details.classList.remove('closing');
  if (details.open && details._panel) return;
  const current = openItems().find(d => d !== details);
  const carousel = isCarouselLayout();
  const sameRow = current?._panel && current.parentElement === details.parentElement &&
    (carousel || current.offsetTop === details.offsetTop);
  if (carousel) {
    // Bring it to the middle, and slide its carousel up to make room for the songs.
    focusCarouselOn(details);
    details.parentElement.classList.add('carousel-up');
  }

  if (sameRow) {
    // Another album in the same row: swap what the panel shows, without collapsing.
    const panel = detachPanel(current, { remove: false });
    current.classList.remove('closing');
    current.open = false;
    details.open = true;
    attachPanel(panel, details);
    if (animate) {
      panel.querySelector('.grid-detail-body').animate({ opacity: [0, 1] }, { duration: 220, easing: 'ease-out' });
    }
    return;
  }

  if (current) gridCloseItem(current, animate);   // collapses at the same time
  details.open = true;
  const panel = details._panel ?? buildPanel(details);
  placePanel(details);
  if (animate) {
    animatePanelIn(panel);
    revealPanel(panel);   // a jump to the playing song does its own scrolling
  }
}

// Make the panels match the layout and what's open (after a layout switch, a
// window resize or the lists being drawn again).
function syncGridPanels() {
  const grid = isGridLayout();
  for (const details of document.querySelectorAll('details.album')) {
    if (details._panel && (!grid || !details.open)) detachPanel(details);
  }
  // Panels whose album was drawn again are left behind; remove them.
  for (const panel of document.querySelectorAll('.grid-detail')) {
    if (!panel._details?.isConnected || panel._details._panel !== panel) panel.remove();
  }
  for (const container of carouselContainers()) {
    const hasOpen = Boolean(container.querySelector(':scope > details.album[open]'));
    container.classList.toggle('carousel-up', isCarouselLayout() && hasOpen);
  }
  layoutAllCarousels();
  if (!grid) return;
  for (const details of openItems()) {
    if (!details._panel) buildPanel(details);
    placePanel(details);
  }
}

// Move the panel only when the number of columns changes (rotating a phone, resizing
// a window). Phones also report a "resize" whenever the address bar shrinks or grows
// while scrolling; moving the panel then made the page jump.
let panelResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(panelResizeTimer);
  panelResizeTimer = setTimeout(() => {
    if (isCarouselLayout()) {
      layoutAllCarousels();
      return;
    }
    if (!isGridLayout()) return;
    for (const details of openItems()) {
      const panel = details._panel;
      if (panel && panel._columns !== gridColumns(details.parentElement)) placePanel(details);
    }
  }, 150);
});

// Find out whether the host can play music, apply the remembered target, then
// load the library and join the other devices.
async function init() {
  try {
    setHostState(await (await fetch('/api/host/state')).json());
    remote.hostAvailable = Boolean(remote.hostState.available);
  } catch {
    // Server unreachable; the library load will report it.
  }
  if (target === 'host' && !remote.hostAvailable) target = 'client';
  setTarget(target, { stopOther: false });
  await loadCd();
  await loadLibrary();
  await loadPlaylists();
  connectEvents();
}

init();
