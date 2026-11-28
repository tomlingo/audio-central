import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

// Settings changed from the web page, saved in the app data folder (see paths.js).
export class Settings {
  constructor(file) {
    this.file = file;
    try {
      this.values = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      this.values = {};
    }
  }

  get(key) {
    return this.values[key];
  }

  // Write a copy and swap it in, so a crash mid-save can't leave a broken file.
  async set(key, value) {
    this.values[key] = value;
    const temp = `${this.file}.tmp`;
    await fsp.mkdir(path.dirname(this.file), { recursive: true });
    await fsp.writeFile(temp, JSON.stringify(this.values, null, 2));
    await fsp.rename(temp, this.file);
  }
}

// Requests from the host computer itself. Only these may change settings or
// browse the host's folders.
export function isFromHost(req) {
  const ip = req.socket.remoteAddress || '';
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

// Subfolders of a folder, for the folder picker. With no folder: the drives
// (Windows) or the filesystem root.
export async function listFolders(dir) {
  if (!dir) {
    if (process.platform !== 'win32') return listFolders('/');
    const drives = [];
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZAB') {
      const drive = `${letter}:\\`;
      try {
        await fsp.access(drive);
        drives.push({ name: drive, path: drive });
      } catch {
        // No such drive.
      }
    }
    return { path: '', parent: null, folders: drives };
  }

  const full = path.resolve(dir);
  const entries = await fsp.readdir(full, { withFileTypes: true });
  const folders = entries
    .filter(e => e.isDirectory() && !/^[.$]/.test(e.name) && e.name !== 'System Volume Information')
    .map(e => ({ name: e.name, path: path.join(full, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const parent = path.dirname(full);
  return { path: full, parent: parent === full ? '' : parent, folders };
}
