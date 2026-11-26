import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

// Find ffmpeg: FFMPEG_PATH, then PATH, then the folder winget installs it to.
export function findFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  if (spawnSync('ffmpeg', ['-version']).status === 0) return 'ffmpeg';

  const packages = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages');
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

// Converts songs browsers can't play (Apple Lossless) into FLAC files kept in a
// cache folder. A cached copy is a normal file, so the browser can seek in it.
//
// Status of a song: 'needed' (not converted), 'converting', or 'cached'.
export class Transcoder {
  constructor({ musicDir, cacheDir, ffmpegPath }) {
    this.root = path.resolve(musicDir);
    this.cacheDir = path.resolve(cacheDir);
    this.ffmpegPath = ffmpegPath;
    this.jobs = new Map(); // cache file path -> Promise of that file once converted

    fs.mkdirSync(this.cacheDir, { recursive: true });
    // Clear half-written files left by a server that stopped mid-conversion.
    for (const name of fs.readdirSync(this.cacheDir)) {
      if (name.endsWith('.part')) fs.rmSync(path.join(this.cacheDir, name), { force: true });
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
    return path.join(this.cacheDir, `${hash}.flac`);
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
      const job = this.convert(this.sourcePath(relPath), cached)
        .finally(() => this.jobs.delete(cached));
      this.jobs.set(cached, job);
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
        '-map', '0:a:0',      // audio only, skip embedded cover art
        '-c:a', 'flac',
        '-f', 'flac',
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

  // Deletes cached copies of the given songs. Songs still converting are left alone.
  async remove(relPaths) {
    let removed = 0;
    const failed = [];
    for (const relPath of relPaths) {
      const cached = await this.cachePath(relPath).catch(() => null);
      if (!cached || this.jobs.has(cached) || !fs.existsSync(cached)) continue;
      try {
        await fsp.rm(cached);
        removed++;
      } catch (err) {
        failed.push({ path: relPath, error: err.message });
      }
    }
    return { removed, failed };
  }

  // Express handler for /stream/*file: converts on first play, then serves the
  // cached FLAC (with range support, so seeking works).
  handler() {
    return async (req, res) => {
      const relPath = [].concat(req.params.file).join('/');
      try {
        const cached = await this.ensure(relPath);
        res.sendFile(cached, { headers: { 'Content-Type': 'audio/flac' } });
      } catch (err) {
        if (err.code === 'ENOENT' || err.status === 404) return res.sendStatus(404);
        console.error(`Conversion failed for ${relPath}: ${err.message}`);
        res.status(500).send('Conversion failed');
      }
    };
  }
}
