// Audio Central: The CD drive panel and ripping.

// ---- CD drive on the host ----

const cdUi = {
  panel: document.getElementById('cd-panel'),
  title: document.getElementById('cd-title'),
  detail: document.getElementById('cd-detail'),
  rip: document.getElementById('cd-rip'),
  lookup: document.getElementById('cd-lookup'),
  indicator: document.getElementById('cd-indicator'),
  indicatorText: document.getElementById('cd-indicator-text'),
  close: document.getElementById('cd-close'),
  clientOpen: false,   // on devices other than the host: panel opened from the indicator
  cancel: document.getElementById('cd-cancel'),
  eject: document.getElementById('cd-eject'),
  progress: document.getElementById('cd-progress'),
  tracks: document.getElementById('cd-tracks'),
  trackList: document.getElementById('cd-track-list'),
  state: null,
  discId: null,
};

// How far the rip is overall. Reading the disc is most of the work (about 85%);
// saving the tracks is quick. The Windows server saves each track as it reads it
// ('ripping'), so its percentage is already the whole rip.
function cdOverallPercent(rip) {
  if (!rip) return 0;
  if (rip.phase === 'ripping') return rip.percent;
  return rip.phase === 'encoding'
    ? 85 + ((rip.track - 1) + rip.percent / 100) / rip.total * 15
    : rip.percent * 0.85;
}

// The host always shows the CD panel. Other devices show a small "Ripping" indicator
// while a rip is running, and open the panel only when it's clicked.
// The header logo spins while a CD is ripping (on every page: they all get the
// CD's state), and once when it's clicked. A spin always finishes its turn rather
// than jumping back.
const logoOuterWave = document.querySelector('.brand-wave-outer');
let logoSpinWanted = false;
function setRippingLogo(ripping) {
  logoSpinWanted = ripping;
  if (ripping) document.documentElement.classList.add('logo-spinning');
}
logoOuterWave?.addEventListener('animationiteration', () => {
  if (!logoSpinWanted) document.documentElement.classList.remove('logo-spinning');
});
// One turn (or, while ripping, nothing new: it's already spinning).
document.querySelector('.brand-mark')?.addEventListener('click', () => {
  document.documentElement.classList.add('logo-spinning');
});

// The CD's state, asked for again: after the live connection to the server comes
// back, when the page comes back on screen, or when a rip shown as in progress
// goes quiet. (Phones pause pages in the background and miss updates, such as a
// rip being cancelled, so they'd otherwise keep showing an old rip.)
async function refreshCd() {
  try {
    renderCd(await (await fetchQuick('/api/cd')).json());
  } catch {
    // Can't reach the server: offline mode takes over.
  }
}

// While a rip is shown, the server sends progress every second or so; if nothing
// arrives for a while, check.
let cdQuietTimer = null;
function watchRipUpdates(ripping) {
  clearTimeout(cdQuietTimer);
  if (ripping) cdQuietTimer = setTimeout(refreshCd, 8000);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshCd();
});

function renderCd(s) {
  // The CD panel sits above the carousel, so it changes how much room the covers have.
  requestAnimationFrame(() => { if (isCarouselLayout()) layoutAllCarousels(); });
  cdUi.state = s;
  const hasDrive = s.supported && s.status !== 'no-drive' && s.status !== 'unsupported';
  const ripping = s.status === 'ripping';
  setRippingLogo(ripping);
  watchRipUpdates(ripping);

  cdUi.indicator.hidden = isHost || !ripping;
  cdUi.indicatorText.textContent = s.rip ? `Ripping · ${Math.floor(cdOverallPercent(s.rip))}%` : 'Ripping';
  cdUi.indicator.setAttribute('aria-expanded', String(cdUi.clientOpen));
  cdUi.close.hidden = isHost;

  cdUi.panel.hidden = !hasDrive || (!isHost && !cdUi.clientOpen);
  if (cdUi.panel.hidden) return;

  const disc = s.disc;
  const albumLine = disc
    ? `${disc.artist} — ${disc.album}${disc.year ? ` (${disc.year})` : ''}`
    : '';
  const formatLabel = s.formats[s.options.format];

  const titles = {
    empty: `No disc in drive ${s.drive}`,
    reading: 'Reading the disc…',
    'not-audio': 'Not an audio CD',
    ready: albumLine,
    ripping: albumLine,
    done: albumLine || 'Ripping finished',
    error: albumLine || 'CD problem',
  };
  cdUi.title.textContent = titles[s.status] ?? '';

  let detail = s.message;
  if (s.status === 'empty') {
    detail = s.options.autoRip
      ? `Insert an audio CD to rip it automatically to ${formatLabel}`
      : 'Insert an audio CD to rip it into your library';
  } else if (s.status === 'ready') {
    detail = `${disc.tracks.length} tracks · ${formatTime(disc.tracks.reduce((n, t) => n + t.duration, 0))}` +
      (disc.identified ? '' : ' · not found online, so tracks will be named “Track 01” and so on');
  } else if (s.status === 'ripping' && s.rip) {
    detail = s.rip.phase === 'ripping'
      ? `Ripping track ${s.rip.track} of ${s.rip.total} to ${formatLabel} · ${s.rip.percent}%`
      : s.rip.phase === 'encoding'
        ? `Saving track ${s.rip.track} of ${s.rip.total} as ${formatLabel} · ${s.rip.percent}%`
        : `Reading the disc · ${s.rip.percent}%`;
  }
  cdUi.detail.textContent = detail;
  cdUi.detail.classList.toggle('error', s.status === 'error');

  cdUi.lookup.hidden = s.status !== 'ready' || !disc || disc.identified;
  cdUi.rip.hidden = s.status !== 'ready';
  cdUi.rip.textContent = `Rip to ${formatLabel}`;
  cdUi.cancel.hidden = s.status !== 'ripping';
  cdUi.eject.hidden = !['ready', 'done', 'error', 'not-audio'].includes(s.status);

  cdUi.progress.hidden = s.status !== 'ripping' || !s.rip;
  if (s.rip) cdUi.progress.value = cdOverallPercent(s.rip);

  cdUi.tracks.hidden = !disc;
  if (disc && disc.discId !== cdUi.discId) {
    cdUi.discId = disc.discId;
    cdUi.trackList.replaceChildren(...disc.tracks.map(t => {
      const li = el('li');
      li.append(el('span', 'cd-track-title', t.title + (t.artist ? ` (${t.artist})` : '')));
      li.append(el('span', 'track-time', formatTime(t.duration)));
      return li;
    }));
  }
  if (!disc) cdUi.discId = null;
}

async function cdCall(action, body) {
  try {
    const result = await postJson(`/api/cd/${action}`, body);
    if (result.status) renderCd(result);
  } catch (err) {
    cdUi.detail.textContent = err.message;
    cdUi.detail.classList.add('error');
  }
}

cdUi.rip.addEventListener('click', () => cdCall('rip'));
cdUi.lookup.addEventListener('click', () => cdCall('lookup'));

function setCdPanelOpen(open) {
  cdUi.clientOpen = open;
  if (cdUi.state) renderCd(cdUi.state);
  if (open) cdUi.panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
cdUi.indicator.addEventListener('click', () => setCdPanelOpen(!cdUi.clientOpen));
cdUi.close.addEventListener('click', () => setCdPanelOpen(false));
cdUi.cancel.addEventListener('click', () => cdCall('cancel'));
cdUi.eject.addEventListener('click', () => cdCall('eject'));

// Whether this page is open on the host computer itself (decided by the server).
let isHost = false;

async function loadCd() {
  try {
    isHost = Boolean((await (await fetchQuick('/api/settings')).json()).isHost);
    document.documentElement.classList.toggle('is-host', isHost);
    renderCd(await (await fetchQuick('/api/cd')).json());
  } catch {
    // No CD support; the panel stays hidden.
  }
}
