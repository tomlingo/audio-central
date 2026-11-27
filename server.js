import express from 'express';
import fs from 'node:fs/promises';
import { watch as watchFolder } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LibraryIndex, findAudioFiles, AUDIO_EXTENSIONS } from './library.js';
import { findFfmpeg, Transcoder } from './transcode.js';
import { findFfplay, HostPlayer } from './hostplayer.js';
import { CoverArt, imageType } from './art.js';
import { DeviceHub } from './devices.js';
import { Settings, isFromHost, listFolders } from './settings.js';
import { CdRipper } from './cdrip.js';
import { Playlists } from './playlists.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;
const CACHE_DIR = process.env.CACHE_DIR || path.join(__dirname, 'cache');
const settings = new Settings(process.env.SETTINGS_FILE || path.join(__dirname, 'settings.json'));
const FFMPEG = findFfmpeg();
const FFPLAY = findFfplay(FFMPEG);

// The music folder: chosen on the settings page, else MUSIC_DIR, else C:\Music.
let musicDir = path.resolve(settings.get('musicDir') || process.env.MUSIC_DIR || 'C:/Music');

// Both tell open pages about changes as they happen (see the 'host-state' and
// 'cache-status' events), so pages don't need to keep asking.
const transcoder = new Transcoder({
  musicDir, cacheDir: CACHE_DIR, ffmpegPath: FFMPEG,
  onStatus: (songPath, status) => deviceHub.broadcast('cache-status', { path: songPath, status }),
});
const hostPlayer = new HostPlayer({
  musicDir, ffplayPath: FFPLAY, name: os.hostname(),
  onChange: state => deviceHub.broadcast('host-state', state),
});
const coverArt = new CoverArt({ musicDir, cacheDir: CACHE_DIR });
const deviceHub = new DeviceHub();
const playlists = new Playlists(path.join(CACHE_DIR, 'playlist'));
const library = new LibraryIndex({ root: musicDir, file: path.join(CACHE_DIR, 'library-index.json') });
let albumsByFolder = new Map();   // album folder -> album, from the latest library scan

// Scan again and, if anything changed, tell open pages to refresh (without stopping
// playback).
async function rescanLibrary() {
  const { changed } = await library.refresh();
  albumsByFolder = new Map();
  if (changed) deviceHub.broadcast('library-updated', {});
  return changed;
}

// Watch the music folder: songs added, removed or replaced (in Explorer, by another
// program...) show up on every page a moment later. Cover images, the CD ripper's
// half-written files and other non-audio files don't count. While a CD is ripping,
// the rip itself rescans when it's done.
let musicWatcher = null;
let rescanTimer = null;
function watchMusicFolder() {
  musicWatcher?.close();
  musicWatcher = null;
  try {
    musicWatcher = watchFolder(musicDir, { recursive: true }, (event, name) => {
      const ext = path.extname(String(name ?? '')).toLowerCase();
      if (name && ext && !AUDIO_EXTENSIONS.has(ext)) return;   // folders have no extension
      clearTimeout(rescanTimer);
      rescanTimer = setTimeout(() => {
        if (cdRipper.status === 'ripping') return;
        rescanLibrary().catch(err => console.error(`Library rescan failed: ${err.message}`));
      }, 2000);
    });
    musicWatcher.on('error', () => {});
  } catch (err) {
    console.warn(`Not watching ${musicDir} for changes: ${err.message}`);
  }
}

// Rips audio CDs put in the host's drive into the music folder.
const cdRipper = new CdRipper({
  ffmpegPath: FFMPEG,
  getMusicDir: () => musicDir,
  settings,
  tempDir: CACHE_DIR,
  onChange: state => deviceHub.broadcast('cd', state),
  onRipped: () => {
    // Pages refresh without stopping playback.
    rescanLibrary().catch(err => console.error(`Library rescan failed: ${err.message}`));
  },
});

app.use(express.json());

// Changes (anything but reading) must come from Audio Central's own pages. Without
// this, a web page on another site could make the browser send requests that need
// no data (start a rip, eject, clear the cache, stop the host...) to this server.
// Browsers say where a request comes from (Sec-Fetch-Site, Origin); tools like curl
// send neither and are allowed.
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const site = req.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin' && site !== 'none') {
    return res.status(403).json({ error: 'Requests from other websites are not allowed' });
  }
  const origin = req.get('Origin');
  if (origin && origin !== 'null') {
    let host = '';
    try {
      host = new URL(origin).host;
    } catch {
      // unreadable Origin: treat as foreign
    }
    if (host !== req.get('Host')) {
      return res.status(403).json({ error: 'Requests from other websites are not allowed' });
    }
  }
  next();
});

// Open pages ("devices") that can be controlled from other devices
app.get('/api/events', (req, res) => deviceHub.connect(req, res));
app.post('/api/devices/:id/command', (req, res) => {
  const ok = deviceHub.command(req.params.id, req.body || {});
  ok ? res.json({ ok }) : res.status(404).json({ error: 'That device is no longer connected' });
});
app.post('/api/devices/:id/state', (req, res) => {
  res.json({ ok: deviceHub.setState(req.params.id, req.body?.state ?? null) });
});
app.post('/api/devices/:id/name', (req, res) => {
  res.json({ ok: deviceHub.rename(req.params.id, req.body?.name) });
});

// Web interface
app.use(express.static(path.join(__dirname, 'public')));

// Audio files from the music folder, streamed to the browser's player.
// Only audio extensions are served; express.static blocks paths outside the folder
// and supports range requests so seeking works.
const makeMusicStatic = () => express.static(musicDir, { index: false, dotfiles: 'deny' });
let musicStatic = makeMusicStatic();
app.use('/music', (req, res, next) => {
  if (!AUDIO_EXTENSIONS.has(path.extname(req.path).toLowerCase())) return res.sendStatus(404);
  musicStatic(req, res, next);
});

// Songs in formats browsers can't play: converted to AAC once, then served from the cache
app.get('/stream/*file', transcoder.handler());

async function cacheStatuses(paths) {
  const statuses = {};
  for (const p of paths) statuses[p] = await transcoder.status(p).catch(() => 'needed');
  return statuses;
}

// Albums and songs found in the music folder
app.get('/api/library', async (req, res) => {
  try {
    const scanned = await library.get();
    albumsByFolder = new Map(scanned.map(a => [a.folder, a]));
    // A copy, so the conversion status and cover link aren't stored in the index.
    const albums = scanned.map(a => ({
      ...a,
      art: `/api/art?folder=${encodeURIComponent(a.folder)}`,
      tracks: a.tracks.map(t => ({ ...t })),
    }));
    for (const track of albums.flatMap(a => a.tracks)) {
      if (track.transcode) track.cacheStatus = await transcoder.status(track.path).catch(() => 'needed');
    }
    res.json({ albums });
  } catch (err) {
    console.error(`Could not read ${musicDir}: ${err.message}`);
    res.status(500).json({ error: isFromHost(req) ? `Could not read ${musicDir}: ${err.message}` : "Couldn't read the music folder" });
  }
});

// Scan the music folder again now (normally changes are picked up automatically).
app.post('/api/library/rescan', async (req, res) => {
  try {
    const changed = await rescanLibrary();
    const albums = await library.get();
    res.json({ changed, albums: albums.length, songs: albums.reduce((n, a) => n + a.tracks.length, 0) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Album cover: from the album folder, the music files' own artwork, or looked up
// online (and then saved into the album folder as cover.jpg).
app.get('/api/art', async (req, res) => {
  try {
    if (!albumsByFolder.size) {
      albumsByFolder = new Map((await library.get()).map(a => [a.folder, a]));
    }
    const album = albumsByFolder.get(String(req.query.folder ?? ''));
    if (!album) return res.sendStatus(404);

    const art = await coverArt.get({
      folder: album.folder,
      artist: album.artist,
      album: album.album,
      tracks: album.tracks.map(t => t.path),
    });
    if (!art) return res.sendStatus(404);

    res.set('Cache-Control', 'no-cache');   // revalidate, so a new cover shows up
    if (art.file) return res.type(imageType(art.file)).sendFile(art.file);
    res.type(art.type).send(art.data);
  } catch (err) {
    console.error(`Cover art error: ${err.message}`);
    res.sendStatus(500);
  }
});

// Conversion status for the given songs: { statuses: { [path]: 'needed' | 'converting' | 'cached' } }
app.post('/api/cache/status', async (req, res) => {
  const paths = Array.isArray(req.body?.paths) ? req.body.paths : [];
  res.json({ statuses: await cacheStatuses(paths) });
});

// How much the conversion cache holds: { songs, bytes }
app.get('/api/cache', async (req, res) => {
  try {
    res.json(await transcoder.summary());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete every converted song. Open pages refresh their status badges.
app.post('/api/cache/clear', async (req, res) => {
  try {
    const result = await transcoder.clear();
    deviceHub.broadcast('library-updated', {});
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---- Playlists ----
// Stored as JSON files in cache/playlist. Every change tells open pages to redraw them.

function playlistRoute(fn) {
  return async (req, res) => {
    try {
      const result = await fn(req.body || {}, req.params);
      deviceHub.broadcast('playlists-changed', {});
      res.json(result ?? { ok: true });
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  };
}

app.get('/api/playlists', async (req, res) => {
  try {
    res.json({ playlists: await playlists.list() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
app.post('/api/playlists', playlistRoute(b => playlists.create(b.name, b.tracks)));
app.patch('/api/playlists/:id', playlistRoute((b, p) => playlists.update(p.id, b)));
app.post('/api/playlists/:id/tracks', playlistRoute((b, p) => playlists.addTracks(p.id, b.tracks)));
app.delete('/api/playlists/:id', playlistRoute((b, p) => playlists.remove(p.id)));

// ---- Settings ----
// Anyone can see them; only the host computer itself can change them or browse its folders.

app.get('/api/settings', (req, res) => {
  // Only the host computer is told where the music lives.
  const host = isFromHost(req);
  res.json({ musicDir: host ? musicDir : null, canEdit: host, isHost: host });
});

app.get('/api/folders', async (req, res) => {
  if (!isFromHost(req)) return res.status(403).json({ error: 'Folders can only be browsed on the host computer' });
  try {
    res.json(await listFolders(String(req.query.path ?? '')));
  } catch (err) {
    res.status(400).json({ error: `Can't open that folder: ${err.message}` });
  }
});

app.post('/api/settings', async (req, res) => {
  if (!isFromHost(req)) return res.status(403).json({ error: 'Settings can only be changed on the host computer' });

  const requested = String(req.body?.musicDir ?? '').trim();
  if (!requested) return res.status(400).json({ error: 'Choose a folder' });
  const newDir = path.resolve(requested);

  try {
    if (!(await fs.stat(newDir)).isDirectory()) throw new Error('not a folder');
  } catch {
    return res.status(400).json({ error: `${newDir} doesn't exist or isn't a folder` });
  }

  let songCount;
  try {
    songCount = (await findAudioFiles(newDir)).length;
  } catch (err) {
    return res.status(400).json({ error: `Can't read ${newDir}: ${err.message}` });
  }

  await settings.set('musicDir', newDir);
  if (newDir !== musicDir) {
    hostPlayer.stop();          // its songs belong to the old folder
    musicDir = newDir;
    transcoder.root = newDir;
    hostPlayer.root = newDir;
    coverArt.root = newDir;
    musicStatic = makeMusicStatic();
    library.setRoot(newDir);
    watchMusicFolder();
    albumsByFolder = new Map();
    console.log(`Music folder changed to ${newDir}`);
    deviceHub.broadcast('library-changed', { root: newDir });
  }
  res.json({ musicDir, songCount, canEdit: true });
});

// ---- CD ripping ----
// Any device can start a rip or change rip options; it always rips in the host's drive.

app.get('/api/cd', (req, res) => res.json(cdRipper.state()));

app.post('/api/cd/rip', async (req, res) => {
  if (cdRipper.status === 'ripping') return res.status(409).json({ error: 'Already ripping' });
  if (cdRipper.status !== 'ready') return res.status(400).json({ error: 'No audio CD ready to rip' });
  cdRipper.start().catch(() => {});   // runs in the background; progress arrives as 'cd' events
  res.json(cdRipper.state());
});

app.post('/api/cd/lookup', async (req, res) => {
  await cdRipper.lookUpAgain();
  res.json(cdRipper.state());
});

app.post('/api/cd/cancel', (req, res) => {
  cdRipper.cancel();
  res.json(cdRipper.state());
});

app.post('/api/cd/eject', (req, res) => {
  if (cdRipper.status === 'ripping') return res.status(409).json({ error: 'Cancel the rip first' });
  cdRipper.eject();
  res.json({ ok: true });
});

app.post('/api/cd/options', async (req, res) => {
  try {
    const { format, autoRip, eject } = req.body || {};
    await cdRipper.setOptions({ format, autoRip, eject });
    res.json(cdRipper.state());
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---- Playback through the host's own speakers ----

app.get('/api/host/state', (req, res) => res.json(hostPlayer.state()));

const hostAction = action => (req, res) => {
  try {
    action(req.body || {});
    res.json(hostPlayer.state());
  } catch (err) {
    res.status(400).json({ error: err.message, ...hostPlayer.state() });
  }
};
app.post('/api/host/play', hostAction(b => hostPlayer.play(b.queue, Number(b.index), b.playlist)));
app.post('/api/host/pause', hostAction(() => hostPlayer.pause()));
app.post('/api/host/resume', hostAction(() => hostPlayer.resume()));
app.post('/api/host/seek', hostAction(b => hostPlayer.seek(b.position)));
app.post('/api/host/volume', hostAction(b => hostPlayer.setVolume(b.volume)));
app.post('/api/host/next', hostAction(() => hostPlayer.next()));
app.post('/api/host/previous', hostAction(() => hostPlayer.previous()));
app.post('/api/host/stop', hostAction(() => hostPlayer.stop()));

// Don't leave music playing on the host after the server stops.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    hostPlayer.stop();
    cdRipper.cancel();
    process.exit(0);
  });
}

watchMusicFolder();
// Scan in the background at startup, so the first page load is quick too.
library.get().catch(err => console.error(`Library scan failed: ${err.message}`));

app.listen(PORT, () => {
  console.log(`Audio Central running at http://localhost:${PORT}`);
  console.log(`Music folder: ${musicDir}`);
  console.log(`Conversion cache: ${CACHE_DIR}`);
  console.log(FFMPEG ? `ffmpeg: ${FFMPEG}` : 'ffmpeg not found: Apple Lossless songs will not play');
  console.log(FFPLAY ? `ffplay: ${FFPLAY}` : 'ffplay not found: playing on the host is unavailable');
});
