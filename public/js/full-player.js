// Audio Central: The full-screen player and the panel slide animations.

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
