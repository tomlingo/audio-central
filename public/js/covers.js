// Audio Central: Change cover (on the host computer only).
//
// When the cover found online is wrong, pick the right one from MusicBrainz, use an
// image file, or have no cover. The server saves it as cover.jpg in the album folder.

const coverUi = {
  dialog: document.getElementById('cover-dialog'),
  album: document.getElementById('cover-album-name'),
  artistInput: document.getElementById('cover-artist'),
  albumInput: document.getElementById('cover-album'),
  search: document.getElementById('cover-search'),
  status: document.getElementById('cover-status'),
  results: document.getElementById('cover-results'),
  file: document.getElementById('cover-file'),
  none: document.getElementById('cover-none'),
  cancel: document.getElementById('cover-cancel'),
  folder: null,
  searchId: 0,
};

// Desktop computers only (with the host check, this is the host computer itself).
document.documentElement.classList.toggle('is-computer', guessDeviceKind() === 'computer');

// The "Change cover…" button in an open album (shown on the host's desktop only, by CSS).
function changeCoverButton(album) {
  const btn = el('button', 'section-btn change-cover-btn', 'Change cover…');
  btn.type = 'button';
  btn.addEventListener('click', () => openCoverDialog(album));
  return btn;
}

function openCoverDialog(album) {
  coverUi.folder = album.folder;
  coverUi.album.textContent = `${album.album} — ${album.artist}`;
  coverUi.artistInput.value = album.artist ?? '';
  coverUi.albumInput.value = album.album ?? '';
  coverUi.results.replaceChildren();
  coverUi.file.value = '';
  coverUi.dialog.showModal();
  searchCovers({ ownTags: true });
}

async function searchCovers({ ownTags = false } = {}) {
  const id = ++coverUi.searchId;
  coverUi.status.textContent = 'Searching MusicBrainz…';
  coverUi.status.classList.remove('error');
  coverUi.results.replaceChildren();
  const params = new URLSearchParams({ folder: coverUi.folder });
  if (!ownTags) {
    params.set('artist', coverUi.artistInput.value.trim());
    params.set('album', coverUi.albumInput.value.trim());
  }
  try {
    const res = await fetch(`/api/art/candidates?${params}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    if (id !== coverUi.searchId) return;   // a newer search has started
    coverUi.status.textContent = data.candidates.length
      ? 'Choose the right cover:'
      : 'No covers found. Try a different artist or album name, or choose an image file.';
    coverUi.results.replaceChildren(...data.candidates.map(c => coverChoice(c, data.current)));
  } catch (err) {
    if (id !== coverUi.searchId) return;
    coverUi.status.textContent = err.message;
    coverUi.status.classList.add('error');
  }
}

function coverChoice(candidate, current) {
  const btn = el('button', 'cover-choice');
  btn.type = 'button';
  const img = el('img');
  img.alt = '';
  img.loading = 'lazy';
  img.src = candidate.thumb;
  btn.append(img);
  btn.append(el('span', 'cover-choice-title', candidate.title));
  btn.append(el('span', 'cover-choice-meta', [candidate.artist, candidate.year, candidate.type].filter(Boolean).join(' · ')));
  if (current?.id === candidate.id) {
    btn.classList.add('current');
    btn.append(el('span', 'cover-choice-current', 'Current'));
  }
  btn.addEventListener('click', () => saveCover({ id: candidate.id }));
  return btn;
}

// Sends the choice: { id } or { none: true } as JSON, or a File as it is.
async function saveCover(choice) {
  coverUi.status.textContent = 'Saving…';
  coverUi.status.classList.remove('error');
  for (const b of coverUi.dialog.querySelectorAll('button')) b.disabled = true;
  try {
    const isFile = choice instanceof File;
    const res = await fetch(`/api/art/cover?folder=${encodeURIComponent(coverUi.folder)}`, {
      method: 'POST',
      headers: { 'Content-Type': isFile ? choice.type : 'application/json' },
      body: isFile ? choice : JSON.stringify(choice),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    coverUi.dialog.close();
    showToast(choice.none ? 'Cover removed' : 'Cover changed');
    refreshLibrary();   // other pages are told by the server
  } catch (err) {
    coverUi.status.textContent = `Couldn't change the cover: ${err.message}`;
    coverUi.status.classList.add('error');
  } finally {
    for (const b of coverUi.dialog.querySelectorAll('button')) b.disabled = false;
  }
}

coverUi.search.addEventListener('click', () => searchCovers());
for (const input of [coverUi.artistInput, coverUi.albumInput]) {
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      searchCovers();
    }
  });
}
coverUi.file.addEventListener('change', () => {
  const file = coverUi.file.files[0];
  if (file) saveCover(file);
});
coverUi.none.addEventListener('click', () => saveCover({ none: true }));
coverUi.cancel.addEventListener('click', () => coverUi.dialog.close());
