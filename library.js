import fs from 'node:fs/promises';
import path from 'node:path';
import { parseFile } from 'music-metadata';

export const AUDIO_EXTENSIONS = new Set(['.mp3', '.m4a', '.flac', '.wav', '.ogg', '.opus', '.aac', '.wma']);

// Codecs that Chrome, Edge and Firefox can't play directly.
function needsTranscode(codec) {
  return /alac|apple lossless/i.test(codec);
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
function guessFromPath(filePath, root) {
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

export async function scanLibrary(root) {
  const files = await findAudioFiles(root);
  const albums = new Map();

  for (const filePath of files) {
    const guess = guessFromPath(filePath, root);
    let tags = {};
    let duration = null;
    let codec = '';
    try {
      const meta = await parseFile(filePath, { skipCovers: true });
      tags = meta.common;
      duration = meta.format.duration ?? null;
      codec = meta.format.codec ?? '';
    } catch {
      // Unreadable tags: rely on the path guess.
    }

    const artist = tags.albumartist || tags.artist || guess.artist;
    const album = tags.album || guess.album;
    const key = `${artist}\u0000${album}`.toLowerCase();

    if (!albums.has(key)) {
      albums.set(key, { artist, album, year: tags.year ?? null, folder: albumFolder(filePath, root), tracks: [] });
    }
    albums.get(key).tracks.push({
      title: tags.title || guess.title,
      artist: tags.artist || artist,
      track: tags.track?.no ?? guess.track,
      disc: tags.disk?.no ?? guess.disc,
      duration,
      path: path.relative(root, filePath),
      transcode: needsTranscode(codec),
      // Browsers can't play Apple Lossless, so those go through the ffmpeg converter.
      url: (needsTranscode(codec) ? '/stream/' : '/music/') +
        path.relative(root, filePath).split(path.sep).map(encodeURIComponent).join('/'),
    });
  }

  const result = [...albums.values()];
  for (const a of result) {
    a.tracks.sort((x, y) => (x.disc ?? 0) - (y.disc ?? 0) || (x.track ?? 0) - (y.track ?? 0) || x.path.localeCompare(y.path));
  }
  result.sort((x, y) => x.artist.localeCompare(y.artist) || x.album.localeCompare(y.album));
  return result;
}
