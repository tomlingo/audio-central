import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { parseFile } from 'music-metadata';

const IMAGE_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

// Better names first. Anything else that's an image comes after, largest first.
const PREFERRED_NAMES = [/^cover\./i, /^folder\./i, /^front\./i, /^album\s*art.*large\./i];

// MusicBrainz asks clients to identify themselves and stay under 1 request per second.
const USER_AGENT = 'AudioCentral/0.1 (self-hosted music player)';
// Give up on an online lookup that hangs, so later ones aren't stuck behind it.
const LOOKUP_TIMEOUT_MS = 15000;
const LOOKUP_GAP_MS = 1100;
const RETRY_NOT_FOUND_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

// Finds cover art for an album:
//   1. an image file in the album folder (or its Disc folders)
//   2. artwork embedded in the album's music files
//   3. MusicBrainz + Cover Art Archive; the image is saved as cover.jpg in the album folder
export class CoverArt {
  constructor({ musicDir, cacheDir }) {
    this.root = path.resolve(musicDir);
    this.lookupsFile = path.join(path.resolve(cacheDir), 'art-lookups.json');
    this.lookups = this.loadLookups();   // full album folder path -> { notFound: time }
    this.pending = new Map();            // full album folder path -> Promise of online lookup
    this.queue = Promise.resolve();      // spaces out online requests
  }

  loadLookups() {
    try {
      return JSON.parse(fs.readFileSync(this.lookupsFile, 'utf8'));
    } catch {
      return {};
    }
  }

  saveLookups() {
    fsp.writeFile(this.lookupsFile, JSON.stringify(this.lookups, null, 2)).catch(() => {});
  }

  // Absolute album folder, or null if it's outside (or is) the music folder itself.
  albumDir(folder) {
    const full = path.resolve(this.root, String(folder));
    return full.startsWith(this.root + path.sep) ? full : null;
  }

  async findImageFile(dir) {
    const candidates = [];
    const dirs = [dir];
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && /^(disc|cd)\s*\d+$/i.test(entry.name)) dirs.push(path.join(dir, entry.name));
    }
    for (const [depth, d] of dirs.entries()) {
      for (const name of await fsp.readdir(d)) {
        if (!IMAGE_TYPES[path.extname(name).toLowerCase()]) continue;
        const file = path.join(d, name);
        const rank = PREFERRED_NAMES.findIndex(re => re.test(name));
        const { size } = await fsp.stat(file);
        candidates.push({ file, rank: rank === -1 ? PREFERRED_NAMES.length : rank, depth: depth ? 1 : 0, size });
      }
    }
    candidates.sort((a, b) => a.depth - b.depth || a.rank - b.rank || b.size - a.size);
    return candidates[0]?.file ?? null;
  }

  async findEmbedded(dir, trackPaths) {
    for (const rel of trackPaths.slice(0, 3)) {
      const file = path.resolve(this.root, rel);
      if (!file.startsWith(dir + path.sep)) continue;
      try {
        const { common } = await parseFile(file);
        const pic = common.picture?.find(p => /front/i.test(p.type ?? '')) ?? common.picture?.[0];
        if (pic) return { data: Buffer.from(pic.data), type: pic.format || 'image/jpeg' };
      } catch {
        // Try the next song.
      }
    }
    return null;
  }

  // Returns { file } or { data, type }, or null if there's no art anywhere.
  async get({ folder, artist, album, tracks = [] }) {
    const dir = this.albumDir(folder);
    if (!dir || !fs.existsSync(dir)) return null;

    const file = await this.findImageFile(dir);
    if (file) return { file };

    const embedded = await this.findEmbedded(dir, tracks);
    if (embedded) return embedded;

    // Keyed by the full folder path, so it stays right if the music folder changes.
    const saved = await this.lookupOnline(dir, dir, artist, album);
    return saved ? { file: saved } : null;
  }

  lookupOnline(folder, dir, artist, album) {
    const miss = this.lookups[folder]?.notFound;
    if (miss && Date.now() - miss < RETRY_NOT_FOUND_AFTER_MS) return Promise.resolve(null);
    if (!artist || !album || /^unknown/i.test(artist)) return Promise.resolve(null);

    if (!this.pending.has(folder)) {
      const job = this.queue.then(() => this.fetchAndSave(folder, dir, artist, album));
      // Each lookup waits for the previous one plus a gap, to respect MusicBrainz' rate limit.
      this.queue = job.catch(() => {}).then(() => new Promise(r => setTimeout(r, LOOKUP_GAP_MS)));
      this.pending.set(folder, job.finally(() => this.pending.delete(folder)));
    }
    return this.pending.get(folder);
  }

  async fetchAndSave(folder, dir, artist, album) {
    try {
      const imageUrl = await this.findOnline(artist, album);
      if (!imageUrl) {
        this.lookups[folder] = { notFound: Date.now() };
        this.saveLookups();
        console.log(`Cover art: none found online for ${artist} - ${album}`);
        return null;
      }
      const res = await fetch(imageUrl, { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS), headers: { 'User-Agent': USER_AGENT } });
      const type = res.headers.get('content-type') || '';
      if (!res.ok || !type.startsWith('image/')) throw new Error(`image download failed (${res.status})`);

      const ext = type.includes('png') ? '.png' : '.jpg';
      const target = path.join(dir, `cover${ext}`);
      // Never overwrite an image that's already there.
      await fsp.writeFile(target, Buffer.from(await res.arrayBuffer()), { flag: 'wx' });
      delete this.lookups[folder];
      this.saveLookups();
      console.log(`Cover art: saved ${target}`);
      return target;
    } catch (err) {
      if (err.code === 'EEXIST') return this.findImageFile(dir);
      // Network trouble: don't record a miss, so it's tried again next time.
      console.error(`Cover art lookup failed for ${artist} - ${album}: ${err.message}`);
      return null;
    }
  }

  // Search MusicBrainz for the album, then ask the Cover Art Archive for its front cover.
  async findOnline(artist, album) {
    const quote = s => `"${String(s).replace(/(["\\])/g, '\\$1')}"`;
    const cleanAlbum = album.replace(/\s*[([](deluxe|remaster|expanded|bonus)[^)\]]*[)\]]/gi, '').trim() || album;
    const query = `releasegroup:${quote(cleanAlbum)} AND artist:${quote(artist)}`;
    const url = `https://musicbrainz.org/ws/2/release-group/?fmt=json&limit=5&query=${encodeURIComponent(query)}`;

    const res = await fetch(url, { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS), headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
    if (!res.ok) throw new Error(`MusicBrainz search failed (${res.status})`);
    const groups = ((await res.json())['release-groups'] || []).filter(g => g.score >= 90);

    for (const group of groups) {
      const art = `https://coverartarchive.org/release-group/${group.id}/front-500`;
      const head = await fetch(art, { method: 'HEAD', signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS), headers: { 'User-Agent': USER_AGENT } });
      if (head.ok) return art;
    }
    return null;
  }
}

export function imageType(file) {
  return IMAGE_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}
