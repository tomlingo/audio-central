// Takes the README's screenshots and preview animation from a running Audio Central.
//
//   node docs/capture-screenshots.mjs [http://localhost:3000] [shot names...]
//
// Drives Microsoft Edge (or Chrome) without a window through its DevTools protocol,
// using only what Node has built in. Pictures go to docs/images/. The animation
// needs ffmpeg on the PATH. Use a copy of your data (AUDIO_CENTRAL_HOME) if you
// don't want the screenshots' plays counted.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'images');
const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
const only = process.argv.slice(3);
const PORT = 9333;

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

const wait = ms => new Promise(r => setTimeout(r, ms));

// ---- The browser ----

async function launch() {
  const exe = BROWSERS.find(p => fs.existsSync(p));
  if (!exe) throw new Error('Needs Microsoft Edge or Google Chrome');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-shots-'));
  const proc = spawn(exe, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', '--no-first-run',
    '--force-color-profile=srgb', 'about:blank',
  ], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = pages.find(p => p.type === 'page');
      if (page) return { proc, profile, ws: page.webSocketDebuggerUrl };
    } catch {
      // not up yet
    }
    await wait(200);
  }
  throw new Error('The browser did not start');
}

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message}`));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  return new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve({ send, close: () => ws.close() }));
    ws.addEventListener('error', reject);
  });
}

// ---- Helpers on the page ----

let cdp;

// Runs code in the page (its own functions are all there: setTab, setLayout...).
async function run(code) {
  const r = await cdp.send('Runtime.evaluate', { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
}

async function viewport({ width, height, scale = 1, phone = false }) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: phone });
  await cdp.send('Emulation.setTouchEmulationEnabled', phone ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: phone ? IPHONE_UA : '' });
}

// Opens the app fresh with these remembered choices (layout, tab...).
async function open(storage = {}) {
  await cdp.send('Page.navigate', { url: `${base}/` });
  await wait(800);
  await run(`localStorage.clear(); ${Object.entries(storage).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join(' ')}`);
  await cdp.send('Page.navigate', { url: `${base}/` });
  // Ready once the library and playlists have drawn.
  for (let i = 0; i < 60; i++) {
    if (await run('return document.querySelectorAll("#library > details.album").length > 0 && typeof connectEvents === "function"')) break;
    await wait(250);
  }
  await wait(1200);
}

async function shot(name, { format = 'jpeg' } = {}) {
  const { data } = await cdp.send('Page.captureScreenshot', { format, quality: format === 'jpeg' ? 88 : undefined });
  const file = path.join(out, `${name}.${format === 'jpeg' ? 'jpg' : 'png'}`);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`  ${path.relative(process.cwd(), file)}`);
  return file;
}

const key = k => run(`document.activeElement?.blur(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true }));`);

// In the carousel: go to the artist (or genre...) named, and open it.
const openGroupNamed = name => run(`
  const cards = [...browse.groupList.querySelectorAll('.carousel-card')];
  const at = cards.findIndex(c => c.textContent.startsWith(${JSON.stringify(name)}));
  if (at < 0) throw new Error('No group named ' + ${JSON.stringify(name)});
  setCarouselFocus(browse.groupList, at);
`).then(() => wait(700)).then(() => key('Enter')).then(() => wait(900));

// Starts an album (by its folder) playing, then pauses a little way in.
const playAlbum = (folder, { song = 0, at = 75, full = false } = {}) => run(`
  const a = browse.albums.find(x => x.album.folder === ${JSON.stringify(folder)});
  // Songs are drawn when their album opens.
  if (!a.details.open) openOnly(a.details, { animate: false });
  await new Promise(r => setTimeout(r, 300));
  const rows = songsByPath.get(a.album.tracks[${song}].path).rows;
  rows[0].querySelector('.play-btn').click();
  await new Promise(r => setTimeout(r, 1500));
  audio.currentTime = ${at};
  await new Promise(r => setTimeout(r, 400));
  audio.pause();
  setFullPlayer(${full});
`).then(() => wait(800));

// ---- The pictures ----

const SHOTS = {
  // The carousel: an artist's album open, with its songs, one playing.
  async hero() {
    await viewport({ width: 1440, height: 900 });
    await open({ layout: 'carousel', tab: 'albums', deviceName: 'Living room PC' });
    await key('ArrowRight'); await wait(600);   // Artists
    await key('Enter'); await wait(900);
    await openGroupNamed('Khruangbin');
    await key('Enter'); await wait(1200);      // the album's songs
    await playAlbum('Khruangbin - Mordechai (2020)', { song: 2 });
    await run('stopSongKeys()');
    await shot('carousel');
  },

  // Browsing in levels: the choices at the top.
  async browse() {
    await viewport({ width: 1440, height: 900 });
    await open({ layout: 'carousel', tab: 'albums' });
    await key('ArrowRight'); await wait(800);
    await shot('browse');
  },

  // Home's shelves.
  async home() {
    await viewport({ width: 1440, height: 900 });
    await open({ layout: 'grid', tab: 'home' });
    await shot('home');
  },

  // The grid, with an album playing.
  async grid() {
    await viewport({ width: 1440, height: 900 });
    await open({ layout: 'grid', tab: 'albums' });
    await playAlbum('DARKSIDE - Psychic (2013)', { song: 1, at: 138 });
    await run(`
      const a = browse.albums.find(x => x.album.folder === 'DARKSIDE - Psychic (2013)');
      setItemOpen(a.details, false, { animate: false });
      window.scrollTo(0, 0);
    `);
    await wait(1000);
    await shot('grid');
  },

  // The full-screen player.
  async player() {
    await viewport({ width: 1440, height: 900 });
    await open({ layout: 'grid', tab: 'albums' });
    await playAlbum('DARKSIDE - Psychic (2013)', { song: 1, at: 138, full: true });
    await run('fullPlayer.el?.classList.remove("idle"); document.documentElement.classList.remove("fp-idle");');
    await shot('player');
  },

  // Phones: the albums, an album, and the player, side by side.
  async phones() {
    const phone = { width: 390, height: 844, scale: 2, phone: true };
    await viewport(phone);
    await open({ layout: 'list', tab: 'home' });
    const a = await shot('phone-home');
    await open({ layout: 'list', tab: 'albums' });
    await run(`
      const a = browse.albums.find(x => x.album.folder === 'Buena Vista Social Club - Buena Vista Social Club (1997)');
      openOnly(a.details, { animate: false });
      a.details.scrollIntoView({ block: 'start' });
    `);
    await wait(1200);
    const b = await shot('phone-album');
    await playAlbum('Buena Vista Social Club - Buena Vista Social Club (1997)', { song: 0, at: 64, full: true });
    const c = await shot('phone-player');
    // Side by side on the page's own background, with a gap between.
    const result = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', a, '-i', b, '-i', c, '-filter_complex',
      '[0]pad=iw+80:ih+80:40:40:color=0x2c2f35[a];[1]pad=iw+80:ih+80:40:40:color=0x2c2f35[b];[2]pad=iw+80:ih+80:40:40:color=0x2c2f35[c];[a][b][c]hstack=3,scale=iw/2:-1',
      '-q:v', '3', path.join(out, 'phones.jpg')]);
    if (result.status !== 0) throw new Error(String(result.stderr));
    for (const f of [a, b, c]) fs.rmSync(f);
    console.log('  docs/images/phones.jpg');
  },

  // A short animation of browsing the carousel with the keyboard.
  async preview() {
    await viewport({ width: 1280, height: 800 });
    await open({ layout: 'carousel', tab: 'albums' });
    const frames = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-frames-'));
    let n = 0;
    const record = async ms => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const t = Date.now();
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(frames, `f${String(n++).padStart(4, '0')}.png`), Buffer.from(data, 'base64'));
        await wait(Math.max(0, 100 - (Date.now() - t)));   // about 10 a second
      }
    };
    await record(800);
    for (const [k, hold] of [['ArrowRight', 900], ['Enter', 1300], ['ArrowRight', 700], ['ArrowRight', 700], ['ArrowRight', 900],
      ['Enter', 1400], ['Enter', 1600], ['ArrowDown', 500], ['ArrowDown', 500], ['ArrowDown', 900], ['Escape', 1200], ['ArrowUp', 1300]]) {
      await key(k);
      await record(hold);
    }
    const gif = path.join(out, 'preview.gif');
    const result = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '10', '-i', path.join(frames, 'f%04d.png'),
      '-vf', 'scale=880:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=160:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
      '-loop', '0', gif]);
    fs.rmSync(frames, { recursive: true, force: true });
    if (result.status !== 0) throw new Error(String(result.stderr));
    console.log(`  docs/images/preview.gif (${(fs.statSync(gif).size / 1048576).toFixed(1)} MB, ${n} frames)`);
  },
};

// ---- Go ----

fs.mkdirSync(out, { recursive: true });
const browser = await launch();
try {
  cdp = await connect(browser.ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  for (const [name, take] of Object.entries(SHOTS)) {
    if (only.length && !only.includes(name)) continue;
    console.log(name);
    await take();
  }
} finally {
  cdp?.close();
  browser.proc.kill();
  await wait(500);
  fs.rmSync(browser.profile, { recursive: true, force: true, maxRetries: 5 });
}
