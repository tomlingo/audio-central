import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { parseFile } from 'music-metadata';

export const AUDIO_EXTENSIONS = new Set(['.mp3', '.m4a', '.flac', '.wav', '.ogg', '.opus', '.aac', '.wma']);

// Codecs that Chrome, Edge and Firefox can't play directly.
function needsTranscode(codec) {
  return /alac|apple lossless/i.test(codec);
}

// Short, familiar names for the codecs the tag reader reports.
export function codecName(codec = '', filePath = '') {
  if (/layer 3/i.test(codec)) return 'MP3';
  if (/alac|apple lossless/i.test(codec)) return 'ALAC';
  if (/flac/i.test(codec)) return 'FLAC';
  if (/aac/i.test(codec)) return 'AAC';
  if (/opus/i.test(codec)) return 'Opus';
  if (/vorbis/i.test(codec)) return 'Ogg Vorbis';
  if (/pcm/i.test(codec)) return 'WAV';
  if (/wma|windows media/i.test(codec)) return 'WMA';
  return codec || path.extname(filePath).slice(1).toUpperCase();
}

// One label for the album, e.g. "MP3 · 320 kbps", "AAC · 256 kbps" or
// "FLAC · 16-bit / 44.1 kHz". Albums mixing formats list each.
export function describeAlbumFormat(tracks) {
  const groups = new Map();   // codec -> qualities
  for (const q of tracks.map(t => t.quality).filter(Boolean)) {
    if (!groups.has(q.codec)) groups.set(q.codec, []);
    groups.get(q.codec).push(q);
  }
  if (!groups.size) return null;

  const parts = [];
  let lossless = true;
  let hiRes = false;
  for (const [codec, qs] of groups) {
    if (qs[0].lossless) {
      // Lossless bitrates vary with the music; bit depth and sample rate are what matter.
      const specs = [...new Set(qs.map(q => {
        const bits = q.bitsPerSample ? `${q.bitsPerSample}-bit` : '';
        const rate = q.sampleRate ? `${+(q.sampleRate / 1000).toFixed(1)} kHz` : '';
        return [bits, rate].filter(Boolean).join(' / ');
      }))].filter(Boolean);
      hiRes ||= qs.some(q => (q.bitsPerSample ?? 16) > 16 || (q.sampleRate ?? 44100) > 48000);
      parts.push([codec, specs.join(', ')].filter(Boolean).join(' · '));
    } else {
      lossless = false;
      const rates = qs.map(q => q.bitrate).filter(Boolean);
      let rate = '';
      if (rates.length) {
        const min = Math.min(...rates);
        const max = Math.max(...rates);
        const avg = Math.round(rates.reduce((n, r) => n + r, 0) / rates.length);
        rate = max - min <= 8 ? `${avg} kbps` : `${min}–${max} kbps`;
      }
      const vbr = qs.some(q => q.vbr) ? ' VBR' : '';
      parts.push([codec, rate + vbr].filter(Boolean).join(' · '));
    }
  }
  return { label: parts.join(' + '), lossless, hiRes };
}

// The album's folder (relative to the music folder), skipping a "Disc N" level.
function albumFolder(filePath, root) {
  let dir = path.dirname(filePath);
  if (/^(disc|cd)\s*\d+$/i.test(path.basename(dir))) dir = path.dirname(dir);
  return path.relative(root, dir);
}

// Recursively collect audio file paths under a directory. Subfolders that can't be
// read (permissions, system folders) are skipped rather than failing the scan.
export async function findAudioFiles(dir, isTop = true) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (isTop) throw err;
    return [];
  }
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await findAudioFiles(fullPath, false));
    } else if (AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      files.push(fullPath);
    }
  }
  return files;
}

// Fallback info from folder/file names when tags are missing.
// Handles "Artist - Album (2009) [MP3]/Disc 1/01. Title.mp3" and
// "Artist/Album/01 Title.mp3" style layouts.
export function guessFromPath(filePath, root) {
  const parts = path.relative(root, filePath).split(path.sep);
  const fileName = parts.pop();
  let disc = null;
  const discMatch = parts.length ? parts.at(-1).match(/^(?:disc|cd)\s*(\d+)$/i) : null;
  if (discMatch) {
    disc = Number(discMatch[1]);
    parts.pop();
  }

  let artist = 'Unknown Artist';
  let album = parts.at(-1) || 'Unknown Album';
  if (album.includes(' - ')) {
    [artist, album] = album.split(' - ', 2);
  } else if (parts.length >= 2) {
    artist = parts.at(-2);
  }
  album = album.replace(/\s*\[[^\]]*\]\s*$/, '').replace(/\s*\(\d{4}\)\s*$/, '').trim();

  let title = path.parse(fileName).name;
  title = title.split(' - ').pop();          // drop "Artist - Album - " prefix
  const match = title.match(/^(\d+)[.\-\s]+(.*)$/);
  const track = match ? Number(match[1]) : null;
  if (match) title = match[2];

  return { artist, album, title: title.trim(), track, disc };
}

// The parts of a file's tags the library uses, small enough to keep for every song.
function compactInfo(meta) {
  const c = meta.common;
  const f = meta.format;
  return {
    tags: {
      albumartist: c.albumArtist, artist: c.artist, album: c.album, year: c.year,
      title: c.title, track: { no: c.trackNumber ?? null }, disk: { no: c.discNumber ?? null },
      genres: c.genres ?? [],
    },
    format: {
      duration: f.duration ?? null, codec: f.codec ?? '', lossless: f.lossless,
      bitrate: f.bitrate, bitsPerSample: f.bitsPerSample, sampleRate: f.sampleRate,
      codecProfile: f.codecProfile,
    },
  };
}

// Reads every song's tags, except songs whose size and modified time match what
// tagCache remembers (absolute path -> { size, mtimeMs, info }). The cache is
// updated, and songs that are gone are dropped from it.
export async function scanLibrary(root, tagCache = new Map()) {
  const files = await findAudioFiles(root);
  const albums = new Map();
  const seen = new Set();

  for (const filePath of files) {
    const guess = guessFromPath(filePath, root);
    let info = null;
    let added;
    try {
      const stat = await fs.stat(filePath);
      const cached = tagCache.get(filePath);
      // When the song first appeared in the library ("Recently added"). Kept when
      // its tags change (which rewrites the file, giving it new dates).
      added = cached?.added ?? Math.round(stat.birthtimeMs || stat.mtimeMs);
      if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
        info = cached.info;
        cached.added = added;
      } else {
        try {
          info = compactInfo(await parseFile(filePath, { skipCovers: true }));
        } catch {
          info = null;   // unreadable tags: rely on the path guess
        }
        tagCache.set(filePath, { size: stat.size, mtimeMs: stat.mtimeMs, info, added });
      }
      seen.add(filePath);
    } catch {
      continue;   // vanished while scanning
    }
    const tags = info?.tags ?? {};
    const format = info?.format ?? null;
    const duration = format?.duration ?? null;
    const codec = format?.codec ?? '';

    const artist = tags.albumartist || tags.artist || guess.artist;
    const album = tags.album || guess.album;
    const key = `${artist}\u0000${album}`.toLowerCase();

    if (!albums.has(key)) {
      albums.set(key, { artist, album, year: tags.year ?? null, folder: albumFolder(filePath, root), added, tracks: [] });
    }
    // An album was added when its first song was.
    albums.get(key).added = Math.min(albums.get(key).added, added);
    // Genres from any of the album's songs; "Pop, Rock" counts as two.
    for (const genre of (tags.genres ?? []).flatMap(g => String(g).split(/[,;]/))) {
      const name = genre.trim();
      const list = albums.get(key).genres ??= [];
      if (name && !list.some(g => g.toLowerCase() === name.toLowerCase())) list.push(name);
    }
    albums.get(key).tracks.push({
      title: tags.title || guess.title,
      artist: tags.artist || artist,
      track: tags.track?.no ?? guess.track,
      disc: tags.disk?.no ?? guess.disc,
      duration,
      path: path.relative(root, filePath),
      quality: format && {
        codec: codecName(format.codec, filePath),
        lossless: Boolean(format.lossless),
        bitrate: format.bitrate ? Math.round(format.bitrate / 1000) : null,
        bitsPerSample: format.bitsPerSample ?? null,
        sampleRate: format.sampleRate ?? null,
        vbr: /^v|vbr/i.test(format.codecProfile ?? ''),
      },
      transcode: needsTranscode(codec),
      // Browsers can't play Apple Lossless, so those go through the ffmpeg converter.
      url: (needsTranscode(codec) ? '/stream/' : '/music/') +
        path.relative(root, filePath).split(path.sep).map(encodeURIComponent).join('/'),
    });
  }

  for (const key of tagCache.keys()) {
    if (!seen.has(key) && key.startsWith(root)) tagCache.delete(key);
  }

  const result = [...albums.values()];
  for (const a of result) {
    a.format = describeAlbumFormat(a.tracks);
    a.tracks.sort((x, y) => (x.disc ?? 0) - (y.disc ?? 0) || (x.track ?? 0) - (y.track ?? 0) || x.path.localeCompare(y.path));
  }
  result.sort((x, y) => x.artist.localeCompare(y.artist) || x.album.localeCompare(y.album));
  return result;
}

// The library, kept in memory so pages load it instantly. Each song's tags are
// remembered (and saved to a file between runs), so a rescan only reads songs that
// were added or changed. Several requests for a scan at once share one scan.
const INDEX_VERSION = 3;

export class LibraryIndex {
  constructor({ root, file }) {
    this.root = root;
    this.file = file;
    this.tags = new Map();
    this.albums = null;
    this.scanning = null;
    this.again = false;
    this.saved = Promise.resolve();
    try {
      const saved = JSON.parse(fsSync.readFileSync(file, 'utf8'));
      // Version 2 reads album artists and track/disc numbers (missed before);
      // version 3 adds genres.
      if (saved.version === INDEX_VERSION) this.tags = new Map(Object.entries(saved.files));
    } catch {
      // No saved index yet (or it's unreadable): the first scan reads everything.
    }
  }

  setRoot(root) {
    this.root = root;
    this.albums = null;
  }

  // The albums, scanning first if there's no up-to-date list yet.
  get() {
    return this.albums ? Promise.resolve(this.albums) : this.rescan();
  }

  // Scan again. Resolves to { albums, changed }.
  async refresh() {
    const before = this.albums ? JSON.stringify(this.albums) : null;
    const albums = await this.rescan();
    return { albums, changed: before !== JSON.stringify(albums) };
  }

  rescan() {
    if (this.scanning) {
      this.again = true;   // something changed during this scan: scan once more after
      return this.scanning;
    }
    this.scanning = (async () => {
      try {
        do {
          this.again = false;
          this.albums = await scanLibrary(this.root, this.tags);
        } while (this.again);
        // Saved in the background; `saved` lets anyone who needs to wait for it.
        this.saved = this.save().catch(err => console.error(`Couldn't save the library index: ${err.message}`));
        return this.albums;
      } finally {
        this.scanning = null;
      }
    })();
    return this.scanning;
  }

  // Songs that were renamed (Edit album) keep what's known about them, including
  // when they were added. moves: [[old full path, new full path], ...]
  movePaths(moves) {
    for (const [from, to] of moves) {
      const entry = this.tags.get(from);
      if (!entry) continue;
      this.tags.set(to, entry);
      this.tags.delete(from);
    }
  }

  async save() {
    const temp = `${this.file}.tmp`;
    await fs.writeFile(temp, JSON.stringify({ version: INDEX_VERSION, files: Object.fromEntries(this.tags) }));
    await fs.rename(temp, this.file);
  }
}
