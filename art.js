import crypto from 'node:crypto';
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
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The cover files Audio Central writes into an album folder (and replaces).
const COVER_FILE = /^cover\.(jpe?g|png|webp|gif)$/i;
const EXTENSIONS = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

// ---- Matching an album to MusicBrainz ----
// Names are compared loosely (case, accents, punctuation, "&"/"and", a leading
// "The"), but they must match: a wrong cover is worse than none.

export function normalizeName(text) {
  return String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^the /, '');
}

// The album title without edition notes: "Vol 4 (Deluxe Edition)" -> "Vol 4".
export function cleanAlbumTitle(album) {
  const cleaned = String(album ?? '')
    .replace(/\s*[([](\d{4}|[^)\]]*\b(deluxe|remaster(ed)?|expanded|bonus|anniversary|edition|version|mp3|flac|alac|aac|ogg|opus|wav|\d+\s*kbps|\d+\s*-?\s*bit)\b)[^)\]]*[)\]]/gi, '')
    .trim();
  return cleaned || String(album ?? '');
}

const creditName = group => (group['artist-credit'] ?? [])
  .map(c => (c.name ?? c.artist?.name ?? '') + (c.joinphrase ?? '')).join('');
const firstYear = group => Number(String(group['first-release-date'] ?? '').slice(0, 4)) || null;

// The MusicBrainz release groups that are surely this album, best first: title and
// artist must match; albums come before EPs and singles, studio releases before
// compilations and live ones, and then the closest year.
export function matchingReleaseGroups(groups, { artist, album, year }) {
  const title = normalizeName(cleanAlbumTitle(album));
  const who = normalizeName(artist);
  const typeRank = g => ({ Album: 0, EP: 1 }[g['primary-type']] ?? 2) + (g['secondary-types']?.length ? 0.5 : 0);
  const yearGap = g => (year && firstYear(g) ? Math.abs(year - firstYear(g)) : 100);
  return groups
    .filter(g => normalizeName(cleanAlbumTitle(g.title)) === title && normalizeName(creditName(g)) === who)
    .sort((a, b) => typeRank(a) - typeRank(b) || yearGap(a) - yearGap(b));
}

// A Lucene search term from free text (MusicBrainz' search syntax).
function searchTerms(text) {
  return String(text ?? '').replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, ' ').trim();
}

// Finds cover art for an album:
//   1. an image file in the album folder (or its Disc folders)
//   2. artwork embedded in the album's music files
//   3. MusicBrainz + Cover Art Archive; the image is saved as cover.jpg in the album folder
export class CoverArt {
  constructor({ musicDir, cacheDir }) {
    this.root = path.resolve(musicDir);
    this.lookupsFile = path.join(path.resolve(cacheDir), 'art-lookups.json');
    // full album folder path -> what was decided about its cover:
    //   { notFound: time }                              nothing found online yet
    //   { managed: 'cover.jpg', source, id, version }   a cover Audio Central saved
    //   { none: true, version }                         "No cover" was chosen
    this.lookups = this.loadLookups();
    // Covers replaced from "Change cover" that Audio Central didn't save itself.
    this.backupDir = path.join(path.resolve(cacheDir), 'replaced-covers');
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
    if (this.lookups[dir]?.none) return null;

    const file = await this.findImageFile(dir);
    if (file) return { file };

    const embedded = await this.findEmbedded(dir, tracks);
    if (embedded) return embedded;

    // Keyed by the full folder path, so it stays right if the music folder changes.
    const saved = await this.lookupOnline(dir, dir, artist, album, tracks);
    return saved ? { file: saved } : null;
  }

  // Changes with the cover, so pages and phones fetch the new one.
  version(folder) {
    const dir = this.albumDir(folder);
    return (dir && this.lookups[dir]?.version) || null;
  }

  // An album folder was renamed: its cover record goes with it.
  moveFolder(fromFolder, toFolder) {
    const from = this.albumDir(fromFolder);
    const to = this.albumDir(toFolder);
    if (!from || !to || from === to || !this.lookups[from]) return;
    this.lookups[to] = this.lookups[from];
    delete this.lookups[from];
    this.saveLookups();
  }

  // What the "Change cover" picker shows as the current choice.
  describe(folder) {
    const rec = this.lookups[this.albumDir(folder)] ?? {};
    return { none: Boolean(rec.none), source: rec.source ?? null, id: rec.id ?? null };
  }

  lookupOnline(folder, dir, artist, album, tracks = []) {
    const miss = this.lookups[folder]?.notFound;
    if (miss && Date.now() - miss < RETRY_NOT_FOUND_AFTER_MS) return Promise.resolve(null);
    if (!artist || !album || /^unknown/i.test(artist)) return Promise.resolve(null);

    if (!this.pending.has(folder)) {
      const job = this.queue.then(() => this.fetchAndSave(folder, dir, artist, album, tracks));
      // Each lookup waits for the previous one plus a gap, to respect MusicBrainz' rate limit.
      this.queue = job.catch(() => {}).then(() => new Promise(r => setTimeout(r, LOOKUP_GAP_MS)));
      this.pending.set(folder, job.finally(() => this.pending.delete(folder)));
    }
    return this.pending.get(folder);
  }

  async fetchAndSave(folder, dir, artist, album, tracks = []) {
    try {
      const found = await this.findOnline(artist, album, await this.albumTags(dir, tracks));
      if (!found) {
        this.lookups[folder] = { notFound: Date.now() };
        this.saveLookups();
        console.log(`Cover art: none found online for ${artist} - ${album}`);
        return null;
      }
      const { data, ext } = await this.download(found.url);
      const target = path.join(dir, `cover${ext}`);
      // Never overwrite an image that's already there.
      await fsp.writeFile(target, data, { flag: 'wx' });
      this.lookups[folder] = { managed: path.basename(target), source: 'musicbrainz', id: found.id, version: Date.now() };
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

  // MusicBrainz IDs and the year from the album's first song, if its tags have them
  // (files tagged with MusicBrainz Picard, for example).
  async albumTags(dir, trackPaths) {
    const rel = trackPaths[0];
    const file = rel && path.resolve(this.root, rel);
    if (!file || !file.startsWith(dir + path.sep)) return {};
    try {
      const { common } = await parseFile(file, { skipCovers: true });
      return {
        releaseGroupId: MBID.test(common.mbReleaseGroupId ?? '') ? common.mbReleaseGroupId : null,
        releaseId: MBID.test(common.mbReleaseId ?? '') ? common.mbReleaseId : null,
        year: common.year || null,
      };
    } catch {
      return {};
    }
  }

  // Returns { url, id } for the album's front cover, or null when there's no sure
  // match. With MusicBrainz IDs in the tags the cover is exact; otherwise the
  // album is searched for and must match by title and artist.
  async findOnline(artist, album, tags = {}) {
    const exact = [
      tags.releaseGroupId && { id: tags.releaseGroupId, url: `https://coverartarchive.org/release-group/${tags.releaseGroupId}/front-1200` },
      tags.releaseId && { id: tags.releaseId, url: `https://coverartarchive.org/release/${tags.releaseId}/front-1200` },
    ].filter(Boolean);
    for (const choice of exact) {
      if (await this.hasImage(choice.url)) return choice;
    }

    const query = `releasegroup:"${searchTerms(cleanAlbumTitle(album))}" AND artist:"${searchTerms(artist)}"`;
    const groups = await this.searchReleaseGroups(query, 10);
    for (const group of matchingReleaseGroups(groups, { artist, album, year: tags.year })) {
      const url = `https://coverartarchive.org/release-group/${group.id}/front-1200`;
      if (await this.hasImage(url)) return { id: group.id, url };
    }
    return null;
  }

  // A MusicBrainz search, spaced out from other requests (their rate limit).
  async searchReleaseGroups(query, limit) {
    const url = `https://musicbrainz.org/ws/2/release-group/?fmt=json&limit=${limit}&query=${encodeURIComponent(query)}`;
    const run = this.searchQueue?.then(() => this.mbFetch(url)) ?? this.mbFetch(url);
    this.searchQueue = run.catch(() => {}).then(() => new Promise(r => setTimeout(r, LOOKUP_GAP_MS)));
    return run;
  }

  // MusicBrainz answers 503 when it's busy or asked too often: wait and try again.
  async mbFetch(url, tries = 4) {
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(url, { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS), headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
      if (res.ok) return (await res.json())['release-groups'] ?? [];
      if (res.status !== 503 || attempt >= tries) throw new Error(`MusicBrainz search failed (${res.status})`);
      await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }

  async hasImage(url) {
    try {
      const head = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS), headers: { 'User-Agent': USER_AGENT } });
      return head.ok;
    } catch {
      return false;
    }
  }

  async download(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS * 2), headers: { 'User-Agent': USER_AGENT } });
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (!res.ok || !type.startsWith('image/')) throw new Error(`image download failed (${res.status})`);
    return { data: Buffer.from(await res.arrayBuffer()), ext: EXTENSIONS[type] ?? '.jpg' };
  }

  // ---- "Change cover" (host only) ----

  // Covers to choose from, for the picker: albums on MusicBrainz that look like
  // this one (a looser search than the automatic one), with a cover.
  async candidates({ artist, album }) {
    const terms = [
      searchTerms(cleanAlbumTitle(album)) && `releasegroup:(${searchTerms(cleanAlbumTitle(album))})`,
      searchTerms(artist) && `artist:(${searchTerms(artist)})`,
    ].filter(Boolean);
    if (!terms.length) return [];
    const groups = await this.searchReleaseGroups(terms.join(' AND '), 12);
    const withArt = await Promise.all(groups.map(async g => {
      const thumb = `https://coverartarchive.org/release-group/${g.id}/front-250`;
      if (!(await this.hasImage(thumb))) return null;
      return {
        id: g.id,
        title: g.title,
        artist: creditName(g),
        year: firstYear(g),
        type: [g['primary-type'], ...(g['secondary-types'] ?? [])].filter(Boolean).join(', '),
        thumb,
      };
    }));
    return withArt.filter(Boolean);
  }

  // Sets an album's cover: { id } (a MusicBrainz release group), { data, type } (an
  // image file), or { none: true }. The cover is written to the album folder as
  // cover.jpg (or .png/.webp). A cover Audio Central saved itself is replaced; any
  // other cover.* file is moved to the backup folder first, never deleted.
  async setCover(folder, choice) {
    const dir = this.albumDir(folder);
    if (!dir || !fs.existsSync(dir)) throw Object.assign(new Error('No such album'), { status: 404 });

    if (choice.none) {
      await this.clearCoverFiles(dir, { othersToo: false });
      this.lookups[dir] = { none: true, version: Date.now() };
      this.saveLookups();
      return;
    }
    let data;
    let ext;
    if (choice.id) {
      if (!MBID.test(choice.id)) throw Object.assign(new Error('Not a MusicBrainz ID'), { status: 400 });
      let url = `https://coverartarchive.org/release-group/${choice.id}/front-1200`;
      if (!(await this.hasImage(url))) url = `https://coverartarchive.org/release-group/${choice.id}/front`;
      ({ data, ext } = await this.download(url));
    } else {
      ext = EXTENSIONS[choice.type];
      if (!ext || !choice.data?.length) throw Object.assign(new Error('Choose a JPEG, PNG or WebP image'), { status: 400 });
      data = choice.data;
    }
    await this.clearCoverFiles(dir, { othersToo: true });
    const name = `cover${ext}`;
    await fsp.writeFile(path.join(dir, name), data);
    this.lookups[dir] = { managed: name, source: choice.id ? 'musicbrainz' : 'file', id: choice.id ?? null, version: Date.now() };
    this.saveLookups();
  }

  // Removes the cover Audio Central saved for this album. With othersToo, other
  // cover.* files (so the new one is the one that shows) are moved to the backups.
  async clearCoverFiles(dir, { othersToo }) {
    const managed = this.lookups[dir]?.managed;
    for (const name of await fsp.readdir(dir)) {
      if (!COVER_FILE.test(name)) continue;
      const file = path.join(dir, name);
      if (name === managed) {
        await fsp.rm(file, { force: true });
      } else if (othersToo) {
        await fsp.mkdir(this.backupDir, { recursive: true });
        const tag = crypto.createHash('sha1').update(dir).digest('hex').slice(0, 10);
        const backup = path.join(this.backupDir, `${path.basename(dir)}-${tag}-${Date.now()}-${name}`);
        try {
          await fsp.rename(file, backup);
        } catch (err) {
          if (err.code !== 'EXDEV') throw err;   // another drive: copy, then remove
          await fsp.copyFile(file, backup);
          await fsp.rm(file);
        }
        console.log(`Cover art: moved ${file} to ${backup}`);
      }
    }
  }
}

export function imageType(file) {
  return IMAGE_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}
