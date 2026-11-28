// The conversion cache: file paths stay inside the music folder, cached copies follow
// changes to the original, and clearing only removes converted songs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Transcoder } from '../transcode.js';
import { tempDir } from './helpers.js';

function setup(options = {}) {
  const music = tempDir();
  const cache = tempDir();
  fs.mkdirSync(path.join(music, 'Album'));
  fs.writeFileSync(path.join(music, 'Album', 'song.m4a'), 'pretend audio');
  return { music, cache, t: new Transcoder({ musicDir: music, cacheDir: cache, ffmpegPath: null, ...options }) };
}

test('songs outside the music folder are refused', () => {
  const { music, t } = setup();
  assert.equal(t.sourcePath('../secret.txt'), null);
  assert.equal(t.sourcePath('Album/../../secret.txt'), null);
  assert.equal(t.sourcePath('Album/song.m4a'), path.join(music, 'Album', 'song.m4a'));
});

test('the cached copy is named from the song, and changes when the song changes', async () => {
  const { music, t } = setup();
  const first = await t.cachePath('Album/song.m4a');
  assert.equal(await t.cachePath('Album/song.m4a'), first);
  assert.match(path.basename(first), /^[0-9a-f]{40}\.m4a$/);
  fs.writeFileSync(path.join(music, 'Album', 'song.m4a'), 'a different, longer recording');
  assert.notEqual(await t.cachePath('Album/song.m4a'), first);
});

test('clearing removes converted songs only', async () => {
  const { cache, t } = setup();
  const converted = ['a'.repeat(40), 'b'.repeat(40)].map(n => path.join(cache, `${n}.m4a`));
  for (const f of converted) fs.writeFileSync(f, 'x'.repeat(10));
  fs.writeFileSync(path.join(cache, 'art-lookups.json'), '{}');
  fs.writeFileSync(path.join(cache, 'library-index.json'), '{}');
  fs.writeFileSync(path.join(cache, 'notes.m4a'), 'not ours');
  fs.mkdirSync(path.join(cache, 'playlist'));
  fs.writeFileSync(path.join(cache, 'playlist', '0123456789ab.json'), '{}');

  assert.deepEqual(await t.summary(), { songs: 2, bytes: 20 });
  const result = await t.clear();
  assert.equal(result.removed, 2);
  assert.equal(result.bytes, 20);
  assert.deepEqual(fs.readdirSync(cache).sort(), ['art-lookups.json', 'library-index.json', 'notes.m4a', 'playlist']);
  assert.ok(fs.existsSync(path.join(cache, 'playlist', '0123456789ab.json')));
});

test('half-written and old FLAC copies are cleared at start-up', () => {
  const music = tempDir();
  const cache = tempDir();
  fs.writeFileSync(path.join(cache, `${'c'.repeat(40)}.m4a.part`), '');
  fs.writeFileSync(path.join(cache, `${'d'.repeat(40)}.flac`), '');
  fs.writeFileSync(path.join(cache, `${'e'.repeat(40)}.m4a`), '');
  new Transcoder({ musicDir: music, cacheDir: cache, ffmpegPath: null });
  assert.deepEqual(fs.readdirSync(cache), [`${'e'.repeat(40)}.m4a`]);
});

test('pages are told when a conversion starts and when it fails', async () => {
  const events = [];
  const { t } = setup({ onStatus: (songPath, status) => events.push([songPath, status]) });
  await assert.rejects(t.ensure('Album/song.m4a'), /ffmpeg is not installed/);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(events, [
    [path.join('Album', 'song.m4a'), 'converting'],
    [path.join('Album', 'song.m4a'), 'needed'],
  ]);
  assert.equal(await t.status('Album/song.m4a'), 'needed');
});

test('the ffmpeg installed with Audio Central comes before the one on PATH', async () => {
  const { findFfmpeg } = await import('../transcode.js');
  const app = tempDir();
  fs.mkdirSync(path.join(app, 'ffmpeg'));
  const exe = path.join(app, 'ffmpeg', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  fs.writeFileSync(exe, '');
  assert.equal(findFfmpeg({ appDir: app, env: {} }), exe);
  // FFMPEG_PATH still wins.
  assert.equal(findFfmpeg({ appDir: app, env: { FFMPEG_PATH: 'X:\ffmpeg.exe' } }), 'X:\ffmpeg.exe');
});
