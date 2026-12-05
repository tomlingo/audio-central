// Audio Central: The "Play on" device picker.

// ---- Device picker ("Play on") ----
// One button (in the header, the player bar and the full-screen player) shows where
// music plays. It opens a list of this device, the host and other open pages, each
// with what it's doing right now.

const DEVICE_ICONS = {
  phone: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M8 2.5h8A2.5 2.5 0 0 1 18.5 5v14a2.5 2.5 0 0 1-2.5 2.5H8A2.5 2.5 0 0 1 5.5 19V5A2.5 2.5 0 0 1 8 2.5Zm0 2a.5.5 0 0 0-.5.5v14a.5.5 0 0 0 .5.5h8a.5.5 0 0 0 .5-.5V5a.5.5 0 0 0-.5-.5Zm2.5 13h3a.75.75 0 0 1 0 1.5h-3a.75.75 0 0 1 0-1.5Z"/></svg>',
  tablet: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M6 2.5h12A2.5 2.5 0 0 1 20.5 5v14a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 19V5A2.5 2.5 0 0 1 6 2.5Zm0 2a.5.5 0 0 0-.5.5v14a.5.5 0 0 0 .5.5h12a.5.5 0 0 0 .5-.5V5a.5.5 0 0 0-.5-.5Zm4.5 13h3a.75.75 0 0 1 0 1.5h-3a.75.75 0 0 1 0-1.5Z"/></svg>',
  computer: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M4.5 4h15A2.5 2.5 0 0 1 22 6.5v9a2.5 2.5 0 0 1-2.5 2.5H13v1.5h2.5a1 1 0 0 1 0 2h-7a1 1 0 0 1 0-2H11V18H4.5A2.5 2.5 0 0 1 2 15.5v-9A2.5 2.5 0 0 1 4.5 4Zm0 2a.5.5 0 0 0-.5.5v9a.5.5 0 0 0 .5.5h15a.5.5 0 0 0 .5-.5v-9a.5.5 0 0 0-.5-.5Z"/></svg>',
  host: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M7 2.5h10A2.5 2.5 0 0 1 19.5 5v14a2.5 2.5 0 0 1-2.5 2.5H7A2.5 2.5 0 0 1 4.5 19V5A2.5 2.5 0 0 1 7 2.5Zm0 2a.5.5 0 0 0-.5.5v14a.5.5 0 0 0 .5.5h10a.5.5 0 0 0 .5-.5V5a.5.5 0 0 0-.5-.5ZM12 10a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm0-6.5a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5Z"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M20.3 6.3a1 1 0 0 1 0 1.4l-10 10a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.4l4.3 4.3 9.3-9.3a1 1 0 0 1 1.4 0Z"/></svg>',
};

const outputUi = {
  dialog: document.getElementById('output-dialog'),
  list: document.getElementById('output-list'),
  buttons: [...document.querySelectorAll('.output-btn')],
  anchor: null,
};

// What a device is doing, from a playback state.
function playbackSummary(s) {
  if (!s?.track) return 'Idle';
  const song = [s.track.title, s.track.artist].filter(Boolean).join(' — ');
  return s.playing ? `Playing: ${song}` : `Paused: ${song}`;
}

function hostDisplayName() {
  const name = remote.hostState?.name;
  return name ? `Host · ${name}` : 'Host computer';
}

function outputChoices() {
  const here = {
    value: 'client',
    kind: me.kind,
    name: me.name,
    detail: ['This device', playbackSummary(localState())],
  };
  // Offline, the host and other devices can't be reached.
  if (offline.on) return [{ ...here, detail: ['This device', 'Can’t reach Audio Central: other devices are unavailable'] }];
  const choices = [here, {
    value: 'host',
    kind: 'host',
    name: hostDisplayName(),
    detail: remote.hostAvailable
      ? ['Plays through its speakers', playbackSummary(remote.hostState)]
      : ['Playing on its speakers is turned off'],
    disabled: !remote.hostAvailable,
  }];
  for (const [id, name] of devices) {
    if (id === me.id) continue;
    const state = deviceStates.get(id);
    const choice = { value: `device:${id}`, kind: deviceKinds.get(id) || 'computer', name, detail: [playbackSummary(state)] };
    if (state?.accepts === 'never') {
      choice.detail = ['Doesn’t allow other devices to play there'];
      choice.disabled = true;
    } else if (state?.accepts === 'ask') {
      choice.detail.push('Asks before playing');
    }
    choices.push(choice);
  }
  return choices;
}

function renderOutputList() {
  const items = outputChoices().map(c => {
    const li = el('li');
    const btn = el('button', 'output-row');
    btn.type = 'button';
    btn.disabled = Boolean(c.disabled);
    const selected = c.value === target;
    btn.setAttribute('aria-pressed', String(selected));
    const icon = el('span', 'output-icon');
    icon.innerHTML = DEVICE_ICONS[c.kind] ?? DEVICE_ICONS.computer;
    const text = el('span', 'output-text');
    text.append(el('span', 'output-row-name', c.name));
    for (const line of c.detail) {
      text.append(el('span', `output-row-detail${/^Playing:/.test(line) ? ' is-playing' : ''}`, line));
    }
    const check = el('span', 'output-check');
    if (selected) check.innerHTML = DEVICE_ICONS.check;
    btn.append(icon, text, check);
    btn.addEventListener('click', () => {
      outputUi.dialog.close();
      if (c.value !== target) setTarget(c.value);
    });
    li.append(btn);
    return li;
  });
  outputUi.list.replaceChildren(...items);
}

// The buttons say where music plays now.
function renderTargets() {
  const name = target === 'client' ? 'This device' : target === 'host' ? hostDisplayName() : targetName();
  for (const btn of outputUi.buttons) {
    const label = btn.querySelector('.output-name');
    if (label) label.textContent = name;
    btn.title = `Play on: ${name}`;
    btn.setAttribute('aria-label', `Play on: ${name}. Choose a device`);
    btn.classList.toggle('elsewhere', target !== 'client');
  }
  if (outputUi.dialog.open) renderOutputList();
}

// On phones the list slides up from the bottom; on computers it drops down from the button.
function placeOutputDialog() {
  const d = outputUi.dialog;
  const sheet = mobileQuery.matches;
  d.classList.toggle('sheet', sheet);
  if (sheet || !outputUi.anchor) {
    d.style.left = d.style.top = '';
    return;
  }
  const r = outputUi.anchor.getBoundingClientRect();
  const w = d.offsetWidth;
  const h = d.offsetHeight;
  const left = Math.min(Math.max(8, r.right - w), innerWidth - w - 8);
  let top = r.bottom + 6;
  if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 6);   // open upwards near the bottom
  d.style.left = `${left}px`;
  d.style.top = `${top}px`;
}

async function openOutputPicker(anchor) {
  outputUi.anchor = anchor;
  renderOutputList();
  outputUi.dialog.showModal();
  placeOutputDialog();
  playAnimation(outputUi.dialog, outputUi.dialog.classList.contains('sheet') ? 'sheet-in' : 'drop-in')
    .then(() => outputUi.dialog.classList.remove('sheet-in', 'drop-in'));
  // The host's state is only polled while it's the target; fetch it for the list.
  try {
    setHostState({ ...remote.hostState, ...await (await fetch('/api/host/state')).json() });
    if (outputUi.dialog.open) {
      renderOutputList();
      placeOutputDialog();
    }
    renderTargets();
  } catch {
    // Keep what we have.
  }
}

for (const btn of outputUi.buttons) btn.addEventListener('click', () => openOutputPicker(btn));
// A click on the dim area around the list closes it.
outputUi.dialog.addEventListener('click', event => {
  if (event.target === outputUi.dialog) outputUi.dialog.close();
});
window.addEventListener('resize', () => {
  if (outputUi.dialog.open) placeOutputDialog();
});
