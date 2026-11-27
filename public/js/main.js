// Audio Central: Start-up.

// Find out whether the host can play music, apply the remembered target, then
// load the library and join the other devices.
async function init() {
  try {
    setHostState(await (await fetch('/api/host/state')).json());
    remote.hostAvailable = Boolean(remote.hostState.available);
  } catch {
    // Server unreachable; the library load will report it.
  }
  if (target === 'host' && !remote.hostAvailable) target = 'client';
  setTarget(target, { stopOther: false });
  await loadCd();
  await loadLibrary();
  await loadPlaylists();
  connectEvents();
}

// Things that use code from several files run here, once every file has loaded.
new ResizeObserver(() => updatePlayerHeight()).observe(playerBar);   // player bar height
applyMobileUi();          // phone or computer layout
setTab(currentTab);       // the Albums / Playlists tab this device was on
applyLayout();            // list, grid or carousel
init();
