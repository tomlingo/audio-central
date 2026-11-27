import { spawn, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const USER_AGENT = 'AudioCentral/0.1 (self-hosted music player)';
// Give up on an online lookup that hangs, so later ones aren't stuck behind it.
const LOOKUP_TIMEOUT_MS = 15000;
const POLL_MS = 4000;
const SECTORS_PER_SECOND = 75;

// How hard ffmpeg/libcdio works to correct read errors on scratched discs.
const PARANOIA_MODE = 'verify+overlap';

const FORMATS = {
  aac: { ext: '.m4a', muxer: 'ipod', args: ['-c:a', 'aac', '-b:a', '256k'], label: 'AAC 256 kbps' },
  flac: { ext: '.flac', muxer: 'flac', args: ['-c:a', 'flac', '-compression_level', '8'], label: 'FLAC (lossless)' },
};

// Watches the CD drive on the host, identifies audio CDs with MusicBrainz, and rips
// them into the music folder as AAC or FLAC, with tags and cover art.
export class CdRipper {
  constructor({ ffmpegPath, getMusicDir, settings, tempDir, onChange, onRipped }) {
    this.tempDir = tempDir;
    this.ffmpeg = ffmpegPath;
    this.ffprobe = ffmpegPath && ffmpegPath !== 'ffmpeg'
      ? path.join(path.dirname(ffmpegPath), path.basename(ffmpegPath).replace(/ffmpeg/i, 'ffprobe'))
      : 'ffprobe';
    this.getMusicDir = getMusicDir;
    this.settings = settings;
    this.onChange = onChange;     // called with the new state whenever it changes
    this.onRipped = onRipped;     // called after an album has been ripped

    // CD_RIPPING=off turns CD handling off, e.g. for a second copy of the server
    // that shouldn't touch the drive.
    this.supported = process.platform === 'win32' && Boolean(ffmpegPath) && process.env.CD_RIPPING !== 'off';
    this.drive = null;            // e.g. 'D:'
    this.status = this.supported ? 'no-drive' : 'unsupported';
    this.message = '';
    this.disc = null;             // { discId, artist, album, year, identified, tracks: [...] }
    this.discSignature = null;    // the drive's file listing, to notice disc changes cheaply
    this.rip = null;              // { track, total, percent, folder, cancelled }
    this.proc = null;
    this.rippedDiscIds = new Set(); // auto-rip each disc only once per server run
    this.lastDriveCheck = 0;

    // Remove temporary disc images left by a server that stopped mid-rip. Each is
    // named after its server's process ID; leave alone any whose server is still running.
    for (const name of fs.existsSync(tempDir) ? fs.readdirSync(tempDir) : []) {
      const match = name.match(/^cd-(\d+)\.wav$/);
      if (!match || isRunning(Number(match[1]))) continue;
      try {
        fs.rmSync(path.join(tempDir, name), { force: true });
      } catch {
        // In use or locked; try again next start.
      }
    }

    if (this.supported) {
      this.findDrive();
      this.timer = setInterval(() => this.poll(), POLL_MS);
    }
  }

  get options() {
    return {
      format: FORMATS[this.settings.get('cdFormat')] ? this.settings.get('cdFormat') : 'aac',
      autoRip: Boolean(this.settings.get('cdAutoRip')),
      eject: this.settings.get('cdEject') !== false,
    };
  }

  async setOptions({ format, autoRip, eject }) {
    if (format !== undefined) {
      if (!FORMATS[format]) throw new Error('Unknown format');
      await this.settings.set('cdFormat', format);
    }
    if (autoRip !== undefined) await this.settings.set('cdAutoRip', Boolean(autoRip));
    if (eject !== undefined) await this.settings.set('cdEject', Boolean(eject));
    this.changed();
    if (this.options.autoRip) this.maybeAutoRip();
  }

  state() {
    return {
      supported: this.supported,
      drive: this.drive,
      status: this.status,
      message: this.message,
      disc: this.disc && { ...this.disc, chapters: undefined },
      rip: this.rip && {
        phase: this.rip.phase,
        track: this.rip.track,
        total: this.rip.total,
        percent: this.rip.percent,
        folder: this.rip.folder,
      },
      options: this.options,
      formats: Object.fromEntries(Object.entries(FORMATS).map(([k, f]) => [k, f.label])),
    };
  }

  changed() {
    this.onChange?.(this.state());
  }

  setStatus(status, message = '') {
    this.status = status;
    this.message = message;
    this.changed();
  }

  // ---- Finding the drive and noticing discs ----

  findDrive() {
    this.lastDriveCheck = Date.now();
    execFile('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      '(Get-CimInstance Win32_CDROMDrive | Select-Object -First 1).Drive',
    ], { windowsHide: true, timeout: 20000 }, (err, stdout) => {
      const drive = String(stdout || '').trim();
      if (!err && /^[A-Z]:$/i.test(drive)) {
        if (drive !== this.drive) {
          this.drive = drive.toUpperCase();
          console.log(`CD drive: ${this.drive}`);
          this.setStatus('empty');
          this.poll();
        }
      } else if (this.drive) {
        this.drive = null;
        this.disc = null;
        this.discSignature = null;
        this.setStatus('no-drive');
      }
    });
  }

  async poll() {
    if (this.status === 'ripping' || this.status === 'reading') return;
    if (!this.drive) {
      if (Date.now() - this.lastDriveCheck > 30000) this.findDrive();
      return;
    }

    let entries;
    try {
      entries = await fsp.readdir(`${this.drive}\\`);
    } catch {
      entries = null;   // no disc (or the drive was unplugged)
    }

    const signature = entries ? entries.join('|') : null;
    if (signature === this.discSignature) return;
    this.discSignature = signature;

    if (!entries) {
      this.disc = null;
      this.setStatus('empty');
      if (Date.now() - this.lastDriveCheck > 30000) this.findDrive();
      return;
    }
    if (!entries.some(name => /\.cda$/i.test(name))) {
      this.disc = null;
      this.setStatus('not-audio', 'The disc in the drive is not an audio CD');
      return;
    }
    await this.readDisc();
  }

  // ---- Reading the disc and identifying it ----

  async readDisc() {
    this.disc = null;
    this.setStatus('reading', 'Reading the disc…');
    try {
      const chapters = await this.readToc();
      if (!chapters.length) throw new Error('No audio tracks found');
      this.disc = await this.identify(chapters);
      this.setStatus('ready');
      this.maybeAutoRip();
    } catch (err) {
      this.setStatus('error', `Couldn't read the disc: ${err.message}`);
    }
  }

  // Try the online lookup again for a disc that wasn't identified.
  async lookUpAgain() {
    if (this.status !== 'ready' || !this.disc || this.disc.identified) return;
    this.setStatus('reading', 'Looking up the disc…');
    this.disc = await this.identify(this.disc.chapters);
    this.setStatus('ready', this.disc.identified ? '' : 'Still not found online');
  }

  readToc() {
    return new Promise((resolve, reject) => {
      execFile(this.ffprobe, [
        '-v', 'error', '-f', 'libcdio', '-show_chapters', '-of', 'json', this.drive,
      ], { windowsHide: true, timeout: 120000 }, (err, stdout) => {
        if (err) return reject(new Error(err.message.split('\n')[0]));
        try {
          resolve(JSON.parse(stdout).chapters || []);
        } catch (e) {
          reject(e);
        }
      });
    });
  }

  // MusicBrainz disc ID: a SHA-1 of the track layout, in MusicBrainz' base64 variant.
  // Track positions are in CD sectors (75 per second), counted from the 2-second lead-in.
  async identify(chapters) {
    const offsets = chapters.map(c => c.start + 150);
    const leadout = chapters.at(-1).end + 150;
    const hex = (n, width) => n.toString(16).toUpperCase().padStart(width, '0');
    let toc = hex(1, 2) + hex(chapters.length, 2) + hex(leadout, 8);
    for (let i = 0; i < 99; i++) toc += hex(offsets[i] || 0, 8);
    const discId = crypto.createHash('sha1').update(toc).digest('base64')
      .replace(/\+/g, '.').replace(/\//g, '_').replace(/=/g, '-');

    const tracks = chapters.map((c, i) => ({
      number: i + 1,
      title: `Track ${String(i + 1).padStart(2, '0')}`,
      artist: null,
      start: c.start / SECTORS_PER_SECOND,
      end: c.end / SECTORS_PER_SECOND,
      duration: (c.end - c.start) / SECTORS_PER_SECOND,
    }));
    const disc = {
      chapters, discId, identified: false, artist: 'Unknown Artist', album: `Unknown Album ${discId.slice(0, 6)}`,
      year: null, releaseId: null, releaseGroupId: null, tracks,
    };

    try {
      const tocParam = [1, chapters.length, leadout, ...offsets].join('+');
      const url = `https://musicbrainz.org/ws/2/discid/${encodeURIComponent(discId)}?toc=${tocParam}&inc=recordings+artist-credits+release-groups&fmt=json`;
      // MusicBrainz answers 503 when it's busy or we asked too soon; wait and retry.
      let res;
      for (const wait of [0, 1500, 3000, 6000]) {
        if (wait) await new Promise(r => setTimeout(r, wait));
        res = await fetch(url, { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS), headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
        if (res.status !== 503) break;
      }
      if (!res.ok) throw new Error(`MusicBrainz returned ${res.status}`);
      const data = await res.json();
      const release = (data.releases || [])
        .find(r => r.media?.some(m => m['track-count'] === chapters.length));
      if (release) {
        const medium = release.media.find(m => m.discs?.some(d => d.id === discId))
          || release.media.find(m => m['track-count'] === chapters.length);
        const credit = c => (c || []).map(a => a.name + (a.joinphrase || '')).join('');
        disc.identified = true;
        disc.artist = credit(release['artist-credit']) || disc.artist;
        disc.album = release.title || disc.album;
        disc.year = (release.date || '').slice(0, 4) || null;
        disc.releaseId = release.id;
        disc.releaseGroupId = release['release-group']?.id ?? null;
        disc.discNumber = release.media.length > 1 ? medium.position : null;
        disc.discTotal = release.media.length > 1 ? release.media.length : null;
        medium.tracks.forEach((t, i) => {
          if (!tracks[i]) return;
          tracks[i].title = t.title || tracks[i].title;
          const trackArtist = credit(t['artist-credit']);
          tracks[i].artist = trackArtist && trackArtist !== disc.artist ? trackArtist : null;
        });
        console.log(`CD: ${disc.artist} - ${disc.album} (${chapters.length} tracks)`);
      } else {
        console.log(`CD: not found on MusicBrainz (disc ID ${discId})`);
      }
    } catch (err) {
      console.error(`CD lookup failed: ${err.message}`);
    }
    return disc;
  }

  // ---- Ripping ----

  maybeAutoRip() {
    if (!this.options.autoRip || this.status !== 'ready' || !this.disc) return;
    if (this.rippedDiscIds.has(this.disc.discId)) return;
    this.start().catch(() => {});
  }

  albumFolder() {
    const d = this.disc;
    const name = `${d.artist} - ${d.album}${d.year ? ` (${d.year})` : ''}`;
    return path.join(this.getMusicDir(), safeName(name));
  }

  trackFile(track, format) {
    const total = this.disc.tracks.length;
    const number = String(track.number).padStart(total >= 100 ? 3 : 2, '0');
    const disc = this.disc.discNumber ? `${this.disc.discNumber}-` : '';
    return `${disc}${number} ${safeName(track.title)}${FORMATS[format].ext}`;
  }

  async start() {
    if (this.status === 'ripping') throw new Error('Already ripping');
    if (this.status !== 'ready' || !this.disc) throw new Error('No audio CD ready to rip');

    const { format, eject } = this.options;
    const disc = this.disc;
    const folder = this.albumFolder();
    this.rippedDiscIds.add(disc.discId);
    await fsp.mkdir(folder, { recursive: true });

    this.rip = { track: 0, total: disc.tracks.length, percent: 0, folder, cancelled: false };
    this.setStatus('ripping', `Ripping to ${FORMATS[format].label}`);

    // The whole disc is read once, front to back, into a temporary WAV, then cut
    // into tracks. (Reading track by track is far slower: the CD reader can't jump
    // to a track, so it would re-read everything before it each time.)
    const wav = path.join(this.tempDir, `cd-${process.pid}.wav`);
    try {
      const cover = await this.saveCover(folder);
      const todo = disc.tracks
        .map(track => ({ track, file: path.join(folder, this.trackFile(track, format)) }))
        .filter(({ file }) => !fs.existsSync(file));   // skip tracks ripped earlier

      if (todo.length) {
        this.rip.phase = 'reading';
        this.changed();
        await this.readDiscToWav(wav, disc.tracks.at(-1).end);

        this.rip.phase = 'encoding';
        for (const { track, file } of todo) {
          if (this.rip.cancelled) break;
          this.rip.track = track.number;
          this.rip.percent = 0;
          this.changed();
          await this.encodeTrack(wav, track, file, format, cover);
        }
      }

      if (this.rip.cancelled) {
        this.rip = null;
        this.setStatus('ready', 'Ripping cancelled');
        return;
      }
      console.log(`CD: ripped ${disc.artist} - ${disc.album} to ${folder}`);
      this.rip = null;
      this.setStatus('done', `Ripped “${disc.album}” to ${folder}`);
      this.onRipped?.(folder);
      if (eject) this.eject();
    } catch (err) {
      const cancelled = this.rip?.cancelled;
      this.rip = null;
      this.setStatus(cancelled ? 'ready' : 'error', cancelled ? 'Ripping cancelled' : `Ripping failed: ${err.message}`);
      this.onRipped?.(folder);
    } finally {
      await fsp.rm(wav, { force: true }).catch(() => {});
      // Remove the album folder again if nothing was ripped into it.
      const left = await fsp.readdir(folder).catch(() => null);
      if (left && left.every(n => /^cover\.(jpg|png)$/i.test(n))) {
        await fsp.rm(folder, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  cancel() {
    if (!this.rip) return;
    this.rip.cancelled = true;
    this.proc?.kill();
  }

  // Runs ffmpeg with the given arguments, updating this.rip.percent as it works
  // through `seconds` of audio. Rejects on failure or cancel.
  ffmpegWithProgress(args, seconds) {
    return new Promise((resolve, reject) => {
      const proc = spawn(this.ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-nostats', '-y', '-progress', 'pipe:1', ...args,
      ], { windowsHide: true });
      this.proc = proc;
      let errors = '';
      let lastUpdate = 0;
      proc.stderr.on('data', d => { errors += d; });
      proc.stdout.on('data', d => {
        const match = String(d).match(/out_time_us=(\d+)/g);
        if (!match || !this.rip) return;
        const done = Number(match.at(-1).split('=')[1]) / 1e6;
        this.rip.percent = Math.max(0, Math.min(100, Math.round((done / seconds) * 100)));
        if (Date.now() - lastUpdate > 1000) {
          lastUpdate = Date.now();
          this.changed();
        }
      });
      proc.on('error', reject);
      proc.on('close', code => {
        this.proc = null;
        if (code === 0 && !this.rip?.cancelled) return resolve();
        reject(new Error(this.rip?.cancelled ? 'cancelled'
          : (errors.trim().split('\n').pop() || `ffmpeg exited with ${code}`)));
      });
    });
  }

  readDiscToWav(wav, seconds) {
    return this.ffmpegWithProgress([
      '-f', 'libcdio', '-paranoia_mode', PARANOIA_MODE, '-i', this.drive,
      '-t', String(seconds), '-c:a', 'pcm_s16le', '-f', 'wav', wav,
    ], seconds);
  }

  async encodeTrack(wav, track, file, format, cover) {
    const disc = this.disc;
    const partial = `${file}.part`;
    const meta = {
      title: track.title,
      artist: track.artist || disc.artist,
      album_artist: disc.artist,
      album: disc.album,
      track: `${track.number}/${disc.tracks.length}`,
    };
    if (disc.year) meta.date = disc.year;
    if (disc.discNumber) meta.disc = `${disc.discNumber}/${disc.discTotal}`;
    if (disc.releaseId) meta.MUSICBRAINZ_ALBUMID = disc.releaseId;

    // Cut the track out of the WAV by exact sample positions (75 sectors/s, 588 samples each).
    const startSample = Math.round(track.start * 44100);
    const endSample = Math.round(track.end * 44100);
    const args = [
      '-i', wav,
    ];
    if (cover) args.push('-i', cover);
    args.push('-af', `atrim=start_sample=${startSample}:end_sample=${endSample},asetpts=PTS-STARTPTS`);
    args.push('-map', '0:a');
    if (cover) args.push('-map', '1:v', '-c:v', 'copy', '-disposition:v', 'attached_pic');
    args.push(...FORMATS[format].args);
    for (const [k, v] of Object.entries(meta)) args.push('-metadata', `${k}=${v}`);
    args.push('-f', FORMATS[format].muxer, partial);

    try {
      await this.ffmpegWithProgress(args, track.duration);
      await fsp.rename(partial, file);
    } catch (err) {
      await fsp.rm(partial, { force: true });
      throw err;
    }
  }

  // Front cover from the Cover Art Archive, saved as cover.jpg (never overwriting one).
  async saveCover(folder) {
    const existing = ['cover.jpg', 'cover.png', 'folder.jpg'].map(n => path.join(folder, n)).find(f => fs.existsSync(f));
    if (existing) return existing;
    const urls = [];
    if (this.disc.releaseId) urls.push(`https://coverartarchive.org/release/${this.disc.releaseId}/front-500`);
    if (this.disc.releaseGroupId) urls.push(`https://coverartarchive.org/release-group/${this.disc.releaseGroupId}/front-500`);
    for (const url of urls) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS), headers: { 'User-Agent': USER_AGENT } });
        const type = res.headers.get('content-type') || '';
        if (!res.ok || !type.startsWith('image/jpeg')) continue;
        const file = path.join(folder, 'cover.jpg');
        await fsp.writeFile(file, Buffer.from(await res.arrayBuffer()), { flag: 'wx' });
        return file;
      } catch {
        // Try the next source; ripping goes ahead without a cover if none works.
      }
    }
    return null;
  }

  eject() {
    if (!this.drive) return;
    execFile('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      `(New-Object -ComObject Shell.Application).Namespace(17).ParseName('${this.drive}').InvokeVerb('Eject')`,
    ], { windowsHide: true, timeout: 20000 }, () => {});
  }
}

function isRunning(pid) {
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);   // signal 0 only checks that the process exists
    return true;
  } catch (err) {
    return err.code === 'EPERM';   // exists, but belongs to someone else
  }
}

// Folder and file names can't contain these characters on Windows.
function safeName(name) {
  return String(name)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, '')
    .trim()
    .slice(0, 150) || 'Untitled';
}
