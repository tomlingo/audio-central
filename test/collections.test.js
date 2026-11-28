// The household's own groups of albums.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Collections } from '../collections.js';
import { tempDir } from './helpers.js';

test('collections are made, filled and read back, sorted by name', async () => {
  const dir = tempDir();
  const c = new Collections(dir);
  const road = await c.create('Road trip', ['Band - One']);
  const sunday = await c.create('  Sunday   morning ');
  assert.equal(sunday.name, 'Sunday morning');
  await c.setAlbum(sunday.id, 'Band - Two', true);
  await c.setAlbum(sunday.id, 'Band - Two', true);   // again: no duplicate
  await c.setAlbum(road.id, 'Band - Two', true);     // an album can be in several
  const back = new Collections(dir).all();           // read back from the file
  assert.deepEqual(back.map(x => [x.name, x.albums]), [
    ['Road trip', ['Band - One', 'Band - Two']],
    ['Sunday morning', ['Band - Two']],
  ]);
});

test('albums come out, and collections are renamed and deleted', async () => {
  const c = new Collections(tempDir());
  const x = await c.create('Kids', ['A', 'B']);
  await c.setAlbum(x.id, 'A', false);
  await c.rename(x.id, 'Children');
  assert.deepEqual(c.all().map(y => [y.name, y.albums]), [['Children', ['B']]]);
  await c.remove(x.id);
  assert.deepEqual(c.all(), []);
  await assert.rejects(c.remove(x.id), err => err.status === 404);
});

test('names must be given and different', async () => {
  const c = new Collections(tempDir());
  await assert.rejects(c.create('   '), err => err.status === 400);
  await c.create('Christmas');
  await assert.rejects(c.create('christmas'), err => err.status === 400);
  const other = await c.create('Summer');
  await assert.rejects(c.rename(other.id, 'CHRISTMAS'), err => err.status === 400);
});

test('only album folders inside the library can be added', async () => {
  const c = new Collections(tempDir());
  const x = await c.create('Odd');
  await assert.rejects(c.setAlbum(x.id, '../outside', true), err => err.status === 400);
  await assert.rejects(c.setAlbum(x.id, 'C:\\Windows', true), err => err.status === 400);
  await assert.rejects(c.setAlbum(x.id, '', true), err => err.status === 400);
});

test('a renamed album folder stays in its collections', async () => {
  const c = new Collections(tempDir());
  const a = await c.create('One', ['Old - Name', 'Other']);
  const b = await c.create('Two', ['Old - Name', 'New - Name']);
  assert.equal(await c.moveAlbum('Old - Name', 'New - Name'), true);
  const byName = Object.fromEntries(c.all().map(x => [x.name, x.albums]));
  assert.deepEqual(byName.One, ['New - Name', 'Other']);
  assert.deepEqual(byName.Two, ['New - Name']);   // not twice
  assert.equal(await c.moveAlbum('Nowhere', 'Else'), false);
  assert.ok(a && b);
});
