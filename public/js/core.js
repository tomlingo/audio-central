// Audio Central: Shared state and small helpers: page elements, this device, the player, icons.
//
// The page's code is split into these files by feature (see index.html for the
// order). They are plain scripts sharing one set of names, loaded in order, so a
// file may use anything defined in an earlier one, and anything at all inside
// functions that run later. main.js, loaded last, starts everything.

const summaryEl = document.getElementById('summary');
const libraryEl = document.getElementById('library');
const audio = document.getElementById('audio');
const nowPlayingEl = document.getElementById('now-playing');
const tapBanner = document.getElementById('tap-banner');

// Icons for the play/pause button in the player bar.
// A request that gives up after a few seconds. Away from home (say on mobile
// data) the server can't be reached, and requests may hang instead of failing;
// these must not hold up the page.
function fetchQuick(url, ms = 3000) {
  return fetch(url, { signal: AbortSignal.timeout(ms) });
}

const ICONS = {
  star: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8Z"/></svg>',
  starOn: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8Z"/></svg>',
  play: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M6.8 5.6v12.8a1 1 0 0 0 1.53.85l10.2-6.4a1 1 0 0 0 0-1.7L8.33 4.75A1 1 0 0 0 6.8 5.6Z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>',
  edit: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M4.5 19.5h3.2L18.9 8.3a1.6 1.6 0 0 0 0-2.3l-.9-.9a1.6 1.6 0 0 0-2.3 0L4.5 16.3Z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M4.5 7h15M10 4h4M6.5 7l.9 11.6a1.6 1.6 0 0 0 1.6 1.4h6a1.6 1.6 0 0 0 1.6-1.4L17.5 7M10 11v5M14 11v5"/></svg>',
};

// Controls in the player bar for music playing somewhere else (the host or another device).
const remote = {
  controls: document.getElementById('host-controls'),
  toggle: document.getElementById('host-toggle'),
  time: document.getElementById('host-time'),
  duration: document.getElementById('host-duration'),
  seek: document.getElementById('host-seek'),
  volume: document.getElementById('host-volume'),
  stop: document.getElementById('host-stop'),
  prev: document.getElementById('skip-prev'),
  next: document.getElementById('skip-next'),
  hostState: null,     // last state from the host player
  hostAvailable: true,
  clockTimer: null,   // moves the host's clock along between its updates
  seeking: false,      // user is dragging the position slider
};

function storageGet(store, key) {
  try { return store.getItem(key); } catch { return null; }
}
function storageSet(store, key, value) {
  try { store.setItem(key, value); } catch { /* not remembered; fine */ }
}

function randomId() {
  return Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 8)).join('');
}

// phone, tablet or computer, for the device picker's icons.
function guessDeviceKind() {
  const ua = navigator.userAgent;
  const tablet = /iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua)) ||
    (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (tablet) return 'tablet';
  return /iPhone|Android|Mobile/i.test(ua) ? 'phone' : 'computer';
}

function guessDeviceName() {
  const ua = navigator.userAgent;
  const kind = { phone: 'Phone', tablet: 'Tablet', computer: 'Computer' }[guessDeviceKind()];
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return browser ? `${kind} · ${browser}` : kind;
}

// This page, as a device others can play to. The id is per tab; the name is per browser.
const me = {
  id: storageGet(sessionStorage, 'deviceId') || randomId(),
  name: storageGet(localStorage, 'deviceName') || guessDeviceName(),
  kind: guessDeviceKind(),
  // Whether other devices may play here: 'always', 'ask' or 'never' (set in Settings).
  remotePolicy: ['always', 'ask', 'never'].includes(storageGet(localStorage, 'remotePlay'))
    ? storageGet(localStorage, 'remotePlay') : 'ask',
  // Open the full-screen player when another device starts music here.
  remoteFullScreen: storageGet(localStorage, 'remoteFullScreen') === 'on',
  trusted: new Set(),  // devices allowed (when asking) until this page reloads
  notice: null,        // { text, until }: a message shown on the device that sent a command
  needsTap: false,     // the browser blocked playback until someone touches this page
};
storageSet(sessionStorage, 'deviceId', me.id);

// Other open pages: id -> name, and id -> their latest playback state.
const devices = new Map();
const deviceStates = new Map();
const deviceKinds = new Map();   // id -> phone | tablet | computer

// Where music plays: 'client' (this page), 'host' (the server's speakers) or
// 'device:<id>' (another open page). Remembered per browser; another device is
// remembered by name, since its id changes when its page is reopened.
let target = 'client';
let pendingDeviceName = null;
{
  const saved = storageGet(localStorage, 'playTarget');
  if (saved === 'host') target = 'host';
  if (saved === 'device') pendingDeviceName = storageGet(localStorage, 'playTargetName');
}

const isDeviceTarget = t => t.startsWith('device:');
const deviceIdOf = t => t.slice('device:'.length);

// What this page is playing: the album's track list, the position in it, and each track's row.
// What this page is playing. playlistId is set when the songs come from a playlist.
const player = { tracks: [], rows: [], index: -1, playlistId: null };

// Every song's album entry by path: { tracks, rows, index, art }.
const songsByPath = new Map();
const nowPlayingArt = coverImageForPlayer();

function coverImageForPlayer() {
  const wrap = document.getElementById('now-playing-art');
  const img = wrap.querySelector('img');
  img.addEventListener('error', () => wrap.classList.add('no-art'));
  img.addEventListener('load', () => wrap.classList.remove('no-art'));
  return wrap;
}

// Conversion cache: status per song path and the badge showing it.
const cache = {
  status: new Map(),   // path -> 'needed' | 'converting' | 'cached'
  badges: new Map(),   // path -> badge element
};

const STATUS_LABELS = {
  needed: 'Not converted',
  converting: 'Converting…',
  cached: 'Cached',
};

function formatTime(seconds) {
  if (!seconds) return '';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

async function postJson(url, body = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
