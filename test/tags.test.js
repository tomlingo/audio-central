// Writing tags into music files (Edit album), and the library reading them back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canWriteTags, metadataArgs, readTags, writeTags } from '../tags.js';
import { scanLibrary } from '../library.js';
import { tempDir, writeWav } from './helpers.js';

const FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0 ? 'ffmpeg' : null;
const needsFfmpeg = { skip: FFMPEG ? false : 'ffmpeg is not installed' };

// A short tagged song in the given format, made from a silent WAV.
function makeSong(dir, name, tags = {}) {
  const wav = path.join(os.tmpdir(), `ac-${process.pid}-${Math.random().toString(36).slice(2)}.wav`);
  writeWav(wav, { seconds: 1 });
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const meta = Object.entries(tags).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]);
  const codec = { '.flac': 'flac', '.mp3': 'libmp3lame', '.m4a': 'aac', '.opus': 'libopus' }[path.extname(name)];
  const run = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', wav, '-c:a', codec, ...meta, file]);
  fs.rmSync(wav, { force: true });
  assert.equal(run.status, 0, String(run.stderr));
  return file;
}

test('tag arguments: set, clear, numbers with totals, and Ogg/Opus stream tags', () => {
  assert.deepEqual(metadataArgs({ title: 'A\nB', year: null, track: 3, trackTotal: 10, disc: 2 }), [
    '-metadata', 'title=A B', '-metadata', 'date=', '-metadata', 'track=3/10', '-metadata', 'disc=2',
  ]);
  assert.deepEqual(metadataArgs({ genre: 'Jazz' }, { onStream: true }), ['-metadata:s:a:0', 'genre=Jazz']);
  assert.deepEqual(metadataArgs({}), []);
});

test('only kinds of files that can hold tags are edited', () => {
  assert.equal(canWriteTags('a/b.FLAC'), true);
  assert.equal(canWriteTags('a/b.m4a'), true);
  assert.equal(canWriteTags('a/b.wav'), false);
  assert.equal(canWriteTags('a/b.aac'), false);
});

for (const ext of ['.flac', '.mp3', '.m4a', '.opus']) {
  test(`tags are written into ${ext} files and read back`, needsFfmpeg, async () => {
    const dir = tempDir();
    const file = makeSong(dir, `song${ext}`, { title: 'Old', artist: 'Band', album: 'Demo' });
    await writeTags(file, {
      title: 'New Title', artist: 'Guest', album: 'Mix Tape', albumArtist: 'Various Artists',
      year: 1999, genre: 'Rock', track: 4, trackTotal: 9, disc: 1, discTotal: 2,
    }, { ffmpegPath: FFMPEG });
    assert.deepEqual(await readTags(file), {
      title: 'New Title', artist: 'Guest', album: 'Mix Tape', albumArtist: 'Various Artists',
      year: 1999, genre: 'Rock', track: 4, trackTotal: 9, disc: 1, discTotal: 2,
    });
    assert.deepEqual(fs.readdirSync(dir), [`song${ext}`]);   // no temporary file left behind
  });
}

test('tags that aren\'t given are kept, and an empty one is removed', needsFfmpeg, async () => {
  const dir = tempDir();
  const file = makeSong(dir, 'song.flac', { title: 'Keep', genre: 'Jazz', album: 'Demo' });
  await writeTags(file, { genre: '' }, { ffmpegPath: FFMPEG });
  const tags = await readTags(file);
  assert.equal(tags.title, 'Keep');
  assert.equal(tags.album, 'Demo');
  assert.equal(tags.genre, '');
});

test('a file that can\'t take the tags is left exactly as it was', async () => {
  const dir = tempDir();
  const file = path.join(dir, 'song.wav');
  writeWav(file);
  const before = fs.readFileSync(file);
  await assert.rejects(writeTags(file, { title: 'x' }, { ffmpegPath: FFMPEG ?? 'ffmpeg' }), /can't hold tags/);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.readdirSync(dir), ['song.wav']);
});

test('the library uses album artist, track and disc numbers from the tags', needsFfmpeg, async () => {
  const root = tempDir();
  // A mix: different song artists, one album artist, numbers only in the tags.
  makeSong(root, 'Mix/b.flac', { title: 'Second', artist: 'Two', album: 'Summer Mix', album_artist: 'Various Artists', track: '2', disc: '1' });
  makeSong(root, 'Mix/a.flac', { title: 'First', artist: 'One', album: 'Summer Mix', album_artist: 'Various Artists', track: '1', disc: '1' });
  const albums = await scanLibrary(root, new Map());
  assert.equal(albums.length, 1);
  assert.equal(albums[0].artist, 'Various Artists');
  assert.deepEqual(albums[0].tracks.map(t => [t.track, t.title, t.artist]), [[1, 'First', 'One'], [2, 'Second', 'Two']]);
});
