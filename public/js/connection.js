// Audio Central: Choosing where to play, and the live connection to the server.

// ---- Choosing where to play ----

// Moving playback off this page stops it here, and leaving the host stops the host.
// Leaving another device leaves it playing: someone may be listening there.
function setTarget(newTarget, { stopOther = true } = {}) {
  if (newTarget === 'host' && !remote.hostAvailable) return;
  const old = target;
  const changed = newTarget !== old;
  target = newTarget;

  if (isDeviceTarget(target)) {
    storageSet(localStorage, 'playTarget', 'device');
    storageSet(localStorage, 'playTargetName', devices.get(deviceIdOf(target)) || '');
  } else {
    storageSet(localStorage, 'playTarget', target);
  }

  if (target === 'host') startHostClock(); else stopHostClock();

  if (changed && stopOther) {
    if (old === 'client' && player.tracks.length) clientStop();
    if (old === 'host' && remote.hostState?.track) postJson('/api/host/stop').catch(() => {});
  }

  if (target === 'client') {
    const track = player.tracks[player.index];
    nowPlayingEl.textContent = track ? `${track.title} — ${track.artist}` : 'Nothing playing';
    document.title = track ? `${track.title} · Audio Central` : 'Audio Central';
    renderControls(localState());
  } else {
    showRemoteState();
  }
  renderTargets();
  updateButtons();
}


// Rename this device; other devices see the new name right away.
function renameDevice(name) {
  me.name = name;
  storageSet(localStorage, 'deviceName', me.name);
  postJson(`/api/devices/${me.id}/name`, { name: me.name }).catch(() => {});
}

// ---- When the server can't be reached ----
// The PC is off, or this device has left the home network: say so, play here only,
// and catch up (library, playlists) once it answers again.

const offline = {
  on: false,
  checking: false,
  badge: document.getElementById('offline-badge'),
  note: document.getElementById('offline-note'),
};

function setOffline(on) {
  if (offline.on === on) return;
  offline.on = on;
  document.documentElement.classList.toggle('offline', on);
  offline.badge.hidden = !on;
  offline.note.hidden = !on;
  offline.note.textContent = 'Can’t reach Audio Central. Check that this device is on your home network and the computer running Audio Central is on.';
  if (on && target !== 'client') setTarget('client', { stopOther: false });
  if (outputUi.dialog.open) renderOutputList();
  renderTargets();
  updateButtons();
  // Back: the library and playlists may have changed meanwhile.
  if (!on) {
    loadStorage().then(refreshLibrary);
    loadPlaylists();
  }
}

// Can the server be reached? (A quick request, at most one at a time.)
async function checkServer() {
  if (offline.checking) return;
  offline.checking = true;
  try {
    await fetchQuick('/api/host/state');
    setOffline(false);
  } catch {
    setOffline(true);
  } finally {
    offline.checking = false;
  }
}
window.addEventListener('offline', () => setOffline(true));
window.addEventListener('online', () => checkServer());

// ---- Live connection to the server ----

function connectEvents() {
  const url = `/api/events?id=${encodeURIComponent(me.id)}&name=${encodeURIComponent(me.name)}&kind=${me.kind}`;
  const events = new EventSource(url);
  // Lost the connection: check whether the server can be reached at all.
  events.addEventListener('error', () => checkServer());

  // (Re)connected: catch up on anything missed while the connection was down.
  events.addEventListener('hello', () => {
    setOffline(false);
    refreshCd();
    refreshUpdate();
    reportState();
    pollHost();
    checkConverting();
  });
  events.addEventListener('host-state', e => {
    setHostState(JSON.parse(e.data));
    if (target === 'host') showRemoteState();
    if (outputUi.dialog.open) renderOutputList();
  });
  events.addEventListener('cache-status', e => {
    const { path, status } = JSON.parse(e.data);
    if (cache.status.has(path)) setStatus(path, status);
  });

  events.addEventListener('devices', e => {
    devices.clear();
    deviceKinds.clear();
    for (const d of JSON.parse(e.data)) {
      devices.set(d.id, d.name);
      deviceKinds.set(d.id, d.kind);
    }
    for (const id of deviceStates.keys()) if (!devices.has(id)) deviceStates.delete(id);

    // Reconnect to the device chosen last time, matched by name.
    if (pendingDeviceName) {
      const match = [...devices].find(([id, name]) => id !== me.id && name === pendingDeviceName);
      pendingDeviceName = null;
      if (match) {
        setTarget(`device:${match[0]}`, { stopOther: false });
        return;
      }
    }

    if (isDeviceTarget(target) && !devices.has(deviceIdOf(target))) {
      setTarget('client', { stopOther: false });
      nowPlayingEl.textContent = 'That device disconnected; playing on this device';
      return;
    }
    renderTargets();
    showRemoteState();
  });

  events.addEventListener('state', e => {
    const { id, state } = JSON.parse(e.data);
    if (id === me.id) return;
    deviceStates.set(id, state);
    if (target === `device:${id}`) showRemoteState();
    renderTargets();
  });

  events.addEventListener('command', e => handleCommand(JSON.parse(e.data)));

  // The music folder was changed (from any device): start over with the new library.
  events.addEventListener('library-changed', () => reloadLibrary());

  // A CD was ripped: show the new album without interrupting playback.
  events.addEventListener('library-updated', () => refreshLibrary());
  events.addEventListener('playlists-changed', () => loadPlaylists());
  events.addEventListener('activity', e => setActivity(JSON.parse(e.data)));
  events.addEventListener('collections', e => setCollections(JSON.parse(e.data)));
  events.addEventListener('storage', e => setStorage(JSON.parse(e.data)));

  events.addEventListener('cd', e => renderCd(JSON.parse(e.data)));
  events.addEventListener('update', e => renderUpdate(JSON.parse(e.data)));
}
