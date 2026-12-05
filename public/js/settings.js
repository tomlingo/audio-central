// Audio Central: Settings, short messages, converted songs, confirmations.

// ---- Settings ----

const settingsUi = {
  dialog: document.getElementById('settings-dialog'),
  form: document.getElementById('settings-form'),
  nameInput: document.getElementById('device-name-input'),
  input: document.getElementById('music-dir'),
  savedMusicDir: '',
  canEdit: false,
  browse: document.getElementById('browse-folders'),
  note: document.getElementById('settings-note'),
  browser: document.getElementById('folder-browser'),
  up: document.getElementById('folder-up'),
  current: document.getElementById('folder-current'),
  list: document.getElementById('folder-list'),
  choose: document.getElementById('folder-choose'),
  message: document.getElementById('settings-message'),
  save: document.getElementById('settings-save'),
  cancel: document.getElementById('settings-cancel'),
  browsePath: '',
  parentPath: null,
  target: null,      // the field "Use this folder" fills (the welcome borrows the browser)
};

function settingsMessage(text, isError = false) {
  settingsUi.message.textContent = text;
  settingsUi.message.classList.toggle('error', isError);
}

// The music folder, CD ripping and converted songs affect everyone, so they're
// only shown (and can only be changed) on the host computer itself.
const hostSettings = document.getElementById('host-settings');

async function openSettings() {
  settingsMessage('');
  settingsUi.browser.hidden = true;
  settingsUi.nameInput.value = me.name;
  hostSettings.hidden = !isHost;
  showCdSettings(cdUi.state);
  if (isHost) {
    showCacheSummary();
    showBackups();
  }
  for (const radio of document.querySelectorAll('input[name="remote-play"]')) {
    radio.checked = radio.value === me.remotePolicy;
  }
  document.getElementById('remote-fullscreen').checked = me.remoteFullScreen;
  settingsUi.dialog.showModal();
  try {
    const s = await (await fetch('/api/settings')).json();
    isHost = Boolean(s.isHost);
    document.documentElement.classList.toggle('is-host', isHost);
    if (hostSettings.hidden === isHost) {
      hostSettings.hidden = !isHost;
      if (isHost) {
        showCacheSummary();
        showBackups();
      }
    }
    settingsUi.savedMusicDir = s.musicDir ?? '';
    settingsUi.canEdit = s.canEdit;
    settingsUi.input.value = s.musicDir ?? '';
    settingsUi.input.placeholder = s.canEdit ? '' : 'Set on the host computer';
    settingsUi.input.disabled = !s.canEdit;
    settingsUi.browse.disabled = !s.canEdit;
    settingsUi.note.textContent = s.canEdit
      ? 'Albums and songs are read from this folder and its subfolders.'
      : 'The music folder can only be changed on the host computer itself (open http://localhost:3000 there).';
  } catch (err) {
    settingsMessage(`Couldn't load settings: ${err.message}`, true);
  }
}

async function showFolder(folderPath) {
  try {
    const res = await fetch(`/api/folders?path=${encodeURIComponent(folderPath)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);

    settingsUi.browsePath = data.path;
    settingsUi.parentPath = data.parent;
    settingsUi.current.textContent = data.path || 'This computer';
    settingsUi.up.disabled = data.parent === null;
    settingsUi.choose.disabled = !data.path;

    const items = data.folders.map(f => {
      const li = el('li');
      const btn = el('button', 'folder-item');
      btn.innerHTML = '<svg class="folder-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h3.6a2 2 0 0 1 1.4.6L12 6h6.5A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z"/></svg>';
      btn.append(el('span', null, f.name));
      btn.type = 'button';
      btn.addEventListener('click', () => showFolder(f.path));
      li.append(btn);
      return li;
    });
    if (!items.length) items.push(el('li', 'folder-empty', 'No subfolders'));
    settingsUi.list.replaceChildren(...items);
    settingsMessage('');
  } catch (err) {
    settingsMessage(err.message, true);
  }
}

// ---- Short messages ----
// A note that appears above the player bar for a few seconds (instead of a pop-up box).

let toastTimer = null;
function showToast(text, { error = false, ms = 6000 } = {}) {
  const toast = document.getElementById('toast');
  toast.textContent = text;
  toast.classList.toggle('error', error);
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, ms);
}

// ---- Converted songs (the FLAC cache on the host) ----

const cacheUi = {
  summary: document.getElementById('cache-summary'),
  clear: document.getElementById('cache-clear'),
  info: null,
};

// "Are you sure?" for anything that can't be undone. Resolves to true for OK.
// Cancel has the focus, so pressing Enter by accident does nothing.
const confirmUi = {
  dialog: document.getElementById('confirm-dialog'),
  title: document.getElementById('confirm-title'),
  text: document.getElementById('confirm-text'),
  ok: document.getElementById('confirm-ok'),
};

function confirmAction({ title, text, ok }) {
  confirmUi.title.textContent = title;
  confirmUi.text.textContent = text;
  confirmUi.ok.textContent = ok;
  confirmUi.dialog.returnValue = '';
  confirmUi.dialog.showModal();
  return new Promise(resolve => {
    confirmUi.dialog.addEventListener('close', () => resolve(confirmUi.dialog.returnValue === 'ok'), { once: true });
  });
}

function formatBytes(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.round(bytes / 1e3)} KB`;
}

function songCount(n) {
  return `${n} ${n === 1 ? 'song' : 'songs'}`;
}

async function showCacheSummary() {
  cacheUi.clear.disabled = true;
  try {
    const res = await fetch('/api/cache');
    const info = await res.json();
    if (!res.ok) throw new Error(info.error || res.statusText);
    cacheUi.info = info;
    cacheUi.summary.textContent = info.songs
      ? `${songCount(info.songs)} · ${formatBytes(info.bytes)}`
      : 'Nothing cached';
    cacheUi.clear.disabled = info.songs === 0;
  } catch (err) {
    cacheUi.summary.textContent = `Couldn't check: ${err.message}`;
  }
}

cacheUi.clear.addEventListener('click', async () => {
  const { songs, bytes } = cacheUi.info;
  const ok = await confirmAction({
    title: 'Clear converted songs?',
    text: `This deletes ${songCount(songs)} (${formatBytes(bytes)}) converted to FLAC. ` +
      'Your original files are not touched. Songs are converted again the next time they play in a browser.',
    ok: 'Clear',
  });
  if (!ok) return;
  cacheUi.clear.disabled = true;
  cacheUi.summary.textContent = 'Clearing…';
  try {
    const result = await postJson('/api/cache/clear');
    settingsMessage(result.failed
      ? `Cleared ${songCount(result.removed)}. ${songCount(result.failed)} couldn't be deleted; try again later.`
      : `Cleared ${songCount(result.removed)} (${formatBytes(result.bytes)}).`, Boolean(result.failed));
  } catch (err) {
    settingsMessage(`Couldn't clear converted songs: ${err.message}`, true);
  }
  showCacheSummary();
});

// ---- Backups (playlists, collections, favourites and plays) ----

const backupUi = {
  download: document.getElementById('backup-download'),
  restoreFile: document.getElementById('backup-restore-file'),
  file: document.getElementById('backup-file'),
  title: document.getElementById('backup-kept-title'),
  list: document.getElementById('backup-list'),
  folder: document.getElementById('backup-folder'),
};

// "Sat 29 Nov 2026, 14:30", in this device's own way of writing dates.
const backupDate = iso => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

async function showBackups() {
  try {
    const res = await fetch('/api/backups');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    backupUi.title.textContent = `Backups on this computer (${data.backups.length})`;
    backupUi.folder.textContent = `Kept in ${data.folder}`;
    const items = data.backups.map(b => {
      const li = el('li', 'backup-item');
      li.append(el('span', 'backup-when', `${backupDate(b.created)}${b.beforeRestore ? ' · before a restore' : ''}`));
      const btn = el('button', null, 'Restore');
      btn.type = 'button';
      btn.addEventListener('click', () => restoreBackup({ name: b.name }, backupDate(b.created)));
      li.append(btn);
      return li;
    });
    if (!items.length) items.push(el('li', 'folder-empty', 'None yet: the first is made a few seconds after Audio Central starts.'));
    backupUi.list.replaceChildren(...items);
  } catch (err) {
    backupUi.list.replaceChildren(el('li', 'folder-empty', `Couldn't list backups: ${err.message}`));
  }
}

// body: { name } for a backup kept here, or { backup } for one read from a file.
async function restoreBackup(body, when) {
  const ok = await confirmAction({
    title: 'Restore this backup?',
    text: `The playlists, collections, favourites and plays from ${when} replace the ones you have now, on every device. ` +
      'A backup of how things are now is saved first, so you can go back.',
    ok: 'Restore',
  });
  if (!ok) return;
  settingsMessage('Restoring…');
  try {
    const r = await postJson('/api/backups/restore', body);
    settingsMessage(`Restored ${r.playlists} ${r.playlists === 1 ? 'playlist' : 'playlists'}, ` +
      `${r.collections} ${r.collections === 1 ? 'collection' : 'collections'}, ` +
      `${r.favourites} ${r.favourites === 1 ? 'favourite' : 'favourites'}, and plays for ${r.played} ` +
      `${r.played === 1 ? 'album or playlist' : 'albums and playlists'}.`);
  } catch (err) {
    settingsMessage(`Couldn't restore: ${err.message}`, true);
  }
  showBackups();
}

backupUi.download.addEventListener('click', () => {
  // The server names the file (audio-central-<date>.json) and the browser saves it.
  const link = el('a');
  link.href = '/api/backup';
  link.download = '';
  document.body.append(link);
  link.click();
  link.remove();
});

backupUi.restoreFile.addEventListener('click', () => backupUi.file.click());
backupUi.file.addEventListener('change', async () => {
  const file = backupUi.file.files[0];
  backupUi.file.value = '';   // choosing the same file again still counts
  if (!file) return;
  let backup;
  try {
    backup = JSON.parse(await file.text());
  } catch {
    settingsMessage(`${file.name} isn't an Audio Central backup`, true);
    return;
  }
  if (backup?.app !== 'Audio Central') {
    settingsMessage(`${file.name} isn't an Audio Central backup`, true);
    return;
  }
  restoreBackup({ backup }, backup.created ? backupDate(backup.created) : file.name);
});

document.getElementById('rescan-library').addEventListener('click', async event => {
  const btn = event.currentTarget;
  btn.disabled = true;
  settingsMessage('Rescanning…');
  try {
    const r = await postJson('/api/library/rescan');
    settingsMessage(`${r.changed ? 'Updated' : 'No changes'}: ${r.albums} albums, ${r.songs} songs.`);
  } catch (err) {
    settingsMessage(`Couldn't rescan: ${err.message}`, true);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('open-settings').addEventListener('click', openSettings);
settingsUi.cancel.addEventListener('click', () => settingsUi.dialog.close());
settingsUi.browse.addEventListener('click', () => {
  settingsUi.browser.hidden = !settingsUi.browser.hidden;
  if (!settingsUi.browser.hidden) showFolder(settingsUi.input.value);
});
settingsUi.up.addEventListener('click', () => showFolder(settingsUi.parentPath ?? ''));
settingsUi.choose.addEventListener('click', () => {
  (settingsUi.target ?? settingsUi.input).value = settingsUi.browsePath;
  settingsUi.browser.hidden = true;
});

settingsUi.form.addEventListener('submit', async event => {
  event.preventDefault();
  const name = settingsUi.nameInput.value.trim().slice(0, 40);
  if (!name) {
    settingsMessage('Give this device a name', true);
    settingsUi.nameInput.focus();
    return;
  }
  const folderChanged = settingsUi.canEdit && settingsUi.input.value.trim() !== settingsUi.savedMusicDir;

  settingsUi.save.disabled = true;
  try {
    // Check the folder first, so a bad folder doesn't half-save the settings.
    let result = null;
    if (folderChanged) {
      settingsMessage('Checking folder…');
      result = await postJson('/api/settings', { musicDir: settingsUi.input.value });
    }
    if (name !== me.name) renameDevice(name);
    const policy = document.querySelector('input[name="remote-play"]:checked')?.value;
    if (policy && policy !== me.remotePolicy) {
      me.remotePolicy = policy;
      storageSet(localStorage, 'remotePlay', policy);
      reportState();   // other devices' pickers update
    }
    me.remoteFullScreen = document.getElementById('remote-fullscreen').checked;
    storageSet(localStorage, 'remoteFullScreen', me.remoteFullScreen ? 'on' : 'off');
    const cdOptions = readCdSettings();
    if (cdOptions) renderCd(await postJson('/api/cd/options', cdOptions));
    settingsUi.dialog.close();
    if (result?.songCount === 0) {
      showToast(`Saved, but no music files were found in ${result.musicDir}.`, { error: true });
    }
    // After a folder change, every open page (this one included) reloads its library.
  } catch (err) {
    settingsMessage(err.message, true);
  } finally {
    settingsUi.save.disabled = false;
  }
});

// CD ripping options in the settings dialog (shown when the host can rip CDs).
const cdSettingsUi = {
  group: document.getElementById('cd-settings'),
  formats: document.querySelectorAll('input[name="cd-format"]'),
  autoRip: document.getElementById('cd-autorip'),
  eject: document.getElementById('cd-eject-done'),
};

function showCdSettings(s) {
  cdSettingsUi.group.hidden = !s?.supported || !isHost;
  if (!s?.supported || !isHost) return;
  cdSettingsUi.formats.forEach(r => {
    // Only the formats the host can rip to (AAC needs ffmpeg).
    r.closest('label').hidden = !(r.value in s.formats);
    r.checked = r.value === s.options.format;
  });
  cdSettingsUi.autoRip.checked = s.options.autoRip;
  cdSettingsUi.eject.checked = s.options.eject;
}

// The options to save, or null if nothing changed.
function readCdSettings() {
  const s = cdUi.state;
  if (!s?.supported || !isHost) return null;
  const format = [...cdSettingsUi.formats].find(r => r.checked)?.value ?? s.options.format;
  const options = { format, autoRip: cdSettingsUi.autoRip.checked, eject: cdSettingsUi.eject.checked };
  const changed = Object.entries(options).some(([k, v]) => s.options[k] !== v);
  return changed ? options : null;
}

// Reload the album list but keep playing: re-point the player at the new rows.
async function refreshLibrary() {
  const playingPath = player.tracks[player.index]?.path;
  // Keep the album that's open open after it's drawn again.
  const openFolder = libraryEl.querySelector(':scope > details.album[open]')?.dataset.folder;
  cache.badges.clear();
  songsByPath.clear();
  await loadLibrary();
  if (openFolder !== undefined) {
    const again = [...libraryEl.querySelectorAll(':scope > details.album')].find(d => d.dataset.folder === openFolder);
    if (again) {
      setItemOpen(again, true, { animate: false });
      syncGridPanels();
    }
  }
  // Songs from a playlist are re-pointed when the playlists are drawn again.
  const entry = !player.playlistId && playingPath && songsByPath.get(playingPath);
  if (entry) {
    player.tracks = entry.tracks;
    player.rows = entry.rows;
    player.index = entry.index;
  }
  updateButtons();
}

// Start over with the library from the new music folder.
function reloadLibrary() {
  clientStop();
  cache.status.clear();
  cache.badges.clear();
  songsByPath.clear();
  summaryEl.className = '';
  summaryEl.textContent = 'Loading library…';
  summaryEl.hidden = false;
  libraryEl.replaceChildren();
  if (target === 'host') pollHost();
  loadLibrary();
}
