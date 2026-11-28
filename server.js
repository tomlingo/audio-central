import express from 'express';
import compression from 'compression';
import https from 'node:https';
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
import { Playlists, moveOldPlaylists } from './playlists.js';
import { sameOriginOnly } from './security.js';
import { caCertDer, defaultNames, describeCert, ensureCerts, loadCerts } from './certs.js';
import { canWriteTags, readTags, writeTags } from './tags.js';
import { followsNaming, planNames, renameAlbum } from './names.js';
import { Activity } from './activity.js';
import { appPaths, defaultMusicDir, moveOldFiles } from './paths.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;
// Audio Central's own files live in the user's app data folder (see paths.js), not
// next to the program. Older versions kept them here; they're moved across once.
const PATHS = appPaths();
moveOldFiles(__dirname, PATHS, { log: console.log });
const CACHE_DIR = PATHS.cacheDir;
// Things worth keeping (playlists), apart from the cache, which can be cleared.
const DATA_DIR = PATHS.dataDir;
const PLAYLIST_DIR = path.join(DATA_DIR, 'playlists');
// The secure address (needed for offline downloads on phones). Turned on from the
// welcome or Settings on the host (or `npm run setup`); until then only the plain
// address runs.
const CERT_DIR = path.join(DATA_DIR, 'certs');
const HTTPS_PORT = Number(process.env.HTTPS_PORT) || 3443;
const settings = new Settings(PATHS.settingsFile);
const FFMPEG = findFfmpeg({ appDir: __dirname });
const FFPLAY = findFfplay(FFMPEG);

// The music folder: chosen on the settings page, else MUSIC_DIR, else the user's
// Music folder.
let musicDir = path.resolve(settings.get('musicDir') || process.env.MUSIC_DIR || defaultMusicDir());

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
const movedPlaylists = moveOldPlaylists(path.join(CACHE_DIR, 'playlist'), PLAYLIST_DIR);
if (movedPlaylists) console.log(`Moved ${movedPlaylists} playlist(s) from ${path.join(CACHE_DIR, 'playlist')} to ${PLAYLIST_DIR}`);
const playlists = new Playlists(PLAYLIST_DIR);
// Favourites and what's been played, shared by the whole household.
const activity = new Activity(DATA_DIR);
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
        if (cdRipper.status === 'ripping' || editingAlbum) return;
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

// Compress what's sent (the library list shrinks to about a tenth). Not the live
// updates (compressing would hold them back) or audio (already compressed).
app.use(compression({ filter: (req, res) => req.path !== '/api/events' && compression.filter(req, res) }));
app.use(express.json());

app.use(sameOriginOnly);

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

// ---- Setting up a phone for the secure address ----
// The page that walks through installing the home certificate, the certificate
// itself (public; the private key never leaves this computer), and a check the
// page uses to see whether the phone trusts the secure address yet.
app.get('/setup', (req, res) => res.sendFile(path.join(__dirname, 'public', 'setup.html')));
app.get('/setup/info', (req, res) => {
  const certs = loadCerts(CERT_DIR);
  if (!certs) return res.json({ ready: false });
  const server = describeCert(certs.cert);
  res.json({
    ready: true,
    host: defaultNames().dns[1],   // <computer name>.local
    httpsPort: HTTPS_PORT,
    names: server.names,
    expires: server.expires,
    caName: describeCert(certs.caCert).name,
    caFingerprint: describeCert(certs.caCert).fingerprint,
  });
});
app.get('/setup/audio-central-home-ca.crt', (req, res) => {
  const certs = loadCerts(CERT_DIR);
  if (!certs) return res.status(404).send('Turn on phone access in Settings on the host computer first.');
  res.set('Content-Type', 'application/x-x509-ca-cert');
  res.set('Content-Disposition', 'attachment; filename="audio-central-home-ca.crt"');
  res.send(caCertDer(certs.caCert));
});
app.get('/setup/check', (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Cache-Control', 'no-store');
  res.json({ secure: req.secure });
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

// A whole song, for keeping on a device to listen offline. Apple Lossless songs
// come as their AAC copy (converted first if needed), like when they play.
app.get('/api/download/*file', async (req, res) => {
  const relPath = [].concat(req.params.file).join('/');
  try {
    // Only songs in the library (library paths use this system's separator).
    const track = (await library.get()).flatMap(a => a.tracks).find(t => t.path.split(path.sep).join('/') === relPath);
    if (!track) return res.sendStatus(404);
    if (track.transcode) {
      if (!FFMPEG) return res.status(500).send('ffmpeg is not installed');
      const file = await transcoder.ensure(track.path);
      return res.sendFile(file, { headers: { 'Content-Type': 'audio/mp4', 'Cache-Control': 'no-store' } });
    }
    res.sendFile(path.join(musicDir, track.path), { headers: { 'Cache-Control': 'no-store' }, dotfiles: 'deny' });
  } catch (err) {
    console.error(`Download failed for ${relPath}: ${err.message}`);
    if (!res.headersSent) res.status(500).send('Download failed');
  }
});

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
      // The version makes pages fetch a cover again after "Change cover".
      art: `/api/art?folder=${encodeURIComponent(a.folder)}${coverArt.version(a.folder) ? `&v=${coverArt.version(a.folder)}` : ''}`,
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
  if (!isFromHost(req)) return res.status(403).json({ error: 'The library can only be rescanned on the host computer' });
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

// ---- Edit album (host only) ----
// Album title, album artist, year and genre, and each song's number, disc, title
// and artist, saved into the music files' own tags.
let editingAlbum = false;

// The album's songs (from the library) in the given folder.
async function albumSongs(folder, albumName, artist) {
  const all = await library.get();
  const album = all.find(a => a.folder === folder && (albumName == null || (a.album === albumName && a.artist === artist)))
    ?? all.find(a => a.folder === folder);
  return album ?? null;
}

app.get('/api/albums/tags', async (req, res) => {
  if (!isFromHost(req)) return res.status(403).json({ error: 'Albums can only be edited on the host computer' });
  try {
    const album = await albumSongs(String(req.query.folder ?? ''), req.query.album, req.query.artist);
    if (!album) return res.status(404).json({ error: 'No such album' });
    const tracks = [];
    for (const t of album.tracks) {
      const tags = await readTags(path.join(musicDir, t.path)).catch(() => ({}));
      tracks.push({
        path: t.path.split(path.sep).join('/'),
        file: path.basename(t.path),
        title: tags.title || t.title,
        artist: tags.artist || t.artist,
        track: tags.track ?? t.track ?? null,
        disc: tags.disc ?? null,
        editable: canWriteTags(t.path),
        album: tags.album, albumArtist: tags.albumArtist, year: tags.year, genre: tags.genre,
      });
    }
    // The album's details from its songs (the first song that has each).
    const first = key => tracks.find(t => t[key])?.[key] ?? '';
    res.json({
      album: {
        album: first('album') || album.album,
        albumArtist: first('albumArtist') || album.artist,
        year: first('year') || album.year || '',
        genre: first('genre'),
      },
      tracks: tracks.map(({ album: _a, albumArtist: _b, year: _c, genre: _d, ...t }) => t),
      canSave: Boolean(FFMPEG),
      // Tick "Rename to match" for albums already named the way Audio Central names them.
      renameByDefault: followsNaming(album.folder.split(path.sep).join('/'), tracks.map(t => t.path)),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Body: { folder, album: { album, albumArtist, year, genre }, tracks: [{ path, title, artist, track, disc }] }.
// Only songs whose tags change are rewritten.
// With rename: true, the folder and files are renamed to match ("Artist - Album
// (Year)/01 Title.ext"); with dryRun: true, nothing is saved and the new names are
// returned, for the editor's preview.
app.post('/api/albums/tags', async (req, res) => {
  if (!isFromHost(req)) return res.status(403).json({ error: 'Albums can only be edited on the host computer' });
  const { folder, album = {}, tracks = [], rename = false, dryRun = false } = req.body ?? {};
  if (!dryRun && !FFMPEG) return res.status(500).json({ error: 'Saving tags needs ffmpeg, which isn\'t installed' });
  if (!dryRun && editingAlbum) return res.status(409).json({ error: 'Another album is being saved; try again in a moment' });
  const albumTitle = String(album.album ?? '').trim();
  const albumArtist = String(album.albumArtist ?? '').trim();
  if (!albumTitle || !albumArtist) return res.status(400).json({ error: 'An album needs a title and an album artist' });
  const year = album.year === '' || album.year == null ? null : Number(album.year);
  if (year !== null && !(Number.isInteger(year) && year >= 1000 && year <= 9999)) {
    return res.status(400).json({ error: 'The year should be four digits' });
  }

  // Only songs of this album folder, as the library knows them.
  const known = new Map((await library.get()).filter(a => a.folder === folder).flatMap(a => a.tracks)
    .map(t => [t.path.split(path.sep).join('/'), t]));
  const edits = (Array.isArray(tracks) ? tracks : []).filter(t => known.has(String(t?.path)));
  if (!edits.length) return res.status(400).json({ error: 'No songs of this album to save' });

  const discs = edits.map(t => Number(t.disc) || 0);
  const discTotal = Math.max(...discs) > 1 ? Math.max(...discs) : null;
  const perDisc = new Map();
  for (const d of discs) perDisc.set(d, (perDisc.get(d) ?? 0) + 1);

  // The new names, if renaming. A folder that holds other albums too keeps its name.
  const folderPosix = String(folder).split(path.sep).join('/');
  const sharedFolder = (await library.get()).filter(a => a.folder === folder).length > 1;
  const plan = rename ? planNames({
    folder: folderPosix || '.',
    albumArtist, album: albumTitle, year,
    tracks: edits.map(t => ({ path: String(t.path), title: String(t.title ?? '').trim(), track: Number(t.track) || null, disc: Number(t.disc) || null })),
    keepFolder: sharedFolder,
  }) : null;
  if (dryRun) {
    return res.json({
      preview: plan && {
        folder: plan.folder,
        folderChanges: plan.folder !== plan.from,
        keptBecause: sharedFolder ? 'This folder holds other albums too, so only the songs are renamed.'
          : plan.from === '.' ? 'These songs are directly in the music folder, so only the songs are renamed.' : null,
        files: plan.files.filter(f => f.from !== f.to).map(f => ({ from: path.posix.basename(f.from), to: path.posix.basename(f.to) })),
      },
    });
  }

  editingAlbum = true;
  const failed = [];
  let saved = 0;
  let renamed = null;
  try {
    for (const t of edits) {
      const relPath = known.get(String(t.path)).path;
      const file = path.join(musicDir, relPath);
      if (!canWriteTags(file)) {
        failed.push({ path: t.path, error: `${path.extname(file)} files can't hold tags` });
        continue;
      }
      const disc = Number(t.disc) || null;
      const wanted = {
        title: String(t.title ?? '').trim(),
        artist: String(t.artist ?? '').trim() || albumArtist,
        album: albumTitle,
        albumArtist,
        year,
        genre: String(album.genre ?? '').trim(),
        track: Number(t.track) || null,
        trackTotal: perDisc.get(disc ?? 0) ?? null,
        disc,
        discTotal: disc ? discTotal ?? disc : null,
      };
      try {
        const now = await readTags(file);
        const changed = ['title', 'artist', 'album', 'albumArtist', 'year', 'genre', 'track', 'disc']
          .some(k => String(now[k] ?? '') !== String(wanted[k] ?? ''));
        if (!changed) continue;
        // Leave totals as they were unless the numbers themselves change.
        if (now.track === wanted.track && !now.trackTotal) delete wanted.trackTotal;
        if (now.disc === wanted.disc && !now.discTotal) delete wanted.discTotal;
        await writeTags(file, wanted, { ffmpegPath: FFMPEG });
        saved++;
      } catch (err) {
        failed.push({ path: t.path, error: err.message });
      }
    }
    // Rename only when every song's tags saved, so names and tags agree.
    if (plan && !failed.length) {
      try {
        const result = await renameAlbum(musicDir, plan);
        const full = rel => path.join(musicDir, ...rel.split('/'));
        library.movePaths(result.moved.map(m => [full(m.from), full(m.to)]));
        renamed = { folder: result.folder.split('/').join(path.sep), songs: result.moved.length, folderError: result.folderError };
        if (result.folder !== plan.from) {
          coverArt.moveFolder(folder, renamed.folder);
          await activity.moveAlbum(folder, renamed.folder);
          deviceHub.broadcast('activity', activity.state());
        }
        // Playlists keep pointing at the renamed songs.
        const moves = new Map(result.moved.map(m => {
          const edit = edits.find(t => t.path === m.from);
          return [m.from.split('/').join(path.sep), {
            path: m.to.split('/').join(path.sep),
            title: String(edit?.title ?? '').trim(), artist: String(edit?.artist ?? '').trim() || albumArtist, album: albumTitle,
          }];
        }));
        if (moves.size && await playlists.renamePaths(moves)) deviceHub.broadcast('playlists-changed', {});
      } catch (err) {
        renamed = { error: err.message };
      }
    }
  } finally {
    editingAlbum = false;
  }
  if (saved || renamed?.songs || renamed?.folder) {
    await rescanLibrary().catch(err => console.error(`Library rescan failed: ${err.message}`));
  }
  console.log(`Edit album: saved ${saved} song(s)${failed.length ? `, ${failed.length} failed` : ''}` +
    `${renamed?.songs ? `, renamed ${renamed.songs}` : ''}${renamed?.error ? `, rename failed: ${renamed.error}` : ''} in ${folder}`);
  res.json({ saved, failed, renamed });
});

// ---- Change cover (host only) ----
async function albumForCover(req) {
  if (!albumsByFolder.size) albumsByFolder = new Map((await library.get()).map(a => [a.folder, a]));
  return albumsByFolder.get(String(req.query.folder ?? ''));
}

// Covers to choose from on MusicBrainz. ?artist= and ?album= search for something
// other than the album's own tags.
app.get('/api/art/candidates', async (req, res) => {
  if (!isFromHost(req)) return res.status(403).json({ error: 'Covers can only be changed on the host computer' });
  try {
    const album = await albumForCover(req);
    if (!album) return res.status(404).json({ error: 'No such album' });
    const candidates = await coverArt.candidates({
      artist: req.query.artist ?? album.artist,
      album: req.query.album ?? album.album,
    });
    res.json({ candidates, current: coverArt.describe(album.folder) });
  } catch (err) {
    res.status(502).json({ error: `Couldn't search MusicBrainz: ${err.message}` });
  }
});

// Set the cover: JSON { id } or { none: true }, or an image file as the body.
app.post('/api/art/cover', express.raw({ type: 'image/*', limit: '25mb' }), async (req, res) => {
  if (!isFromHost(req)) return res.status(403).json({ error: 'Covers can only be changed on the host computer' });
  try {
    const album = await albumForCover(req);
    if (!album) return res.status(404).json({ error: 'No such album' });
    const choice = Buffer.isBuffer(req.body)
      ? { data: req.body, type: req.get('Content-Type') }
      : { id: req.body?.id, none: req.body?.none === true };
    if (!choice.data && !choice.id && !choice.none) return res.status(400).json({ error: 'Choose a cover' });
    await coverArt.setCover(album.folder, choice);
    deviceHub.broadcast('library-updated', {});
    res.json({ ok: true });
  } catch (err) {
    if (!err.status) console.error(`Changing the cover failed: ${err.message}`);
    res.status(err.status || 500).json({ error: err.message });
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
  if (!isFromHost(req)) return res.status(403).json({ error: 'Converted songs can only be cleared on the host computer' });
  try {
    const result = await transcoder.clear();
    deviceHub.broadcast('library-updated', {});
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---- Playlists ----
// Stored as JSON files in data/playlists. Every change tells open pages to redraw them.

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
app.delete('/api/playlists/:id', playlistRoute(async (b, p) => {
  await playlists.remove(p.id);
  await activity.forget(`playlist:${p.id}`);
  deviceHub.broadcast('activity', activity.state());
}));

// ---- Favourites and what's been played (the whole household's) ----
app.get('/api/activity', (req, res) => res.json(activity.state()));

// { key: 'album:<folder>' | 'playlist:<id>', on: true | false }
app.post('/api/activity/favourite', async (req, res) => {
  try {
    await activity.setFavourite(req.body?.key, req.body?.on !== false);
    deviceHub.broadcast('activity', activity.state());
    res.json(activity.state());
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// A page played a song from this album or playlist for 30 seconds.
app.post('/api/activity/played', async (req, res) => {
  try {
    await activity.played(req.body?.key);
    deviceHub.broadcast('activity', activity.state());
    res.json({ ok: true });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// Music on the host's speakers is counted here (no page plays it): a song counts
// once it has played 30 seconds.
let hostCounted = null;
setInterval(async () => {
  const s = hostPlayer.state();
  const songPath = s.track?.path;
  if (!songPath || !s.playing || s.paused) return;
  if (s.position < 5 && hostCounted === songPath) hostCounted = null;   // started again
  if (s.position < 30 || hostCounted === songPath) return;
  hostCounted = songPath;
  let key = s.playlist ? `playlist:${s.playlist}` : null;
  if (!key) {
    const album = (await library.get()).find(a => a.tracks.some(t => t.path === songPath));
    if (album) key = `album:${album.folder}`;
  }
  if (!key) return;
  await activity.played(key).catch(() => {});
  deviceHub.broadcast('activity', activity.state());
}, 5000).unref();

// ---- Settings ----
// Anyone can see them; only the host computer itself can change them or browse its folders.

app.get('/api/settings', (req, res) => {
  // Only the host computer is told where the music lives.
  const host = isFromHost(req);
  res.json({
    musicDir: host ? musicDir : null, canEdit: host, isHost: host,
    // No music folder chosen yet: the host is welcomed and asked for one.
    firstRun: host && !settings.get('musicDir') && !process.env.MUSIC_DIR,
    secure: Boolean(httpsServer),
    secureAddress: httpsServer ? `https://${defaultNames().dns[1]}:${HTTPS_PORT}` : null,
  });
});

// Turns on the secure address (phones need it to download music): makes the home
// certificates if needed and starts serving it, no restart needed.
app.post('/api/setup/secure', (req, res) => {
  if (!isFromHost(req)) return res.status(403).json({ error: 'Phone access can only be turned on at the host computer' });
  try {
    ensureCerts(CERT_DIR, { createCa: true });
    startSecure();
  } catch (err) {
    return res.status(500).json({ error: `Couldn't set up the secure address: ${err.message}` });
  }
  res.json({ secure: Boolean(httpsServer), secureAddress: `https://${defaultNames().dns[1]}:${HTTPS_PORT}` });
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
  if (!isFromHost(req)) return res.status(403).json({ error: 'CD settings can only be changed on the host computer' });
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
function shutDown() {
  hostPlayer.stop();
  cdRipper.cancel();
  process.exit(0);
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutDown);
// Started by the Windows tray app: it asks the server to stop by closing its input
// (Windows has no gentle signal to send), and if the tray app goes away, so does
// the server.
if (process.env.AUDIO_CENTRAL_STDIN_STOP === '1') {
  process.stdin.on('end', shutDown);
  process.stdin.on('error', shutDown);
  process.stdin.resume();
}

watchMusicFolder();

// The secure address. Its certificate is renewed here when it runs out soon or
// the computer's names change (phones keep trusting it: the home CA stays the same).
function refreshCerts() {
  try {
    const { renewed, reason } = ensureCerts(CERT_DIR);
    if (renewed) console.log(`Made a new certificate for the secure address (${reason})`);
    return renewed;
  } catch (err) {
    console.error(`Could not renew the secure address's certificate: ${err.message}`);
    return false;
  }
}
let httpsServer = null;
// Serves the secure address once there are certificates (at start-up, or when phone
// access is turned on). Does nothing if it's already running.
function startSecure() {
  if (httpsServer) return;
  const certs = loadCerts(CERT_DIR);
  if (!certs) return;
  httpsServer = https.createServer({ key: certs.key, cert: certs.cert }, app);
  httpsServer.on('error', err => console.error(`Secure address unavailable: ${err.message}`));
  httpsServer.listen(HTTPS_PORT, () => console.log(`Secure address: https://${defaultNames().dns[1]}:${HTTPS_PORT}`));
  // Check once a day, so a server left running never ends up with an expired certificate.
  setInterval(() => {
    if (!refreshCerts()) return;
    const fresh = loadCerts(CERT_DIR);
    if (fresh) httpsServer.setSecureContext({ key: fresh.key, cert: fresh.cert });
  }, 24 * 60 * 60 * 1000).unref();
}
refreshCerts();
startSecure();

// Scan in the background at startup, so the first page load is quick too.
library.get().catch(err => console.error(`Library scan failed: ${err.message}`));

app.listen(PORT, () => {
  console.log(`Audio Central running at http://localhost:${PORT}`);
  if (!httpsServer) console.log('No secure address yet: turn on phone access in Settings (on this computer) to allow offline downloads on phones');
  console.log(`Music folder: ${musicDir}`);
  console.log(`Data: ${DATA_DIR}`);
  console.log(`Conversion cache: ${CACHE_DIR}`);
  console.log(`Playlists: ${PLAYLIST_DIR}`);
  console.log(FFMPEG ? `ffmpeg: ${FFMPEG}` : 'ffmpeg not found: Apple Lossless songs will not play');
  console.log(FFPLAY ? `ffplay: ${FFPLAY}` : 'ffplay not found: playing on the host is unavailable');
});
