import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Where Audio Central keeps its own files: never next to the program, which may be
// installed somewhere read-only (Program Files).
//
//   Windows: %LOCALAPPDATA%\Audio Central\  (settings.json, data\, cache\)
//   macOS:   ~/Library/Application Support/Audio Central/
//   Linux:   $XDG_DATA_HOME/audio-central/ (data, settings) and
//            $XDG_CACHE_HOME/audio-central/ (cache)
//
// AUDIO_CENTRAL_HOME puts everything in one folder instead, and DATA_DIR, CACHE_DIR
// and SETTINGS_FILE still override each part (the tests and test servers use them).
export function appPaths({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  let base;
  let cacheBase;
  if (env.AUDIO_CENTRAL_HOME) {
    base = cacheBase = path.resolve(env.AUDIO_CENTRAL_HOME);
  } else if (platform === 'win32') {
    base = cacheBase = path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Audio Central');
  } else if (platform === 'darwin') {
    base = path.join(home, 'Library', 'Application Support', 'Audio Central');
    cacheBase = path.join(home, 'Library', 'Caches', 'Audio Central');
  } else {
    base = path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'audio-central');
    cacheBase = path.join(env.XDG_CACHE_HOME || path.join(home, '.cache'), 'audio-central');
  }
  return {
    base,
    dataDir: env.DATA_DIR || path.join(base, 'data'),
    cacheDir: env.CACHE_DIR || path.join(cacheBase, 'cache'),
    settingsFile: env.SETTINGS_FILE || path.join(base, 'settings.json'),
    // Places chosen on purpose (a test server, a container): old files never move there.
    chosen: Boolean(env.AUDIO_CENTRAL_HOME),
    chosenParts: new Set([['DATA_DIR', 'dataDir'], ['CACHE_DIR', 'cacheDir'], ['SETTINGS_FILE', 'settingsFile']]
      .filter(([name]) => env[name]).map(([, part]) => part)),
  };
}

// The music folder to suggest before one is chosen: the user's own Music folder.
export function defaultMusicDir({ home = os.homedir() } = {}) {
  return path.join(home, 'Music');
}

// Versions up to 0.1.0 kept settings.json, data\ and cache\ next to the program.
// Moves them to their new places once, the first time a newer version starts. Only
// moves a part when its new place doesn't exist yet, so nothing is ever overwritten.
// Returns what was moved, as [from, to] pairs.
// Never moves anything into a place chosen with AUDIO_CENTRAL_HOME or the single
// overrides: a test server must not carry off the real playlists.
export function moveOldFiles(appDir, paths, { log = () => {} } = {}) {
  const moved = [];
  if (paths.chosen) return moved;
  const parts = [
    [path.join(appDir, 'settings.json'), 'settingsFile', { keep: true }],
    [path.join(appDir, 'data'), 'dataDir', { keep: true }],
    // Only rebuildable things: left behind if it can't simply be renamed across.
    [path.join(appDir, 'cache'), 'cacheDir', { keep: false }],
  ];
  for (const [from, part, { keep }] of parts) {
    const to = paths[part];
    if (paths.chosenParts?.has(part)) continue;
    if (path.resolve(from) === path.resolve(to) || !fs.existsSync(from) || fs.existsSync(to)) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try {
      fs.renameSync(from, to);
    } catch (err) {
      // Another drive (or something holding a file open): copy what matters instead.
      if (!keep) {
        log(`Left ${from} where it is (${err.code}); it will be rebuilt in ${to}`);
        continue;
      }
      fs.cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
      fs.rmSync(from, { recursive: true, force: true });
    }
    log(`Moved ${from} to ${to}`);
    moved.push([from, to]);
  }
  return moved;
}
