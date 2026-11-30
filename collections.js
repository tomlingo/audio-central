// Collections: the household's own groups of albums ("Sunday morning", "Road trip",
// "Christmas"), shared by every device and kept in the data folder
// (data/collections.json) next to the playlists.
//
//   [{ id, name, albums: ['<album folder>', ...], created, updated }, ...]
//
// Albums are known by their folder, as favourites are; an album can be in any number
// of collections. Playlists group songs; collections group whole albums.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { oneAtATime, writeJson } from './jsonfile.js';

const NAME_MAX = 60;
const ID = /^[0-9a-f]{12}$/;

const problem = (message, status = 400) => Object.assign(new Error(message), { status });

function cleanName(name) {
  const clean = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
  if (!clean) throw problem('Give the collection a name');
  return clean;
}

function cleanFolder(folder) {
  const clean = String(folder ?? '');
  if (!clean || clean.length > 600 || path.isAbsolute(clean) || clean.split(/[\\/]/).includes('..')) {
    throw problem('Not an album');
  }
  return clean;
}

export class Collections {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'collections.json');
    this.list = this.load();
    this.inTurn = oneAtATime();   // saves happen one at a time
  }

  load() {
    try {
      return Collections.tidy(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch {
      return [];
    }
  }

  // Collections as saved (or from a backup), leaving out anything that isn't one.
  static tidy(data) {
    return (Array.isArray(data) ? data : [])
      .filter(c => c && ID.test(c.id) && typeof c.name === 'string')
      .map(c => ({
        id: c.id,
        name: c.name,
        albums: Array.isArray(c.albums) ? [...new Set(c.albums.filter(f => typeof f === 'string'))] : [],
        created: c.created ?? null,
        updated: c.updated ?? null,
      }));
  }

  save() {
    return this.inTurn(() => writeJson(this.file, this.list));
  }

  // Restoring a backup: these collections, and no others. Returns how many.
  async replaceAll(list) {
    this.list = Collections.tidy(list);
    await this.save();
    return this.list.length;
  }

  // Sorted by name, for showing.
  all() {
    return this.list
      .map(c => ({ ...c, albums: [...c.albums] }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  get(id) {
    const found = this.list.find(c => c.id === id);
    if (!found) throw problem('That collection no longer exists', 404);
    return found;
  }

  async create(name, albums = []) {
    const clean = cleanName(name);
    const same = this.list.find(c => c.name.toLowerCase() === clean.toLowerCase());
    if (same) throw problem(`There's already a collection called ${same.name}`);
    const now = new Date().toISOString();
    const collection = {
      id: crypto.randomBytes(6).toString('hex'),
      name: clean,
      albums: [...new Set(albums.map(cleanFolder))],
      created: now,
      updated: now,
    };
    this.list.push(collection);
    await this.save();
    return { ...collection, albums: [...collection.albums] };
  }

  async rename(id, name) {
    const collection = this.get(id);
    const clean = cleanName(name);
    const same = this.list.find(c => c !== collection && c.name.toLowerCase() === clean.toLowerCase());
    if (same) throw problem(`There's already a collection called ${same.name}`);
    collection.name = clean;
    collection.updated = new Date().toISOString();
    await this.save();
  }

  // Puts an album in a collection, or takes it out.
  async setAlbum(id, folder, inIt) {
    const collection = this.get(id);
    const clean = cleanFolder(folder);
    const has = collection.albums.includes(clean);
    if (has === Boolean(inIt)) return;
    collection.albums = inIt ? [...collection.albums, clean] : collection.albums.filter(f => f !== clean);
    collection.updated = new Date().toISOString();
    await this.save();
  }

  async remove(id) {
    this.get(id);
    this.list = this.list.filter(c => c.id !== id);
    await this.save();
  }

  // An album folder was renamed (Edit album): it stays in its collections.
  async moveAlbum(fromFolder, toFolder) {
    if (fromFolder === toFolder) return false;
    let changed = false;
    for (const c of this.list) {
      if (!c.albums.includes(fromFolder)) continue;
      c.albums = [...new Set(c.albums.map(f => (f === fromFolder ? toFolder : f)))];
      changed = true;
    }
    if (changed) await this.save();
    return changed;
  }
}
