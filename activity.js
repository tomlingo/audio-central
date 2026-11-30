// What the household has been listening to, and its favourites: shared by every
// device, kept in the data folder (data/activity.json) next to the playlists.
//
//   favourites: ['album:<folder>', 'playlist:<id>', ...]   newest first
//   played: { 'album:<folder>': { at: time, count }, ... }
//
// Albums are known by their folder (as downloads are), playlists by their id.

import fs from 'node:fs';
import path from 'node:path';
import { oneAtATime, writeJson } from './jsonfile.js';

const KEY = /^(album|playlist):.{1,600}$/;

export class Activity {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'activity.json');
    this.data = this.load();
    this.inTurn = oneAtATime();   // saves happen one at a time
  }

  load() {
    try {
      return Activity.tidy(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch {
      return { favourites: [], played: {} };
    }
  }

  // Favourites and plays as saved (or from a backup), leaving out anything that isn't one.
  static tidy(data) {
    const played = {};
    if (data?.played && typeof data.played === 'object' && !Array.isArray(data.played)) {
      for (const [key, p] of Object.entries(data.played)) {
        if (KEY.test(key) && p && Number.isFinite(p.at) && Number.isFinite(p.count)) played[key] = { at: p.at, count: p.count };
      }
    }
    return {
      favourites: Array.isArray(data?.favourites) ? [...new Set(data.favourites.filter(k => typeof k === 'string' && KEY.test(k)))] : [],
      played,
    };
  }

  save() {
    return this.inTurn(() => writeJson(this.file, this.data));
  }

  // Restoring a backup: these favourites and plays, and no others.
  async replace(state) {
    this.data = Activity.tidy(state);
    await this.save();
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
