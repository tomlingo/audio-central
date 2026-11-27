// Audio Central: Grid and carousel: the panel that shows an opened album's songs.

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
