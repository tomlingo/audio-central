// Audio Central: The ⋮ menu on an open album.
//
// Holds what you only do now and then: adding the album to a playlist or collections,
// editing it, and the storage bin. Shuffle stays a button beside it. There's one menu,
// filled in each time it opens, so its choices suit the album and this device.

const albumMenu = {
  list: document.getElementById('album-menu'),
  button: null,   // the ⋮ it was opened from, while it's open
};

function albumMenuButton(album) {
  const btn = el('button', 'section-btn album-menu-btn');
  btn.type = 'button';
  btn.innerHTML = ICONS.more;
  btn.title = 'More';
  btn.setAttribute('aria-label', `More for ${album.album}`);
  btn.setAttribute('aria-haspopup', 'menu');
  btn.setAttribute('aria-expanded', 'false');
  btn.addEventListener('click', () => (albumMenu.button === btn ? closeAlbumMenu() : openAlbumMenu(album, btn)));
  return btn;
}

function albumMenuItems(album) {
  const items = [
    ['Add to playlist…', () => openAddDialog(album.tracks.map(t => trackSnapshot(t, album.album)), `${album.album} — ${album.artist}`)],
    ['Collections…', () => openCollections(album)],
  ];
  if (canEditAlbums()) items.push(['Edit album…', () => openEditAlbum(album)]);
  // Not for songs loose in the music folder, which have no album folder.
  if (album.folder) {
    items.push(null, inStorage(album)
      ? ['Take out of storage bin', () => moveToStorage(album, false)]
      : ['Dump into storage bin', () => moveToStorage(album, true)]);
  }
  return items;
}

function openAlbumMenu(album, btn) {
  closeAlbumMenu();
  albumMenu.button = btn;
  btn.setAttribute('aria-expanded', 'true');
  albumMenu.list.replaceChildren(...albumMenuItems(album).map(item => {
    if (!item) {
      const line = el('div', 'album-menu-line');
      line.setAttribute('role', 'separator');
      return line;
    }
    const [text, action] = item;
    const choice = el('button', 'album-menu-item', text);
    choice.type = 'button';
    choice.setAttribute('role', 'menuitem');
    choice.tabIndex = -1;   // the arrow keys move between them
    choice.addEventListener('click', () => {
      closeAlbumMenu({ focusButton: true });
      action();
    });
    return choice;
  }));
  albumMenu.list.setAttribute('aria-label', album.album);
  albumMenu.list.hidden = false;
  placeAlbumMenu();
  albumMenu.list.querySelector('.album-menu-item').focus({ preventScroll: true });
}

// Under the button, lined up with its right edge; above it when there's no room
// before the player bar.
function placeAlbumMenu() {
  const { list, button } = albumMenu;
  const at = button.getBoundingClientRect();
  const gap = 4;
  const bar = playerBar.hidden ? 0 : playerBar.getBoundingClientRect().height;
  const below = at.bottom + gap;
  const fits = below + list.offsetHeight <= window.innerHeight - bar - gap;
  list.style.top = `${Math.max(gap, fits ? below : at.top - gap - list.offsetHeight)}px`;
  list.style.left = `${Math.max(gap, at.right - list.offsetWidth)}px`;
}

function closeAlbumMenu({ focusButton = false } = {}) {
  const { button } = albumMenu;
  if (!button) return;
  albumMenu.button = null;
  albumMenu.list.hidden = true;
  button.setAttribute('aria-expanded', 'false');
  if (focusButton) button.focus({ preventScroll: true });
}

albumMenu.list.addEventListener('keydown', event => {
  const items = [...albumMenu.list.querySelectorAll('.album-menu-item')];
  const at = items.indexOf(document.activeElement);
  const to = {
    ArrowDown: (at + 1) % items.length,
    ArrowUp: (at - 1 + items.length) % items.length,
    Home: 0,
    End: items.length - 1,
  }[event.key];
  if (to !== undefined) items[to].focus();
  else if (event.key === 'Escape' || event.key === 'Tab') closeAlbumMenu({ focusButton: true });
  else return;
  event.preventDefault();
  event.stopPropagation();   // Esc closes the menu, not the album
});

// Anywhere else closes it, and so does anything that moves the button away from it.
document.addEventListener('pointerdown', event => {
  if (!albumMenu.list.contains(event.target) && !albumMenu.button?.contains(event.target)) closeAlbumMenu();
}, true);
window.addEventListener('scroll', () => closeAlbumMenu(), { capture: true, passive: true });
window.addEventListener('resize', () => closeAlbumMenu());
