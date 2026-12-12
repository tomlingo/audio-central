// Audio Central: Play buttons, playing on this page, and being played to from another device.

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
    const album = albumOfRow(row) ?? songsByPath.get(player.tracks[player.index]?.path)?.details ?? null;
    return { row, source: view ? view.details : album, isPlaying: !audio.paused };
  }
  const s = targetState();
  const path = s?.track?.path;
  const view = path && s.playlist && playlistState.views.get(s.playlist);
  const index = view ? view.tracks.findIndex(t => t.path === path) : -1;
  if (index >= 0) return { row: view.rows[index], source: view.details, isPlaying: Boolean(s.playing) };
  const entry = path && songsByPath.get(path);
  const row = entry?.rows[entry.index] ?? null;
  return { row, source: albumOfRow(row) ?? entry?.details ?? null, isPlaying: Boolean(s?.playing) };
}

function updateButtons() {
  updateNowPlayingArt();
  updateTitleJump();
  updateSkipButtons();
  const { row, source, isPlaying } = activeRow();
  // Only the song and album marked before, and the ones now: not every play button
  // on the page, which can be thousands (this runs every second while another
  // device reports what it's playing).
  if (marked.row && marked.row !== row) {
    marked.row.classList.remove('playing');
    showPlayButton(marked.row, false);
  }
  if (marked.source && marked.source !== source) marked.source.classList.remove('now-playing');
  marked.row = row;
  marked.source = source;
  source?.classList.add('now-playing');
  applyAccent(source);
  if (!row) return;
  row.classList.add('playing');
  showPlayButton(row, isPlaying);
}

// The song and album showing as playing, to unmark when that changes.
const marked = { row: null, source: null };

// A song row's ▶ (or ❚❚ while it plays).
function showPlayButton(row, playing) {
  const btn = row.querySelector('.play-btn:not(.placeholder)');
  if (!btn) return;
  btn.textContent = playing ? '❚❚' : '▶';
  btn.setAttribute('aria-label', `${playing ? 'Pause' : 'Play'} ${btn.dataset.title}`);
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
  const a = audio;
  a.play().then(() => {
    me.needsTap = false;
    tapBanner.hidden = true;
  }).catch(err => {
    if (a !== audio) return;   // another song has started since
    if (err.name === 'NotAllowedError') {
      me.needsTap = true;
      tapBanner.hidden = false;
    }
    reportState();
  });
}

// ---- Loading the next song early ----

// How long before a song ends to load the next one. Apple Lossless songs may need
// converting first, which takes a few seconds.
const LOAD_NEXT_SECONDS = 30;

// Near the end of a song, load the one after it into the other player. The list may
// change meanwhile (an edited playlist, say), so this keeps checking it's the right one.
function loadNext() {
  if (audio.paused || player.joined) return;
  const next = player.tracks[player.index + 1];
  const length = Number.isFinite(audio.duration) ? audio.duration : player.tracks[player.index]?.duration;
  if (!next || !(length - audio.currentTime <= LOAD_NEXT_SECONDS)) return;
  if (nextAudio.getAttribute('src') === next.url) return;
  nextAudio.preload = 'auto';
  nextAudio.src = next.url;
  nextAudio.load();
}

// The next song was loading while it was converted, from a stream that can't seek.
// Load the finished copy instead.
function reloadNext(path) {
  if (player.tracks[player.index + 1]?.path === path && nextAudio.getAttribute('src')) nextAudio.load();
}

function emptyPlayer(a) {
  a.pause();
  a.preload = 'none';
  if (!a.getAttribute('src')) return;
  a.removeAttribute('src');
  a.load();
}

function startSongAfresh(url) {
  // Not while it's being unlocked by a tap (see unlockAudio).
  if (nextAudio.getAttribute('src') !== SILENCE) emptyPlayer(nextAudio);
  audio.src = url;
  tryPlay();
}

// Starts a song, in the other player if it's already loaded there.
function startSong(url) {
  if (nextAudio.getAttribute('src') !== url || nextAudio.error) return startSongAfresh(url);
  const before = audio;
  nextAudio.volume = audio.volume;
  audio = nextAudio;
  nextAudio = before;
  const started = audio;
  started.play().then(() => {
    me.needsTap = false;
    tapBanner.hidden = true;
  }).catch(err => {
    if (audio !== started || started.getAttribute('src') !== url) return;   // another song has started since
    if (err.name !== 'NotAllowedError') return reportState();
    // This browser only lets the player that was tapped start sound: go back to it.
    before.volume = started.volume;
    audio = before;
    nextAudio = started;
    startSongAfresh(url);
  });
  emptyPlayer(before);
}

// ---- Songs joined into one stream ----

// Browsers that play HLS streams (Safari, and newer Chrome) are sent the songs joined
// into one stream by the server, so there's no gap between them at all. Others play
// one song after another, loading the next early (above).
const JOINABLE = audio.canPlayType('application/vnd.apple.mpegurl') !== '';
// The stream wouldn't play here: songs one at a time from now on.
let joinFailed = false;
// Counts requests for a stream, so an answer that's no longer wanted is ignored.
let joinRequest = 0;
let lastJoinError = 0;

// The joined stream playing, if any: { url, songs: [{ path, start, duration }], tracks,
// first }, where songs[0] is tracks[first].
function playingJoined() {
  const j = player.joined;
  return j && audio.getAttribute('src') === j.url ? j : null;
}

// Where the song playing starts in the joined stream (0 when songs play separately).
function songStart() {
  const j = playingJoined();
  return j ? j.songs[player.index - j.first]?.start ?? 0 : 0;
}

// How far into the song playing, and how long it is.
function songTime() {
  return Math.max(0, (audio.currentTime || 0) - songStart());
}
function songLength() {
  const j = playingJoined();
  if (j) return j.songs[player.index - j.first]?.duration ?? 0;
  return Number.isFinite(audio.duration) ? audio.duration : player.tracks[player.index]?.duration ?? 0;
}
function seekSong(position) {
  const length = songLength();
  audio.currentTime = songStart() + Math.max(0, length ? Math.min(position, length - 0.05) : position);
}

// Asks for the songs from index on, joined, and plays them from `at` seconds into the
// first. If they can't be joined, the song plays on its own.
function startJoined(index, at = 0) {
  const request = ++joinRequest;
  const tracks = player.tracks;
  emptyPlayer(nextAudio);
  audio.pause();
  postJson('/api/joined', { paths: tracks.slice(index).map(t => t.path) }).then(joined => {
    if (request !== joinRequest) return;
    player.joined = { ...joined, tracks, first: index };
    audio.src = joined.url;
    if (at > 0) {
      audio.addEventListener('loadedmetadata', () => {
        if (playingJoined()?.url === joined.url) audio.currentTime = at;
      }, { once: true });
    }
    tryPlay();
  }).catch(() => {
    if (request !== joinRequest) return;
    startSong(tracks[index].url);
  });
}

// While a joined stream plays, keep track of which song it's on.
function followJoined() {
  const j = playingJoined();
  if (!j) return;
  let k = 0;
  while (k + 1 < j.songs.length && j.songs[k + 1].start <= audio.currentTime + 0.01) k++;
  if (j.first + k === player.index) return;
  player.index = j.first + k;
  const track = player.tracks[player.index];
  if (target === 'client') nowPlayingEl.textContent = `${track.title} — ${track.artist}`;
  document.title = `${track.title} · Audio Central`;
  updateButtons();
  showOnLockScreen();
  reportState();
}

// The end of a joined stream: on to the songs after it.
function joinedEnded() {
  const j = player.joined;
  const next = j.first + j.songs.length;
  if (next < player.tracks.length) clientPlayTrack(player.tracks, player.rows, next, player.playlistId);
  else clientStop();
}

// The song's details on the lock screen, with its own length and position rather
// than the whole stream's.
function showOnLockScreen() {
  if (!('mediaSession' in navigator) || target !== 'client') return;
  const track = player.tracks[player.index];
  try {
    if (!track) {
      navigator.mediaSession.metadata = null;
      return;
    }
    const art = songsByPath.get(track.path)?.art;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: songsByPath.get(track.path)?.album ?? '',
      artwork: art ? [{ src: art }] : [],
    });
    showLockScreenPosition();
  } catch {
    // Not supported by this browser.
  }
}
function showLockScreenPosition() {
  const length = songLength();
  if (!length || !navigator.mediaSession?.setPositionState) return;
  try {
    navigator.mediaSession.setPositionState({ duration: length, position: Math.min(songTime(), length), playbackRate: 1 });
  } catch {
    // A length or position the browser won't take.
  }
}

function clientPlayTrack(tracks, rows, index, playlistId = null) {
  player.tracks = tracks;
  player.rows = rows;
  player.index = index;
  player.playlistId = playlistId;
  const track = tracks[index];

  // Already in the stream playing: go to it there.
  const j = player.joined;
  if (j && j.tracks === tracks && index >= j.first && index < j.first + j.songs.length && playingJoined()) {
    if (target === 'client') nowPlayingEl.textContent = `${track.title} — ${track.artist}`;
    audio.currentTime = j.songs[index - j.first].start;
    if (audio.paused) tryPlay();
    document.title = `${track.title} · Audio Central`;
    updateButtons();
    showOnLockScreen();
    reportState();
    return;
  }
  player.joined = null;
  if (JOINABLE && !joinFailed) {
    if (target === 'client') nowPlayingEl.textContent = `${track.title} — ${track.artist}`;
    startJoined(index);
    document.title = `${track.title} · Audio Central`;
    showOnLockScreen();
    reportState();
    return;
  }

  if (track.transcode && cache.status.get(track.path) !== 'cached') {
    setStatus(track.path, 'converting');
    if (target === 'client') nowPlayingEl.textContent = `Converting ${track.title}…`;
  } else if (target === 'client') {
    nowPlayingEl.textContent = `${track.title} — ${track.artist}`;
  }

  startSong(track.url);
  document.title = `${track.title} · Audio Central`;
  showOnLockScreen();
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
  const next = player.index + 1;
  if (next < player.tracks.length) {
    clientPlayTrack(player.tracks, player.rows, next, player.playlistId);
  } else {
    clientStop();
  }
}

// Back to the previous song, or to the start of this one if it has been
// playing for more than a few seconds (like most music players).
function clientPrevious() {
  if (!player.tracks.length) return;
  const before = songTime() <= 3 ? player.index - 1 : -1;
  clientPlayTrack(player.tracks, player.rows, before >= 0 ? before : player.index, player.playlistId);
}

function clientStop() {
  joinRequest++;
  player.joined = null;
  emptyPlayer(audio);
  emptyPlayer(nextAudio);
  player.tracks = [];
  player.rows = [];
  player.index = -1;
  player.playlistId = null;
  me.needsTap = false;
  tapBanner.hidden = true;
  if (target === 'client') nowPlayingEl.textContent = 'Nothing playing';
  document.title = 'Audio Central';
  showOnLockScreen();
  updateButtons();
  reportState();
}

onAudio('play', updateButtons);
onAudio('pause', () => {
  updateButtons();
  reportState();
});
onAudio('playing', () => {
  const track = player.tracks[player.index];
  if (!track) return;
  if (target === 'client') nowPlayingEl.textContent = `${track.title} — ${track.artist}`;
  reportState();
});
onAudio('ended', () => {
  if (playingJoined()) joinedEnded(); else clientNext();
});
onAudio('error', () => {
  const track = player.tracks[player.index];
  if (!track || !audio.getAttribute('src')) return;
  if (playingJoined()) {
    // A stream that played before (and not just now) is asked for again, from here.
    // Otherwise this browser can't play it: songs one at a time from now on.
    const played = audio.played.length > 0 && Date.now() - lastJoinError > 10000;
    lastJoinError = Date.now();
    if (!played) joinFailed = true;
    const at = songTime();
    player.joined = null;
    if (played) startJoined(player.index, at);
    else startSong(track.url);
    return;
  }
  if (target === 'client') nowPlayingEl.textContent = `Can't play "${track.title}"`;
  if (track.transcode) setStatus(track.path, 'needed');
  reportState();
});
onAudio('seeked', () => reportState());
onAudio('volumechange', () => reportState());

// While playing, tell other devices where we are about once a second.
let lastTimeReport = 0;
onAudio('timeupdate', () => {
  if (Date.now() - lastTimeReport >= 1000) reportState();
  followJoined();
  countPlay();
  loadNext();
  if (Date.now() - lastLockScreenUpdate >= 1000 && target === 'client') {
    lastLockScreenUpdate = Date.now();
    showLockScreenPosition();
  }
});
let lastLockScreenUpdate = 0;

tapBanner.addEventListener('click', tryPlay);

// Browsers only let a page start sound after it has been touched. On the first touch
// or key press, play a moment of silence: from then on this page can start music by
// itself, so other devices can play here without anyone tapping it. Some browsers
// allow this for each player separately, so both do it.
const SILENCE = 'data:audio/wav;base64,UklGRiwAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQgAAAAAAAAAAAAAAA==';
const unlocked = new Set();
function unlockAudio() {
  for (const a of [audio, nextAudio]) {
    if (unlocked.has(a) || a.getAttribute('src')) continue;   // done, or holding something real
    a.src = SILENCE;
    a.play().then(() => unlocked.add(a)).catch(() => {}).finally(() => {
      if (a.getAttribute('src') === SILENCE) emptyPlayer(a);   // else real music started meanwhile
    });
  }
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
      duration: songLength() || track.duration,
    } : null,
    index: player.index,
    queueLength: player.tracks.length,
    playlist: player.playlistId,
    playing: Boolean(track) && !audio.paused,
    paused: Boolean(track) && audio.paused,
    position: songTime(),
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
      // A queue of its own (a shuffle): the songs in the order sent, skipping any
      // this page doesn't know.
      if (Array.isArray(cmd.paths)) {
        const entries = cmd.paths.map(p => songsByPath.get(p)).filter(Boolean);
        if (!entries.length) return;
        if (target !== 'client') setTarget('client', { stopOther: false });
        const start = Math.max(0, entries.findIndex(e => e.tracks[e.index].path === cmd.path));
        clientPlayTrack(entries.map(e => e.tracks[e.index]), entries.map(e => e.rows[e.index]), start, cmd.playlist ?? null);
        break;
      }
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
      if (Number.isFinite(cmd.position)) seekSong(cmd.position);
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
