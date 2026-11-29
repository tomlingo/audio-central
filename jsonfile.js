// Saving Audio Central's own JSON files (settings, playlists, collections, favourites
// and plays, the library index).

import fsp from 'node:fs/promises';
import path from 'node:path';

// Writes to a temporary file next to it, then renames that over the old one, so a
// crash never leaves half a file. Indented to be readable, unless `indent: false`
// (the library index, which is big and only Audio Central reads).
export async function writeJson(file, data, { indent = true } = {}) {
  const temp = `${file}.tmp`;
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(temp, JSON.stringify(data, null, indent ? 2 : undefined));
  await fsp.rename(temp, file);
}

// Runs work one piece at a time, in the order asked, so two saves (or two changes
// that read, change and save) can't interleave. A failure is passed back to its
// caller and doesn't stop the next one.
export function oneAtATime() {
  let queue = Promise.resolve();
  return work => {
    const run = queue.then(work);
    queue = run.catch(() => {});
    return run;
  };
}
