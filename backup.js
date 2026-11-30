// Backups of the household's own data: playlists, collections, favourites and plays,
// and the CD options. A backup is one JSON file, so it can be kept anywhere.
//
// One is saved by itself each day in data\backups (the last 14 are kept), and one
// is saved before every restore, so a restore can be undone. The music folder isn't
// part of a backup: it belongs to the computer, not to the household's data.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { writeJson } from './jsonfile.js';
import { VERSION } from './version.js';

export const BACKUP_FORMAT = 1;
const DAILY = /^audio-central-\d{4}-\d{2}-\d{2}\.json$/;
const BEFORE_RESTORE = /^audio-central-\d{4}-\d{2}-\d{2}-\d{6}-before-restore\.json$/;
const KEEP_BEFORE_RESTORE = 5;
const CD_OPTIONS = ['cdFormat', 'cdAutoRip', 'cdEject'];

const problem = (message, status = 400) => Object.assign(new Error(message), { status });

// "2026-11-29" and "2026-11-29-143005", in the computer's own time.
function stamp(date, withTime = false) {
  const p = n => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
  return withTime ? `${day}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}` : day;
}

// Throws (400) unless `data` looks like a backup this version can restore.
export function checkBackup(data) {
  if (!data || typeof data !== 'object' || data.app !== 'Audio Central') {
    throw problem("That isn't an Audio Central backup");
  }
  if (data.format !== BACKUP_FORMAT) {
    throw problem('That backup was made by a newer Audio Central; update this one first');
  }
  if (!Array.isArray(data.playlists) || !Array.isArray(data.collections) || !data.activity || typeof data.activity !== 'object') {
    throw problem('That backup is incomplete, so nothing was restored');
  }
  return data;
}

export class Backups {
  // dir: where backups are kept. The stores are the server's own, so a restore
  // changes what every page sees.
  constructor({ dir, playlists, collections, activity, settings, keep = 14, now = () => new Date() }) {
    this.dir = path.resolve(dir);
    this.playlists = playlists;
    this.collections = collections;
    this.activity = activity;
    this.settings = settings;
    this.keep = keep;
    this.now = now;
    fs.mkdirSync(this.dir, { recursive: true });
  }

  // Everything a backup holds, as it is now.
  async snapshot() {
    return {
      app: 'Audio Central',
      format: BACKUP_FORMAT,
      version: VERSION,
      created: this.now().toISOString(),
      playlists: await this.playlists.list(),
      collections: this.collections.all(),
      activity: this.activity.state(),
      settings: Object.fromEntries(CD_OPTIONS.filter(k => this.settings.get(k) !== undefined).map(k => [k, this.settings.get(k)])),
    };
  }

  // A file name for downloading a backup made now.
  downloadName() {
    return `audio-central-${stamp(this.now())}.json`;
  }

  // Today's backup, unless there already is one. Older daily backups beyond `keep`
  // are removed. Returns the new file's name, or null.
  async saveDaily() {
    const name = `audio-central-${stamp(this.now())}.json`;
    if (fs.existsSync(path.join(this.dir, name))) return null;
    await writeJson(path.join(this.dir, name), await this.snapshot());
    await this.prune(DAILY, this.keep);
    return name;
  }

  // Keeps the newest `keep` files whose names match (the names sort by date).
  async prune(pattern, keep) {
    const names = (await fsp.readdir(this.dir)).filter(n => pattern.test(n)).sort().reverse();
    for (const name of names.slice(keep)) await fsp.rm(path.join(this.dir, name), { force: true });
  }

  // The backups kept here, newest first: [{ name, created, bytes, beforeRestore }].
  async list() {
    const found = [];
    for (const name of await fsp.readdir(this.dir)) {
      if (!DAILY.test(name) && !BEFORE_RESTORE.test(name)) continue;
      const stat = await fsp.stat(path.join(this.dir, name)).catch(() => null);
      if (stat) found.push({ name, created: stat.mtime.toISOString(), bytes: stat.size, beforeRestore: BEFORE_RESTORE.test(name) });
    }
    return found.sort((a, b) => b.created.localeCompare(a.created));
  }

  // One of the backups kept here, read and checked.
  async read(name) {
    if (!DAILY.test(String(name)) && !BEFORE_RESTORE.test(String(name))) throw problem('No such backup', 404);
    let text;
    try {
      text = await fsp.readFile(path.join(this.dir, name), 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') throw problem('No such backup', 404);
      throw err;
    }
    try {
      return checkBackup(JSON.parse(text));
    } catch (err) {
      if (err.status) throw err;
      throw problem("That backup can't be read; it may be damaged");
    }
  }

  // Replaces the playlists, collections, favourites and plays (and the CD options)
  // with the backup's. How things were is saved first, so it can be undone.
  // Returns what was restored and the name of the backup saved before.
  async restore(data) {
    checkBackup(data);
    const saved = `audio-central-${stamp(this.now(), true)}-before-restore.json`;
    await writeJson(path.join(this.dir, saved), await this.snapshot());
    await this.prune(BEFORE_RESTORE, KEEP_BEFORE_RESTORE);

    const playlists = await this.playlists.replaceAll(data.playlists);
    const collections = await this.collections.replaceAll(data.collections);
    await this.activity.replace(data.activity);
    const settings = data.settings && typeof data.settings === 'object' ? data.settings : {};
    for (const key of CD_OPTIONS) {
      if (settings[key] !== undefined) await this.settings.set(key, settings[key]);
    }
    const s = this.activity.state();
    return {
      playlists, collections,
      favourites: s.favourites.length,
      played: Object.keys(s.played).length,
      savedBefore: saved,
    };
  }
}
