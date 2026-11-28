// Renaming an album's folder and songs to match its tags (Edit album), and the
// things that follow a rename (playlists, cover records).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { followsNaming, planNames, renameAlbum, safeName } from '../names.js';
import { Playlists } from '../playlists.js';
import { CoverArt } from '../art.js';
import { tempDir } from './helpers.js';

const song = (p, title, track, disc = null) => ({ path: p, title, track, disc });

test('names are safe on Windows', () => {
  assert.equal(safeName('AC/DC: Live?'), 'AC_DC_ Live_');
  assert.equal(safeName('  Trailing dots...  '), 'Trailing dots');
  assert.equal(safeName('CON'), 'CON_');
  assert.equal(safeName(''), 'Untitled');
  assert.equal(safeName('x'.repeat(300)).length, 150);
});

test('albums named the way Audio Central names them are recognised', () => {
  assert.equal(followsNaming('Unknown Artist - Unknown Album', ['Unknown Artist - Unknown Album/01 Track 01.flac']), true);
  assert.equal(followsNaming('Band - Album (2001)', ['Band - Album (2001)/1-01 Intro.mp3']), true);
  assert.equal(followsNaming('Baroness - Blue Record [MP3]', ['Baroness - Blue Record [MP3]/Disc 1/Bullhead.mp3']), false);
  assert.equal(followsNaming('My Rips', ['My Rips/01 Song.mp3']), false);
});

test('a plan names the folder "Artist - Album (Year)" and songs "01 Title"', () => {
  const plan = planNames({
    folder: 'Unknown Artist - Unknown Album', albumArtist: 'The Locals', album: 'Live: Basement', year: 2019,
    tracks: [song('Unknown Artist - Unknown Album/01 Track 01.flac', 'Opener', 1), song('Unknown Artist - Unknown Album/02 Track 02.flac', 'Closer?', 2)],
  });
  assert.equal(plan.folder, 'The Locals - Live_ Basement (2019)');
  assert.deepEqual(plan.files.map(f => f.to), [
    'The Locals - Live_ Basement (2019)/01 Opener.flac',
    'The Locals - Live_ Basement (2019)/02 Closer_.flac',
  ]);
});

test('several discs: "1-01 Title", or songs stay in their Disc folders', () => {
  const flat = planNames({
    folder: 'A - B', albumArtist: 'A', album: 'B',
    tracks: [song('A - B/x.mp3', 'One', 1, 1), song('A - B/y.mp3', 'Two', 1, 2)],
  });
  assert.deepEqual(flat.files.map(f => f.to), ['A - B/1-01 One.mp3', 'A - B/2-01 Two.mp3']);
  const folders = planNames({
    folder: 'A - B', albumArtist: 'A', album: 'B',
    tracks: [song('A - B/Disc 1/x.mp3', 'One', 1, 1), song('A - B/Disc 2/y.mp3', 'Two', 1, 2)],
  });
  assert.deepEqual(folders.files.map(f => f.to), ['A - B/Disc 1/01 One.mp3', 'A - B/Disc 2/01 Two.mp3']);
});

test('two songs never get the same name, and a shared folder keeps its name', () => {
  const plan = planNames({
    folder: 'Mixes', albumArtist: 'Various', album: 'Mix', keepFolder: true,
    tracks: [song('Mixes/a.mp3', 'Same', 1), song('Mixes/b.mp3', 'Same', 1)],
  });
  assert.equal(plan.folder, 'Mixes');
  assert.deepEqual(plan.files.map(f => f.to), ['Mixes/01 Same.mp3', 'Mixes/01 Same (2).mp3']);
});

function album(root, folder, names) {
  fs.mkdirSync(path.join(root, folder), { recursive: true });
  for (const [name, text] of Object.entries(names)) fs.writeFileSync(path.join(root, folder, name), text);
}
const listing = dir => fs.readdirSync(dir).sort();

test('renaming moves the songs and folder; swapping two names works', async () => {
  const root = tempDir();
  album(root, 'Old - Name', { '01 A.mp3': 'song A', '02 B.mp3': 'song B' });
  const plan = planNames({
    folder: 'Old - Name', albumArtist: 'New', album: 'Name', year: 2020,
    // the two songs swap numbers
    tracks: [song('Old - Name/01 A.mp3', 'A', 2), song('Old - Name/02 B.mp3', 'B', 1)],
  });
  const result = await renameAlbum(root, plan);
  assert.equal(result.folder, 'New - Name (2020)');
  assert.deepEqual(listing(root), ['New - Name (2020)']);
  assert.deepEqual(listing(path.join(root, 'New - Name (2020)')), ['01 B.mp3', '02 A.mp3']);
  assert.equal(fs.readFileSync(path.join(root, 'New - Name (2020)', '02 A.mp3'), 'utf8'), 'song A');
  assert.deepEqual(result.moved, [
    { from: 'Old - Name/01 A.mp3', to: 'New - Name (2020)/02 A.mp3' },
    { from: 'Old - Name/02 B.mp3', to: 'New - Name (2020)/01 B.mp3' },
  ]);
});

test('a clash stops the rename before anything moves', async () => {
  const root = tempDir();
  album(root, 'A - B', { 'x.mp3': 'x', '01 Song.mp3': 'someone else\'s file' });
  const plan = planNames({ folder: 'A - B', albumArtist: 'A', album: 'B', tracks: [song('A - B/x.mp3', 'Song', 1)] });
  await assert.rejects(renameAlbum(root, plan), /already exists/);
  assert.deepEqual(listing(path.join(root, 'A - B')), ['01 Song.mp3', 'x.mp3']);

  album(root, 'C - D', { 'y.mp3': 'y' });
  fs.mkdirSync(path.join(root, 'New - D'));
  const plan2 = planNames({ folder: 'C - D', albumArtist: 'New', album: 'D', tracks: [song('C - D/y.mp3', 'Y', 1)] });
  await assert.rejects(renameAlbum(root, plan2), /folder named/);
  assert.deepEqual(listing(path.join(root, 'C - D')), ['y.mp3']);
});

test('only the capitals of the folder change', async () => {
  const root = tempDir();
  album(root, 'band - album', { '01 S.mp3': 's' });
  const plan = planNames({ folder: 'band - album', albumArtist: 'Band', album: 'Album', tracks: [song('band - album/01 S.mp3', 'S', 1)] });
  const result = await renameAlbum(root, plan);
  assert.equal(result.folder, 'Band - Album');
  assert.deepEqual(listing(root), ['Band - Album']);
});

test('playlists follow renamed songs', async () => {
  const lists = new Playlists(tempDir());
  const p = await lists.create('Mix', [{ path: 'Old\\01 A.mp3', title: 'A', artist: 'X', album: 'Old' }, { path: 'Other\\x.mp3', title: 'x' }]);
  const changed = await lists.renamePaths(new Map([['Old\\01 A.mp3', { path: 'New\\01 A.mp3', title: 'A!', artist: 'X', album: 'New' }]]));
  assert.equal(changed, 1);
  const [saved] = await lists.list();
  assert.equal(saved.id, p.id);
  assert.deepEqual(saved.tracks.map(t => [t.path, t.title, t.album]), [['New\\01 A.mp3', 'A!', 'New'], ['Other\\x.mp3', 'x', '']]);
});

test('a cover record follows its renamed folder', async () => {
  const music = tempDir();
  fs.mkdirSync(path.join(music, 'Old'));
  const art = new CoverArt({ musicDir: music, cacheDir: tempDir() });
  await art.setCover('Old', { none: true });
  fs.renameSync(path.join(music, 'Old'), path.join(music, 'New'));
  art.moveFolder('Old', 'New');
  assert.deepEqual(art.describe('New'), { none: true, source: null, id: null });
  assert.equal(art.describe('Old').none, false);
});
