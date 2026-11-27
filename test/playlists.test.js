// Playlists: names, songs, duplicates, unsafe paths, and saving.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Playlists, moveOldPlaylists } from '../playlists.js';
import { tempDir } from './helpers.js';

const song = (p, title = p) => ({ path: p, title, artist: 'Artist', album: 'Album' });

test('a playlist is created with a tidy name and saved as a file', async () => {
  const dir = tempDir();
  const lists = new Playlists(dir);
  const p = await lists.create('  Road   Trip  ', [song('A/1.mp3')]);
  assert.match(p.id, /^[0-9a-f]{12}$/);
  assert.equal(p.name, 'Road Trip');
  assert.equal(p.tracks.length, 1);
  assert.deepEqual(fs.readdirSync(dir), [`${p.id}.json`]);   // no temporary file left behind
});

test('a playlist needs a name', async () => {
  const lists = new Playlists(tempDir());
  await assert.rejects(lists.create('   '), err => err.status === 400);
});

test('songs with unsafe paths are dropped', async () => {
  const lists = new Playlists(tempDir());
  const p = await lists.create('Safe', [song('../outside.mp3'), song('C:/Windows/win.ini'), song('/etc/passwd'), song('A/ok.mp3')]);
  assert.deepEqual(p.tracks.map(t => t.path), ['A/ok.mp3']);
});

test('adding songs skips ones already there and says which were added', async () => {
  const lists = new Playlists(tempDir());
  const p = await lists.create('Mix', [song('A/1.mp3')]);
  const result = await lists.addTracks(p.id, [song('A/1.mp3'), song('A/2.mp3'), song('A/2.mp3'), song('A/3.mp3')]);
  assert.equal(result.added, 2);
  assert.deepEqual(result.addedPaths, ['A/2.mp3', 'A/3.mp3']);
  assert.deepEqual(result.playlist.tracks.map(t => t.path), ['A/1.mp3', 'A/2.mp3', 'A/3.mp3']);
});

test('songs added at the same moment are all kept', async () => {
  const lists = new Playlists(tempDir());
  const p = await lists.create('Busy');
  await Promise.all([1, 2, 3, 4, 5].map(n => lists.addTracks(p.id, [song(`A/${n}.mp3`)])));
  const [saved] = await lists.list();
  assert.equal(saved.tracks.length, 5);
});

test('renaming, replacing songs, listing in name order and deleting', async () => {
  const lists = new Playlists(tempDir());
  const b = await lists.create('beta');
  const a = await lists.create('Alpha', [song('A/1.mp3'), song('A/2.mp3')]);
  await lists.update(b.id, { name: 'Gamma' });
  await lists.update(a.id, { tracks: [song('A/2.mp3')] });
  const all = await lists.list();
  assert.deepEqual(all.map(p => p.name), ['Alpha', 'Gamma']);
  assert.deepEqual(all[0].tracks.map(t => t.path), ['A/2.mp3']);
  await lists.remove(b.id);
  assert.deepEqual((await lists.list()).map(p => p.name), ['Alpha']);
});

test('unknown or malformed ids are "not found"', async () => {
  const lists = new Playlists(tempDir());
  await assert.rejects(lists.update('0123456789ab', { name: 'x' }), err => err.status === 404);
  await assert.rejects(lists.update('../../settings', { name: 'x' }), err => err.status === 404);
});

test('a damaged playlist file does not hide the others', async () => {
  const dir = tempDir();
  const lists = new Playlists(dir);
  await lists.create('Good');
  fs.writeFileSync(`${dir}/ffffffffffff.json`, '{ not json');
  assert.deepEqual((await lists.list()).map(p => p.name), ['Good']);
});

test('playlists in the old cache folder are moved to the new one', async () => {
  const cache = tempDir();
  const old = path.join(cache, 'playlist');
  const data = path.join(tempDir(), 'playlists');
  const lists = new Playlists(old);
  const a = await lists.create('Metal', [song('A/1.mp3')]);
  const b = await lists.create('Old');

  assert.equal(moveOldPlaylists(old, data), 2);
  assert.equal(fs.existsSync(old), false);                   // the emptied folder is removed
  const moved = await new Playlists(data).list();
  assert.deepEqual(moved.map(p => p.name), ['Metal', 'Old']);
  assert.deepEqual(moved[0].tracks.map(t => t.path), ['A/1.mp3']);
  assert.ok(moved.some(p => p.id === a.id) && moved.some(p => p.id === b.id));
});

test('moving never overwrites a playlist already in the new folder', async () => {
  const old = path.join(tempDir(), 'playlist');
  const data = path.join(tempDir(), 'playlists');
  fs.mkdirSync(old, { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(old, 'aaaaaaaaaaaa.json'), '{"old":true}');
  fs.writeFileSync(path.join(data, 'aaaaaaaaaaaa.json'), '{"new":true}');
  fs.writeFileSync(path.join(old, 'notes.txt'), 'not a playlist');

  assert.equal(moveOldPlaylists(old, data), 0);
  assert.equal(fs.readFileSync(path.join(data, 'aaaaaaaaaaaa.json'), 'utf8'), '{"new":true}');
  // the old copy and the unrelated file stay put, so nothing is lost
  assert.deepEqual(fs.readdirSync(old).sort(), ['aaaaaaaaaaaa.json', 'notes.txt']);
});

test('with no old folder, there is nothing to move', () => {
  assert.equal(moveOldPlaylists(path.join(tempDir(), 'missing'), path.join(tempDir(), 'playlists')), 0);
});
