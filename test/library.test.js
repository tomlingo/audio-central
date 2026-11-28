// Reading the music folder: names guessed from folders, format labels, and the index
// that lets rescans skip songs that haven't changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { codecName, describeAlbumFormat, guessFromPath, scanLibrary, LibraryIndex } from '../library.js';
import { tempDir, writeWav } from './helpers.js';

test('codec names are short and familiar', () => {
  assert.equal(codecName('MPEG 1 Layer 3'), 'MP3');
  assert.equal(codecName('ALAC'), 'ALAC');
  assert.equal(codecName('Apple Lossless'), 'ALAC');
  assert.equal(codecName('FLAC'), 'FLAC');
  assert.equal(codecName('MPEG-4/AAC'), 'AAC');
  assert.equal(codecName('PCM'), 'WAV');
  assert.equal(codecName('', 'song.ogg'), 'OGG');
});

test('format labels: lossless shows bit depth and sample rate', () => {
  const q = { codec: 'FLAC', lossless: true, bitsPerSample: 16, sampleRate: 44100 };
  assert.deepEqual(describeAlbumFormat([{ quality: q }, { quality: q }]),
    { label: 'FLAC · 16-bit / 44.1 kHz', lossless: true, hiRes: false });
  const hi = { codec: 'ALAC', lossless: true, bitsPerSample: 24, sampleRate: 96000 };
  assert.equal(describeAlbumFormat([{ quality: hi }]).hiRes, true);
});

test('format labels: lossy shows the bitrate, or a range, and VBR', () => {
  const at = (bitrate, vbr = false) => ({ quality: { codec: 'MP3', lossless: false, bitrate, vbr } });
  assert.equal(describeAlbumFormat([at(320), at(320)]).label, 'MP3 · 320 kbps');
  assert.equal(describeAlbumFormat([at(190, true), at(245, true)]).label, 'MP3 · 190–245 kbps VBR');
});

test('format labels: albums mixing formats list each; no info gives none', () => {
  const mp3 = { quality: { codec: 'MP3', lossless: false, bitrate: 256 } };
  const flac = { quality: { codec: 'FLAC', lossless: true, bitsPerSample: 16, sampleRate: 44100 } };
  const mixed = describeAlbumFormat([mp3, flac]);
  assert.equal(mixed.label, 'MP3 · 256 kbps + FLAC · 16-bit / 44.1 kHz');
  assert.equal(mixed.lossless, false);
  assert.equal(describeAlbumFormat([{ quality: null }]), null);
});

test('artist, album, disc, track and title are guessed from names', () => {
  const root = path.resolve('/music');
  const g = guessFromPath(path.join(root, 'Baroness - Blue Record (2009) [MP3]', 'Disc 2', '03. The Gnashing.mp3'), root);
  assert.deepEqual(g, { artist: 'Baroness', album: 'Blue Record', title: 'The Gnashing', track: 3, disc: 2 });
  const h = guessFromPath(path.join(root, 'Tool', 'Lateralus', '01 The Grudge.flac'), root);
  assert.deepEqual(h, { artist: 'Tool', album: 'Lateralus', title: 'The Grudge', track: 1, disc: null });
});

test('scanning groups songs into albums in track order, with play links', async () => {
  const music = tempDir();
  writeWav(path.join(music, 'Band - First (2001)', '02 Second Song.wav'));
  writeWav(path.join(music, 'Band - First (2001)', '01 First Song.wav'));
  writeWav(path.join(music, 'Other', 'Record', '01 Only.wav'));
  fs.writeFileSync(path.join(music, 'Other', 'Record', 'cover.jpg'), 'not audio');

  const albums = await scanLibrary(music);
  assert.deepEqual(albums.map(a => `${a.artist} / ${a.album}`), ['Band / First', 'Other / Record']);
  const first = albums[0];
  assert.deepEqual(first.tracks.map(t => t.title), ['First Song', 'Second Song']);
  assert.equal(first.tracks[0].url, '/music/Band%20-%20First%20(2001)/01%20First%20Song.wav');
  assert.equal(first.tracks[0].transcode, false);
  assert.equal(first.format.label, 'WAV · 16-bit / 8 kHz');
});

test('rescans reuse remembered tags for unchanged songs, and forget removed ones', async () => {
  const music = tempDir();
  const a = writeWav(path.join(music, 'Band - Album', '01 A.wav'));
  const b = writeWav(path.join(music, 'Band - Album', '02 B.wav'));
  const tags = new Map();
  await scanLibrary(music, tags);
  const remembered = tags.get(a).info;

  await scanLibrary(music, tags);
  assert.equal(tags.get(a).info, remembered, 'unchanged song read again');

  writeWav(a, { seconds: 0.3 });   // replaced with a longer recording
  await scanLibrary(music, tags);
  assert.notEqual(tags.get(a).info, remembered, 'changed song not read again');

  fs.rmSync(b);
  await scanLibrary(music, tags);
  assert.equal(tags.has(b), false);
});

test('the library index notices changes, saves its tags, and loads them next time', async () => {
  const music = tempDir();
  const file = path.join(tempDir(), 'library-index.json');
  writeWav(path.join(music, 'Band - Album', '01 A.wav'));
  const index = new LibraryIndex({ root: music, file });

  assert.equal((await index.refresh()).changed, true);
  assert.equal((await index.refresh()).changed, false);
  writeWav(path.join(music, 'Band - Album', '02 B.wav'));
  const after = await index.refresh();
  assert.equal(after.changed, true);
  assert.equal(after.albums[0].tracks.length, 2);

  await index.saved;   // the save runs in the background
  const again = new LibraryIndex({ root: music, file });
  assert.equal(again.tags.size, 2);
});

test('several scans asked for at once share one', async () => {
  const music = tempDir();
  writeWav(path.join(music, 'Band - Album', '01 A.wav'));
  const index = new LibraryIndex({ root: music, file: path.join(tempDir(), 'index.json') });
  const [x, y] = await Promise.all([index.get(), index.get()]);
  assert.equal(x, y);
  await index.saved;
});

test('an album keeps its "added" date when its songs are rewritten (tag edits)', async () => {
  const root = tempDir();
  const song = path.join(root, 'Band - Album', '01 Song.wav');
  writeWav(song);
  const cache = new Map();
  const [first] = await scanLibrary(root, cache);
  assert.ok(first.added > 0);
  // Rewritten later (new size and dates), as saving tags does.
  await new Promise(r => setTimeout(r, 30));
  writeWav(song, { seconds: 0.2 });
  const [again] = await scanLibrary(root, cache);
  assert.equal(again.added, first.added);
});

test('genres are collected per album, and "Pop, Rock" counts as two', async () => {
  // Genres given as already-read tags, so no real tag reading is needed.
  const root = tempDir();
  const a = path.join(root, 'Band - Album', '01 A.wav');
  const b = path.join(root, 'Band - Album', '02 B.wav');
  writeWav(a);
  writeWav(b);
  const cache = new Map();
  for (const [file, genres] of [[a, ['Pop, Rock']], [b, ['rock; Metal']]]) {
    const stat = fs.statSync(file);
    cache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, added: 1, info: { tags: { album: 'Album', albumartist: 'Band', title: path.basename(file), genres }, format: null } });
  }
  const [album] = await scanLibrary(root, cache);
  assert.deepEqual(album.genres, ['Pop', 'Rock', 'Metal']);
});
