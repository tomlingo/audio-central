// Audio Central: Collections, the household's own groups of albums.
//
// An open album's "Collections…" button lists every collection with a tick for the
// ones the album is in; ticking puts it in or takes it out. The same list makes new
// collections and renames or deletes them. Browsing by collection (a chip, and a
// choice at the carousel's top level) works like artists or genres: see groupsOf in
// browse.js. Collections are kept on the server and shared by every device.

const collectionsState = { list: [], loaded: false };

const collectionsUi = {
  dialog: document.getElementById('collections-dialog'),
  album: document.getElementById('collections-album'),
  list: document.getElementById('collections-list'),
  name: document.getElementById('collections-name'),
  create: document.getElementById('collections-create'),
  message: document.getElementById('collections-message'),
  folder: null,   // the album the dialog is for
};

async function loadCollections() {
  try {
    setCollections((await (await fetchQuick('/api/collections')).json()).collections);
  } catch {
    // Can't reach the server: no collections to show.
  }
}

// New collections (from this or any other device).
function setCollections(list) {
  collectionsState.list = Array.isArray(list) ? list : [];
  collectionsState.loaded = true;
  // Browsing a collection: it keeps up with a new name, or goes when it's deleted.
  if (browse.mode === 'collection' && browse.group) {
    const id = browse.group.key.split('|').pop();
    const now = collectionsState.list.find(c => c.id === id);
    browse.group = now ? { key: `${sortName(now.name)}|${now.id}`, name: now.name } : null;
  }
  if (collectionsUi.dialog.open) renderCollectionsList();
  if (browse.albums.length) applySearch();   // groups, counts and the carousel's choices
}

// The collections an album is in (for browsing by collection).
function collectionsOf(folder) {
  return collectionsState.list.filter(c => c.albums.includes(folder));
}

// ---- The album's button ----

function collectionsButton(album) {
  const btn = el('button', 'section-btn collections-btn', 'Collections…');
  btn.type = 'button';
  btn.addEventListener('click', () => openCollections(album));
  return btn;
}

function openCollections(album) {
  collectionsUi.folder = album.folder;
  collectionsUi.album.textContent = `${album.album} — ${album.artist}`;
  collectionsUi.name.value = '';
  collectionsMessage('');
  renderCollectionsList();
  collectionsUi.dialog.showModal();
}

function collectionsMessage(text, isError = false) {
  collectionsUi.message.textContent = text;
  collectionsUi.message.classList.toggle('error', isError);
}

function renderCollectionsList() {
  const folder = collectionsUi.folder;
  if (!collectionsState.list.length) {
    collectionsUi.list.replaceChildren(el('li', 'collections-empty', 'No collections yet. Name one below to start.'));
    return;
  }
  collectionsUi.list.replaceChildren(...collectionsState.list.map(c => {
    const li = el('li', 'collection-row');
    const label = el('label', 'collection-pick');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = c.albums.includes(folder);
    box.addEventListener('change', () => putInCollection(c, box));
    label.append(box, el('span', 'collection-name', c.name), el('span', 'collection-count', albumCount(c.albums.length)));
    const rename = collectionAction('Rename', `Rename ${c.name}`, () => startRename(li, c));
    const remove = collectionAction('Delete', `Delete ${c.name}`, () => deleteCollection(c));
    li.append(label, rename, remove);
    return li;
  }));
}

const albumCount = n => `${n} ${n === 1 ? 'album' : 'albums'}`;

// A small text button on a collection's row (Rename, Delete).
function collectionAction(text, label, onClick) {
  const btn = el('button', 'collection-action', text);
  btn.type = 'button';
  btn.setAttribute('aria-label', label);
  btn.addEventListener('click', onClick);
  return btn;
}

async function putInCollection(collection, box) {
  box.disabled = true;
  try {
    setCollections((await postJson(`/api/collections/${collection.id}/album`, { folder: collectionsUi.folder, in: box.checked })).collections);
    collectionsMessage(box.checked ? `Added to ${collection.name}` : `Taken out of ${collection.name}`);
  } catch (err) {
    box.checked = !box.checked;
    collectionsMessage(`Couldn't change ${collection.name}: ${err.message}`, true);
  } finally {
    box.disabled = false;
  }
}

// A new collection, with this album already in it.
async function createCollection() {
  const name = collectionsUi.name.value.trim();
  if (!name) {
    collectionsMessage('Type a name for the new collection', true);
    collectionsUi.name.focus();
    return;
  }
  collectionsUi.create.disabled = true;
  try {
    const { collection } = await postJson('/api/collections', { name, albums: collectionsUi.folder ? [collectionsUi.folder] : [] });
    collectionsUi.name.value = '';
    await loadCollections();
    collectionsMessage(`Made ${collection.name}${collectionsUi.folder ? ', with this album in it' : ''}`);
  } catch (err) {
    collectionsMessage(err.message, true);
  } finally {
    collectionsUi.create.disabled = false;
  }
}

// The name becomes a box to type the new one in: Enter saves, Esc leaves it.
function startRename(li, collection) {
  const label = li.querySelector('.collection-pick');
  const input = el('input', 'text-input collection-rename-input');
  input.value = collection.name;
  input.maxLength = 60;
  input.setAttribute('aria-label', `New name for ${collection.name}`);
  label.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async save => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (!save || !name || name === collection.name) {
      renderCollectionsList();
      return;
    }
    try {
      setCollections((await postJson(`/api/collections/${collection.id}/name`, { name })).collections);
      collectionsMessage(`Renamed to ${name}`);
    } catch (err) {
      renderCollectionsList();
      collectionsMessage(err.message, true);
    }
  };
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();   // close the rename, not the dialog
      event.stopPropagation();
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true));
}

async function deleteCollection(collection) {
  const ok = await confirmAction({
    title: `Delete ${collection.name}?`,
    text: `The collection goes for everyone at home. Its ${albumCount(collection.albums.length)} stay in your library.`,
    ok: 'Delete collection',
  });
  if (!ok) return;
  try {
    const res = await fetch(`/api/collections/${collection.id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    setCollections(data.collections);   // browsing it: back to the list of collections
    collectionsMessage(`Deleted ${collection.name}`);
  } catch (err) {
    collectionsMessage(`Couldn't delete ${collection.name}: ${err.message}`, true);
  }
}

collectionsUi.create.addEventListener('click', createCollection);
collectionsUi.name.addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();   // not the dialog's own submit
  createCollection();
});
