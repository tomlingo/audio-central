// Audio Central: Playlists: drawing, naming, adding and removing songs.

// ---- Playlists ----
// Kept on the host in data/playlists. Songs are found in the library by path, so a
// playlist plays the same files (and uses the same AAC cache) as the albums.

const playlistsEl = document.getElementById('playlists');
const playlistState = {
  lists: [],            // playlists from the server
  views: new Map(),     // id -> { tracks, rows } as drawn on this page
  open: new Set(),      // ids of playlists the listener has opened
  loaded: false,
};

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// The library's copy of a song (with its play URL), or null if it isn't there.
function libraryTrack(path) {
  const entry = songsByPath.get(path);
  return entry ? entry.tracks[entry.index] : null;
}

// What a playlist stores about a song: enough to show it even if the file goes missing.
function trackSnapshot(track, albumName) {
  return { path: track.path, title: track.title, artist: track.artist, album: albumName ?? songsByPath.get(track.path)?.album ?? '' };
}

async function loadPlaylists() {
  try {
    playlistState.lists = (await api('GET', '/api/playlists')).playlists;
    playlistState.loaded = true;
  } catch (err) {
    playlistsEl.replaceChildren(el('p', 'section-empty error', `Couldn't load playlists: ${err.message}`));
    return;
  }
  renderPlaylists();
  if (addUi.dialog.open) renderAddList();
}

function renderPlaylists() {
  playlistState.views.clear();
  setTabCount('playlists', playlistState.lists.length);
  if (playlistState.lists.length) {
    playlistsEl.replaceChildren(...playlistState.lists.map(renderPlaylist));
  } else {
    playlistsEl.replaceChildren(el('p', 'section-empty', 'No playlists yet. Create one, then use + next to any song to add it.'));
  }
  // Keep playing from the redrawn playlist, so highlighting and skipping still work.
  const view = player.playlistId && playlistState.views.get(player.playlistId);
  const playingPath = player.tracks[player.index]?.path;
  const index = view ? view.tracks.findIndex(t => t.path === playingPath) : -1;
  if (index >= 0) {
    player.tracks = view.tracks;
    player.rows = view.rows;
    player.index = index;
  }
  if (browse.query) applySearch();
  syncGridPanels();
  updateButtons();
  refreshDownloads();
}

function renderPlaylist(list) {
  const details = el('details', 'album playlist');
  details.open = playlistState.open.has(list.id);
  details.addEventListener('toggle', () => {
    if (details.open) playlistState.open.add(list.id); else playlistState.open.delete(list.id);
  });

  // Songs still in the library can play; missing ones are shown but skipped.
  const entries = list.tracks.map(saved => ({ saved, track: libraryTrack(saved.path) }));
  const tracks = entries.filter(e => e.track).map(e => e.track);
  const rows = [];
  playlistState.views.set(list.id, { tracks, rows, details });

  const summary = el('summary');
  const art = tracks.length ? songsByPath.get(tracks[0].path)?.art : null;
  if (art) details.dataset.art = art;
  summary.append(coverImage(art, 'album-cover'));
  const heading = el('div', 'album-heading');
  heading.append(el('div', 'album-title', list.name));
  const total = tracks.reduce((n, t) => n + (t.duration || 0), 0);
  const missing = entries.length - tracks.length;
  const meta = [songCount(list.tracks.length), formatTime(total), missing && `${missing} missing`].filter(Boolean).join(' · ');
  const metaRow = el('div', 'album-meta');
  metaRow.append(el('span', null, meta));
  heading.append(metaRow);
  summary.append(heading);

  const actions = el('div', 'album-actions');
  const playAllBtn = playAllButton(list.name, () => playAll(tracks, rows, list.id));
  playAllBtn.disabled = !tracks.length;
  actions.append(starButton(`playlist:${list.id}`, list.name), playAllBtn);
  summary.append(actions);
  details.append(summary);

  if (entries.length) {
    const ol = el('ol', 'tracks');
    entries.forEach(({ saved, track }, position) => {
      const li = el('li');
      if (track) {
        const index = rows.length;
        const btn = el('button', 'play-btn', '▶');
        btn.type = 'button';
        btn.dataset.title = track.title;
        btn.setAttribute('aria-label', `Play ${track.title}`);
        btn.addEventListener('click', () => onPlayClick(tracks, rows, index, list.id));
        li.append(btn);
        rows.push(li);
      } else {
        li.classList.add('missing');
        li.title = 'This song is no longer in the music folder';
        li.append(el('span', 'play-btn placeholder', '–'));
      }
      li.append(el('span', 'track-no', position + 1));
      const title = el('span', 'track-title', saved.title || saved.path);
      const sub = [saved.artist, saved.album].filter(Boolean).join(' · ');
      if (sub) title.append(el('span', 'track-sub', sub));
      li.append(title);
      li.append(el('span', 'track-time', formatTime(track?.duration)));
      const remove = el('button', 'row-btn remove-btn', '✕');
      remove.type = 'button';
      remove.title = 'Remove from playlist';
      remove.setAttribute('aria-label', `Remove ${saved.title} from ${list.name}`);
      remove.addEventListener('click', () => removeFromPlaylist(list, position));
      li.append(remove);
      ol.append(li);
    });
    details.append(ol);
  } else {
    details.append(el('p', 'playlist-empty', 'No songs yet. Use + next to any song in an album to add it.'));
  }

  const tools = el('div', 'playlist-tools');
  const rename = el('button', 'section-btn', 'Rename');
  rename.type = 'button';
  rename.addEventListener('click', () => renamePlaylist(list));
  const del = el('button', 'section-btn danger', 'Delete playlist');
  del.type = 'button';
  del.addEventListener('click', () => deletePlaylist(list));
  tools.append(
    downloadControl({ key: `playlist:${list.id}`, tracks: () => tracks, art, name: list.name }),
    rename, del,
  );
  details.append(tools);
  return details;
}

async function removeFromPlaylist(list, position) {
  const tracks = list.tracks.filter((_, i) => i !== position);
  try {
    await api('PATCH', `/api/playlists/${list.id}`, { tracks });
    await loadPlaylists();
  } catch (err) {
    showToast(`Couldn't remove the song: ${err.message}`, { error: true });
  }
}

async function deletePlaylist(list) {
  const ok = await confirmAction({
    title: 'Delete playlist?',
    text: `“${list.name}” will be deleted. The ${songCount(list.tracks.length)} in it stay in your library.`,
    ok: 'Delete',
  });
  if (!ok) return;
  try {
    await api('DELETE', `/api/playlists/${list.id}`);
    playlistState.open.delete(list.id);
    if (player.playlistId === list.id) player.playlistId = null;
    await loadPlaylists();
  } catch (err) {
    showToast(`Couldn't delete the playlist: ${err.message}`, { error: true });
  }
}

// ---- Naming a playlist (new or rename) ----

const nameUi = {
  dialog: document.getElementById('name-dialog'),
  form: document.getElementById('name-form'),
  title: document.getElementById('name-title'),
  input: document.getElementById('name-input'),
  message: document.getElementById('name-message'),
  save: document.getElementById('name-save'),
  cancel: document.getElementById('name-cancel'),
  onSave: null,
};

// Shows the name dialog. onSave(name) does the work; if it throws, the error is
// shown and the dialog stays open so the name can be fixed.
function askName({ title, value = '', save, onSave }) {
  nameUi.title.textContent = title;
  nameUi.save.textContent = save;
  nameUi.input.value = value;
  nameUi.message.textContent = '';
  nameUi.message.classList.remove('error');
  nameUi.onSave = onSave;
  nameUi.dialog.showModal();
  nameUi.input.select();
}

nameUi.form.addEventListener('submit', async event => {
  event.preventDefault();
  const name = nameUi.input.value.trim();
  if (!name) return;
  nameUi.save.disabled = true;
  try {
    await nameUi.onSave(name);
    nameUi.dialog.close();
  } catch (err) {
    nameUi.message.textContent = err.message;
    nameUi.message.classList.add('error');
  } finally {
    nameUi.save.disabled = false;
  }
});
nameUi.cancel.addEventListener('click', () => nameUi.dialog.close());

function newPlaylist(tracks = []) {
  return new Promise(resolve => {
    askName({
      title: 'New playlist',
      save: 'Create',
      onSave: async name => {
        const playlist = await api('POST', '/api/playlists', { name, tracks });
        for (const d of openItems()) setItemOpen(d, false, { animate: false });
        playlistState.open = new Set([playlist.id]);
        await loadPlaylists();
        resolve(playlist);
      },
    });
    nameUi.dialog.addEventListener('close', () => resolve(null), { once: true });
  });
}

function renamePlaylist(list) {
  askName({
    title: 'Rename playlist',
    value: list.name,
    save: 'Rename',
    onSave: async name => {
      await api('PATCH', `/api/playlists/${list.id}`, { name });
      await loadPlaylists();
    },
  });
}

document.getElementById('new-playlist').addEventListener('click', () => newPlaylist());

// ---- Adding a song to a playlist ----

const addUi = {
  dialog: document.getElementById('add-dialog'),
  song: document.getElementById('add-song'),
  list: document.getElementById('add-list'),
  message: document.getElementById('add-message'),
  newBtn: document.getElementById('add-new'),
  done: document.getElementById('add-done'),
  tracks: [],
  added: new Map(),   // playlist id -> paths added while this box is open (can be undone)
};

function addToPlaylistButton(track, albumName) {
  const btn = el('button', 'row-btn add-btn', '+');
  btn.type = 'button';
  btn.title = 'Add to a playlist';
  btn.setAttribute('aria-label', `Add ${track.title} to a playlist`);
  btn.addEventListener('click', () => {
    openAddDialog([trackSnapshot(track, albumName)], [track.title, track.artist].filter(Boolean).join(' — '));
  });
  return btn;
}

// tracks: the songs to add (one song, or a whole album). label says what they are.
// The closing button says Cancel until something has been added, then Done.
function setAddDone(added) {
  addUi.done.textContent = added ? 'Done' : 'Cancel';
  addUi.done.classList.toggle('primary', added);
}

function openAddDialog(tracks, label) {
  addUi.tracks = tracks;
  addUi.song.textContent = tracks.length > 1 ? `${label} (${songCount(tracks.length)})` : label;
  addUi.added = new Map();
  addUi.message.textContent = '';
  addUi.message.classList.remove('error');
  setAddDone(false);
  renderAddList();
  addUi.dialog.showModal();
}

// One button per playlist; ones that already have the song say so.
function renderAddList() {
  const items = playlistState.lists.map(list => {
    const inList = new Set(list.tracks.map(t => t.path));
    const already = addUi.tracks.filter(t => inList.has(t.path)).length;
    const has = already === addUi.tracks.length;
    // Added while this box is open: tapping again takes those songs back out.
    const undoable = addUi.added.get(list.id)?.length > 0;
    let meta = songCount(list.tracks.length);
    if (undoable) meta = '✓ Added · tap to undo';
    else if (has) meta = addUi.tracks.length > 1 ? '✓ All added' : '✓ Added';
    else if (already) meta = `${already} of ${addUi.tracks.length} already in it`;
    const li = el('li');
    const btn = el('button', `add-choice${has || undoable ? ' added' : ''}${undoable ? ' undoable' : ''}`);
    btn.type = 'button';
    btn.disabled = has && !undoable;
    btn.append(el('span', 'add-choice-name', list.name));
    btn.append(el('span', 'add-choice-meta', meta));
    btn.addEventListener('click', () => (undoable ? undoAdd(list) : addTo(list)));
    li.append(btn);
    return li;
  });
  if (!items.length) items.push(el('li', 'section-empty', 'No playlists yet.'));
  addUi.list.replaceChildren(...items);
}

async function addTo(list) {
  try {
    const { added, addedPaths } = await api('POST', `/api/playlists/${list.id}/tracks`, { tracks: addUi.tracks });
    if (addedPaths?.length) addUi.added.set(list.id, addedPaths);
    addUi.message.textContent = addUi.tracks.length > 1
      ? `Added ${songCount(added)} to ${list.name}.`
      : `Added to ${list.name}.`;
    setAddDone(true);
    addUi.message.classList.remove('error');
    await loadPlaylists();
  } catch (err) {
    addUi.message.textContent = `Couldn't add it: ${err.message}`;
    addUi.message.classList.add('error');
  }
}

// Take back out the songs this box just added to a playlist. Songs that were
// already in the playlist before are left alone.
async function undoAdd(list) {
  const paths = new Set(addUi.added.get(list.id) ?? []);
  const current = playlistState.lists.find(l => l.id === list.id) ?? list;
  try {
    await api('PATCH', `/api/playlists/${list.id}`, { tracks: current.tracks.filter(t => !paths.has(t.path)) });
    addUi.added.delete(list.id);
    addUi.message.textContent = `Removed from ${list.name}.`;
    addUi.message.classList.remove('error');
    setAddDone(addUi.added.size > 0);
    await loadPlaylists();
  } catch (err) {
    addUi.message.textContent = `Couldn't undo: ${err.message}`;
    addUi.message.classList.add('error');
  }
}

addUi.newBtn.addEventListener('click', async () => {
  const playlist = await newPlaylist(addUi.tracks);
  if (playlist) {
    addUi.added.set(playlist.id, playlist.tracks.map(t => t.path));
    renderAddList();
    setAddDone(true);
    addUi.message.textContent = `Added to ${playlist.name}.`;
    addUi.message.classList.remove('error');
  }
});
