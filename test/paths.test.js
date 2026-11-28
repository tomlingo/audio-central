import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { appPaths, defaultMusicDir, moveOldFiles } from '../paths.js';
import { tempDir } from './helpers.js';

test('Windows keeps everything in the local app data folder', () => {
  const p = appPaths({ env: { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, platform: 'win32', home: 'C:\\Users\\a' });
  const base = path.join('C:\\Users\\a\\AppData\\Local', 'Audio Central');
  assert.equal(p.dataDir, path.join(base, 'data'));
  assert.equal(p.cacheDir, path.join(base, 'cache'));
  assert.equal(p.settingsFile, path.join(base, 'settings.json'));
});

test('Linux follows the XDG folders, with the cache apart', () => {
  const p = appPaths({ env: {}, platform: 'linux', home: '/home/a' });
  assert.equal(p.dataDir, path.join('/home/a/.local/share', 'audio-central', 'data'));
  assert.equal(p.cacheDir, path.join('/home/a/.cache', 'audio-central', 'cache'));
});

test('AUDIO_CENTRAL_HOME and the single overrides win', () => {
  const p = appPaths({ env: { AUDIO_CENTRAL_HOME: '/srv/ac', CACHE_DIR: '/tmp/c' }, platform: 'linux', home: '/home/a' });
  assert.equal(p.dataDir, path.join(path.resolve('/srv/ac'), 'data'));
  assert.equal(p.cacheDir, '/tmp/c');
  assert.equal(p.settingsFile, path.join(path.resolve('/srv/ac'), 'settings.json'));
});

test('the suggested music folder is the user\'s own', () => {
  assert.equal(defaultMusicDir({ home: '/home/a' }), path.join('/home/a', 'Music'));
});

test('files kept next to the program move to their new places once', () => {
  const app = tempDir();
  const home = tempDir();
  fs.writeFileSync(path.join(app, 'settings.json'), '{"musicDir":"M:\\\\"}');
  fs.mkdirSync(path.join(app, 'data', 'playlists'), { recursive: true });
  fs.writeFileSync(path.join(app, 'data', 'playlists', 'p.json'), '{}');
  fs.mkdirSync(path.join(app, 'cache'));
  fs.writeFileSync(path.join(app, 'cache', 'library-index.json'), '{}');
  const paths = appPaths({ env: { LOCALAPPDATA: home }, platform: 'win32' });

  const moved = moveOldFiles(app, paths);
  assert.equal(moved.length, 3);
  assert.equal(fs.readFileSync(paths.settingsFile, 'utf8'), '{"musicDir":"M:\\\\"}');
  assert.ok(fs.existsSync(path.join(paths.dataDir, 'playlists', 'p.json')));
  assert.ok(fs.existsSync(path.join(paths.cacheDir, 'library-index.json')));
  assert.ok(!fs.existsSync(path.join(app, 'data')));
  // Nothing left to move the second time.
  assert.deepEqual(moveOldFiles(app, paths), []);
});

test('never overwrites what is already in the new place', () => {
  const app = tempDir();
  const home = tempDir();
  const paths = appPaths({ env: { LOCALAPPDATA: home }, platform: 'win32' });
  fs.mkdirSync(paths.base, { recursive: true });
  fs.writeFileSync(paths.settingsFile, 'new');
  fs.writeFileSync(path.join(app, 'settings.json'), 'old');
  assert.deepEqual(moveOldFiles(app, paths), []);
  assert.equal(fs.readFileSync(paths.settingsFile, 'utf8'), 'new');
  assert.equal(fs.readFileSync(path.join(app, 'settings.json'), 'utf8'), 'old');
});

test('nothing moves into a place chosen on purpose', () => {
  const app = tempDir();
  const home = tempDir();
  fs.mkdirSync(path.join(app, 'data'));
  fs.writeFileSync(path.join(app, 'settings.json'), '{}');
  assert.deepEqual(moveOldFiles(app, appPaths({ env: { AUDIO_CENTRAL_HOME: home }, platform: 'win32' })), []);
  // Only the part pointed elsewhere stays put.
  const moved = moveOldFiles(app, appPaths({ env: { LOCALAPPDATA: home, DATA_DIR: path.join(home, 'test-data') }, platform: 'win32' }));
  assert.deepEqual(moved.map(([from]) => path.basename(from)), ['settings.json']);
  assert.ok(fs.existsSync(path.join(app, 'data')));
});
