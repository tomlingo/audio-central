// Audio Central: Opening albums, the carousel, the Albums / Playlists tabs, the layout switch.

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
  // An album's songs are drawn the first time it opens (before the grid moves them
  // into its panel).
  if (open) drawSongs(details);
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
  if (details.open === open && !wasClosing) {
    details.classList.remove('opening');
    return;
  }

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

  const duration = open ? 320 : 240;
  const anim = details.animate(
    { height: [`${startHeight}px`, `${endHeight}px`] },
    { duration, easing: open ? 'cubic-bezier(0.2, 0.8, 0.2, 1)' : 'cubic-bezier(0.4, 0, 0.2, 1)' },
  );
  details._anim = anim;
  // It ends in its final state even if the browser drops the animation or never
  // says it finished (a busy or hidden page). Otherwise a closing album could stay
  // open with its songs hidden: an empty space.
  const settle = () => {
    if (details._anim !== anim) return;   // done already, or opened or closed again since
    details._anim = null;
    clearTimeout(timer);
    details.classList.remove('opening', 'closing');
    if (!open) {
      details.open = false;
      // In the grid it turns back into a tile; let that appear gently.
      if (grid) details.animate({ opacity: [0, 1] }, { duration: 200, easing: 'ease-out' });
    }
  };
  anim.onfinish = settle;
  anim.oncancel = settle;
  const timer = setTimeout(() => {
    anim.cancel();
    settle();
  }, duration + 500);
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
  else {
    openOnly(details);
    revealOpened(details);
  }
});

// After an album or playlist is opened, scroll so its heading and as much of its
// song list as fits are on screen, above the player bar. The heading always stays
// in view, and nothing moves if it all fits already. (The carousel has its own
// layout.) It waits for the opening, and any closing above it, to finish, since
// those change where everything ends up.
const OPEN_ANIMATION_MS = 340;
function revealOpened(details) {
  if (isCarouselLayout()) return;
  setTimeout(() => {
    if (!details.open) return;
    const margin = 8;
    const player = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--player-height')) || 0;
    const viewTop = margin;
    const viewBottom = window.innerHeight - player - margin;
    const top = details.getBoundingClientRect().top;
    const bottom = (details._panel ?? details).getBoundingClientRect().bottom;
    let by = 0;
    if (top < viewTop) by = top - viewTop;                               // heading above the screen
    else if (bottom > viewBottom) by = Math.min(bottom - viewBottom, top - viewTop);   // songs below it
    if (Math.abs(by) < 2) return;
    window.scrollBy({ top: by, behavior: motionAllowed() ? 'smooth' : 'auto' });
  }, motionAllowed() ? OPEN_ANIMATION_MS : 0);
}


// ---- Carousel layout ----
// Albums (and playlists) in a row across the screen: the middle one large and facing
// you, the others turned away to the sides. Move with the ‹ › buttons, the arrow keys,
// a sideways swipe or Shift + mouse wheel, by dragging, or by clicking a side cover.
// The same goes for the smaller rows of covers ("mini" carousels: Home's shelves,
// the artist, genre and decade lists, and artists and playlists in search results),
// so the whole app follows the layout chosen.

function carouselContainers() {
  return [libraryEl, document.getElementById('playlists'), ...document.querySelectorAll('.mini-carousel')];
}

// The cards in a carousel: only those showing (a search or filter hides some),
// so they close up around the gaps. With all: every card, showing or not.
function carouselCards(container, { all = false } = {}) {
  const cards = [...container.querySelectorAll(':scope > details.album, :scope > .carousel-card')];
  return all ? cards : cards.filter(card => card.getClientRects().length > 0);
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
  // Hidden cards keep nothing from the carousel.
  for (const card of carouselCards(container, { all: true })) {
    if (!cards.includes(card)) card.classList.remove('is-center', 'is-far');
  }
  if (!isCarouselLayout()) {
    for (const card of carouselCards(container, { all: true })) {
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
  if (mobileQuery.matches || container.classList.contains('carousel-up') || container.classList.contains('carousel-peek')) {
    if (mobileQuery.matches) container.style.removeProperty('--card');
    return;
  }
  // Every level (choices, artists, albums...) has the same size, worked out from
  // where the section starts, with room for the level above peeking in.
  const section = container.closest('.library-section') ?? container;
  const top = section.getBoundingClientRect().top + window.scrollY;
  const peekSpace = 140;     // the level above, peeking in, and the trail
  const textSpace = 100;     // title, details and the gap above them
  const playerSpace = 80;    // the player bar, whether or not it's showing yet
  const fromHeight = window.innerHeight - top - peekSpace - textSpace - playerSpace;
  const fromWidth = Math.min(window.innerWidth * 0.34, 600);
  // At least 220px, or less on a short window, so a level still fits on screen.
  const smallest = Math.min(220, Math.round(window.innerHeight * 0.27));
  const size = Math.round(Math.max(smallest, Math.min(fromHeight, fromWidth)));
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
      const center = container.querySelector(':scope > .is-center');
      if (center?.matches('details.album')) openOnly(center);
      else (center?.matches('button') ? center : center?.querySelector('button'))?.click();
    }
  });

  // In the carousels of cards (the choices, and the artist, genre... lists), a side
  // card comes to the middle first; the middle one opens.
  if (container.classList.contains('mini-carousel')) {
    container.addEventListener('click', event => {
      if (!isCarouselLayout()) return;
      const card = event.target.closest('.carousel-card');
      if (!card || card.parentElement !== container) return;
      if (container._dragged || !card.classList.contains('is-center')) {
        event.preventDefault();
        event.stopPropagation();
        if (!container._dragged) focusCarouselOn(card);
      }
    }, true);
  }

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
    // Not from a button inside a card (play, star...), or the ‹ › buttons.
    if (!isCarouselLayout() || event.button !== 0 || event.target.closest('.carousel-nav, .icon-btn, .row-btn, .play-btn')) return;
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
  home: document.getElementById('home-section'),
  albums: document.getElementById('albums-section'),
  playlists: document.getElementById('playlists-section'),
};
let currentTab = ['home', 'albums', 'playlists'].includes(storageGet(localStorage, 'tab')) ? storageGet(localStorage, 'tab') : 'home';

function setTab(tab) {
  if (!tabSections[tab]) return;
  currentTab = tab;
  document.documentElement.dataset.tab = tab;   // Home has its own width (see the styles)
  for (const [name, section] of Object.entries(tabSections)) section.hidden = name !== tab;
  for (const btn of tabButtons) {
    const selected = btn.dataset.tab === tab;
    btn.setAttribute('aria-selected', String(selected));
    btn.tabIndex = selected ? 0 : -1;
  }
  storageSet(localStorage, 'tab', tab);
  updateAzBar();
  if (typeof updateShuffleShown === 'function') updateShuffleShown();   // only on Albums
  if (tab === 'home' && homeUi.stale) renderHome();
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

// The name in the header goes Home, as on most sites. Opening it in a new tab or
// window is left to the browser.
document.querySelector('.brand-name')?.addEventListener('click', event => {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  setTab('home');
  window.scrollTo(0, 0);
});

// ---- Layout: list or grid of tiles ----
// Each device remembers its choice. In the grid, an album or playlist that is opened
// spans the full width to show its songs.

const layoutButtons = [...document.querySelectorAll('#layout-switch button')];

// The carousel needs a wide screen held sideways: computers, or a tablet turned
// on its side (never a phone). Elsewhere a device that chose it shows the grid.
const carouselQuery = matchMedia('(orientation: landscape) and (min-width: 600px)');
// Not on phones at all: the carousel is meant for computers and tablets.
const carouselAllowed = () => guessDeviceKind() !== 'phone' && carouselQuery.matches;
let preferredLayout = ['grid', 'carousel'].includes(storageGet(localStorage, 'layout'))
  ? storageGet(localStorage, 'layout') : 'list';

function effectiveLayout() {
  return preferredLayout === 'carousel' && !carouselAllowed() ? 'grid' : preferredLayout;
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
    if (btn.dataset.layout === 'carousel') btn.hidden = !carouselAllowed();
    btn.setAttribute('aria-pressed', String(btn.dataset.layout === layout));
  }
  syncGridPanels();
  // The carousel has no search: one in progress is cleared.
  if (layout === 'carousel' && (browse.query || !findBar.hidden)) closeSearch();
  if (before !== layout) refreshBrowsing();
}

function setLayout(layout) {
  preferredLayout = layout;
  storageSet(localStorage, 'layout', layout);
  applyLayout();
}

for (const btn of layoutButtons) {
  btn.addEventListener('click', () => {
    setLayout(btn.dataset.layout);
    // Home has no carousel of its own: choosing the carousel there goes to the albums.
    if (btn.dataset.layout === 'carousel' && currentTab === 'home') setTab('albums');
  });
}
carouselQuery.addEventListener('change', applyLayout);
// The carousel browses in levels, the other layouts with chips.
function refreshBrowsing() {
  if (browse.albums.length) applySearch();
}

// An opened tile moves to its own full-width row; keep it in view.
