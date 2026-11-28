// Audio Central: Start-up.

// Load the library and playlists, find out whether the host can play music
// (applying the remembered target), then join the other devices. The library
// doesn't wait for the rest: away from home the server can't be reached, and the
// saved library with its downloaded songs should show straight away.
async function init() {
  await loadDownloads();
  const library = Promise.all([loadLibrary().then(loadPlaylists), loadActivity()]);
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

// Things that use code from several files run here, once every file has loaded.
new ResizeObserver(() => updatePlayerHeight()).observe(playerBar);   // player bar height
applyMobileUi();          // phone or computer layout
setTab(currentTab);       // the Albums / Playlists tab this device was on
applyLayout();            // list, grid or carousel
init();
