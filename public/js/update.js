// Audio Central: New versions (the Updates part of Settings, on the host computer).

const updateUi = {
  settingsButton: document.getElementById('open-settings'),
  group: document.getElementById('update-settings'),
  summary: document.getElementById('update-summary'),
  note: document.getElementById('update-note'),
  notes: document.getElementById('update-notes'),
  check: document.getElementById('update-check'),
  install: document.getElementById('update-install'),
  state: null,
  updatingFrom: null,    // the version running when Update was chosen on this page
};

// The note under the version: what's happening, what went wrong, or what to do.
function updateNote(s) {
  if (s.status === 'downloading') return `Downloading Audio Central ${s.latest}: ${s.progress}%`;
  if (s.status === 'installing') return 'Choose Yes when Windows asks for permission. Audio Central then closes, updates and starts again by itself.';
  if (s.error) return s.error;
  if (s.available) {
    return s.canInstall
      ? `Audio Central ${s.latest} is available.`
      : `Audio Central ${s.latest} is available. This copy can't update itself: see What's new for the installer.`;
  }
  if (s.status === 'checking') return 'Checking…';
  return s.checked ? `This is the latest version. Checked ${backupDate(s.checked)}.` : 'Not checked yet.';
}

function renderUpdate(s) {
  updateUi.state = s;
  const busy = s.status !== 'idle';
  const offer = isHost && s.available;
  updateUi.settingsButton.classList.toggle('has-update', offer);
  updateUi.settingsButton.title = offer ? `Audio Central ${s.latest} is available` : '';
  updateUi.group.hidden = !s.enabled;
  updateUi.summary.textContent = `Audio Central ${s.current}`;
  updateUi.note.textContent = updateNote(s);
  updateUi.note.classList.toggle('error', Boolean(s.error) && !busy);
  updateUi.notes.hidden = !s.available || !s.page;
  if (s.page) updateUi.notes.href = s.page;
  updateUi.check.disabled = busy;
  updateUi.install.hidden = !s.canInstall;
  updateUi.install.disabled = busy;
  updateUi.install.textContent = `Update to ${s.latest}`;
}

// On connecting, and again after the server has been away. The page that asked for an
// update loads again once the new version answers, as its own files have changed too.
async function refreshUpdate() {
  let s;
  try {
    s = await (await fetchQuick('/api/update')).json();
  } catch {
    return;    // the next connection tries again
  }
  if (updateUi.updatingFrom && s.current !== updateUi.updatingFrom) {
    storageSet(sessionStorage, 'updatedTo', s.current);
    location.reload();
    return;
  }
  renderUpdate(s);
}

updateUi.check.addEventListener('click', async () => {
  settingsMessage('');
  try {
    renderUpdate(await postJson('/api/update/check'));
  } catch (err) {
    settingsMessage(err.message, true);
  }
});

updateUi.install.addEventListener('click', async () => {
  const { current, latest } = updateUi.state;
  const ok = await confirmAction({
    title: `Update to Audio Central ${latest}?`,
    text: 'Music stops on every device while Audio Central updates, which takes a minute or two. ' +
      'Your music, playlists and settings stay as they are. Windows asks for permission on this computer first.',
    ok: 'Update',
  });
  if (!ok) return;
  settingsMessage('');
  updateUi.updatingFrom = current;
  try {
    // Progress arrives as 'update' events.
    await postJson('/api/update/install');
  } catch (err) {
    settingsMessage(err.message, true);
  }
});

// Just updated from this page: say so.
{
  const updatedTo = storageGet(sessionStorage, 'updatedTo');
  if (updatedTo) {
    sessionStorage.removeItem('updatedTo');
    showToast(`Updated to Audio Central ${updatedTo}`);
  }
}
