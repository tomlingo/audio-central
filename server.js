import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanLibrary, AUDIO_EXTENSIONS } from './library.js';
import { findFfmpeg, Transcoder } from './transcode.js';
import { findFfplay, HostPlayer } from './hostplayer.js';
import { CoverArt, imageType } from './art.js';
import { DeviceHub } from './devices.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;
const MUSIC_DIR = process.env.MUSIC_DIR || 'C:/Music';
const CACHE_DIR = process.env.CACHE_DIR || path.join(__dirname, 'cache');
const FFMPEG = findFfmpeg();

const FFPLAY = findFfplay(FFMPEG);

const transcoder = new Transcoder({ musicDir: MUSIC_DIR, cacheDir: CACHE_DIR, ffmpegPath: FFMPEG });
const hostPlayer = new HostPlayer({ musicDir: MUSIC_DIR, ffplayPath: FFPLAY });
const coverArt = new CoverArt({ musicDir: MUSIC_DIR, cacheDir: CACHE_DIR });
const deviceHub = new DeviceHub();
let albumsByFolder = new Map();   // album folder -> album, from the latest library scan

app.use(express.json());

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

// Music files
app.use('/media', express.static(path.join(__dirname, 'media')));

// Audio files from MUSIC_DIR, streamed to the browser's player.
// Only audio extensions are served; express.static blocks paths outside MUSIC_DIR
// and supports range requests so seeking works.
app.use('/music', (req, res, next) => {
  if (!AUDIO_EXTENSIONS.has(path.extname(req.path).toLowerCase())) return res.sendStatus(404);
  next();
}, express.static(MUSIC_DIR, { index: false, dotfiles: 'deny' }));

// Songs in formats browsers can't play: converted to FLAC once, then served from the cache
app.get('/stream/*file', transcoder.handler());

async function cacheStatuses(paths) {
  const statuses = {};
  for (const p of paths) statuses[p] = await transcoder.status(p).catch(() => 'needed');
  return statuses;
}

// Albums and songs found under MUSIC_DIR
app.get('/api/library', async (req, res) => {
  try {
    const albums = await scanLibrary(MUSIC_DIR);
    for (const track of albums.flatMap(a => a.tracks)) {
      if (track.transcode) track.cacheStatus = await transcoder.status(track.path).catch(() => 'needed');
    }
    albumsByFolder = new Map(albums.map(a => [a.folder, a]));
    for (const album of albums) album.art = `/api/art?folder=${encodeURIComponent(album.folder)}`;
    res.json({ root: MUSIC_DIR, albums });
  } catch (err) {
    res.status(500).json({ error: `Could not read ${MUSIC_DIR}: ${err.message}` });
  }
});

// Album cover: from the album folder, the music files' own artwork, or looked up
// online (and then saved into the album folder as cover.jpg).
app.get('/api/art', async (req, res) => {
  try {
    if (!albumsByFolder.size) {
      albumsByFolder = new Map((await scanLibrary(MUSIC_DIR)).map(a => [a.folder, a]));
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

// Delete cached copies of the given songs
app.post('/api/cache/remove', async (req, res) => {
  const paths = Array.isArray(req.body?.paths) ? req.body.paths : [];
  const result = await transcoder.remove(paths);
  res.json({ ...result, statuses: await cacheStatuses(paths) });
});

// Playback through the host's own speakers
app.get('/api/host/state', (req, res) => res.json(hostPlayer.state()));

const hostAction = action => (req, res) => {
  try {
    action(req.body || {});
    res.json(hostPlayer.state());
  } catch (err) {
    res.status(400).json({ error: err.message, ...hostPlayer.state() });
  }
};
app.post('/api/host/play', hostAction(b => hostPlayer.play(b.queue, Number(b.index))));
app.post('/api/host/pause', hostAction(() => hostPlayer.pause()));
app.post('/api/host/resume', hostAction(() => hostPlayer.resume()));
app.post('/api/host/seek', hostAction(b => hostPlayer.seek(b.position)));
app.post('/api/host/volume', hostAction(b => hostPlayer.setVolume(b.volume)));
app.post('/api/host/next', hostAction(() => hostPlayer.next()));
app.post('/api/host/stop', hostAction(() => hostPlayer.stop()));

// Don't leave music playing on the host after the server stops.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    hostPlayer.stop();
    process.exit(0);
  });
}

app.listen(PORT, () => {
  console.log(`Audio Central running at http://localhost:${PORT}`);
  console.log(`Music folder: ${MUSIC_DIR}`);
  console.log(`Conversion cache: ${CACHE_DIR}`);
  console.log(FFMPEG ? `ffmpeg: ${FFMPEG}` : 'ffmpeg not found: Apple Lossless songs will not play');
  console.log(FFPLAY ? `ffplay: ${FFPLAY}` : 'ffplay not found: playing on the host is unavailable');
});
