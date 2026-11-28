// Folder and file names for albums and songs, used when ripping CDs and when an
// edited album is renamed: "Artist - Album (Year)/01 Title.flac", with "1-01 Title"
// on albums with several discs.
//
// Renaming moves an album's songs in two steps (to temporary names, then to the
// new ones), so swapping two songs' names works, and checks for clashes first, so
// nothing is overwritten. If a step fails, the steps already done are undone.

import fs from 'node:fs/promises';
import path from 'node:path';

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

// A name that's safe for a file or folder on Windows (and everywhere else).
export function safeName(name) {
  let safe = String(name ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150)
    .replace(/[. ]+$/, '');
  if (RESERVED.test(safe)) safe += '_';
  return safe || 'Untitled';
}

export function albumFolderName({ albumArtist, album, year }) {
  return safeName(`${albumArtist} - ${album}${year ? ` (${year})` : ''}`);
}

export function songFileName({ title, track, disc, ext, width = 2, discPrefix = false }) {
  const number = track ? String(track).padStart(width, '0') : '';
  const prefix = number && discPrefix && disc ? `${disc}-` : '';
  return `${number ? `${prefix}${number} ` : ''}${safeName(title)}${ext.toLowerCase()}`;
}

const isDiscFolder = name => /^(disc|cd)\s*\d+$/i.test(name);

// Whether an album already uses these names (so renaming it to match is expected):
// "Artist - Album" folder and numbered songs, as ripped CDs are.
export function followsNaming(folder, songPaths) {
  return / - /.test(path.posix.basename(folder)) &&
    songPaths.every(p => /^(\d+-)?\d{2,3} .+\.[^.]+$/.test(path.posix.basename(p)));
}

// The new names for an album. All paths are relative to the music folder, with "/".
//   folder: the album folder now; tracks: [{ path, title, track, disc }].
// Songs stay in their Disc subfolders, if the album has them.
//   keepFolder: rename only the songs (the folder holds other albums too, or the
//   songs are directly in the music folder).
export function planNames({ folder, albumArtist, album, year, tracks, keepFolder = false }) {
  const parent = path.posix.dirname(folder);
  const target = keepFolder || folder === '.'
    ? folder
    : `${parent === '.' ? '' : `${parent}/`}${albumFolderName({ albumArtist, album, year })}`;
  const discs = new Set(tracks.map(t => t.disc || 1));
  const perDisc = new Map();
  for (const t of tracks) perDisc.set(t.disc || 1, (perDisc.get(t.disc || 1) ?? 0) + 1);
  const width = Math.max(...perDisc.values()) >= 100 ? 3 : 2;
  const used = new Set();
  const files = tracks.map(t => {
    const inside = folder === '.' ? t.path : t.path.slice(folder.length + 1);
    const sub = path.posix.dirname(inside);
    const inDiscFolder = sub !== '.' && isDiscFolder(path.posix.basename(sub));
    let name = songFileName({
      title: t.title, track: t.track, disc: t.disc, ext: path.posix.extname(t.path), width,
      discPrefix: discs.size > 1 && !inDiscFolder,
    });
    // Two songs can't have the same name.
    const dir = sub === '.' ? '' : `${sub}/`;
    for (let n = 2; used.has(`${dir}${name}`.toLowerCase()); n++) {
      const ext = path.posix.extname(name);
      name = `${name.slice(0, -ext.length).replace(/ \(\d+\)$/, '')} (${n})${ext}`;
    }
    used.add(`${dir}${name}`.toLowerCase());
    return { from: t.path, to: `${target === '.' ? '' : `${target}/`}${dir}${name}` };
  });
  return { from: folder, folder: target, files };
}

const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

// Windows won't rename a file or folder that's open (a song playing, a folder open
// in Explorer): retry for a moment before giving up.
async function move(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fs.rename(from, to);
    } catch (err) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(err.code) || attempt >= 8) throw err;
      await new Promise(r => setTimeout(r, 400));
    }
  }
}

// Carries out a plan from planNames. Returns { folder, moved: [{ from, to }] }
// with the paths that actually changed (the folder may have stayed if it was in
// use: then `folderError` says why).
export async function renameAlbum(musicDir, plan) {
  const abs = rel => path.join(musicDir, ...rel.split('/'));
  const within = (folder, rel) => (folder === '.' ? rel : `${folder}/${rel}`);
  const inside = (folder, p) => (folder === '.' ? p : p.slice(folder.length + 1));
  // The songs' new names, still inside the album's current folder.
  const steps = plan.files
    .map(f => ({ ...f, inOld: within(plan.from, inside(plan.folder, f.to)) }))
    .filter(f => f.from !== f.inOld);

  // Clashes first, before anything moves.
  const sources = new Set(plan.files.map(f => f.from.toLowerCase()));
  for (const step of steps) {
    if (!sources.has(step.inOld.toLowerCase()) && await exists(abs(step.inOld))) {
      throw new Error(`“${path.posix.basename(step.inOld)}” already exists in the album folder`);
    }
  }
  const renameFolder = plan.folder !== plan.from;
  if (renameFolder && !sameName(plan.folder, plan.from) && await exists(abs(plan.folder))) {
    throw new Error(`a folder named “${path.posix.basename(plan.folder)}” already exists`);
  }

  // Songs: to temporary names, then to the new ones (so swaps work).
  const done = [];
  try {
    for (const [i, step] of steps.entries()) {
      step.temp = `${path.posix.dirname(step.from)}/.renaming-${i}.tmp`;
      await move(abs(step.from), abs(step.temp));
      done.push({ from: step.from, to: step.temp });
    }
    for (const step of steps) {
      await move(abs(step.temp), abs(step.inOld));
      done.push({ from: step.temp, to: step.inOld });
    }
  } catch (err) {
    for (const d of done.reverse()) await move(abs(d.to), abs(d.from)).catch(() => {});
    const inUse = ['EBUSY', 'EPERM', 'EACCES'].includes(err.code);
    throw new Error(inUse ? 'a song is in use (is it playing?), so nothing was renamed' : err.message);
  }

  let folder = plan.from;
  let folderError = null;
  if (renameFolder) {
    try {
      if (sameName(plan.folder, plan.from)) {
        // Only the capitals change: Windows needs a step in between.
        const temp = `${plan.from}.renaming-tmp`;
        await move(abs(plan.from), abs(temp));
        await move(abs(temp), abs(plan.folder));
      } else {
        await move(abs(plan.from), abs(plan.folder));
      }
      folder = plan.folder;
    } catch (err) {
      folderError = ['EBUSY', 'EPERM', 'EACCES'].includes(err.code)
        ? 'the folder is in use (open in Explorer?)'
        : err.message;
    }
  }
  const moved = plan.files
    .map(f => {
      const step = steps.find(s => s.from === f.from);
      return { from: f.from, to: within(folder, inside(plan.from, step ? step.inOld : f.from)) };
    })
    .filter(m => m.from !== m.to);
  return { folder, moved, folderError };
}
