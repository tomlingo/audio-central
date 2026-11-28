// The household's favourites and play history (Home).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Activity } from '../activity.js';
import { tempDir } from './helpers.js';

test('favourites are saved newest first, and can be removed', async () => {
  const dir = tempDir();
  const a = new Activity(dir);
  await a.setFavourite('album:Band - One', true);
  await a.setFavourite('playlist:0123456789ab', true);
  await a.setFavourite('album:Band - One', true);   // again: moves to the front, no duplicate
  assert.deepEqual(a.state().favourites, ['album:Band - One', 'playlist:0123456789ab']);
  await a.setFavourite('album:Band - One', false);
  assert.deepEqual(new Activity(dir).state().favourites, ['playlist:0123456789ab']);   // read back from the file
});

test('plays are counted with the time of the latest', async () => {
  const a = new Activity(tempDir());
  await a.played('album:Band - One', 1000);
  await a.played('album:Band - One', 5000);
  assert.deepEqual(a.state().played['album:Band - One'], { at: 5000, count: 2 });
});

test('only albums and playlists can be starred or played', async () => {
  const a = new Activity(tempDir());
  await assert.rejects(a.setFavourite('song:x', true), err => err.status === 400);
  await assert.rejects(a.played(''), err => err.status === 400);
  await assert.rejects(a.played({ key: 'album:x' }), err => err.status === 400);
});

test('a renamed album folder keeps its star and history; a deleted playlist is forgotten', async () => {
  const a = new Activity(tempDir());
  await a.setFavourite('album:Old', true);
  await a.played('album:Old', 10);
  await a.setFavourite('playlist:aaaaaaaaaaaa', true);
  await a.moveAlbum('Old', 'New');
  await a.forget('playlist:aaaaaaaaaaaa');
  assert.deepEqual(a.state(), { favourites: ['album:New'], played: { 'album:New': { at: 10, count: 1 } } });
});

test('a damaged file starts empty rather than failing', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'activity.json'), '{ not json');
  assert.deepEqual(new Activity(dir).state(), { favourites: [], played: {} });
});
