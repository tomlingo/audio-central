// Audio Central's version (from package.json), and how it introduces itself to
// MusicBrainz, which asks every client to name itself and its version.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
})();

export const USER_AGENT = `AudioCentral/${VERSION} (self-hosted music player; https://github.com/tomlingo/audio-central)`;
