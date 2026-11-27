// Audio Central: Conversion status badges for Apple Lossless songs.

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
