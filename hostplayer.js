import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// ffplay ships next to ffmpeg.
export function findFfplay(ffmpegPath) {
  if (process.env.FFPLAY_PATH) return process.env.FFPLAY_PATH;
  if (!ffmpegPath) return null;
  if (ffmpegPath === 'ffmpeg') return 'ffplay';
  const exe = path.join(path.dirname(ffmpegPath), process.platform === 'win32' ? 'ffplay.exe' : 'ffplay');
  return fs.existsSync(exe) ? exe : null;
}

// Plays music through the speakers of the machine running the server, using ffplay.
//
// ffplay can't be paused or told to seek from outside, so pause, seek and volume
// changes stop it and start it again at the right position. The queue lives on the
// server, so an album keeps playing through even if the browser is closed.
export class HostPlayer {
  // onChange(state) is called whenever playback changes (several changes at once
  // are reported once), so pages can be told instead of asking every second.
  constructor({ musicDir, ffplayPath, name = '', onChange = () => {} }) {
    this.onChange = onChange;
    this.changePending = false;
    this.name = name;       // the computer's name, shown in the device picker
    this.root = path.resolve(musicDir);
    this.ffplayPath = ffplayPath;
    this.queue = [];        // [{ path, title, artist, duration }]
    this.index = -1;
    this.proc = null;
    this.paused = false;
    this.offset = 0;        // seconds into the song where the current ffplay started
    this.startedAt = 0;     // Date.now() when it started
    this.volume = 80;       // 0-100
    this.error = null;
  }

  get available() {
    return Boolean(this.ffplayPath);
  }

  get current() {
    return this.queue[this.index] || null;
  }

  position() {
    if (!this.current) return 0;
    if (!this.proc) return this.offset;
    const pos = this.offset + (Date.now() - this.startedAt) / 1000;
    return this.current.duration ? Math.min(pos, this.current.duration) : pos;
  }

  state() {
    return {
      name: this.name,
      available: this.available,
      track: this.current,
      index: this.index,
      queueLength: this.queue.length,
      playlist: this.current ? this.playlist ?? null : null,
      playing: Boolean(this.proc),
      paused: this.paused,
      position: this.position(),
      volume: this.volume,
      error: this.error,
    };
  }

  // Only songs inside the music folder can be played.
  sourcePath(relPath) {
    const full = path.resolve(this.root, String(relPath));
    return full.startsWith(this.root + path.sep) && fs.existsSync(full) ? full : null;
  }

  // playlist: the id of the playlist the songs come from, or null for an album.
  // Pages use it to highlight what is playing.
  play(queue, index, playlist = null) {
    if (!this.available) throw new Error('ffplay is not installed');
    const tracks = (Array.isArray(queue) ? queue : []).filter(t => t && this.sourcePath(t.path));
    if (!tracks[index]) throw new Error('Song not found');
    this.queue = tracks.map(t => ({
      path: String(t.path),
      title: String(t.title ?? ''),
      artist: String(t.artist ?? ''),
      duration: Number(t.duration) || null,
    }));
    this.index = index;
    this.playlist = typeof playlist === 'string' && playlist ? playlist : null;
    this.start(0);
  }

  changed() {
    if (this.changePending) return;
    this.changePending = true;
    queueMicrotask(() => {
      this.changePending = false;
      this.onChange(this.state());
    });
  }

  pause() {
    if (!this.proc) return;
    this.offset = this.position();
    this.kill();
    this.paused = true;
    this.changed();
  }

  resume() {
    if (this.current && !this.proc) this.start(this.offset);
  }

  seek(seconds) {
    if (!this.current) return;
    const max = this.current.duration ?? Infinity;
    const pos = Math.max(0, Math.min(Number(seconds) || 0, max));
    if (this.proc) this.start(pos);
    else {
      this.offset = pos;
      this.changed();
    }
  }

  setVolume(volume) {
    this.volume = Math.max(0, Math.min(100, Math.round(Number(volume))));
    if (this.proc) this.start(this.position());
    else this.changed();
  }

  next() {
    if (this.index + 1 < this.queue.length) {
      this.index++;
      this.start(0);
    } else {
      this.stop();
    }
  }

  // Back to the previous song, or to the start of this one if it has been
  // playing for more than a few seconds (like most music players).
  previous() {
    if (!this.current) return;
    if (this.position() <= 3 && this.index > 0) this.index--;
    this.start(0);
  }

  stop() {
    this.kill();
    this.queue = [];
    this.index = -1;
    this.offset = 0;
    this.paused = false;
    this.changed();
  }

  kill() {
    if (this.proc) {
      this.proc.stoppedOnPurpose = true;
      this.proc.kill();
      this.proc = null;
    }
  }

  start(offset) {
    this.kill();
    const track = this.current;
    const file = this.sourcePath(track.path);
    this.offset = offset;
    this.paused = false;
    this.error = null;

    const proc = spawn(this.ffplayPath, [
      '-hide_banner', '-loglevel', 'error',
      '-nodisp', '-autoexit',
      '-volume', String(this.volume),
      '-ss', String(offset),
      file,
    ], { windowsHide: true });

    proc.stderr.on('data', d => {
      const text = String(d).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim();
      if (text) console.error(`ffplay: ${text}`);
    });
    proc.on('error', err => {
      this.error = `Could not start ffplay: ${err.message}`;
      if (this.proc === proc) this.proc = null;
      this.changed();
    });
    proc.on('exit', code => {
      if (proc.stoppedOnPurpose || this.proc !== proc) return;
      this.proc = null;
      if (code === 0) {
        this.next();         // song finished: on to the next one in the album
      } else {
        this.error = `Couldn't play "${track.title}" on the host`;
        this.changed();
      }
    });

    this.proc = proc;
    this.startedAt = Date.now();
    this.changed();
  }
}
