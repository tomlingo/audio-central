// Settings are saved safely, and only the host computer counts as the host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Settings, isFromHost } from '../settings.js';
import { tempDir } from './helpers.js';

test('settings are saved, with no temporary file left behind, and read back', async () => {
  const dir = tempDir();
  const file = path.join(dir, 'settings.json');
  const s = new Settings(file);
  await s.set('musicDir', 'D:/Music');
  await s.set('cdFormat', 'flac');
  assert.deepEqual(fs.readdirSync(dir), ['settings.json']);
  const again = new Settings(file);
  assert.equal(again.get('musicDir'), 'D:/Music');
  assert.equal(again.get('cdFormat'), 'flac');
});

test('a damaged or missing settings file starts empty', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'settings.json'), '{ broken');
  assert.equal(new Settings(path.join(dir, 'settings.json')).get('musicDir'), undefined);
  assert.equal(new Settings(path.join(dir, 'missing.json')).get('musicDir'), undefined);
});

test('only requests from this computer count as the host', () => {
  const from = ip => isFromHost({ socket: { remoteAddress: ip } });
  assert.equal(from('127.0.0.1'), true);
  assert.equal(from('::1'), true);
  assert.equal(from('::ffff:127.0.0.1'), true);
  assert.equal(from('192.168.1.40'), false);
  assert.equal(from('::ffff:192.168.1.40'), false);
  assert.equal(from(undefined), false);
});
