// Backups: what one holds, the daily copies, and restoring (which saves how things
// were first).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Backups, checkBackup } from '../backup.js';
import { Playlists } from '../playlists.js';
import { Collections } from '../collections.js';
import { Activity } from '../activity.js';
import { Settings } from '../settings.js';
import { tempDir } from './helpers.js';

// A household's data, in a throwaway folder, and its backups. `clock` sets "now".
function setup() {
  const data = tempDir();
  const clock = { now: new Date(2026, 10, 29, 9, 30, 0) };
  const stores = {
    playlists: new Playlists(path.join(data, 'playlists')),
    collections: new Collections(data),
    activity: new Activity(data),
    settings: new Settings(path.join(data, 'settings.json')),
  };
  const backups = new Backups({ dir: path.join(data, 'backups'), ...stores, now: () => clock.now });
  return { data, clock, backups, ...stores };
}

const song = p => ({ path: p, title: p, artist: 'Band', album: 'Album' });

test('a backup holds the playlists, collections, favourites, plays and CD options', async () => {
  const s = setup();
  const list = await s.playlists.create('Metal', [song('A\\1.mp3')]);
  await s.collections.create('Road trip', ['Band - One']);
  await s.activity.setFavourite(`playlist:${list.id}`, true);
  await s.activity.played('album:Band - One', 1000);
  await s.settings.set('cdFormat', 'flac');
  await s.settings.set('musicDir', 'M:\\Music');

  const b = await s.backups.snapshot();
  assert.equal(b.app, 'Audio Central');
  assert.equal(b.format, 1);
  assert.deepEqual(b.playlists.map(p => [p.id, p.name, p.tracks.length]), [[list.id, 'Metal', 1]]);
  assert.deepEqual(b.collections.map(c => [c.name, c.albums]), [['Road trip', ['Band - One']]]);
  assert.deepEqual(b.activity, { favourites: [`playlist:${list.id}`], played: { 'album:Band - One': { at: 1000, count: 1 } } });
  assert.deepEqual(b.settings, { cdFormat: 'flac' });   // the music folder belongs to the computer
  assert.equal(s.backups.downloadName(), 'audio-central-2026-11-29.json');
});

test('one backup a day is kept, and only the last 14', async () => {
  const s = setup();
  assert.equal(await s.backups.saveDaily(), 'audio-central-2026-11-29.json');
  assert.equal(await s.backups.saveDaily(), null);   // already made today
  for (let day = 1; day <= 20; day++) {
    s.clock.now = new Date(2026, 11, day, 9, 0, 0);
    await s.backups.saveDaily();
  }
  const names = fs.readdirSync(s.backups.dir).sort();
  assert.equal(names.length, 14);
  assert.equal(names[0], 'audio-central-2026-12-07.json');
  assert.equal(names.at(-1), 'audio-central-2026-12-20.json');
});

test('restoring brings everything back as it was, and saves how things were first', async () => {
  const s = setup();
  const metal = await s.playlists.create('Metal', [song('A\\1.mp3'), song('A\\2.mp3')]);
  await s.collections.create('Road trip', ['Band - One']);
  await s.activity.setFavourite('album:Band - One', true);
  await s.activity.played('album:Band - One', 1000);
  const backup = await s.backups.snapshot();

  // Then things change: a playlist goes, another appears, the rest is cleared.
  await s.playlists.remove(metal.id);
  await s.playlists.create('New one');
  await s.collections.remove(s.collections.all()[0].id);
  await s.activity.setFavourite('album:Band - One', false);

  s.clock.now = new Date(2026, 10, 29, 14, 5, 9);
  const result = await s.backups.restore(backup);
  assert.deepEqual(result, { playlists: 1, collections: 1, favourites: 1, played: 1, savedBefore: 'audio-central-2026-11-29-140509-before-restore.json' });

  const lists = await s.playlists.list();
  assert.deepEqual(lists.map(p => [p.id, p.name, p.tracks.length, p.created]), [[metal.id, 'Metal', 2, metal.created]]);
  assert.deepEqual(s.collections.all().map(c => [c.name, c.albums]), [['Road trip', ['Band - One']]]);
  assert.deepEqual(s.activity.state(), backup.activity);
  // Read back from the files, as after a restart.
  assert.deepEqual(new Collections(s.data).all().map(c => c.name), ['Road trip']);
  assert.deepEqual(new Activity(s.data).state(), backup.activity);

  // The backup saved before the restore can undo it.
  const before = await s.backups.read(result.savedBefore);
  assert.deepEqual(before.playlists.map(p => p.name), ['New one']);
  const kept = await s.backups.list();
  assert.deepEqual(kept.map(b => [b.name, b.beforeRestore]), [[result.savedBefore, true]]);
});

test('a damaged or foreign file is refused and nothing changes', async () => {
  const s = setup();
  await s.playlists.create('Keep me');
  for (const bad of [null, {}, { app: 'Something else' }, { app: 'Audio Central', format: 2, playlists: [], collections: [], activity: {} },
    { app: 'Audio Central', format: 1, playlists: [] }]) {
    await assert.rejects(s.backups.restore(bad), err => err.status === 400);
  }
  assert.deepEqual((await s.playlists.list()).map(p => p.name), ['Keep me']);
  assert.equal(fs.readdirSync(s.backups.dir).length, 0);   // nothing was saved either
  assert.throws(() => checkBackup('text'), /isn't an Audio Central backup/);
});

test('only backups kept here can be read by name', async () => {
  const s = setup();
  await assert.rejects(s.backups.read('../settings.json'), err => err.status === 404);
  await assert.rejects(s.backups.read('audio-central-2020-01-01.json'), err => err.status === 404);
  fs.writeFileSync(path.join(s.backups.dir, 'audio-central-2020-01-02.json'), '{ broken');
  await assert.rejects(s.backups.read('audio-central-2020-01-02.json'), /damaged/);
});

test('what a backup holds is tidied as it comes back in', async () => {
  const s = setup();
  const result = await s.backups.restore({
    app: 'Audio Central', format: 1,
    playlists: [
      { id: 'not-an-id', name: '  Odd   one ', tracks: [song('A\\ok.mp3'), song('..\\outside.mp3')] },
      { id: '0123456789ab', name: '' },   // no name: skipped
    ],
    collections: [{ id: 'aaaaaaaaaaaa', name: 'Good', albums: ['X', 'X', 3] }, { name: 'No id' }],
    activity: { favourites: ['album:X', 'song:no', 'album:X'], played: { 'album:X': { at: 5, count: 2 }, 'album:Y': { at: 'soon' } } },
  });
  assert.equal(result.playlists, 1);
  const [p] = await s.playlists.list();
  assert.match(p.id, /^[0-9a-f]{12}$/);
  assert.deepEqual([p.name, p.tracks.map(t => t.path)], ['Odd one', ['A\\ok.mp3']]);
  assert.deepEqual(s.collections.all().map(c => [c.name, c.albums]), [['Good', ['X']]]);
  assert.deepEqual(s.activity.state(), { favourites: ['album:X'], played: { 'album:X': { at: 5, count: 2 } } });
});
