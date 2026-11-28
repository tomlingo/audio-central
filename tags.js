// Reading and writing songs' tags (title, artist, album, year...), so edits made in
// Audio Central are kept in the music files themselves: they survive losing the
// server's data, and other music players see them too.
//
// Tags are written with ffmpeg, copying the audio exactly as it is (no re-encoding).
// Each file is written to a temporary copy first and checked (same length, cover
// art kept, the new tags read back) before it replaces the original, so a failed
// write never damages a song.

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseFile } from 'music-metadata';

// ffmpeg's output format for each kind of file that can hold tags.
const FORMATS = {
  '.mp3': 'mp3',
  '.m4a': 'ipod',
  '.flac': 'flac',
  '.ogg': 'ogg',
  '.opus': 'opus',
  '.wma': 'asf',
};

export function canWriteTags(file) {
  return Boolean(FORMATS[path.extname(file).toLowerCase()]);
}

// The tags the album editor shows, read from the file.
export async function readTags(file) {
  const { common } = await parseFile(file, { skipCovers: true });
  return {
    title: common.title ?? '',
    artist: common.artist ?? '',
    album: common.album ?? '',
    albumArtist: common.albumArtist ?? '',
    year: common.year ?? null,
    genre: common.genres?.[0] ?? '',
    track: common.trackNumber ?? null,
    trackTotal: common.trackTotal ?? null,
    disc: common.discNumber ?? null,
    discTotal: common.discTotal ?? null,
  };
}

// ffmpeg -metadata arguments for the given tags. An empty value removes the tag;
// a tag that isn't given is left as it is.
// Ogg and Opus files keep their tags on the audio stream rather than the file.
export function metadataArgs(tags, { onStream = false } = {}) {
  const args = [];
  const option = onStream ? '-metadata:s:a:0' : '-metadata';
  const set = (key, value) => args.push(option, `${key}=${value ?? ''}`);
  const text = v => String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
  if ('title' in tags) set('title', text(tags.title));
  if ('artist' in tags) set('artist', text(tags.artist));
  if ('album' in tags) set('album', text(tags.album));
  if ('albumArtist' in tags) set('album_artist', text(tags.albumArtist));
  if ('year' in tags) set('date', tags.year ? String(tags.year) : '');
  if ('genre' in tags) set('genre', text(tags.genre));
  if ('track' in tags) set('track', tags.track ? `${tags.track}${tags.trackTotal ? `/${tags.trackTotal}` : ''}` : '');
  if ('disc' in tags) set('disc', tags.disc ? `${tags.disc}${tags.discTotal ? `/${tags.discTotal}` : ''}` : '');
  return args;
}

function runFfmpeg(ffmpegPath, args) {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn(ffmpegPath, args, { windowsHide: true });
    let errors = '';
    ffmpeg.stderr.on('data', d => { errors += d; });
    ffmpeg.on('error', reject);
    ffmpeg.on('close', code => (code === 0
      ? resolve()
      : reject(new Error(errors.trim().split(/\r?\n/).pop() || `ffmpeg exited with code ${code}`))));
  });
}

// Windows won't replace a file that's open (for example, while it's playing).
async function replaceFile(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fs.rename(from, to);
    } catch (err) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(err.code) || attempt >= 8) {
        throw Object.assign(new Error('the file is in use (is it playing?)'), { cause: err });
      }
      await new Promise(r => setTimeout(r, 400));
    }
  }
}

// Writes the given tags into the file. Throws (leaving the file untouched) if the
// file's kind can't hold tags or the result doesn't check out.
export async function writeTags(file, tags, { ffmpegPath }) {
  const format = FORMATS[path.extname(file).toLowerCase()];
  if (!format) throw new Error(`${path.extname(file)} files can't hold tags`);
  if (!ffmpegPath) throw new Error('ffmpeg is not installed');

  const before = await parseFile(file);
  // Not an audio extension, so the library ignores it while it's being written.
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.editing-tmp`);
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', file,
    '-map', '0', '-c', 'copy', '-map_metadata', '0',
    ...(format === 'mp3' ? ['-id3v2_version', '3'] : []),
    ...metadataArgs(tags, { onStream: format === 'ogg' || format === 'opus' }),
    '-f', format, temp,
  ];
  try {
    await runFfmpeg(ffmpegPath, args);
    const after = await parseFile(temp);
    checkResult(before, after, tags);
    await replaceFile(temp, file);
  } catch (err) {
    await fs.rm(temp, { force: true });
    throw err;
  }
}

// The new file must be the same song with the new tags.
function checkResult(before, after, tags) {
  const b = before.format.duration ?? 0;
  const a = after.format.duration ?? 0;
  if (Math.abs(a - b) > 0.5) throw new Error('the song changed length while writing its tags');
  if ((before.common.picture?.length ?? 0) > (after.common.picture?.length ?? 0)) {
    throw new Error('its cover art would have been lost');
  }
  const got = after.common;
  const same = (want, have) => String(want ?? '').trim() === String(have ?? '').trim();
  const checks = [
    ['title', tags.title, got.title],
    ['artist', tags.artist, got.artist],
    ['album', tags.album, got.album],
    ['album artist', tags.albumArtist, got.albumArtist],
    ['genre', tags.genre, got.genres?.[0]],
    ['year', tags.year || '', got.year || ''],
    ['track', tags.track || '', got.trackNumber || ''],
    ['disc', tags.disc || '', got.discNumber || ''],
  ];
  const keys = { title: 'title', artist: 'artist', album: 'album', 'album artist': 'albumArtist', genre: 'genre', year: 'year', track: 'track', disc: 'disc' };
  for (const [name, want, have] of checks) {
    if (keys[name] in tags && !same(want, have)) throw new Error(`the ${name} didn't save`);
  }
}
