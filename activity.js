// What the household has been listening to, and its favourites: shared by every
// device, kept in the data folder (data/activity.json) next to the playlists.
//
//   favourites: ['album:<folder>', 'playlist:<id>', ...]   newest first
//   played: { 'album:<folder>': { at: time, count }, ... }
//
// Albums are known by their folder (as downloads are), playlists by their id.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const KEY = /^(album|playlist):.{1,600}$/;

export class Activity {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'activity.json');
    this.data = this.load();
    this.queue = Promise.resolve();   // saves happen one at a time
  }

  load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return {
        favourites: Array.isArray(data.favourites) ? data.favourites.filter(k => KEY.test(k)) : [],
        played: data.played && typeof data.played === 'object' ? data.played : {},
      };
    } catch {
      return { favourites: [], played: {} };
    }
  }

  // Written to a temporary file first, so a crash never leaves half of it.
  save() {
    const run = this.queue.then(async () => {
      await fsp.writeFile(`${this.file}.tmp`, JSON.stringify(this.data, null, 2));
      await fsp.rename(`${this.file}.tmp`, this.file);
    });
    this.queue = run.catch(() => {});
    return run;
  }

  state() {
    return { favourites: [...this.data.favourites], played: { ...this.data.played } };
  }

  static validKey(key) {
    return typeof key === 'string' && KEY.test(key);
  }

  async setFavourite(key, on) {
    if (!Activity.validKey(key)) throw Object.assign(new Error('Not an album or playlist'), { status: 400 });
    this.data.favourites = this.data.favourites.filter(k => k !== key);
    if (on) this.data.favourites.unshift(key);
    await this.save();
  }

  async played(key, at = Date.now()) {
    if (!Activity.validKey(key)) throw Object.assign(new Error('Not an album or playlist'), { status: 400 });
    const before = this.data.played[key];
    this.data.played[key] = { at, count: (before?.count ?? 0) + 1 };
    await this.save();
  }

  // An album folder was renamed (Edit album): its history and star go with it.
  async moveAlbum(fromFolder, toFolder) {
    const from = `album:${fromFolder}`;
    const to = `album:${toFolder}`;
    if (from === to) return;
    let changed = false;
    if (this.data.played[from]) {
      this.data.played[to] = this.data.played[from];
      delete this.data.played[from];
      changed = true;
    }
    if (this.data.favourites.includes(from)) {
      this.data.favourites = this.data.favourites.map(k => (k === from ? to : k));
      changed = true;
    }
    if (changed) await this.save();
  }

  // A playlist was deleted: forget it.
  async forget(key) {
    const had = this.data.favourites.includes(key) || this.data.played[key];
    this.data.favourites = this.data.favourites.filter(k => k !== key);
    delete this.data.played[key];
    if (had) await this.save();
  }
}
