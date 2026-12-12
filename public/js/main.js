// Audio Central: Start-up.

// Load the library and playlists, find out whether the host can play music
// (applying the remembered target), then join the other devices.
async function init() {
  forgetOfflineCopies();
  // What's in the storage bin first, so those albums are never drawn and then hidden.
  const library = Promise.all([loadStorage().then(loadLibrary).then(loadPlaylists), loadActivity(), loadCollections()]);
  const host = (async () => {
    try {
      setHostState(await (await fetchQuick('/api/host/state')).json());
      remote.hostAvailable = Boolean(remote.hostState.available);
    } catch {
      remote.hostAvailable = false;   // can't reach the server, so not the host either
      setOffline(true);
    }
    if (target === 'host' && !remote.hostAvailable) target = 'client';
    setTarget(target, { stopOther: false });
  })();
  await Promise.all([library, host, loadCd()]);
  connectEvents();
  welcomeIfNew();
}

// Versions up to 0.2.0 kept downloaded songs and a copy of the app on the device
// (with a service worker). Clear them away: they're no longer used.
function forgetOfflineCopies() {
  navigator.serviceWorker?.getRegistrations?.()
    .then(registrations => registrations.forEach(r => r.unregister()))
    .catch(() => {});
  window.caches?.keys?.()
    .then(keys => keys.forEach(key => caches.delete(key)))
    .catch(() => {});
}

// Things that use code from several files run here, once every file has loaded.
new ResizeObserver(() => updatePlayerHeight()).observe(playerBar);   // player bar height
applyMobileUi();          // phone or computer layout
setTab(currentTab);       // the Albums / Playlists tab this device was on
applyLayout();            // list, grid or carousel
init();
