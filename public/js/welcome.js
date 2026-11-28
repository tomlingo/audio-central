// Audio Central: The first start.
//
// The first time Audio Central is opened on the host computer (no music folder
// chosen yet), a welcome asks where the music is (the user's Music folder is
// suggested).

const welcomeUi = {
  dialog: document.getElementById('welcome-dialog'),
  form: document.getElementById('welcome-form'),
  input: document.getElementById('welcome-music-dir'),
  browse: document.getElementById('welcome-browse'),
  message: document.getElementById('welcome-message'),
  start: document.getElementById('welcome-start'),
};

async function welcomeIfNew() {
  let s;
  try {
    s = await (await fetchQuick('/api/settings')).json();
  } catch {
    return;
  }
  if (!s.firstRun) return;
  welcomeUi.input.value = s.musicDir ?? '';
  welcomeUi.message.textContent = '';
  welcomeUi.dialog.showModal();
}

// Browse… borrows the folder browser from Settings.
welcomeUi.browse.addEventListener('click', () => {
  const browser = settingsUi.browser;
  if (browser.parentElement !== welcomeUi.form) {
    welcomeUi.browse.closest('.settings-field').after(browser);
    settingsUi.target = welcomeUi.input;
    browser.hidden = true;
  }
  browser.hidden = !browser.hidden;
  if (!browser.hidden) showFolder(welcomeUi.input.value);
});

// Settings gets its folder browser back once the welcome is done.
welcomeUi.dialog.addEventListener('close', () => {
  settingsUi.browser.hidden = true;
  document.getElementById('settings-note').after(settingsUi.browser);
  settingsUi.target = null;
});

// The welcome can't simply be dismissed: a music folder is needed.
welcomeUi.dialog.addEventListener('cancel', event => event.preventDefault());

welcomeUi.form.addEventListener('submit', async event => {
  event.preventDefault();
  welcomeUi.start.disabled = true;
  welcomeUi.message.classList.remove('error');
  welcomeUi.message.textContent = 'Checking the folder…';
  try {
    const result = await postJson('/api/settings', { musicDir: welcomeUi.input.value });
    welcomeUi.dialog.close();
    if (result.songCount === 0) {
      showToast(`No music files were found in ${result.musicDir}. Choose another folder in Settings.`, { error: true, ms: 10000 });
    } else {
      showToast(`Found ${songCount(result.songCount)}. Open Audio Central on your other devices at home too.`);
    }
    // The library reloads by itself when the folder changed; when the suggested
    // folder was kept, it's already the one showing.
  } catch (err) {
    welcomeUi.message.classList.add('error');
    welcomeUi.message.textContent = err.message;
  } finally {
    welcomeUi.start.disabled = false;
  }
});
