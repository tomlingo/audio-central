// Makes the app icons (public/icons/*.png) from the mark in public/icons/favicon.svg.
//
//   node packaging/make-icons.mjs
//
// Renders with Microsoft Edge (or Chrome) without a window. The maskable icon fills
// the whole square with the tile's colour and keeps the mark inside the middle 80%,
// where phones never crop.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const icons = path.join(here, '..', 'public', 'icons');
const svg = fs.readFileSync(path.join(icons, 'favicon.svg'), 'utf8');
const tile = svg.match(/<rect[^>]*fill="([^"]+)"/)[1];

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];
const browser = BROWSERS.find(p => fs.existsSync(p));
if (!browser) throw new Error('Needs Microsoft Edge or Google Chrome');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-icons-'));
const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

function render(name, size, { maskable = false, square = false } = {}) {
  // Maskable: full-bleed tile, mark at 80%. Apple's icon: a full square (iOS rounds it).
  const inner = maskable ? Math.round(size * 0.8) : size;
  const html = `<!doctype html><html><body style="margin:0;background:${maskable || square ? tile : 'transparent'}">
    <div style="width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center">
      <img src="${dataUrl}" width="${inner}" height="${inner}" style="${square && !maskable ? 'clip-path:none' : ''}">
    </div></body></html>`;
  const page = path.join(work, `${name}.html`);
  fs.writeFileSync(page, html);
  const out = path.join(icons, name);
  const result = spawnSync(browser, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
    '--default-background-color=00000000', `--window-size=${size},${size}`,
    `--user-data-dir=${path.join(work, 'profile')}`, `--screenshot=${out}`, `file:///${page.replace(/\\/g, '/')}`,
  ], { encoding: 'utf8' });
  if (!fs.existsSync(out)) throw new Error(`Couldn't render ${name}: ${result.stderr}`);
  console.log(`  ${path.relative(process.cwd(), out)}`);
}

render('icon-192.png', 192);
render('icon-512.png', 512);
render('icon-maskable-512.png', 512, { maskable: true });
render('apple-touch-icon.png', 180, { square: true });
fs.rmSync(work, { recursive: true, force: true });
