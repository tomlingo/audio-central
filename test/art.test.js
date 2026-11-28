// Album covers: matching albums on MusicBrainz, and changing a cover without ever
// losing an image that Audio Central didn't put there itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CoverArt, cleanAlbumTitle, matchingReleaseGroups, normalizeName } from '../art.js';
import { tempDir } from './helpers.js';

const group = (id, title, artist, extra = {}) => ({
  id, title, 'artist-credit': [{ name: artist }], 'primary-type': 'Album', ...extra,
});

test('names match despite case, accents, punctuation, "&" and a leading "The"', () => {
  assert.equal(normalizeName('The Beatles'), normalizeName('beatles'));
  assert.equal(normalizeName('Beyoncé & Jay-Z'), normalizeName('Beyonce and Jay Z'));
  assert.notEqual(normalizeName('Vol 4'), normalizeName('Vol 5'));
});

test('edition and format notes are left out of album titles', () => {
  assert.equal(cleanAlbumTitle('Blue Record (Deluxe Version) (2009) [MP3]'), 'Blue Record');
  assert.equal(cleanAlbumTitle('Help! (Remastered 2009)'), 'Help!');
  assert.equal(cleanAlbumTitle('Mordechai [FLAC 24-bit]'), 'Mordechai');
  assert.equal(cleanAlbumTitle('111 (Live)'), '111 (Live)');   // part of the name, kept
});

test('only an album whose title and artist both match counts', () => {
  const groups = [
    group('a', 'Vol. 4', 'Black Sabbath Tribute Band'),   // wrong artist
    group('b', 'Volume 4', 'Black Sabbath'),              // different title
    group('c', 'Vol. 4', 'Black Sabbath'),
  ];
  assert.deepEqual(matchingReleaseGroups(groups, { artist: 'Black Sabbath', album: 'Vol 4 (2016)' }).map(g => g.id), ['c']);
  assert.deepEqual(matchingReleaseGroups(groups, { artist: 'Someone Else', album: 'Vol 4' }), []);
});

test('albums come before singles, studio before live, then the closest year', () => {
  const groups = [
    group('single', 'Psychic', 'Darkside', { 'primary-type': 'Single' }),
    group('live', 'Psychic', 'Darkside', { 'secondary-types': ['Live'] }),
    group('old', 'Psychic', 'Darkside', { 'first-release-date': '1999' }),
    group('right', 'Psychic', 'Darkside', { 'first-release-date': '2013-10-04' }),
  ];
  assert.deepEqual(
    matchingReleaseGroups(groups, { artist: 'DARKSIDE', album: 'Psychic', year: 2013 }).map(g => g.id),
    ['right', 'old', 'live', 'single'],
  );
});

function setup() {
  const music = tempDir();
  const cache = tempDir();
  const album = path.join(music, 'Artist - Album');
  fs.mkdirSync(album);
  return { music, cache, album, art: new CoverArt({ musicDir: music, cacheDir: cache }) };
}
const jpeg = text => Buffer.from(`\xff\xd8 ${text}`, 'latin1');

test('a chosen image file becomes cover.jpg, and an existing cover is moved to the backups', async () => {
  const { cache, album, art } = setup();
  fs.writeFileSync(path.join(album, 'cover.jpg'), 'the old cover');   // not saved by Audio Central
  fs.writeFileSync(path.join(album, 'back.jpg'), 'the back');

  await art.setCover('Artist - Album', { data: jpeg('new'), type: 'image/jpeg' });
  assert.equal(fs.readFileSync(path.join(album, 'cover.jpg'), 'latin1'), jpeg('new').toString('latin1'));
  assert.ok(fs.existsSync(path.join(album, 'back.jpg')));            // other images are left alone
  const backups = fs.readdirSync(path.join(cache, 'replaced-covers'));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(cache, 'replaced-covers', backups[0]), 'utf8'), 'the old cover');
  assert.ok(art.version('Artist - Album'));
  assert.deepEqual((await art.get({ folder: 'Artist - Album' })), { file: path.join(album, 'cover.jpg') });
});

test('a cover Audio Central saved is simply replaced, with no backup', async () => {
  const { cache, album, art } = setup();
  await art.setCover('Artist - Album', { data: jpeg('first'), type: 'image/jpeg' });
  await art.setCover('Artist - Album', { data: Buffer.from('\x89PNG second', 'latin1'), type: 'image/png' });
  assert.deepEqual(fs.readdirSync(album), ['cover.png']);
  assert.equal(fs.existsSync(path.join(cache, 'replaced-covers')), false);
});

test('"No cover" removes only a cover Audio Central saved, and shows none', async () => {
  const mine = setup();
  await mine.art.setCover('Artist - Album', { data: jpeg('x'), type: 'image/jpeg' });
  await mine.art.setCover('Artist - Album', { none: true });
  assert.deepEqual(fs.readdirSync(mine.album), []);
  assert.equal(await mine.art.get({ folder: 'Artist - Album' }), null);

  const theirs = setup();
  fs.writeFileSync(path.join(theirs.album, 'cover.jpg'), 'keep me');
  await theirs.art.setCover('Artist - Album', { none: true });
  assert.equal(fs.readFileSync(path.join(theirs.album, 'cover.jpg'), 'utf8'), 'keep me');
  assert.equal(await theirs.art.get({ folder: 'Artist - Album' }), null);
});

test('only JPEG, PNG and WebP images, and only albums in the music folder', async () => {
  const { art } = setup();
  await assert.rejects(art.setCover('Artist - Album', { data: Buffer.from('<svg/>'), type: 'image/svg+xml' }), err => err.status === 400);
  await assert.rejects(art.setCover('Artist - Album', { id: 'not-an-id' }), err => err.status === 400);
  await assert.rejects(art.setCover('../outside', { none: true }), err => err.status === 404);
});
