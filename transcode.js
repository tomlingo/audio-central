import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

// Find ffmpeg: FFMPEG_PATH, then the copy installed with Audio Central (in an
// ffmpeg folder next to the program), then PATH, then the folder winget installs it
// to. ffplay and ffprobe are looked for next to whichever is found.
export function findFfmpeg({ appDir = null, env = process.env, platform = process.platform } = {}) {
  if (env.FFMPEG_PATH) return env.FFMPEG_PATH;
  if (appDir) {
    const bundled = path.join(appDir, 'ffmpeg', platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    if (fs.existsSync(bundled)) return bundled;
  }
  if (spawnSync('ffmpeg', ['-version']).status === 0) return 'ffmpeg';

  const packages = path.join(env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages');
  try {
    for (const pkg of fs.readdirSync(packages).filter(d => d.startsWith('Gyan.FFmpeg'))) {
      for (const build of fs.readdirSync(path.join(packages, pkg))) {
        const exe = path.join(packages, pkg, build, 'bin', 'ffmpeg.exe');
        if (fs.existsSync(exe)) return exe;
      }
    }
  } catch {
    // No winget packages folder.
  }
  return null;
}

// AAC settings for the cache: 256 kbps sounds the same as the original to nearly
// everyone and is about a sixth the size of FLAC.
const AAC_ARGS = ['-map', '0:a:0', '-c:a', 'aac', '-b:a', '256k'];   // audio only, skip cover art

// Converts songs browsers can't play (Apple Lossless) into AAC files kept in a
// cache folder. A cached copy is a normal file, so the browser can seek in it.
//
// Status of a song: 'needed' (not converted), 'converting', or 'cached'.
export class Transcoder {
  // onStatus(path, status) is called when a song starts converting and when it's
  // done ('cached') or failed ('needed'); path is relative to the music folder.
  constructor({ musicDir, cacheDir, ffmpegPath, onStatus = () => {} }) {
    this.onStatus = onStatus;
    this.root = path.resolve(musicDir);
    this.cacheDir = path.resolve(cacheDir);
    this.ffmpegPath = ffmpegPath;
    this.jobs = new Map(); // cache file path -> Promise of that file once converted

    fs.mkdirSync(this.cacheDir, { recursive: true });
    // Clear half-written files left by a server that stopped mid-conversion, and
    // FLAC copies from before the cache switched to AAC.
    for (const name of fs.readdirSync(this.cacheDir)) {
      if (name.endsWith('.part') || name.endsWith('.flac')) {
        fs.rmSync(path.join(this.cacheDir, name), { force: true });
      }
    }
  }

  // Absolute path of a song, or null if it falls outside the music folder.
  sourcePath(relPath) {
    const full = path.resolve(this.root, relPath);
    return full.startsWith(this.root + path.sep) ? full : null;
  }

  // Cache file name comes from the song's path, size and modified time, so an
  // edited or replaced song gets converted again.
  async cachePath(relPath) {
    const source = this.sourcePath(relPath);
    if (!source) return null;
    const stat = await fsp.stat(source);
    const key = `${path.relative(this.root, source)}|${stat.size}|${stat.mtimeMs}`;
    const hash = crypto.createHash('sha1').update(key).digest('hex');
    return path.join(this.cacheDir, `${hash}.m4a`);
  }

  async status(relPath) {
    const cached = await this.cachePath(relPath);
    if (this.jobs.has(cached)) return 'converting';
    return fs.existsSync(cached) ? 'cached' : 'needed';
  }

  // Resolves to the cached file, converting it first if needed. Calls for a song
  // that is already converting share the same conversion.
  async ensure(relPath) {
    const cached = await this.cachePath(relPath);
    if (!cached) throw Object.assign(new Error('Not found'), { status: 404 });
    if (fs.existsSync(cached)) return cached;
    if (!this.jobs.has(cached)) {
      const source = this.sourcePath(relPath);
      const songPath = path.relative(this.root, source);
      const job = this.convert(source, cached)
        .finally(() => this.jobs.delete(cached));
      this.jobs.set(cached, job);
      this.onStatus(songPath, 'converting');
      job.then(() => this.onStatus(songPath, 'cached'), () => this.onStatus(songPath, 'needed'));
    }
    return this.jobs.get(cached);
  }

  convert(source, target) {
    if (!this.ffmpegPath) return Promise.reject(new Error('ffmpeg is not installed'));
    const partial = `${target}.part`;
    return new Promise((resolve, reject) => {
      const ffmpeg = spawn(this.ffmpegPath, [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-i', source,
        ...AAC_ARGS,
        '-movflags', '+faststart',   // index at the front, so playback can start right away
        '-f', 'mp4',
        partial,
      ]);
      let errors = '';
      ffmpeg.stderr.on('data', d => { errors += d; });
      ffmpeg.on('error', reject);
      ffmpeg.on('close', async code => {
        if (code === 0) {
          await fsp.rename(partial, target);
          resolve(target);
        } else {
          await fsp.rm(partial, { force: true });
          reject(new Error(`ffmpeg exited with ${code}: ${errors.trim()}`));
        }
      });
    });
  }

  // Converted songs in the cache folder (not the CD ripper's or cover art's files).
  async cachedFiles() {
    const names = (await fsp.readdir(this.cacheDir)).filter(n => /^[0-9a-f]{40}\.m4a$/.test(n));
    const files = [];
    for (const name of names) {
      const file = path.join(this.cacheDir, name);
      const stat = await fsp.stat(file).catch(() => null);
      if (stat) files.push({ file, size: stat.size });
    }
    return files;
  }

  // How many songs are cached and how much space they take.
  async summary() {
    const files = await this.cachedFiles();
    return { songs: files.length, bytes: files.reduce((n, f) => n + f.size, 0) };
  }

  // Deletes every converted song. Songs converting right now finish normally.
  async clear() {
    let removed = 0;
    let bytes = 0;
    let failed = 0;
    for (const { file, size } of await this.cachedFiles()) {
      try {
        await fsp.rm(file);
        removed++;
        bytes += size;
      } catch {
        failed++;
      }
    }
    return { removed, bytes, failed };
  }

  // Plays a song while it is being converted: ffmpeg encodes to AAC on the fly
  // and the browser plays it as it arrives. Seeking needs the cached copy.
  streamLive(source, req, res) {
    const ffmpeg = spawn(this.ffmpegPath, [
      '-hide_banner', '-loglevel', 'error',
      '-i', source,
      ...AAC_ARGS,
      '-f', 'adts',   // raw AAC frames, which play while still downloading
      'pipe:1',
    ]);
    ffmpeg.on('error', err => {
      console.error(`Live conversion failed: ${err.message}`);
      if (!res.headersSent) res.status(500).send('Conversion failed');
    });
    res.set({ 'Content-Type': 'audio/aac', 'Cache-Control': 'no-store' });
    ffmpeg.stdout.pipe(res);
    // Stop encoding when the listener skips ahead or closes the page.
    res.on('close', () => ffmpeg.kill());
  }

  // Express handler for /stream/*file. A cached song is served as a file (with
  // range support, so seeking works). Otherwise it's converted into the cache in
  // the background while a live conversion plays straight away.
  handler() {
    return async (req, res) => {
      const relPath = [].concat(req.params.file).join('/');
      try {
        const cached = await this.cachePath(relPath);
        if (!cached) return res.sendStatus(404);
        if (fs.existsSync(cached)) {
          return res.sendFile(cached, { headers: { 'Content-Type': 'audio/mp4' } });
        }
        if (!this.ffmpegPath) return res.status(500).send('ffmpeg is not installed');
        this.ensure(relPath).catch(err => console.error(`Conversion failed for ${relPath}: ${err.message}`));
        this.streamLive(this.sourcePath(relPath), req, res);
      } catch (err) {
        if (err.code === 'ENOENT' || err.status === 404) return res.sendStatus(404);
        console.error(`Conversion failed for ${relPath}: ${err.message}`);
        if (!res.headersSent) res.status(500).send('Conversion failed');
      }
    };
  }
}
