// Audio Central: Getting around the carousel with the keyboard (and swipes).
//
// In the carousel layout, on the Albums and Playlists tabs:
//   ← →    move along the carousel showing
//   ↓ or Enter   go into the middle card (a choice, an artist, an album...)
//   ↑      back up a level (like tapping the level peeking in above)
// With an album's (or playlist's) songs open:
//   ↓ ↑    move through the songs (↑ from the top goes back to the heading)
//   Enter  on the heading: play it all; on a song: play that song
//   ↑ from the heading, or Esc anywhere: close it
// On touch screens a swipe up goes back a level too (sideways swipes already move
// the carousel). Picking a card stays a tap.

const keys = {
  song: -1,          // the song picked in an open track list (-1: its heading)
  panel: null,       // the panel that's being moved through
};

// The section whose carousel the keys work on, or null when they don't apply.
function keySection() {
  if (!isCarouselLayout() || isFullPlayerOpen() || document.querySelector('dialog[open]')) return null;
  if (currentTab === 'albums') return 'albums';
  if (currentTab === 'playlists') return 'playlists';
  return null;
}

// The open album or playlist (whose songs show), if any.
function openItem(section) {
  const container = section === 'albums' ? libraryEl : playlistsEl;
  return container.querySelector(':scope > details.album[open]:not(.closing)');
}

// The carousel being moved through: the level showing in full.
function activeCarousel(section) {
  if (section === 'playlists') return playlistsEl;
  for (const level of [tree.root, browse.groupList, libraryEl]) {
    if (!level.hidden && !level.classList.contains('carousel-peek') && level.getClientRects().length) return level;
  }
  return libraryEl;
}

// Up a level: close the open album, or go back to the level peeking in above.
function keyGoUp(section) {
  const open = openItem(section);
  if (open) {
    setItemOpen(open, false);
    return;
  }
  if (section !== 'albums') return;
  const peek = document.querySelector('#albums-section .carousel-peek:not([hidden])');
  if (peek) goBackTo(peek);
}

// Into the middle card: a choice or group opens its level, an album its songs.
function keyGoIn(container) {
  const center = container.querySelector(':scope > .is-center');
  if (!center) return;
  if (center.matches('details.album')) {
    openOnly(center);
    startSongKeys(center);
  } else {
    center.click();
  }
}

// ---- Moving through an open track list ----

function songRows(panel) {
  return [...panel.querySelectorAll('.tracks li')].filter(li => li.getClientRects().length);
}

function startSongKeys(details) {
  keys.song = -1;
  // The panel appears a moment after opening.
  requestAnimationFrame(() => {
    keys.panel = details._panel ?? null;
    showSongKey();
  });
}

function showSongKey() {
  document.querySelectorAll('.key-focus').forEach(e => e.classList.remove('key-focus'));
  const panel = keys.panel;
  if (!panel?.isConnected) return;
  const rows = songRows(panel);
  const target = keys.song >= 0 ? rows[keys.song] : panel.querySelector('.grid-detail-play');
  target?.classList.add('key-focus');
  target?.scrollIntoView({ block: 'nearest', behavior: motionAllowed() ? 'smooth' : 'auto' });
}

function stopSongKeys() {
  keys.song = -1;
  keys.panel = null;
  document.querySelectorAll('.key-focus').forEach(e => e.classList.remove('key-focus'));
}

// ---- The keys ----

document.addEventListener('keydown', event => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(event.key)) return;
  const section = keySection();
  if (!section) return;
  // Not while typing, or using a button outside the carousel (the player bar...).
  const at = event.target;
  if (at.closest?.('input, textarea, select, [contenteditable]')) return;
  if (at !== document.body && !at.closest?.('#albums-section, #playlists-section')) return;

  const open = openItem(section);
  const handled = open ? keysSongKey(event.key, open) : keysLevelKey(event.key, section);
  if (handled) {
    event.preventDefault();
    event.stopPropagation();   // the carousel's own keys don't move it a second time
  }
}, true);

function keysLevelKey(key, section) {
  const carousel = activeCarousel(section);
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowRight':
      moveCarousel(carousel, key === 'ArrowRight' ? 1 : -1);
      return true;
    case 'ArrowDown':
    case 'Enter':
      keyGoIn(carousel);
      return true;
    case 'ArrowUp':
      keyGoUp(section);
      return true;
    default:
      return false;
  }
}

function keysSongKey(key, open) {
  if (!keys.panel?.isConnected || keys.panel !== open._panel) {
    keys.panel = open._panel ?? null;
    keys.song = -1;
  }
  const rows = keys.panel ? songRows(keys.panel) : [];
  switch (key) {
    case 'ArrowDown':
      keys.song = Math.min(keys.song + 1, rows.length - 1);
      showSongKey();
      return true;
    case 'ArrowUp':
      if (keys.song < 0) {
        stopSongKeys();
        setItemOpen(open, false);
      } else {
        keys.song -= 1;
        showSongKey();
      }
      return true;
    case 'Enter':
      if (keys.song >= 0) rows[keys.song]?.querySelector('.play-btn')?.click();
      else keys.panel?.querySelector('.grid-detail-play')?.click();
      return true;
    case 'Escape':
      stopSongKeys();
      setItemOpen(open, false);
      return true;
    default:
      return true;   // ← → do nothing while the songs are open
  }
}

// An album closing (by any means) ends moving through its songs.
for (const container of [libraryEl, playlistsEl]) {
  container.addEventListener('toggle', event => {
    if (event.target === keys.panel?._details && !event.target.open) stopSongKeys();
  }, true);
}

// ---- Swipe up to go back a level (touch screens) ----
// Sideways swipes move the carousel already; picking a card stays a tap, so a swipe
// down does nothing.
(function wireSwipeUp() {
  let start = null;
  for (const section of [document.getElementById('albums-section'), document.getElementById('playlists-section')]) {
    section.addEventListener('touchstart', event => {
      if (!isCarouselLayout() || event.touches.length !== 1) { start = null; return; }
      const level = event.target.closest('.mini-carousel, #library, #playlists');
      if (!level || level.classList.contains('carousel-peek')) { start = null; return; }
      const t = event.touches[0];
      start = { x: t.clientX, y: t.clientY, time: performance.now() };
    }, { passive: true });
    section.addEventListener('touchend', event => {
      if (!start) return;
      const t = event.changedTouches[0];
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      const quick = performance.now() - start.time < 600;
      start = null;
      // A quick, mostly upward swipe.
      if (quick && dy < -60 && Math.abs(dx) < Math.abs(dy) * 0.6) {
        const which = keySection();
        if (which) keyGoUp(which);
      }
    }, { passive: true });
  }
})();
