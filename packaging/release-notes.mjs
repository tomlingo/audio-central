// Prints the release notes for a version, taken from CHANGELOG.md.
//
//   node packaging/release-notes.mjs 0.4.0 [installer.exe]
//
// A release (0.4.0) must have its own section in the changelog. A pre-release
// (0.4.0-rc.1) uses the Unreleased section, as that's what it's testing. With an
// installer, its SHA-256 is added so people can check their download.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [version, installer] = process.argv.slice(2);
if (!version) {
  console.error('Usage: node packaging/release-notes.mjs <version> [installer.exe]');
  process.exit(1);
}

// The text under a "## [name]" heading, up to the next one (or the link list).
export function section(changelog, name) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex(l => l.startsWith(`## [${name}]`));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(l => l.startsWith('## [') || /^\[[^\]]+\]: /.test(l));
  return rest.slice(0, end < 0 ? undefined : end).join('\n').trim();
}

const here = path.dirname(fileURLToPath(import.meta.url));
const changelog = fs.readFileSync(path.join(here, '..', 'CHANGELOG.md'), 'utf8');
const prerelease = version.includes('-');
let notes = section(changelog, prerelease ? 'Unreleased' : version);
if (notes === null || (!prerelease && !notes)) {
  console.error(`CHANGELOG.md has no section for ${prerelease ? 'Unreleased' : version}`);
  process.exit(1);
}
if (prerelease) {
  notes = `A pre-release for testing, not for everyday use.\n\n${notes || 'No changes listed yet.'}`;
}
if (installer) {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(installer)).digest('hex');
  notes += `\n\n**${path.basename(installer)}** SHA-256: \`${hash}\``;
}
console.log(notes);
