// Audio Central: Edit album (on the host computer's desktop only).
//
// For albums MusicBrainz doesn't know (a mix, a local band's CD...): the album's
// title, artist, year and genre, each song's number, disc, title and artist, and the
// cover. Saved into the music files' own tags, so the edits are kept even if
// Audio Central's own data is lost, and other music players see them too.

const editUi = {
  dialog: document.getElementById('edit-dialog'),
  form: document.getElementById('edit-form'),
  cover: document.getElementById('edit-cover'),
  changeCover: document.getElementById('edit-change-cover'),
  album: document.getElementById('edit-album-title'),
  albumArtist: document.getElementById('edit-album-artist'),
  year: document.getElementById('edit-year'),
  genre: document.getElementById('edit-genre'),
  rows: document.getElementById('edit-tracks'),
  status: document.getElementById('edit-status'),
  rename: document.getElementById('edit-rename'),
  preview: document.getElementById('edit-rename-preview'),
  previewTimer: null,
  previewId: 0,
  save: document.getElementById('edit-save'),
  cancel: document.getElementById('edit-cancel'),
  current: null,    // the album being edited (from the library)
  original: '',     // what the form held when it opened, to notice changes
};

// The "Edit album…" button in an open album (shown on the host's desktop only, by CSS).
function editAlbumButton(album) {
  const btn = el('button', 'section-btn edit-album-btn', 'Edit album…');
  btn.type = 'button';
  btn.addEventListener('click', () => openEditAlbum(album));
  return btn;
}

function editStatus(text, isError = false) {
  editUi.status.textContent = text;
  editUi.status.classList.toggle('error', isError);
}

function showEditCover() {
  const details = [...libraryEl.querySelectorAll('details.album')].find(d => d.dataset.folder === editUi.current?.folder);
  const src = details?.dataset.art;
  editUi.cover.replaceChildren();
  editUi.cover.classList.toggle('no-art', !src);
  if (src) {
    const img = el('img');
    img.alt = '';
    img.src = src;
    img.onerror = () => { img.remove(); editUi.cover.classList.add('no-art'); };
    editUi.cover.append(img);
  }
}

function formSnapshot() {
  return JSON.stringify([...editUi.form.querySelectorAll('input')].map(i => (i.type === 'checkbox' ? i.checked : i.value)));
}

// What the form would save.
function editedAlbum() {
  return {
    folder: editUi.current.folder,
    album: {
      album: editUi.album.value.trim(),
      albumArtist: editUi.albumArtist.value.trim(),
      year: editUi.year.value.trim(),
      genre: editUi.genre.value.trim(),
    },
    tracks: [...editUi.rows.children].map(row => ({
      path: row.dataset.path,
      disc: row.querySelector('.edit-disc').value,
      track: row.querySelector('.edit-no').value,
      title: row.querySelector('.edit-title').value,
      artist: row.querySelector('.edit-artist').value,
    })),
    rename: editUi.rename.checked,
  };
}

// The new folder and file names, worked out by the server as you type.
function schedulePreview() {
  clearTimeout(editUi.previewTimer);
  if (!editUi.rename.checked) {
    editUi.preview.hidden = true;
    return;
  }
  editUi.previewTimer = setTimeout(showRenamePreview, 300);
}

async function showRenamePreview() {
  const id = ++editUi.previewId;
  const body = editedAlbum();
  if (!body.album.album || !body.album.albumArtist || !body.tracks.length) {
    editUi.preview.hidden = true;
    return;
  }
  try {
    const { preview } = await postJson('/api/albums/tags', { ...body, dryRun: true });
    if (id !== editUi.previewId || !editUi.rename.checked) return;
    const lines = [];
    if (preview.keptBecause) lines.push(el('p', 'edit-rename-note', preview.keptBecause));
    if (preview.folderChanges) {
      const p = el('p');
      p.append('Folder: ', el('strong', null, preview.folder.split('/').pop()));
      lines.push(p);
    }
    const shown = preview.files.slice(0, 6);
    for (const f of shown) {
      const p = el('p', 'edit-rename-file');
      p.append(el('span', 'edit-rename-old', f.from), ' → ', el('span', null, f.to));
      lines.push(p);
    }
    if (preview.files.length > shown.length) lines.push(el('p', 'edit-rename-note', `and ${preview.files.length - shown.length} more`));
    if (!preview.folderChanges && !preview.files.length) lines.push(el('p', 'edit-rename-note', 'The names already match.'));
    editUi.preview.replaceChildren(...lines);
    editUi.preview.hidden = false;
  } catch (err) {
    if (id !== editUi.previewId) return;
    editUi.preview.replaceChildren(el('p', 'edit-rename-note', err.message));
    editUi.preview.hidden = false;
  }
}

async function openEditAlbum(album) {
  editUi.current = album;
  editUi.rows.replaceChildren();
  editStatus('Reading the songs’ tags…');
  editUi.save.disabled = true;
  for (const input of [editUi.album, editUi.albumArtist, editUi.year, editUi.genre]) input.value = '';
  showEditCover();
  editUi.dialog.showModal();
  try {
    const params = new URLSearchParams({ folder: album.folder, album: album.album, artist: album.artist });
    const res = await fetch(`/api/albums/tags?${params}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    editUi.album.value = data.album.album ?? '';
    editUi.albumArtist.value = data.album.albumArtist ?? '';
    editUi.year.value = data.album.year ?? '';
    editUi.genre.value = data.album.genre ?? '';
    editUi.rows.replaceChildren(...data.tracks.map(editRow));
    editUi.rename.checked = Boolean(data.renameByDefault);
    editUi.preview.hidden = true;
    editUi.original = formSnapshot();
    schedulePreview();
    const locked = data.tracks.filter(t => !t.editable).length;
    editStatus(!data.canSave
      ? 'Saving needs ffmpeg, which isn’t installed on this computer.'
      : locked
        ? `${songCount(locked)} can’t hold tags (WAV or plain AAC files) and won’t change.`
        : 'Changes are saved into the music files themselves.', !data.canSave);
    editUi.save.disabled = !data.canSave;
  } catch (err) {
    editStatus(`Couldn't read the album: ${err.message}`, true);
  }
}

function editRow(track) {
  const row = el('div', 'edit-row');
  row.dataset.path = track.path;
  const input = (cls, value, label, attrs = {}) => {
    const i = el('input', `text-input ${cls}`);
    i.type = attrs.type ?? 'text';
    i.value = value ?? '';
    i.setAttribute('aria-label', label);
    i.autocomplete = 'off';
    i.spellcheck = false;
    Object.assign(i, attrs.props ?? {});
    i.disabled = !track.editable;
    return i;
  };
  row.append(
    input('edit-disc', track.disc, `Disc for ${track.file}`, { type: 'number', props: { min: 1, max: 99, placeholder: '–' } }),
    input('edit-no', track.track, `Number for ${track.file}`, { type: 'number', props: { min: 1, max: 999 } }),
    input('edit-title', track.title, `Title for ${track.file}`),
    input('edit-artist', track.artist, `Artist for ${track.file}`, { props: { placeholder: 'Album artist' } }),
  );
  row.title = track.file;
  return row;
}

async function saveAlbumEdits() {
  const album = editUi.album.value.trim();
  const albumArtist = editUi.albumArtist.value.trim();
  if (!album || !albumArtist) {
    editStatus('An album needs a title and an album artist.', true);
    (album ? editUi.albumArtist : editUi.album).focus();
    return;
  }
  const year = editUi.year.value.trim();
  if (year && !/^\d{4}$/.test(year)) {
    editStatus('The year should be four digits, like 1994.', true);
    editUi.year.focus();
    return;
  }
  if (formSnapshot() === editUi.original) {
    editUi.dialog.close();
    return;
  }
  const body = editedAlbum();
  editUi.save.disabled = true;
  editStatus(`Saving ${songCount(body.tracks.length)}…`);
  try {
    const result = await postJson('/api/albums/tags', body);
    if (result.failed?.length) {
      const names = result.failed.map(f => `${f.path.split('/').pop()}: ${f.error}`).join('; ');
      const notRenamed = body.rename ? ' Nothing was renamed.' : '';
      editStatus(`Saved ${songCount(result.saved)}, but ${songCount(result.failed.length)} couldn’t be saved — ${names}.${notRenamed}`, true);
      editUi.original = formSnapshot();
      refreshLibrary();
      return;
    }
    if (result.renamed?.error) {
      editStatus(`Saved the tags, but couldn’t rename: ${result.renamed.error}`, true);
      editUi.original = formSnapshot();
      refreshLibrary();
      return;
    }
    editUi.dialog.close();
    const renamedNote = result.renamed?.folderError ? ` The folder wasn’t renamed: ${result.renamed.folderError}.` : '';
    showToast(result.saved || result.renamed?.songs ? `Saved ${album}.${renamedNote}` : 'Nothing to change', { error: Boolean(renamedNote) });
    const newFolder = result.renamed?.folder;
    await refreshLibrary();
    // Keep the album open under its new folder name.
    if (newFolder && newFolder !== body.folder) {
      const details = [...libraryEl.querySelectorAll('details.album')].find(d => d.dataset.folder === newFolder);
      if (details) openOnly(details, { animate: false });
    }
  } catch (err) {
    editStatus(`Couldn't save: ${err.message}`, true);
  } finally {
    editUi.save.disabled = false;
  }
}

editUi.form.addEventListener('input', schedulePreview);
editUi.rename.addEventListener('change', schedulePreview);

editUi.form.addEventListener('submit', event => {
  event.preventDefault();
  saveAlbumEdits();
});
editUi.changeCover.addEventListener('click', () => openCoverDialog(editUi.current));
editUi.cancel.addEventListener('click', async () => {
  if (formSnapshot() !== editUi.original && editUi.original) {
    const ok = await confirmAction({ title: 'Discard changes?', text: 'Your changes to this album haven’t been saved.', ok: 'Discard' });
    if (!ok) return;
  }
  editUi.dialog.close();
});
// Esc: the same as Cancel.
editUi.dialog.addEventListener('cancel', event => {
  event.preventDefault();
  editUi.cancel.click();
});
