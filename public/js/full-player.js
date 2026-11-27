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
    restartIdleTimer();
    playAnimation(playerBar, 'fp-opening').then(() => playerBar.classList.remove('fp-opening'));
    fullPlayerClosing = null;
    return Promise.resolve();
  }

  wakeFromIdle(false);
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
  // A different song while full screen: slide the old cover out and the new one in.
  if (path !== fullPlayer.shownPath) {
    if (fullPlayer.shownPath && path && isFullPlayerOpen()) {
      slideToNewSong(nowPlayingArt.dataset.src, fullPlayer.skipDirection ?? 1, fullPlayer.dragOffset ?? 0);
    }
    fullPlayer.shownPath = path;
    fullPlayer.skipDirection = null;
    fullPlayer.dragOffset = 0;
  }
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

// ---- Full-screen player: touch gestures and song changes ----
// Swipe down to close it. Swipe left for the next song, right for the previous one.
// The panel or cover follows the finger while dragging. Song changes slide across.

// Slide the old cover out (from where a swipe left it) and the new one in.
function slideToNewSong(oldSrc, direction, fromPx = 0) {
  if (!motionAllowed()) return;
  const wrap = nowPlayingArt;
  const img = wrap.querySelector('img:not(.cover-ghost)');
  const width = wrap.getBoundingClientRect().width || 300;
  const ease = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
  if (oldSrc) {
    const ghost = document.createElement('img');
    ghost.className = 'cover-ghost';
    ghost.alt = '';
    ghost.src = oldSrc;
    wrap.append(ghost);
    ghost.animate(
      [{ transform: `translateX(${fromPx}px)` }, { transform: `translateX(${-direction * width}px)` }],
      { duration: 320, easing: ease, fill: 'forwards' },
    ).finished.catch(() => {}).then(() => ghost.remove());
  }
  img.style.transform = '';
  img.animate(
    [{ transform: `translateX(${direction * width + fromPx}px)` }, { transform: 'translateX(0)' }],
    { duration: 320, easing: ease },
  );
  playerBar.querySelector('.np-meta').animate(
    [{ opacity: 0, transform: `translateX(${direction * 24}px)` }, { opacity: 1, transform: 'none' }],
    { duration: 320, easing: ease },
  );
}

// Put something dragged back where it belongs, smoothly.
function settleBack(el, from) {
  el.style.transform = '';
  if (motionAllowed()) el.animate([{ transform: from }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
}

(function wireFullPlayerGestures() {
  let drag = null;   // { x, y, t, axis: null | 'down' | 'side', dx, dy }
  const coverImg = () => nowPlayingArt.querySelector('img:not(.cover-ghost)');

  playerBar.addEventListener('pointerdown', event => {
    if (!isFullPlayerOpen() || event.pointerType === 'mouse' || !event.isPrimary) return;
    // Buttons and sliders keep working as usual.
    if (event.target.closest('button, input, a, select')) return;
    drag = { x: event.clientX, y: event.clientY, t: performance.now(), axis: null, dx: 0, dy: 0, id: event.pointerId };
  });

  playerBar.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    drag.dx = event.clientX - drag.x;
    drag.dy = event.clientY - drag.y;
    if (!drag.axis) {
      if (Math.abs(drag.dx) < 10 && Math.abs(drag.dy) < 10) return;
      drag.axis = Math.abs(drag.dy) > Math.abs(drag.dx) ? (drag.dy > 0 ? 'down' : null) : 'side';
      if (!drag.axis) { drag = null; return; }   // swiping up does nothing
      playerBar.setPointerCapture?.(event.pointerId);
    }
    if (drag.axis === 'down') {
      playerBar.style.transform = `translateY(${Math.max(0, drag.dy)}px)`;
    } else {
      // The cover follows the finger, with resistance where there's no song to go to.
      const blocked = (drag.dx < 0 && remote.next.disabled) || (drag.dx > 0 && remote.prev.disabled);
      coverImg().style.transform = `translateX(${blocked ? drag.dx * 0.25 : drag.dx}px)`;
    }
  });

  const finish = event => {
    if (!drag || event.pointerId !== drag.id) return;
    const { axis, dx, dy, t } = drag;
    drag = null;
    const ms = Math.max(1, performance.now() - t);
    if (axis === 'down') {
      const flick = dy / ms > 0.6;
      if (dy > 120 || (flick && dy > 30)) {
        // Close from where the finger left it.
        playerBar.style.setProperty('--drag-y', `${Math.max(0, dy)}px`);
        playerBar.style.transform = '';
        setFullPlayer(false).then(() => playerBar.style.removeProperty('--drag-y'));
      } else {
        settleBack(playerBar, `translateY(${Math.max(0, dy)}px)`);
      }
    } else if (axis === 'side') {
      const img = coverImg();
      const width = nowPlayingArt.getBoundingClientRect().width || 300;
      const flick = Math.abs(dx) / ms > 0.5;
      const direction = dx < 0 ? 1 : -1;   // swipe left = next, right = previous
      if (Math.abs(dx) > width * 0.25 || (flick && Math.abs(dx) > 30)) {
        fullPlayer.dragOffset = dx;
        if (skip(direction)) {
          // The song change slides it the rest of the way. If no new song comes (a
          // swipe back a few seconds in restarts the song), slide the cover home.
          setTimeout(() => {
            fullPlayer.dragOffset = 0;
            if (img.style.transform) settleBack(img, img.style.transform);
          }, 700);
          return;
        }
      }
      fullPlayer.dragOffset = 0;
      settleBack(img, img.style.transform || `translateX(${dx}px)`);
    }
  };
  playerBar.addEventListener('pointerup', finish);
  playerBar.addEventListener('pointercancel', finish);
})();

// ---- Full-screen player: resting view ----
// On computers and tablets held sideways, after 10 seconds without a touch, mouse
// movement or key press, the controls fade away, the cover moves to the middle and
// grows, and the song's title and a thin progress bar show at the bottom. Any
// touch, mouse movement or key brings the controls back.

const IDLE_AFTER_MS = 10000;
const landscapeQuery = matchMedia('(orientation: landscape)');
const idleView = {
  box: playerBar.querySelector('.np-idle'),
  title: playerBar.querySelector('.np-idle-title'),
  sub: playerBar.querySelector('.np-idle-sub'),
  time: playerBar.querySelector('.np-idle-time'),
  duration: playerBar.querySelector('.np-idle-duration'),
  fill: playerBar.querySelector('.np-idle-fill'),
  timer: null,
  ticker: null,
  lastPointer: null,
};

function isIdle() {
  return playerBar.classList.contains('idle');
}

function canRest() {
  return isFullPlayerOpen() && !playerBar.classList.contains('fp-closing')
    && !mobileQuery.matches && landscapeQuery.matches
    && !document.querySelector('dialog[open]');
}

function restartIdleTimer() {
  clearTimeout(idleView.timer);
  idleView.timer = canRest() ? setTimeout(goIdle, IDLE_AFTER_MS) : null;
}

// Where the cover goes: the middle of the screen above the caption, as big as fits.
function placeRestingCover() {
  const cover = nowPlayingArt;
  const size = Math.max(cover.offsetWidth, cover.offsetHeight);   // offset sizes ignore the transform
  if (!size) return;
  const captionSpace = idleView.box.offsetHeight + 48;
  const top = 32;
  const room = Math.max(100, window.innerHeight - captionSpace - top);
  const target = Math.min(room * 0.94, window.innerWidth * 0.7);
  const fromX = cover.offsetLeft + size / 2;
  const fromY = cover.offsetTop + cover.offsetHeight / 2;
  playerBar.style.setProperty('--idle-x', `${window.innerWidth / 2 - fromX}px`);
  playerBar.style.setProperty('--idle-y', `${top + room / 2 - fromY}px`);
  playerBar.style.setProperty('--idle-scale', String(target / size));
}

function updateIdleView() {
  if (idleView.title.textContent !== fullPlayer.title.textContent) idleView.title.textContent = fullPlayer.title.textContent;
  if (idleView.sub.textContent !== fullPlayer.sub.textContent) idleView.sub.textContent = fullPlayer.sub.textContent;
  const max = Number(remote.seek.max) || 0;
  const value = Number(remote.seek.value) || 0;
  idleView.time.textContent = formatTime(value) || '0:00';
  idleView.duration.textContent = formatTime(max) || '0:00';
  idleView.fill.style.setProperty('--progress', max ? String(Math.min(1, value / max)) : '0');
}

function goIdle() {
  if (!canRest()) return;
  updateIdleView();
  placeRestingCover();
  playerBar.classList.add('idle');
  clearInterval(idleView.ticker);
  idleView.ticker = setInterval(updateIdleView, 500);
}

// restart: start counting again (false when the full-screen player is closing).
function wakeFromIdle(restart = true) {
  if (isIdle()) {
    playerBar.classList.remove('idle');
    clearInterval(idleView.ticker);
    idleView.ticker = null;
  }
  if (restart) restartIdleTimer();
  else clearTimeout(idleView.timer);
}

function onActivity() {
  if (isFullPlayerOpen()) wakeFromIdle();
}
// A cover moving under a still mouse can fire pointermove without it moving: ignore those.
document.addEventListener('pointermove', event => {
  const last = idleView.lastPointer;
  idleView.lastPointer = [event.clientX, event.clientY];
  if (last && last[0] === event.clientX && last[1] === event.clientY) return;
  onActivity();
}, { passive: true });
for (const name of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
  document.addEventListener(name, onActivity, { capture: true, passive: true });
}
for (const query of [mobileQuery, landscapeQuery]) {
  query.addEventListener('change', () => wakeFromIdle(isFullPlayerOpen()));
}
window.addEventListener('resize', () => { if (isIdle()) placeRestingCover(); });

// The full-screen cover takes the shape of the picture, so covers that aren't
// quite square aren't framed by empty bands.
nowPlayingArt.querySelector('img').addEventListener('load', event => {
  const { naturalWidth: w, naturalHeight: h } = event.target;
  if (w && h) nowPlayingArt.style.setProperty('--cover-ratio', String(w / h));
  if (isIdle()) placeRestingCover();
});
