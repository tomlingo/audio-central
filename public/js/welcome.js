// Audio Central: The first start, and phone access.
//
// The first time Audio Central is opened on the host computer (no music folder
// chosen yet), a welcome asks where the music is (the user's Music folder is
// suggested) and whether phones may download music, which sets up the secure
// address. Settings on the host has the same "Turn on phone access" later.

const welcomeUi = {
  dialog: document.getElementById('welcome-dialog'),
  form: document.getElementById('welcome-form'),
  input: document.getElementById('welcome-music-dir'),
  browse: document.getElementById('welcome-browse'),
  phones: document.getElementById('welcome-phones'),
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
  welcomeUi.phones.checked = !s.secure;
  welcomeUi.phones.closest('label').hidden = Boolean(s.secure);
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
    if (welcomeUi.phones.checked && !welcomeUi.phones.closest('label').hidden) {
      welcomeUi.message.textContent = 'Setting up phone access…';
      await postJson('/api/setup/secure');
    }
    welcomeUi.dialog.close();
    if (result.songCount === 0) {
      showToast(`No music files were found in ${result.musicDir}. Choose another folder in Settings.`, { error: true, ms: 10000 });
    } else {
      showToast(`Found ${songCount(result.songCount)}.${welcomeUi.phones.checked ? ' To set up a phone, open Settings on it.' : ''}`);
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

// ---- Phone access in Settings (host only) ----

const phoneAccessUi = {
  note: document.getElementById('phone-access-note'),
  button: document.getElementById('phone-access-on'),
};

function showPhoneAccess(s) {
  phoneAccessUi.button.hidden = Boolean(s.secure);
  phoneAccessUi.note.textContent = s.secure
    ? `On. Phones use ${s.secureAddress}; set each one up from Settings on the phone.`
    : 'Off. Phones need Audio Central\'s secure address to download music and play it offline.';
}

phoneAccessUi.button.addEventListener('click', async () => {
  phoneAccessUi.button.disabled = true;
  try {
    showPhoneAccess(await postJson('/api/setup/secure'));
    showToast('Phone access is on. To set up a phone, open Settings on it.');
  } catch (err) {
    showToast(err.message, { error: true });
  } finally {
    phoneAccessUi.button.disabled = false;
  }
});
