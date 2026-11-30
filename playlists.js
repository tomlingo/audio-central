import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { oneAtATime, writeJson } from './jsonfile.js';

const MAX_NAME = 80;
const ID_PATTERN = /^[0-9a-f]{12}$/;

function cleanName(name) {
  const text = String(name ?? '').trim().replace(/\s+/g, ' ').slice(0, MAX_NAME);
  if (!text) throw Object.assign(new Error('A playlist needs a name'), { status: 400 });
  return text;
}

// One song in a playlist. The path (relative to the music folder) is what plays;
// title, artist and album are kept so a song that has gone missing can still be shown.
function cleanTrack(t) {
  const p = String(t?.path ?? '').trim();
  if (!p || path.isAbsolute(p) || p.split(/[\\/]/).includes('..')) return null;
  const text = v => String(v ?? '').slice(0, 200);
  return { path: p, title: text(t.title), artist: text(t.artist), album: text(t.album) };
}

// Playlists used to be kept in cache/playlist, a folder whose name suggests it's
// safe to delete. Move any found there into the new folder (once, at start-up);
// a playlist already in the new folder is never overwritten.
export function moveOldPlaylists(fromDir, toDir) {
  if (!fs.existsSync(fromDir)) return 0;
  fs.mkdirSync(toDir, { recursive: true });
  let moved = 0;
  for (const name of fs.readdirSync(fromDir)) {
    if (!/^[0-9a-f]{12}\.json$/.test(name)) continue;
    const from = path.join(fromDir, name);
    const to = path.join(toDir, name);
    if (fs.existsSync(to)) continue;
    try {
      fs.renameSync(from, to);
    } catch (err) {
      if (err.code !== 'EXDEV') throw err;   // different drive: copy, then remove
      fs.copyFileSync(from, to);
      fs.rmSync(from);
    }
    moved++;
  }
  try {
    fs.rmdirSync(fromDir);   // only succeeds if nothing is left in it
  } catch {
    // something else is still in there: leave it
  }
  return moved;
}

// Playlists, one JSON file each in a folder:
//   { id, name, created, updated, tracks: [{ path, title, artist, album }] }
export class Playlists {
  constructor(dir) {
    this.dir = path.resolve(dir);
    fs.mkdirSync(this.dir, { recursive: true });
    // Changes run one at a time, so two edits can't overwrite each other.
    this.change = oneAtATime();
  }

  file(id) {
    if (!ID_PATTERN.test(String(id))) throw Object.assign(new Error('No such playlist'), { status: 404 });
    return path.join(this.dir, `${id}.json`);
  }

  async read(id) {
    try {
      return JSON.parse(await fsp.readFile(this.file(id), 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') throw Object.assign(new Error('No such playlist'), { status: 404 });
      throw err;
    }
  }

  async write(playlist) {
    await writeJson(this.file(playlist.id), playlist);
    return playlist;
  }

  // Every playlist, alphabetically. Unreadable files are skipped.
  async list() {
    const names = (await fsp.readdir(this.dir)).filter(n => /^[0-9a-f]{12}\.json$/.test(n));
    const lists = [];
    for (const name of names) {
      try {
        lists.push(JSON.parse(await fsp.readFile(path.join(this.dir, name), 'utf8')));
      } catch {
        // Skip a damaged file rather than hiding every playlist.
      }
    }
    return lists.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  create(name, tracks = []) {
    return this.change(async () => {
      const now = new Date().toISOString();
      return this.write({
        id: crypto.randomBytes(6).toString('hex'),
        name: cleanName(name),
        created: now,
        updated: now,
        tracks: tracks.map(cleanTrack).filter(Boolean),
      });
    });
  }

  // Rename, and/or replace the song list (used to remove or reorder songs).
  update(id, { name, tracks } = {}) {
    return this.change(async () => {
      const playlist = await this.read(id);
      if (name !== undefined) playlist.name = cleanName(name);
      if (Array.isArray(tracks)) playlist.tracks = tracks.map(cleanTrack).filter(Boolean);
      playlist.updated = new Date().toISOString();
      return this.write(playlist);
    });
  }

  // Add songs to the end. Songs already in the playlist are not added twice.
  addTracks(id, tracks) {
    return this.change(async () => {
      const playlist = await this.read(id);
      const have = new Set(playlist.tracks.map(t => t.path));
      const addedPaths = [];
      for (const track of (Array.isArray(tracks) ? tracks : []).map(cleanTrack).filter(Boolean)) {
        if (have.has(track.path)) continue;
        have.add(track.path);
        playlist.tracks.push(track);
        addedPaths.push(track.path);
      }
      playlist.updated = new Date().toISOString();
      await this.write(playlist);
      return { playlist, added: addedPaths.length, addedPaths };
    });
  }

  // Songs that moved (an album renamed in Edit album): { oldPath: { path, title,
  // artist, album } }. Returns how many playlists changed.
  renamePaths(moves) {
    return this.change(async () => {
      let changed = 0;
      for (const playlist of await this.list()) {
        let touched = false;
        for (const track of playlist.tracks) {
          const to = moves.get(track.path);
          if (!to) continue;
          Object.assign(track, cleanTrack({ ...track, ...to }));
          touched = true;
        }
        if (touched) {
          playlist.updated = new Date().toISOString();
          await this.write(playlist);
          changed++;
        }
      }
      return changed;
    });
  }

  remove(id) {
    return this.change(async () => {
      await fsp.rm(this.file(id));
    });
  }

  // Restoring a backup: these playlists, and no others. Each keeps its id and dates;
  // one without a usable id gets a new one, and one without a name is skipped.
  // Returns how many there are now.
  replaceAll(lists) {
    return this.change(async () => {
      const keep = new Set();
      for (const p of Array.isArray(lists) ? lists : []) {
        let name;
        try {
          name = cleanName(p?.name);
        } catch {
          continue;
        }
        const id = ID_PATTERN.test(String(p.id)) && !keep.has(p.id) ? p.id : crypto.randomBytes(6).toString('hex');
        const now = new Date().toISOString();
        await this.write({
          id,
          name,
          created: typeof p.created === 'string' ? p.created : now,
          updated: typeof p.updated === 'string' ? p.updated : now,
          tracks: (Array.isArray(p.tracks) ? p.tracks : []).map(cleanTrack).filter(Boolean),
        });
        keep.add(id);
      }
      for (const name of await fsp.readdir(this.dir)) {
        if (/^[0-9a-f]{12}\.json$/.test(name) && !keep.has(name.slice(0, 12))) await fsp.rm(path.join(this.dir, name), { force: true });
      }
      return keep.size;
    });
  }
}
