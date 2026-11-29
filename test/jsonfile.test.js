// Saving Audio Central's JSON files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { oneAtATime, writeJson } from '../jsonfile.js';
import { tempDir } from './helpers.js';

test('JSON is written whole, into folders made as needed, with no temporary file left', async () => {
  const dir = tempDir();
  const file = path.join(dir, 'new', 'folder', 'thing.json');
  await writeJson(file, { a: 1, b: [2, 3] });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 1, b: [2, 3] });
  assert.match(fs.readFileSync(file, 'utf8'), /\n {2}"a": 1/);   // indented
  await writeJson(file, { a: 2 }, { indent: false });
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":2}');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['thing.json']);
});

test('work runs one piece at a time, in order, and a failure stops only itself', async () => {
  const inTurn = oneAtATime();
  const order = [];
  const slow = (name, ms) => () => new Promise(r => setTimeout(() => { order.push(name); r(name); }, ms));
  const first = inTurn(slow('first', 30));
  const failing = inTurn(() => { throw new Error('nope'); });
  const last = inTurn(slow('last', 1));
  assert.equal(await first, 'first');
  await assert.rejects(failing, /nope/);
  assert.equal(await last, 'last');
  assert.deepEqual(order, ['first', 'last']);
});
