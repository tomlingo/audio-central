// Audio Central: Controlling the host or another device, the player bar controls, skipping.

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
// With queue: the songs are an order of their own (a shuffle), not an album's or a
// playlist's, so another device is sent them all.
function playAll(tracks, rows, playlistId = null, { queue = false } = {}) {
  if (!tracks.length) return;
  const first = 0;
  openFullPlayerSoon();
  // In the carousel, playing a whole album or playlist shows it full screen on
  // computers too.
  if (isCarouselLayout()) fullPlayer.pending = true;
  if (target === 'client') clientPlayTrack(tracks, rows, first, playlistId);
  else remotePlay(tracks, first, playlistId, { queue });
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
function remotePlay(tracks, index, playlistId = null, { queue = false } = {}) {
  if (target === 'host') {
    const songs = tracks.map(t => ({ path: t.path, title: t.title, artist: t.artist, duration: t.duration }));
    remoteCall('play', { queue: songs, index, playlist: playlistId });
  } else if (queue) {
    remoteCall('play', { path: tracks[index].path, playlist: playlistId, index, paths: tracks.map(t => t.path) });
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
  onAudio(name, renderLocalControls);
}

// The host's playback state arrives as 'host-state' events whenever it changes.
// Between events the position is worked out here, so the clock and slider move
// smoothly without asking the server.
function setHostState(state) {
  remote.hostState = state;
  remote.hostStateAt = performance.now();
  // Also after being offline, when the host's state arrives again.
  if (state && 'available' in state) remote.hostAvailable = Boolean(state.available);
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
    const hasTrack = player.index >= 0 && player.tracks.length > 0;
    return { hasTrack, index: player.index, length: player.tracks.length };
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
  if (direction > 0 && remote.next.disabled) return false;
  if (direction < 0 && remote.prev.disabled) return false;
  fullPlayer.skipDirection = direction > 0 ? 1 : -1;
  if (target === 'client') {
    if (direction > 0) clientNext(); else clientPrevious();
  } else {
    remoteCall(direction > 0 ? 'next' : 'previous');
  }
  return true;
}

remote.prev.addEventListener('click', () => skip(-1));
remote.next.addEventListener('click', () => skip(1));

// Headphone buttons, keyboard media keys and the phone's lock screen.
if ('mediaSession' in navigator) {
  try {
    navigator.mediaSession.setActionHandler('previoustrack', () => skip(-1));
    navigator.mediaSession.setActionHandler('nexttrack', () => skip(1));
    // The lock screen's slider: this page's songs are often joined into one stream.
    navigator.mediaSession.setActionHandler('seekto', details => {
      if (target === 'client') seekSong(details.seekTime);
      else remoteCall('seek', { position: details.seekTime });
    });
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
  if (target === 'client') seekSong(position);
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
